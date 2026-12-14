// =====================================================================
// UNIFICAÇÃO DE ATIVIDADES DUPLICADAS (ADMIN)
// Situação: a mesma atividade foi cadastrada duas vezes e os documentos foram avaliados em uma
// e a apresentação em outra. Nenhuma das duas fica completa e a nota não pode ser publicada.
//
// A unificação MOVE as avaliações da origem para o destino e arquiva a origem:
//  • nenhuma nota lançada é alterada ou apagada; só os totais são recalculados;
//  • se o mesmo professor avaliou o mesmo grupo/aluno nas duas, vale a do destino e a outra fica na origem;
//  • grupos e alunos com nota já publicada no destino não mudam;
//  • os critérios de documento precisam ser equivalentes (nome, pontuação máxima e peso).
// A prévia executa tudo numa transação e desfaz, então mostra exatamente o que vai acontecer.
// =====================================================================
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { recordAudit } from "./auditService.js";
import { getOrCreateEvaluation } from "./evaluationService.js";
import { documentCriteriaOf, scoreDocumentEvaluation, syncDocumentAverage, refreshResult } from "./gradeService.js";
import { consolidate, isPublished } from "./consolidationService.js";

const key = t => String(t).trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[̀-ͯ]/g, "");
const sameCriterion = (a, b) => key(a.title) === key(b.title) && Number(a.maxPoints) === Number(b.maxPoints) && Number(a.weight) === Number(b.weight);
const who = { select: { user: { select: { name: true } } } };

async function loadPair(db, sourceId, targetId) {
  if (!targetId || sourceId === targetId) throw new HttpError(400, "Escolha duas atividades diferentes.");
  const [source, target] = await Promise.all([sourceId, targetId].map(id => db.activity.findUnique({ where: { id } })));
  if (!source || !target) throw new HttpError(404, "Atividade não encontrada.");
  if (source.mode !== "GROUP" || target.mode !== "GROUP") throw new HttpError(409, "Só atividades em grupo podem ser unificadas.");
  if (source.classId !== target.classId) throw new HttpError(409, "As atividades são de turmas diferentes.");
  for (const a of [source, target]) if (["DRAFT", "ARCHIVED"].includes(a.status)) throw new HttpError(409, `A atividade "${a.title}" está em rascunho ou arquivada.`);
  const published = await db.evaluationResult.count({ where: { evaluation: { activityId: sourceId }, status: { in: ["PUBLISHED", "REVISED"] } } })
    + await db.groupConsolidation.count({ where: { activityId: sourceId } });
  if (published) throw new HttpError(409, `"${source.title}" já tem notas publicadas. Faça a unificação no sentido contrário: mantenha "${source.title}".`);
  return { source, target };
}

// Critério da origem → critério equivalente do destino.
async function criteriaMap(db, source, target, evaluations) {
  if (source.rubricVersionId === target.rubricVersionId) return (id) => id;
  const used = await db.criterion.findMany({ where: { id: { in: [...new Set(evaluations.flatMap(e => e.scores.map(s => s.criterionId)))] } } });
  const options = target.rubricVersionId ? await documentCriteriaOf(db, target.rubricVersionId) : [];
  const map = new Map(used.map(c => [c.id, options.find(o => sameCriterion(o, c))?.id]));
  const missing = used.filter(c => !map.get(c.id)).map(c => c.title);
  if (missing.length) {
    throw new HttpError(409, `Os critérios de documento das duas atividades são diferentes (${missing.join(", ")} não existe igual em "${target.title}"). Elas não podem ser unificadas.`);
  }
  return (id) => map.get(id);
}

// Entrega do grupo no destino (cria se não houver) com os arquivos, o histórico e as observações da origem.
async function moveSubmission(db, from, target) {
  const unique = { activityId_groupId: { activityId: target.id, groupId: from.groupId } };
  let to = await db.submission.findUnique({ where: unique });
  if (!to) {
    to = await db.submission.create({ data: {
      activityId: target.id, groupId: from.groupId, title: from.title, description: from.description,
      status: from.status, submittedAt: from.submittedAt, currentVersion: 0 } });
  } else if (["NOT_STARTED", "IN_PROGRESS"].includes(to.status) && !["NOT_STARTED", "IN_PROGRESS"].includes(from.status)) {
    to = await db.submission.update({ where: { id: to.id }, data: { status: from.status, submittedAt: from.submittedAt, description: to.description || from.description } });
  }
  const versions = await db.submissionVersion.findMany({ where: { submissionId: from.id }, orderBy: { versionNumber: "asc" } });
  if (versions.length) {
    const last = await db.submissionVersion.aggregate({ where: { submissionId: to.id }, _max: { versionNumber: true } });
    let n = last._max.versionNumber || 0;
    for (const v of versions) await db.submissionVersion.update({ where: { id: v.id }, data: { submissionId: to.id, versionNumber: ++n } });
    to = await db.submission.update({ where: { id: to.id }, data: { currentVersion: n } });
    await db.submission.update({ where: { id: from.id }, data: { currentVersion: 0 } });
  }
  await db.submissionStatusHistory.updateMany({ where: { submissionId: from.id }, data: { submissionId: to.id } });
  await db.submissionNote.updateMany({ where: { submissionId: from.id }, data: { submissionId: to.id } });
  return to;
}

async function run(db, adminId, sourceId, targetId) {
  const { source, target } = await loadPair(db, sourceId, targetId);
  const submissions = await db.submission.findMany({
    where: { activityId: source.id, groupId: { not: null } },
    include: { group: { include: { members: { select: { studentId: true } } } }, documentEvaluations: { include: { scores: true, teacher: who } } }
  });
  const presentations = await db.presentationEvaluation.findMany({
    where: { activityId: source.id }, include: { teacher: who, student: who }
  });
  // Notas lançadas antes da avaliação por professor não têm autor: não há o que mover com segurança.
  const legacy = submissions.filter(s => !s.documentEvaluations.length).map(s => s.id);
  if (await db.criterionScore.count({ where: { result: { submissionId: { in: legacy } } } })) {
    throw new HttpError(409, `"${source.title}" tem notas de documentos sem professor identificado. Um professor precisa salvar essas avaliações novamente antes da unificação.`);
  }
  const evaluation = await getOrCreateEvaluation({ userId: adminId }, target, db);
  const results = await db.evaluationResult.findMany({ where: { evaluationId: evaluation.id } });
  const frozenStudents = new Set(results.filter(isPublished).map(r => r.studentId));
  const frozenGroups = new Set(results.filter(isPublished).map(r => r.groupId));
  const mapId = await criteriaMap(db, source, target, submissions.flatMap(s => s.documentEvaluations));
  const targetCriteria = target.rubricVersionId ? await documentCriteriaOf(db, target.rubricVersionId) : [];

  const moved = { documents: [], presentation: [], submissions: [] }, kept = [];
  const touched = new Map(); // aluno → grupo

  for (const s of submissions) {
    const members = s.group.members.map(m => m.studentId);
    if (frozenGroups.has(s.groupId) || members.some(id => frozenStudents.has(id))) {
      if (s.documentEvaluations.length) kept.push(`Documentos de ${s.group.name}: a nota já está publicada em "${target.title}".`);
      continue;
    }
    const to = await moveSubmission(db, s, target);
    moved.submissions.push({ from: s.id, to: to.id });
    const already = new Set((await db.documentEvaluation.findMany({ where: { submissionId: to.id }, select: { teacherId: true } })).map(e => e.teacherId));
    for (const e of s.documentEvaluations) {
      const teacher = e.teacher.user.name;
      if (already.has(e.teacherId)) { kept.push(`Documentos de ${s.group.name}: ${teacher} já avaliou em "${target.title}".`); continue; }
      for (const score of e.scores) {
        const criterionId = mapId(score.criterionId);
        if (criterionId !== score.criterionId) await db.documentScore.update({ where: { id: score.id }, data: { criterionId } });
      }
      await db.documentEvaluation.update({ where: { id: e.id }, data: { activityId: target.id, submissionId: to.id } });
      await scoreDocumentEvaluation(db, e.id, targetCriteria);
      moved.documents.push({ id: e.id, group: s.group.name, teacher, score: Number(e.score ?? 0) });
    }
    for (const id of members) touched.set(id, s.groupId);
  }

  const existing = new Set((await db.presentationEvaluation.findMany({ where: { activityId: target.id }, select: { studentId: true, teacherId: true } })).map(e => `${e.studentId}:${e.teacherId}`));
  for (const e of presentations) {
    const teacher = e.teacher.user.name, student = e.student.user.name;
    if (frozenStudents.has(e.studentId)) { kept.push(`Apresentação de ${student}: a nota já está publicada em "${target.title}".`); continue; }
    if (existing.has(`${e.studentId}:${e.teacherId}`)) { kept.push(`Apresentação de ${student}: ${teacher} já avaliou em "${target.title}".`); continue; }
    await db.presentationEvaluation.update({ where: { id: e.id }, data: { activityId: target.id } });
    moved.presentation.push({ id: e.id, student, teacher, score: Number(e.score ?? 0) });
    if (!touched.has(e.studentId)) touched.set(e.studentId, e.groupId);
  }

  // Totais do destino: só de quem recebeu avaliações e ainda não tem nota publicada.
  for (const [studentId, groupId] of touched) {
    const submission = groupId ? await db.submission.findUnique({ where: { activityId_groupId: { activityId: target.id, groupId } }, select: { id: true } }) : null;
    const link = { groupId: groupId || null, submissionId: submission?.id || null };
    const r = await db.evaluationResult.upsert({
      where: { evaluationId_studentId: { evaluationId: evaluation.id, studentId } },
      update: link, create: { evaluationId: evaluation.id, studentId, ...link, maxScore: 0, status: "DRAFT" }
    });
    if (submission) await syncDocumentAverage(db, r.id, submission.id);
    await refreshResult(db, r.id);
  }
  // Totais da origem: acompanham o que sobrou nela.
  const left = await db.evaluationResult.findMany({ where: { evaluation: { activityId: source.id }, submissionId: { in: moved.submissions.map(s => s.from) } } });
  for (const r of left) { await syncDocumentAverage(db, r.id, r.submissionId); await refreshResult(db, r.id); }
  await db.activity.update({ where: { id: source.id }, data: { status: "ARCHIVED" } });

  const { activities } = await consolidate({ activityId: target.id, db });
  const groups = activities[0].groups.map(g => ({
    name: g.name, documents: g.documents.grade, presentation: g.presentation.grade,
    complete: g.documents.complete && g.presentation.complete, pending: g.pending.filter(p => !p.startsWith("A regra de consolidação"))
  }));
  const evaluators = await db.activityEvaluator.findMany({ where: { activityId: target.id } });
  const outside = [];
  for (const [role, list] of [["documents", submissions.flatMap(s => s.documentEvaluations)], ["presentation", presentations]]) {
    const allowed = new Set(evaluators.filter(e => e[role]).map(e => e.teacherId));
    for (const e of list) if (!allowed.has(e.teacherId) && !outside.includes(e.teacher.user.name)) outside.push(e.teacher.user.name);
  }
  return { source, target, moved, kept, outside, groups };
}

const dto = ({ source, target, moved, kept, outside, groups }) => ({
  source: { id: source.id, title: source.title }, target: { id: target.id, title: target.title },
  documents: moved.documents.length, presentation: moved.presentation.length,
  movedGroups: [...new Set(moved.documents.map(d => d.group))].sort((a, b) => a.localeCompare(b, "pt-BR")),
  kept, outside, groups
});

const OPTIONS = { timeout: 120000, maxWait: 10000 };

export async function previewMerge(adminId, sourceId, targetId) {
  const undo = new Error("prévia");
  let result;
  try {
    await prisma.$transaction(async (tx) => { result = dto(await run(tx, adminId, sourceId, targetId)); throw undo; }, OPTIONS);
  } catch (error) {
    if (error !== undo) throw error;
  }
  return result;
}

export async function mergeActivities(adminId, sourceId, targetId, { confirm } = {}) {
  if (confirm !== true) throw new HttpError(400, "Confira a prévia e confirme a unificação.");
  return prisma.$transaction(async (tx) => {
    const r = await run(tx, adminId, sourceId, targetId);
    await recordAudit({
      actorUserId: adminId, action: "MERGE_ACTIVITIES", entity: "Activity", entityId: r.target.id,
      details: { title: r.target.title, before: { source: { id: r.source.id, title: r.source.title, status: r.source.status } }, after: { target: r.target.id, sourceStatus: "ARCHIVED", moved: r.moved }, kept: r.kept }
    }, tx);
    return dto(r);
  }, OPTIONS);
}

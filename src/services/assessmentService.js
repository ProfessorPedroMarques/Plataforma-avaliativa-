
// =====================================================================
// AVALIAÇÃO EM DUAS ETAPAS (Professor)
//  1) DOCUMENTOS enviados  → critérios de documento (scope GROUP)
//     CADA professor avaliador faz a sua avaliação (independente dos outros).
//     A nota do grupo é a MÉDIA das avaliações e vale para TODOS os integrantes.
//  2) APRESENTAÇÃO         → critérios de apresentação (scope INDIVIDUAL)
//     Nota individual de cada aluno.
//  NOTA FINAL do aluno = nota do grupo + nota da apresentação
//  (calculada pela fonte única: utils/rubricCalculation.js)
// =====================================================================
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { allowedActivityIds, notArchived } from "./teacherService.js";
import { assertActivityAllowed, getOrCreateEvaluation, getActiveCriteria } from "./evaluationService.js";
import {
  refreshResult, scoreDocumentEvaluation, syncDocumentAverage, documentCriteriaOf, averagingBase
} from "./gradeService.js";
import { calculateResult, validateCriterionScore } from "../utils/rubricCalculation.js";

const isEmpty = v => v === null || v === undefined || v === "";

function calcFor(criteria, criterionScores) {
  const scores = {};
  for (const cs of criterionScores || []) scores[cs.criterionId] = Number(cs.score);
  return calculateResult({
    criteria: criteria.map(c => ({ id: c.id, weight: c.weight, maxPoints: c.maxPoints, scope: c.scope })),
    scores
  });
}

function critDto(c, cs) {
  return {
    id: c.id, title: c.title, description: c.description, guidance: c.guidance,
    weight: Number(c.weight), maxPoints: Number(c.maxPoints), required: c.required,
    score: cs ? Number(cs.score) : null, comment: cs?.comment || null
  };
}

// Entrega que o professor pode ver (atividade nas suas turmas).
async function getAllowedSubmission(teacher, submissionId) {
  const ids = await allowedActivityIds(teacher, "documents");
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      activity: true,
      student: { select: { id: true, user: { select: { name: true } } } },
      group: { include: { members: { include: { student: { select: { id: true, user: { select: { name: true } } } } } } } },
      versions: { orderBy: { versionNumber: "asc" }, include: { files: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } } } }
    }
  });
  if (!submission || !ids.includes(submission.activityId)) throw new HttpError(404, "Entrega não encontrada, ou você não é avaliador dos documentos desta atividade.");
  if (!submission.activity.rubricVersionId) throw new HttpError(409, "A atividade não possui rubrica vinculada. Configure no ADMIN.");
  return submission;
}

// Autores da entrega: integrantes do grupo (equipe) ou o próprio aluno (individual).
function ownersOf(submission) {
  if (submission.groupId) return submission.group.members.map(m => ({ studentId: m.student.id, name: m.student.user.name }));
  if (submission.studentId) return [{ studentId: submission.student.id, name: submission.student.user.name }];
  return [];
}

// Garante 1 resultado por aluno (idempotente), vinculado à entrega e ao grupo.
async function ensureResult(evaluationId, studentId, { groupId, submissionId }) {
  const existing = await prisma.evaluationResult.findUnique({
    where: { evaluationId_studentId: { evaluationId, studentId } },
    include: { criterionScores: true, feedbacks: true }
  });
  if (existing) {
    if ((submissionId && !existing.submissionId) || (groupId && !existing.groupId)) {
      return prisma.evaluationResult.update({
        where: { id: existing.id },
        data: { ...(submissionId && !existing.submissionId ? { submissionId } : {}), ...(groupId && !existing.groupId ? { groupId } : {}) },
        include: { criterionScores: true, feedbacks: true }
      });
    }
    return existing;
  }
  return prisma.evaluationResult.create({
    data: { evaluationId, studentId, groupId: groupId || null, submissionId: submissionId || null, maxScore: 0, status: "DRAFT" },
    include: { criterionScores: true, feedbacks: true }
  });
}

// ---------------- 1) AVALIAÇÃO DOS DOCUMENTOS ----------------

const isPublished = r => r.status === "PUBLISHED" || r.status === "REVISED";

// Avaliações de documentos de uma entrega (todos os professores), com nomes.
function documentEvaluationsOf(db, submissionId) {
  return db.documentEvaluation.findMany({
    where: { submissionId },
    include: { scores: true, teacher: { select: { id: true, user: { select: { name: true } } } } },
    orderBy: { createdAt: "asc" }
  });
}

// Nota do grupo já publicada: o valor congelado (mudanças posteriores nos critérios não a alteram).
function frozenGroupScore(criteria, result) {
  return result.groupScore !== null && result.groupScore !== undefined ? Number(result.groupScore) : calcFor(criteria, result.criterionScores).groupScore;
}

// Nota média do grupo a partir das avaliações dos professores (completas; sem nenhuma, as parciais).
function averageOf(evaluations) {
  const base = averagingBase(evaluations);
  if (!base.length) return null;
  return Number((base.reduce((s, e) => s + Number(e.score ?? 0), 0) / base.length).toFixed(2));
}

export async function openDocumentEvaluation(teacher, submissionId) {
  const submission = await getAllowedSubmission(teacher, submissionId);
  const evaluation = await getOrCreateEvaluation(teacher, submission.activity);
  const owners = ownersOf(submission);
  if (owners.length === 0) throw new HttpError(409, "A entrega não possui alunos vinculados.");

  const results = [];
  for (const o of owners) {
    results.push(await ensureResult(evaluation.id, o.studentId, { groupId: submission.groupId, submissionId: submission.id }));
  }

  if (submission.status === "SUBMITTED" || submission.status === "RESUBMITTED") {
    await prisma.submission.update({
      where: { id: submission.id },
      data: { status: "UNDER_REVIEW", history: { create: { status: "UNDER_REVIEW", note: "Documentos em avaliação." } } }
    });
    submission.status = "UNDER_REVIEW";
  }

  const criteria = await getActiveCriteria(submission.activity.rubricVersionId);
  const docCriteria = criteria.filter(c => c.scope !== "INDIVIDUAL");
  const groupMax = calcFor(docCriteria, []).groupMax;
  const evaluations = await documentEvaluationsOf(prisma, submission.id);
  const mine = evaluations.find(e => e.teacherId === teacher.id) || null;
  const myByCrit = new Map((mine?.scores || []).map(s => [s.criterionId, s]));
  const published = results.some(isPublished);

  // Nota do grupo exibida: a gravada no resultado (congelada se publicada) ou a média atual.
  const ref = results[0];
  const groupScore = published ? frozenGroupScore(criteria, results.find(isPublished) || ref) : (averageOf(evaluations) ?? 0);

  return {
    submission: {
      id: submission.id, title: submission.title, description: submission.description, status: submission.status,
      submittedAt: submission.submittedAt,
      files: submission.versions.flatMap(v => v.files.map(f => ({ ...f, version: v.versionNumber })))
    },
    activity: { id: submission.activity.id, title: submission.activity.title, mode: submission.activity.mode },
    group: submission.group ? { id: submission.group.id, name: submission.group.name } : null,
    owners,
    // Critérios com as notas DESTE professor (cada professor vê e edita só a sua avaliação).
    documentCriteria: docCriteria.map(c => critDto(c, myByCrit.get(c.id))),
    documentFeedback: mine?.feedback || null,
    myScore: mine ? Number(mine.score ?? 0) : null,
    myComplete: mine?.complete || false,
    evaluators: evaluations.map(e => ({
      teacher: e.teacher.user.name, mine: e.teacherId === teacher.id,
      score: Number(e.score ?? 0), complete: e.complete
    })),
    groupScore, groupMax,
    published,
    locked: false
  };
}

export async function saveDocumentScores(teacher, submissionId, { scores, feedback, justification }) {
  const submission = await getAllowedSubmission(teacher, submissionId);
  const evaluation = await getOrCreateEvaluation(teacher, submission.activity);
  const criteria = await getActiveCriteria(submission.activity.rubricVersionId);
  const byId = new Map(criteria.map(c => [c.id, c]));

  for (const item of (scores || [])) {
    const c = byId.get(item.criterionId);
    if (!c || c.scope === "INDIVIDUAL") throw new HttpError(400, "Critério inválido: não é um critério de documento.");
    if (!isEmpty(item.score)) {
      const check = validateCriterionScore(item.score, c.maxPoints);
      if (!check.valid) throw new HttpError(400, `${c.title}: ${check.message}`);
    }
  }

  const owners = ownersOf(submission);
  const results = [];
  for (const o of owners) results.push(await ensureResult(evaluation.id, o.studentId, { groupId: submission.groupId, submissionId: submission.id }));
  const anyPublished = results.some(isPublished);
  const reason = String(justification || "").trim();
  if (anyPublished && !reason) {
    throw new HttpError(409, "A nota deste grupo/aluno já foi publicada. Para lançar ou alterar a sua avaliação, informe a justificativa da revisão.");
  }

  const docCriteria = await documentCriteriaOf(prisma, submission.activity.rubricVersionId);

  await prisma.$transaction(async (tx) => {
    // 1) Avaliação DESTE professor (não altera a dos outros professores).
    const ev = await tx.documentEvaluation.upsert({
      where: { submissionId_teacherId: { submissionId: submission.id, teacherId: teacher.id } },
      update: feedback === undefined ? {} : { feedback: feedback ? String(feedback).trim() : null },
      create: { activityId: submission.activityId, submissionId: submission.id, teacherId: teacher.id, feedback: feedback ? String(feedback).trim() : null }
    });
    for (const item of (scores || [])) {
      if (isEmpty(item.score)) {
        await tx.documentScore.deleteMany({ where: { evaluationId: ev.id, criterionId: item.criterionId } });
        continue;
      }
      await tx.documentScore.upsert({
        where: { evaluationId_criterionId: { evaluationId: ev.id, criterionId: item.criterionId } },
        update: { score: Number(item.score), comment: item.comment ?? null },
        create: { evaluationId: ev.id, criterionId: item.criterionId, score: Number(item.score), comment: item.comment ?? null }
      });
    }
    await scoreDocumentEvaluation(tx, ev.id, docCriteria);

    // 2) Média dos professores → nota do grupo de cada integrante → nota final.
    for (const r of results) {
      const published = isPublished(r);
      await syncDocumentAverage(tx, r.id, submission.id, { force: published });
      const fresh = await refreshResult(tx, r.id, { force: published });
      if (published) {
        await tx.gradeRevision.create({ data: { resultId: r.id, authorId: teacher.userId, previousScore: r.score, newScore: fresh.score, justification: reason } });
        await tx.evaluationResult.update({ where: { id: r.id }, data: { status: "REVISED" } });
      }
    }
    // Professor avaliou um envio que o aluno não confirmou: o envio passa a "em avaliação".
    if (["NOT_STARTED", "IN_PROGRESS"].includes(submission.status)) {
      await tx.submission.update({
        where: { id: submission.id },
        data: { status: "UNDER_REVIEW", submittedAt: submission.submittedAt || new Date(),
          history: { create: { status: "UNDER_REVIEW", note: "Avaliação iniciada pelo professor (envio não confirmado pelo aluno)." } } }
      });
    }
  }, { timeout: 30000, maxWait: 10000 });

  return openDocumentEvaluation(teacher, submissionId);
}

// ---------------- 2) AVALIAÇÃO DA APRESENTAÇÃO ----------------
// Estrutura própria e independente dos critérios de documento: ver presentationService.js.

// ---------------- VISÃO DO PROFESSOR POR GRUPOS (documentos) ----------------
// Atividades em que o professor avalia os documentos, com os critérios cadastrados,
// os grupos, os integrantes de cada grupo e a situação do envio — mesmo sem envios.
export async function documentsOverview(teacher) {
  const ids = await allowedActivityIds(teacher, "documents");
  const activities = await prisma.activity.findMany({
    where: { id: { in: ids.length ? ids : ["__none__"] }, ...notArchived },
    orderBy: { createdAt: "desc" }
  });
  const out = [];
  for (const activity of activities) {
    const criteria = activity.rubricVersionId ? await getActiveCriteria(activity.rubricVersionId) : [];
    const documentCriteria = criteria.filter(c => c.scope !== "INDIVIDUAL").map(c => critDto(c));
    const evaluation = await prisma.evaluation.findUnique({ where: { activityId: activity.id } });
    const results = evaluation
      ? await prisma.evaluationResult.findMany({ where: { evaluationId: evaluation.id }, include: { criterionScores: true } })
      : [];
    const resultByStudent = new Map(results.map(r => [r.studentId, r]));
    const docEvals = await prisma.documentEvaluation.findMany({ where: { activityId: activity.id }, select: { submissionId: true, teacherId: true, score: true, complete: true } });
    const submissions = await prisma.submission.findMany({
      where: { activityId: activity.id },
      include: { versions: { select: { _count: { select: { files: true } } } } }
    });
    const subDto = (s) => s ? { id: s.id, title: s.title, status: s.status, submittedAt: s.submittedAt, files: s.versions.reduce((n, v) => n + v._count.files, 0) } : null;
    // Situação de uma entrega: a avaliação DESTE professor + média de todos os professores.
    const scoreOf = (studentId, submission) => {
      const r = resultByStudent.get(studentId);
      const evals = submission ? docEvals.filter(e => e.submissionId === submission.id) : [];
      const mine = evals.find(e => e.teacherId === teacher.id);
      const published = r?.status === "PUBLISHED" || r?.status === "REVISED";
      return {
        evaluated: !!mine, // este professor já lançou a sua avaliação
        myEvaluation: mine ? { score: Number(mine.score ?? 0), complete: mine.complete } : null,
        evaluators: evals.length,
        groupScore: published ? frozenGroupScore(criteria, r) : averageOf(evals),
        published
      };
    };

    const enrollments = await prisma.enrollment.findMany({
      where: { classId: activity.classId, status: "ACTIVE" },
      include: { student: { select: { id: true, user: { select: { name: true } } } } },
      orderBy: { student: { user: { name: "asc" } } }
    });
    let entries = [], ungrouped = [];
    if (activity.mode === "GROUP") {
      const groups = await prisma.studentGroup.findMany({
        where: { classId: activity.classId }, orderBy: { name: "asc" },
        include: { members: { include: { student: { select: { id: true, user: { select: { name: true } } } } } } }
      });
      const grouped = new Set(groups.flatMap(g => g.members.map(m => m.studentId)));
      ungrouped = enrollments.filter(e => !grouped.has(e.student.id)).map(e => e.student.user.name);
      entries = groups.map(g => {
        const members = g.members.map(m => ({ id: m.student.id, name: m.student.user.name })).sort((a, b) => a.name.localeCompare(b.name));
        const sub = submissions.find(s => s.groupId === g.id);
        const sc = members.length ? scoreOf(members[0].id, sub) : { evaluated: false, myEvaluation: null, evaluators: 0, groupScore: null, published: false };
        return { kind: "GROUP", groupId: g.id, name: g.name, members, submission: subDto(sub), ...sc };
      });
    } else {
      entries = enrollments.map(e => {
        const sub = submissions.find(s => s.studentId === e.student.id);
        return {
          kind: "STUDENT", studentId: e.student.id, name: e.student.user.name, members: [{ id: e.student.id, name: e.student.user.name }],
          submission: subDto(sub), ...scoreOf(e.student.id, sub)
        };
      });
    }
    out.push({
      activity: { id: activity.id, title: activity.title, mode: activity.mode, status: activity.status, dueDate: activity.dueDate },
      documentCriteria,
      documentMax: documentCriteria.reduce((s, c) => s + c.maxPoints * c.weight, 0),
      entries, ungrouped
    });
  }
  return out;
}

// Abre a avaliação dos documentos de um GRUPO (ou aluno) — mesmo que não tenha enviado pelo sistema
// (ex.: entregou impresso). Nesse caso cria um registro de entrega "sem arquivos" para guardar a nota;
// só abrir não bloqueia o aluno — o envio é travado quando o professor SALVA as notas.
export async function openDocumentsFor(teacher, activityId, { groupId, studentId }) {
  const activity = await assertActivityAllowed(teacher, activityId, "documents");
  let submission;
  if (activity.mode === "GROUP") {
    const group = groupId ? await prisma.studentGroup.findUnique({ where: { id: groupId }, include: { _count: { select: { members: true } } } }) : null;
    if (!group) throw new HttpError(404, "Grupo não encontrado.");
    if (group._count.members === 0) throw new HttpError(409, "Este grupo não tem integrantes.");
    submission = await prisma.submission.findFirst({ where: { activityId, groupId } });
    if (!submission) {
      submission = await prisma.submission.create({ data: {
        activityId, groupId, title: `Documentos — ${group.name}`, status: "NOT_STARTED",
        history: { create: { status: "NOT_STARTED", note: "Avaliação aberta pelo professor antes do envio pelo sistema.", changedById: teacher.userId } } } });
    }
  } else {
    if (!studentId) throw new HttpError(400, "Informe o aluno.");
    submission = await prisma.submission.findFirst({ where: { activityId, studentId } });
    if (!submission) {
      submission = await prisma.submission.create({ data: {
        activityId, studentId, title: "Documentos", status: "NOT_STARTED",
        history: { create: { status: "NOT_STARTED", note: "Avaliação aberta pelo professor antes do envio pelo sistema.", changedById: teacher.userId } } } });
    }
  }
  return openDocumentEvaluation(teacher, submission.id);
}

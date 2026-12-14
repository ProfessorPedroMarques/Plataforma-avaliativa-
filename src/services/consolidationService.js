// =====================================================================
// CONSOLIDAÇÃO DAS NOTAS (grupo + individual)
//
//   Nota documental do grupo  = média dos professores nos critérios de documento (0 a 10)
//   Nota de apresentação      = média das avaliações válidas dos integrantes (0 a 10)
//                               (na plataforma, a banca avalia cada aluno; não há nota única do grupo)
//   Nota geral do grupo       = documentos e apresentação pela regra CONFIRMADA pelo ADMIN
//   Média individual do aluno = soma das notas dos professores ao aluno ÷ quantidade
//   Nota final individual     = (média individual + nota geral do grupo) ÷ 2
//
// Só entram avaliações concluídas. Pendência nunca vira zero: enquanto faltar um componente,
// o resultado fica "pendente". Sem regra confirmada, nada é consolidado.
//
// A consolidação calculada é sempre AO VIVO. O que o aluno vê é a versão PUBLICADA pelo ADMIN
// (GroupConsolidation), congelada; se as notas mudarem depois, ela aparece como "desatualizada"
// e só muda com nova publicação e justificativa.
// Fórmulas: utils/rubricCalculation.js (fonte única).
// =====================================================================
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { recordAudit } from "./auditService.js";
import { allAssignedDone } from "./gradeService.js";
import {
  average, weightedAverage, validEvaluations, finalIndividualGrade, toScale10
} from "../utils/rubricCalculation.js";

const num = (v) => (v === null || v === undefined ? null : Number(v));
const PUBLISHED = ["PUBLISHED", "REVISED"];
export const isPublished = (r) => !!r && PUBLISHED.includes(r.status);
const teacherSelect = { select: { id: true, user: { select: { name: true } } } };

export const ROUNDING_TEXT = "Notas na escala de 0 a 10 com 2 casas decimais, arredondando o meio para cima (8,165 vira 8,17). Cada etapa usa o valor já arredondado da etapa anterior.";

// ======================= REGRA =======================

const ruleDto = (r) => r && {
  id: r.id, groupFormula: r.groupFormula, individualFormula: r.individualFormula,
  documentWeight: num(r.documentWeight), presentationWeight: num(r.presentationWeight),
  justification: r.justification || null, confirmedAt: r.confirmedAt || null, confirmedBy: r.confirmedBy?.name || null
};

export async function currentRule(db = prisma) {
  return ruleDto(await db.gradingRule.findFirst({ orderBy: { confirmedAt: "desc" }, include: { confirmedBy: { select: { name: true } } } }));
}

const br = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

export function ruleText(rule) {
  if (!rule) return { group: "Regra ainda não confirmada pelo administrador.", individual: "Regra ainda não confirmada pelo administrador." };
  return {
    group: rule.groupFormula === "WEIGHTS"
      ? `Nota geral do grupo = (documentos × ${br(rule.documentWeight)} + apresentação × ${br(rule.presentationWeight)}) ÷ ${br(rule.documentWeight + rule.presentationWeight)}`
      : "Nota geral do grupo = documentos e apresentação na proporção da pontuação máxima dos critérios de cada parte",
    individual: rule.individualFormula === "GROUP_AVERAGE"
      ? "Nota final individual = (média individual do aluno + nota geral do grupo) ÷ 2"
      : "Nota final individual = (pontos dos documentos + pontos da apresentação do aluno) ÷ pontos máximos × 10"
  };
}

export function parseRule(body = {}) {
  const groupFormula = body.groupFormula;
  const individualFormula = body.individualFormula;
  if (!["POINTS", "WEIGHTS"].includes(groupFormula)) throw new HttpError(400, "Escolha como calcular a nota geral do grupo.");
  if (!["PLATFORM", "GROUP_AVERAGE"].includes(individualFormula)) throw new HttpError(400, "Escolha como calcular a nota final individual.");
  let documentWeight = null, presentationWeight = null;
  if (groupFormula === "WEIGHTS") {
    documentWeight = Number(body.documentWeight); presentationWeight = Number(body.presentationWeight);
    for (const w of [documentWeight, presentationWeight]) {
      if (!Number.isFinite(w) || w < 0 || w > 100) throw new HttpError(400, "Os pesos devem ser números entre 0 e 100.");
    }
    documentWeight = Math.round(documentWeight * 100) / 100; presentationWeight = Math.round(presentationWeight * 100) / 100;
    if (documentWeight + presentationWeight <= 0) throw new HttpError(400, "Ao menos um dos pesos deve ser maior que zero.");
  }
  return { groupFormula, individualFormula, documentWeight, presentationWeight };
}

// ======================= CÁLCULO AO VIVO =======================

function groupGradeOf(rule, documents, presentation) {
  if (!rule || documents.grade === null || presentation.grade === null) return null;
  const weights = rule.groupFormula === "WEIGHTS"
    ? [rule.documentWeight, rule.presentationWeight]
    : [documents.max, presentation.max];
  return weightedAverage([{ grade: documents.grade, weight: weights[0] }, { grade: presentation.grade, weight: weights[1] }]);
}

const evalDto = (e) => ({
  teacherId: e.teacherId, teacher: e.teacher.user.name, complete: e.complete,
  score: num(e.score) ?? 0, max: num(e.maxScore) ?? 0, grade: toScale10(e.score, e.maxScore)
});

// Professores atribuídos que ainda não concluíram.
const pendingOf = (assigned, evaluations) => {
  const done = new Set(evaluations.filter(e => e.complete).map(e => e.teacherId));
  return assigned.filter(t => !done.has(t.id)).map(t => t.name);
};

function consolidateGroup({ activity, group, results, docEvals, presEvals, rule, published }) {
  const pending = [];
  const assigned = (role) => activity.evaluators.filter(e => e[role]).map(e => ({ id: e.teacher.id, name: e.teacher.user.name }));
  const docTeachers = assigned("documents"), presTeachers = assigned("presentation");
  const members = group.members.map(m => ({ id: m.student.id, name: m.student.user.name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const resultOf = new Map(results.map(r => [r.studentId, r]));
  if (!members.length) pending.push("O grupo não tem integrantes.");

  // ---- Documentos (uma avaliação por professor para o grupo) ----
  const docAll = docEvals.map(evalDto);
  const docValid = validEvaluations(docAll);
  const documents = { evaluations: docValid, pendingTeachers: pendingOf(docTeachers, docAll), points: null, max: null, grade: null, complete: false };
  if (docValid.length) {
    documents.points = average(docValid.map(e => e.score));
    documents.max = average(docValid.map(e => e.max));
    documents.complete = allAssignedDone(docTeachers.map(t => t.id), docAll);
  } else if (!docAll.length) {
    // Notas publicadas antes da avaliação por professor (sem autor identificado).
    const old = members.map(m => resultOf.get(m.id)).find(r => isPublished(r) && num(r.groupMax) > 0);
    if (old) { documents.points = num(old.groupScore); documents.max = num(old.groupMax); documents.complete = true; documents.pendingTeachers = []; }
  }
  if (documents.max > 0) documents.grade = toScale10(documents.points, documents.max);
  if (!documents.complete) {
    pending.push(documents.pendingTeachers.length ? `Documentos: falta a avaliação de ${documents.pendingTeachers.join(", ")}.` : "Documentos ainda não avaliados.");
  }
  // A nota do grupo tem de ser a mesma para todos os integrantes.
  if (documents.points !== null) {
    const different = members.filter(m => {
      const r = resultOf.get(m.id);
      return r && num(r.groupScore) !== null && Math.abs(num(r.groupScore) - documents.points) > 0.05;
    });
    if (different.length) {
      documents.complete = false;
      pending.push(`A nota documental registrada para ${different.map(m => m.name).join(", ")} é diferente da nota do grupo. Um professor precisa salvar novamente a avaliação dos documentos.`);
    }
  }

  // ---- Apresentação (avaliação individual de cada integrante por professor) ----
  const students = members.map(m => {
    const all = presEvals.filter(e => e.studentId === m.id).map(evalDto);
    const valid = validEvaluations(all);
    const r = resultOf.get(m.id);
    const s = {
      ...m, evaluations: valid, pendingTeachers: pendingOf(presTeachers, all),
      average: average(valid.map(e => e.grade)),
      complete: allAssignedDone(presTeachers.map(t => t.id), all),
      resultStatus: r?.status || null, teacherPublished: isPublished(r),
      // Média geral pela regra original da plataforma (a que aparece em "Notas e feedback").
      platformGrade: r && r.finalizedAt && num(r.score) !== null ? toScale10(r.score, r.maxScore) : null,
      finalGrade: null
    };
    if (!s.complete) pending.push(`${m.name}: ${s.pendingTeachers.length ? `falta a avaliação de ${s.pendingTeachers.join(", ")}` : "apresentação ainda não avaliada"}.`);
    return s;
  });
  const presValid = students.flatMap(s => s.evaluations);
  const presentation = {
    count: presValid.length,
    grade: average(presValid.map(e => e.grade)),
    max: average(presValid.map(e => e.max)),
    complete: students.length > 0 && students.every(s => s.complete)
  };

  // ---- Nota geral e notas finais: só com todos os componentes ----
  const complete = documents.complete && presentation.complete;
  const groupGrade = complete ? groupGradeOf(rule, documents, presentation) : null;
  if (groupGrade !== null) {
    for (const s of students) {
      s.finalGrade = rule.individualFormula === "PLATFORM" ? s.platformGrade : finalIndividualGrade(s.average, groupGrade);
    }
  }
  if (!rule) pending.push("A regra de consolidação ainda não foi confirmada pelo administrador.");
  const ready = complete && groupGrade !== null && students.every(s => s.finalGrade !== null);
  const unpublished = students.filter(s => !s.teacherPublished).map(s => s.name);

  const out = { id: group.id, name: group.name, documents, presentation, groupGrade, students, pending, ready, unpublished, published: null };
  if (published) {
    const same = published.students.length === students.length
      && num(published.documentGrade) === documents.grade && num(published.presentationGrade) === presentation.grade && num(published.groupGrade) === groupGrade
      && students.every(s => { const p = published.students.find(x => x.studentId === s.id); return p && num(p.finalGrade) === s.finalGrade && num(p.individualAverage) === s.average; });
    out.published = {
      version: published.version, at: published.publishedAt, by: published.publishedBy.name, outdated: !same,
      documentGrade: num(published.documentGrade), presentationGrade: num(published.presentationGrade), groupGrade: num(published.groupGrade),
      students: published.students.map(p => ({ studentId: p.studentId, individualAverage: num(p.individualAverage), finalGrade: num(p.finalGrade) }))
    };
  }
  out.status = out.published ? (out.published.outdated ? "OUTDATED" : "PUBLISHED") : ready ? "READY" : "PENDING";
  return out;
}

// Consolida todas as atividades EM GRUPO (ou só a pedida). Atividades individuais não têm nota de grupo.
// `rule` permite simular uma regra ainda não confirmada.
export async function consolidate({ activityId, groupId, rule, db = prisma } = {}) {
  const usedRule = rule === undefined ? await currentRule(db) : rule;
  const activities = await db.activity.findMany({
    where: {
      mode: "GROUP", status: { not: "DRAFT" }, ...(activityId ? { id: activityId } : {}),
      // Arquivada só aparece se tiver nota publicada (o aluno não perde o histórico).
      NOT: { status: "ARCHIVED", consolidations: { none: {} }, evaluations: { none: { results: { some: { status: { in: PUBLISHED } } } } } }
    },
    orderBy: { createdAt: "asc" },
    include: { evaluators: { include: { teacher: teacherSelect }, orderBy: { createdAt: "asc" } }, schoolClass: { select: { name: true, schoolYear: { select: { name: true } } } } }
  });
  if (activityId && !activities.length) throw new HttpError(404, "Atividade em grupo não encontrada.");
  const out = [];
  for (const activity of activities) {
    const groups = await db.studentGroup.findMany({
      where: { classId: activity.classId, ...(groupId ? { id: groupId } : {}) }, orderBy: { name: "asc" },
      include: { members: { include: { student: { select: { id: true, user: { select: { name: true } } } } } } }
    });
    const studentIds = groups.flatMap(g => g.members.map(m => m.studentId));
    const groupIds = groups.map(g => g.id);
    const [results, docEvals, presEvals, published] = await Promise.all([
      db.evaluationResult.findMany({ where: { evaluation: { activityId: activity.id }, studentId: { in: studentIds } } }),
      db.documentEvaluation.findMany({ where: { activityId: activity.id, submission: { groupId: { in: groupIds } } }, include: { teacher: teacherSelect, submission: { select: { groupId: true } } }, orderBy: { createdAt: "asc" } }),
      db.presentationEvaluation.findMany({ where: { activityId: activity.id, studentId: { in: studentIds } }, include: { teacher: teacherSelect }, orderBy: { createdAt: "asc" } }),
      db.groupConsolidation.findMany({ where: { activityId: activity.id, groupId: { in: groupIds } }, orderBy: { version: "desc" }, distinct: ["groupId"], include: { students: true, publishedBy: { select: { name: true } } } })
    ]);
    out.push({
      activity: {
        id: activity.id, title: activity.title, status: activity.status,
        className: activity.schoolClass.name, schoolYear: activity.schoolClass.schoolYear.name,
        teachers: activity.evaluators.map(e => ({ name: e.teacher.user.name, documents: e.documents, presentation: e.presentation }))
      },
      groups: groups.map(group => consolidateGroup({
        activity, group, rule: usedRule,
        results: results.filter(r => group.members.some(m => m.studentId === r.studentId)),
        docEvals: docEvals.filter(e => e.submission.groupId === group.id),
        presEvals: presEvals.filter(e => group.members.some(m => m.studentId === e.studentId)),
        published: published.find(p => p.groupId === group.id) || null
      }))
    });
  }
  if (groupId && !out.some(a => a.groups.length)) throw new HttpError(404, "Grupo não encontrado.");
  return { rule: usedRule, ruleText: ruleText(usedRule), rounding: ROUNDING_TEXT, activities: out };
}

// Visão do ADMIN + totais do resumo geral.
export async function overview(filter = {}) {
  const data = await consolidate(filter);
  const groups = data.activities.flatMap(a => a.groups);
  const distinct = (list) => new Set(list).size;
  // Avaliação = um professor × uma entrega (documentos) ou um professor × um aluno (apresentação).
  const done = groups.reduce((s, g) => s + g.documents.evaluations.length + g.presentation.count, 0);
  const pending = groups.reduce((s, g) => s + (g.students.length ? g.documents.pendingTeachers.length : 0) + g.students.reduce((t, x) => t + x.pendingTeachers.length, 0), 0);
  return {
    ...data,
    summary: {
      groups: distinct(groups.map(g => g.id)), students: distinct(groups.flatMap(g => g.students.map(s => s.id))),
      teachers: distinct(data.activities.flatMap(a => a.activity.teachers.map(t => t.name))),
      evaluationsDone: done, evaluationsPending: pending
    }
  };
}

// Resultado final por grupo, juntando todas as atividades (relatório em PDF):
//   média final do aluno   = soma de todas as notas individuais recebidas ÷ quantidade
//   nota geral do grupo    = soma de todas as notas da documentação ÷ quantidade
// Só avaliações concluídas. `partial` = algum professor ainda não concluiu uma avaliação já iniciada.
export function finalSummary(activities) {
  const groups = new Map();
  for (const g of activities.flatMap(a => a.groups)) {
    if (!groups.has(g.id)) groups.set(g.id, { id: g.id, name: g.name, grades: [], partial: false, students: new Map() });
    const out = groups.get(g.id), d = g.documents;
    if (d.evaluations.length) out.grades.push(...d.evaluations.map(e => e.grade));
    else if (d.grade !== null) out.grades.push(d.grade); // nota anterior ao registro por professor
    if (d.grade !== null && d.pendingTeachers.length) out.partial = true;
    for (const s of g.students) {
      if (!out.students.has(s.id)) out.students.set(s.id, { id: s.id, name: s.name, grades: [], partial: false });
      const x = out.students.get(s.id);
      x.grades.push(...s.evaluations.map(e => e.grade));
      if (s.evaluations.length && s.pendingTeachers.length) x.partial = true;
    }
  }
  const close = ({ grades, ...rest }) => ({ ...rest, count: grades.length, grade: average(grades) });
  return [...groups.values()].map(g => ({ ...close(g), students: [...g.students.values()].map(close) }));
}

// Diferença entre a regra original da plataforma e uma regra proposta, aluno por aluno.
export async function previewRule(body) {
  const rule = parseRule(body);
  const { activities } = await consolidate({ rule });
  const rows = activities.flatMap(a => a.groups.flatMap(g => g.students.map(s => ({
    activity: a.activity.title, group: g.name, student: s.name, individualAverage: s.average,
    groupGrade: g.groupGrade, platformGrade: s.platformGrade, finalGrade: s.finalGrade,
    difference: s.finalGrade !== null && s.platformGrade !== null ? Math.round((s.finalGrade - s.platformGrade) * 100) / 100 : null
  }))));
  return { rule, ruleText: ruleText(rule), platformText: ruleText({ groupFormula: "POINTS", individualFormula: "PLATFORM" }), rows };
}

export async function confirmRule(adminId, body) {
  const data = parseRule(body);
  if (body.confirm !== true) throw new HttpError(400, "Confirme que está ciente da regra e das diferenças antes de aplicá-la.");
  const before = await currentRule();
  const justification = String(body.justification || "").trim() || null;
  if (before && !justification) throw new HttpError(400, "Informe o motivo da mudança da regra.");
  return prisma.$transaction(async (tx) => {
    const rule = await tx.gradingRule.create({ data: { ...data, justification, confirmedById: adminId }, include: { confirmedBy: { select: { name: true } } } });
    const strip = (r) => r && { groupFormula: r.groupFormula, documentWeight: num(r.documentWeight), presentationWeight: num(r.presentationWeight), individualFormula: r.individualFormula };
    await recordAudit({ actorUserId: adminId, action: "CONFIRM_GRADING_RULE", entity: "GradingRule", entityId: rule.id, details: { before: strip(before), after: strip(rule), justification } }, tx);
    return ruleDto(rule);
  });
}

// ======================= PUBLICAÇÃO =======================

// Publica (ou republica, com justificativa) a consolidação de um grupo.
export async function publishGroup(adminId, activityId, groupId, { justification } = {}) {
  const reason = String(justification || "").trim() || null;
  return prisma.$transaction(async (tx) => {
    const { rule, ruleText: text, activities } = await consolidate({ activityId, groupId, db: tx });
    const g = activities[0].groups[0];
    if (!g.ready) throw new HttpError(409, `A nota do grupo ${g.name} ainda não pode ser publicada.`, { pending: g.pending });
    if (g.unpublished.length) throw new HttpError(409, `Os professores ainda não publicaram as notas de: ${g.unpublished.join(", ")}.`);
    if (g.published && !g.published.outdated) throw new HttpError(409, "Esta consolidação já está publicada e não mudou.");
    if (g.published && !reason) throw new HttpError(400, "A nota já foi publicada. Informe a justificativa da alteração.");
    const created = await tx.groupConsolidation.create({
      data: {
        activityId, groupId, ruleId: rule.id, version: (g.published?.version || 0) + 1,
        documentGrade: g.documents.grade, presentationGrade: g.presentation.grade, groupGrade: g.groupGrade,
        memory: { ruleText: text, rounding: ROUNDING_TEXT, documents: g.documents, presentation: g.presentation },
        justification: reason, publishedById: adminId,
        students: { create: g.students.map(s => ({ studentId: s.id, individualAverage: s.average, finalGrade: s.finalGrade, memory: { evaluations: s.evaluations } })) }
      }
    });
    const values = (o, list) => ({ documentGrade: o.documentGrade, presentationGrade: o.presentationGrade, groupGrade: o.groupGrade, students: list });
    await recordAudit({
      actorUserId: adminId, action: g.published ? "REPUBLISH_CONSOLIDATION" : "PUBLISH_CONSOLIDATION", entity: "GroupConsolidation", entityId: created.id,
      details: {
        activity: activities[0].activity.title, group: g.name, version: created.version, justification: reason,
        before: g.published ? values(g.published, g.published.students.map(p => ({ studentId: p.studentId, finalGrade: p.finalGrade }))) : null,
        after: values({ documentGrade: g.documents.grade, presentationGrade: g.presentation.grade, groupGrade: g.groupGrade }, g.students.map(s => ({ studentId: s.id, name: s.name, finalGrade: s.finalGrade })))
      }
    }, tx);
    return { version: created.version, group: g.name };
  }, { timeout: 30000, maxWait: 10000 });
}

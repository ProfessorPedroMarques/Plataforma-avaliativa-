// =====================================================================
// COMPOSIÇÃO DA NOTA FINAL DO ALUNO
//   nota do grupo  = MÉDIA das avaliações dos DOCUMENTOS (uma por professor avaliador)
// + nota da apresentação = MÉDIA das avaliações da banca (uma por professor)
// = NOTA FINAL (média geral de todos os professores)
// Cada professor avalia de forma independente; a nota só fica "pronta para publicar"
// quando TODOS os professores atribuídos (documentos e banca) concluíram as suas avaliações.
// Cálculos sempre pela fonte única: utils/rubricCalculation.js
// =====================================================================
import prisma from "../config/database.js";
import { calculateResult, calculatePresentation, averagePresentation, toScale10 } from "../utils/rubricCalculation.js";

const num = v => (v === null || v === undefined ? null : Number(v));

// Critérios de apresentação ativos (na ordem definida pelo ADMIN).
export function activePresentationCriteria(db = prisma) {
  return db.presentationCriterion.findMany({ where: { active: true, archived: false }, orderBy: { position: "asc" } });
}

// Recalcula a nota de UMA avaliação de apresentação a partir das notas gravadas.
// Regra de histórico: notas já dadas em critérios que depois foram desativados/excluídos
// continuam valendo nesta avaliação; "completa" = todos os critérios ATIVOS têm nota.
export async function scoreEvaluation(db, evaluationId, criteria) {
  const active = criteria || await activePresentationCriteria(db);
  const rows = await db.presentationScore.findMany({ where: { evaluationId }, include: { criterion: true } });
  const scores = Object.fromEntries(rows.map(r => [r.criterionId, Number(r.score)]));
  const activeIds = new Set(active.map(c => c.id));
  const legacy = rows.filter(r => !activeIds.has(r.criterionId)).map(r => r.criterion);
  const total = calculatePresentation({ criteria: [...active, ...legacy], scores });
  const complete = calculatePresentation({ criteria: active, scores }).complete;
  await db.presentationEvaluation.update({ where: { id: evaluationId }, data: { score: total.score, maxScore: total.max, complete } });
  return { ...total, complete };
}

// Situação da apresentação de um aluno numa atividade (todas as avaliações da banca).
export async function presentationOf(db, activityId, studentId) {
  const criteria = await activePresentationCriteria(db);
  const max = calculatePresentation({ criteria, scores: {} }).max;
  const evaluations = await db.presentationEvaluation.findMany({
    where: { activityId, studentId },
    include: { teacher: { select: { id: true, user: { select: { name: true } } } }, scores: true },
    orderBy: { createdAt: "asc" }
  });
  const avg = averagePresentation(evaluations.map(e => ({ score: num(e.score) || 0, complete: e.complete })));
  // Máximo: o das avaliações consideradas (preserva critérios antigos já pontuados); sem avaliações, o dos ativos.
  const base = evaluations.some(e => e.complete) ? evaluations.filter(e => e.complete) : evaluations;
  const evalMax = base.length ? base.reduce((s, e) => s + (num(e.maxScore) ?? max), 0) / base.length : max;
  return { ...avg, max: Number(evalMax.toFixed(2)), criteria, evaluations };
}

// Professores atribuídos à atividade num papel ("documents" | "presentation").
export async function assignedTeacherIds(db, activityId, role) {
  if (!activityId) return [];
  const rows = await db.activityEvaluator.findMany({ where: { activityId, [role]: true }, select: { teacherId: true } });
  return rows.map(r => r.teacherId);
}

// Todos os professores atribuídos concluíram? (sem atribuídos: basta uma avaliação completa)
export function allAssignedDone(assigned, evaluations) {
  const done = new Set(evaluations.filter(e => e.complete).map(e => e.teacherId));
  return assigned.length ? assigned.every(id => done.has(id)) : done.size > 0;
}

// ----------------------- DOCUMENTOS (por professor) -----------------------

// Critérios ATIVOS de documento da rubrica (na ordem do ADMIN).
export function documentCriteriaOf(db, rubricVersionId) {
  return db.criterion.findMany({
    where: { rubricVersionId, active: true, scope: { not: "INDIVIDUAL" } },
    orderBy: { position: "asc" }
  });
}

// Recalcula a nota de UMA avaliação de documentos (um professor) a partir das notas gravadas.
export async function scoreDocumentEvaluation(db, evaluationId, criteria) {
  const rows = await db.documentScore.findMany({ where: { evaluationId } });
  const scores = Object.fromEntries(rows.map(r => [r.criterionId, Number(r.score)]));
  const calc = calculateResult({ criteria: criteria.map(c => ({ id: c.id, weight: c.weight, maxPoints: c.maxPoints, scope: "GROUP" })), scores });
  const complete = criteria.length > 0 && criteria.filter(c => c.required).every(c => scores[c.id] !== undefined);
  await db.documentEvaluation.update({ where: { id: evaluationId }, data: { score: calc.groupScore, maxScore: calc.groupMax, complete } });
  return { score: calc.groupScore, max: calc.groupMax, complete };
}

// Avaliações consideradas na média: as completas; sem nenhuma completa, as parciais (só para exibição).
export function averagingBase(evaluations) {
  return evaluations.some(e => e.complete) ? evaluations.filter(e => e.complete) : evaluations;
}

// Média, por critério, das avaliações de documentos de uma entrega.
// Devolve { [criterionId]: { score, comment } } — gravado em criterion_scores de cada integrante.
export function averageDocumentScores(evaluations) {
  const base = averagingBase(evaluations);
  const several = base.length > 1;
  const per = new Map();
  for (const e of base) for (const s of e.scores || []) {
    if (!per.has(s.criterionId)) per.set(s.criterionId, { total: 0, n: 0, comments: [] });
    const x = per.get(s.criterionId);
    x.total += Number(s.score); x.n++;
    if (s.comment) x.comments.push(several && e.teacher?.user?.name ? `${e.teacher.user.name}: ${s.comment}` : s.comment);
  }
  const out = {};
  for (const [id, x] of per) out[id] = { score: Number((x.total / x.n).toFixed(2)), comment: x.comments.join("\n") || null };
  return out;
}

// Grava nas notas do aluno (criterion_scores) a MÉDIA dos professores para os critérios de documento.
// Resultado publicado só muda com force (fluxo de revisão com justificativa).
export async function syncDocumentAverage(db, resultId, submissionId, { force = false } = {}) {
  const result = await db.evaluationResult.findUnique({
    where: { id: resultId }, include: { evaluation: { select: { rubricVersionId: true } } }
  });
  if (!result) return null;
  const published = result.status === "PUBLISHED" || result.status === "REVISED";
  if (published && !force) return result;

  const evaluations = await db.documentEvaluation.findMany({
    where: { submissionId }, include: { scores: true, teacher: { select: { user: { select: { name: true } } } } }
  });
  const avg = averageDocumentScores(evaluations);
  const docCriteria = await db.criterion.findMany({
    where: { rubricVersionId: result.evaluation.rubricVersionId, scope: { not: "INDIVIDUAL" } }, select: { id: true }
  });
  for (const c of docCriteria) {
    const a = avg[c.id];
    if (!a) { await db.criterionScore.deleteMany({ where: { resultId, criterionId: c.id } }); continue; }
    await db.criterionScore.upsert({
      where: { resultId_criterionId: { resultId, criterionId: c.id } },
      update: { score: a.score, comment: a.comment },
      create: { resultId, criterionId: c.id, score: a.score, comment: a.comment }
    });
  }
  return result;
}

// Nota do grupo (documentos) a partir das notas gravadas no resultado (média dos professores).
async function groupPart(db, result) {
  const criteria = await documentCriteriaOf(db, result.evaluation.rubricVersionId);
  const scores = Object.fromEntries(result.criterionScores.map(cs => [cs.criterionId, Number(cs.score)]));
  const calc = calculateResult({ criteria: criteria.map(c => ({ id: c.id, weight: c.weight, maxPoints: c.maxPoints, scope: "GROUP" })), scores });
  const evaluations = result.submissionId
    ? await db.documentEvaluation.findMany({ where: { submissionId: result.submissionId }, select: { teacherId: true, complete: true } })
    : [];
  let complete;
  if (evaluations.length) {
    complete = allAssignedDone(await assignedTeacherIds(db, result.evaluation.activityId, "documents"), evaluations);
  } else {
    // Notas anteriores à avaliação por professor (sem autor identificado).
    complete = criteria.length > 0 && criteria.filter(c => c.required).every(c => scores[c.id] !== undefined);
  }
  return { score: calc.groupScore, max: calc.groupMax, complete, evaluated: criteria.some(c => scores[c.id] !== undefined), evaluators: evaluations.length };
}

// Recalcula e grava a nota final de um resultado (média documentos + média apresentação).
// Resultado PUBLICADO não muda aqui: só pelo fluxo de revisão (com justificativa).
// Fica "pronto para publicar" quando TODOS os professores atribuídos concluíram documentos E apresentação.
export async function refreshResult(db, resultId, { force = false } = {}) {
  const result = await db.evaluationResult.findUnique({
    where: { id: resultId },
    include: { evaluation: { select: { activityId: true, rubricVersionId: true } }, criterionScores: true }
  });
  if (!result) return null;
  const published = result.status === "PUBLISHED" || result.status === "REVISED";
  if (published && !force) return result;

  const group = await groupPart(db, result);
  const pres = result.studentId && result.evaluation.activityId
    ? await presentationOf(db, result.evaluation.activityId, result.studentId)
    : { score: 0, max: 0, complete: false, evaluations: [] };
  const presDone = pres.evaluations?.length
    ? allAssignedDone(await assignedTeacherIds(db, result.evaluation.activityId, "presentation"), pres.evaluations)
    : false;
  const finalScore = Number((group.score + pres.score).toFixed(2));
  const data = {
    groupScore: group.score, groupMax: group.max,
    presentationScore: pres.score, presentationMax: pres.max,
    score: finalScore, maxScore: Number((group.max + pres.max).toFixed(2))
  };
  if (!published) {
    const ready = group.complete && presDone;
    data.finalizedAt = ready ? (result.finalizedAt || new Date()) : null;
  }
  return db.evaluationResult.update({ where: { id: resultId }, data });
}

// Recalcula as notas em rascunho de uma atividade (ex.: o ADMIN mudou os professores avaliadores).
export async function refreshActivityResults(db, activityId) {
  const results = await db.evaluationResult.findMany({
    where: { status: "DRAFT", studentId: { not: null }, evaluation: { activityId } }, select: { id: true }
  });
  for (const r of results) await refreshResult(db, r.id);
  return results.length;
}

// Composição já gravada (para telas): usa os valores congelados; calcula se ainda não houver.
export async function breakdown(db, result) {
  if (result.groupScore === null || result.groupScore === undefined) {
    const published = result.status === "PUBLISHED" || result.status === "REVISED";
    if (published) {
      // Nota publicada antes desta versão: mantém o total publicado e deriva as partes.
      const full = await db.evaluationResult.findUnique({ where: { id: result.id }, include: { evaluation: { select: { rubricVersionId: true } }, criterionScores: true } });
      const g = await groupPart(db, full);
      const total = num(full.score) ?? 0, maxTotal = num(full.maxScore) ?? 0;
      return { groupScore: g.score, groupMax: g.max, presentationScore: Number(Math.max(0, total - g.score).toFixed(2)),
        presentationMax: Number(Math.max(0, maxTotal - g.max).toFixed(2)), finalScore: total, maxScore: maxTotal, grade10: toScale10(total, maxTotal) };
    }
    const fresh = await refreshResult(db, result.id);
    if (fresh) result = { ...result, ...fresh };
  }
  const finalScore = num(result.score) ?? 0, maxScore = num(result.maxScore) ?? 0;
  return {
    groupScore: num(result.groupScore) ?? 0, groupMax: num(result.groupMax) ?? 0,
    presentationScore: num(result.presentationScore) ?? 0, presentationMax: num(result.presentationMax) ?? 0,
    finalScore, maxScore,
    grade10: toScale10(finalScore, maxScore) // MÉDIA GERAL de 0 a 10
  };
}

// Nota de CADA professor para um aluno (documentos + apresentação), com critérios e comentários.
// Usada no painel do aluno. Cada professor recebe a sua nota de 0 a 10.
export async function teacherGrades(db, { activityId, studentId, submissionId }) {
  const [docEvals, presEvals] = await Promise.all([
    submissionId ? db.documentEvaluation.findMany({
      where: { submissionId },
      include: { teacher: { select: { id: true, user: { select: { name: true } } } }, scores: { include: { criterion: true } } },
      orderBy: { createdAt: "asc" }
    }) : [],
    activityId && studentId ? db.presentationEvaluation.findMany({
      where: { activityId, studentId },
      include: { teacher: { select: { id: true, user: { select: { name: true } } } }, scores: { include: { criterion: true } } },
      orderBy: { createdAt: "asc" }
    }) : []
  ]);
  const crit = (scores) => scores
    .sort((a, b) => a.criterion.position - b.criterion.position)
    .map(s => ({ title: s.criterion.title, score: Number(s.score), maxPoints: Number(s.criterion.maxPoints), weight: Number(s.criterion.weight), comment: s.comment || null }));

  const byTeacher = new Map();
  const slot = (t) => {
    if (!byTeacher.has(t.id)) byTeacher.set(t.id, { teacherId: t.id, teacher: t.user.name, documents: null, presentation: null });
    return byTeacher.get(t.id);
  };
  for (const e of docEvals) slot(e.teacher).documents = {
    score: num(e.score) ?? 0, max: num(e.maxScore) ?? 0, complete: e.complete, comment: e.feedback || null, criteria: crit(e.scores)
  };
  for (const e of presEvals) slot(e.teacher).presentation = {
    score: num(e.score) ?? 0, max: num(e.maxScore) ?? 0, complete: e.complete, comment: e.notes || null, criteria: crit(e.scores)
  };
  return [...byTeacher.values()].map(t => {
    const parts = [t.documents, t.presentation].filter(p => p?.complete);
    const score = parts.reduce((s, p) => s + p.score, 0);
    const max = parts.reduce((s, p) => s + p.max, 0);
    return { ...t, score: Number(score.toFixed(2)), max: Number(max.toFixed(2)), grade10: toScale10(score, max),
      complete: (!t.documents || t.documents.complete) && (!t.presentation || t.presentation.complete) };
  });
}

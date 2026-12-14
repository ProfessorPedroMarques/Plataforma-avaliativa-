// =====================================================================
// RECÁLCULO APÓS MUDANÇA DE CRITÉRIOS
//  • As notas lançadas pelos professores (por critério) nunca são alteradas: só os totais.
//  • Resultados em rascunho são recalculados.
//  • Resultados PUBLICADOS ficam congelados. Só mudam com applyToPublished (decisão explícita do
//    ADMIN, com justificativa), gerando revisão (GradeRevision) com o valor anterior e o novo.
// =====================================================================
import { activePresentationCriteria, scoreEvaluation, documentCriteriaOf, scoreDocumentEvaluation, refreshResult } from "./gradeService.js";
import { toScale10 } from "../utils/rubricCalculation.js";

const PUBLISHED = ["PUBLISHED", "REVISED"];

const resultSelect = {
  id: true, status: true, score: true, maxScore: true, finalizedAt: true, studentId: true, groupId: true, submissionId: true,
  student: { select: { user: { select: { name: true } } } }, group: { select: { name: true } },
  evaluation: { select: { activityId: true, rubricVersionId: true, activity: { select: { title: true } } } }
};

// scope: { type: "presentation" } (critérios valem para todas as atividades) ou { type: "documents", rubricVersionId }
function resultsIn(db, scope) {
  return db.evaluationResult.findMany({
    where: { studentId: { not: null }, evaluation: scope.type === "documents" ? { rubricVersionId: scope.rubricVersionId } : { activityId: { not: null } } },
    select: resultSelect
  });
}

// Resultado incompleto não tem nota: a soma parcial contaria o que falta como zero.
const snapshot = (r) => ({ score: r.score === null ? null : Number(r.score), max: Number(r.maxScore), grade: r.score === null || !r.finalizedAt ? null : toScale10(r.score, r.maxScore), ready: !!r.finalizedAt });

// Recalcula e devolve só o que mudou: [{ resultId, student, group, activity, published, before, after }]
export async function recalculate(db, scope, { applyToPublished = false, actorUserId, justification } = {}) {
  const before = await resultsIn(db, scope);
  const published = before.filter(r => PUBLISHED.includes(r.status));

  if (scope.type === "presentation") {
    const frozen = new Set(applyToPublished ? [] : published.map(r => `${r.evaluation.activityId}:${r.studentId}`));
    const criteria = await activePresentationCriteria(db);
    const evaluations = await db.presentationEvaluation.findMany({ select: { id: true, activityId: true, studentId: true } });
    for (const e of evaluations) if (!frozen.has(`${e.activityId}:${e.studentId}`)) await scoreEvaluation(db, e.id, criteria);
  } else {
    // A avaliação dos documentos é do grupo: se um integrante já tem nota publicada, ela fica congelada.
    const frozen = new Set(applyToPublished ? [] : published.map(r => r.submissionId));
    const criteria = await documentCriteriaOf(db, scope.rubricVersionId);
    const evaluations = await db.documentEvaluation.findMany({ where: { activity: { rubricVersionId: scope.rubricVersionId } }, select: { id: true, submissionId: true } });
    for (const e of evaluations) if (!frozen.has(e.submissionId)) await scoreDocumentEvaluation(db, e.id, criteria);
  }

  const frozenSubmissions = new Set(scope.type === "documents" && !applyToPublished ? published.map(r => r.submissionId) : []);
  for (const r of before) {
    const isPub = PUBLISHED.includes(r.status);
    if (isPub && !applyToPublished) continue;
    if (!isPub && r.submissionId && frozenSubmissions.has(r.submissionId)) continue;
    await refreshResult(db, r.id, { force: isPub });
  }

  const after = new Map((await resultsIn(db, scope)).map(r => [r.id, r]));
  const changes = [];
  for (const r of before) {
    const b = snapshot(r), a = snapshot(after.get(r.id));
    if (b.score === a.score && b.max === a.max && b.ready === a.ready) continue;
    const isPub = PUBLISHED.includes(r.status);
    if (!isPub && !b.ready && !a.ready) continue; // continua pendente: nenhuma nota mudou
    changes.push({
      resultId: r.id, student: r.student?.user?.name || "—", group: r.group?.name || null,
      activity: r.evaluation.activity?.title || "—", published: isPub, before: b, after: a
    });
    if (isPub) {
      await db.gradeRevision.create({ data: { resultId: r.id, authorId: actorUserId, previousScore: r.score, newScore: a.score, justification } });
      await db.evaluationResult.update({ where: { id: r.id }, data: { status: "REVISED" } });
    }
  }
  return changes;
}

import prisma from "../config/database.js";

// Retrato das notas de UM professor, para registrar na auditoria o valor anterior e o posterior.
const shape = (e) => e && {
  total: e.score === null ? null : Number(e.score), max: e.maxScore === null ? null : Number(e.maxScore), complete: e.complete,
  scores: Object.fromEntries(e.scores.map(s => [s.criterion.title, Number(s.score)]))
};
const include = { scores: { include: { criterion: { select: { title: true } } } } };

export async function presentationScores(activityId, studentId, teacherId) {
  return shape(await prisma.presentationEvaluation.findUnique({ where: { activityId_studentId_teacherId: { activityId, studentId, teacherId } }, include }));
}

export async function documentScores(submissionId, teacherId) {
  return shape(await prisma.documentEvaluation.findUnique({ where: { submissionId_teacherId: { submissionId, teacherId } }, include }));
}

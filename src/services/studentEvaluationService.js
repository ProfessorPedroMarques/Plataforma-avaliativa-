// =====================================================================
// AVALIAÇÕES DO ALUNO, POR PROFESSOR (Notas e feedback · Meu desempenho)
// O aluno acompanha cada avaliação assim que o professor a conclui, sem esperar a publicação:
//  • avaliação concluída  → nota de 0 a 10, critérios, comentário e data;
//  • avaliação iniciada   → "em andamento", sem nota (a soma parcial não é nota);
//  • ainda não avaliada   → "aguardando", nunca zero.
// A nota final consolidada continua dependendo da publicação pelo administrador.
// Escopo: o aluno vem do usuário autenticado (studentScope); dos colegas nada é lido.
// Os documentos são do grupo; a avaliação da apresentação e as observações são só do aluno.
// =====================================================================
import prisma from "../config/database.js";
import { average, toScale10 } from "../utils/rubricCalculation.js";

const num = (v) => (v === null || v === undefined ? null : Number(v));
const PUBLISHED = ["PUBLISHED", "REVISED"];
const RECEIVED = ["SUBMITTED", "UNDER_REVIEW", "EVALUATED", "RETURNED", "RESUBMITTED"];
const teacherInclude = { teacher: { select: { id: true, user: { select: { name: true } } } }, scores: { include: { criterion: true } } };

const criteriaOf = (scores) => scores
  .sort((a, b) => a.criterion.position - b.criterion.position)
  .map(s => ({ title: s.criterion.title, score: Number(s.score), maxPoints: Number(s.criterion.maxPoints), comment: s.comment || null }));

// Uma linha por professor: os atribuídos à parte e quem avaliou mesmo sem estar atribuído.
function byTeacher(assigned, evaluations, comment) {
  const rows = new Map(assigned.map(t => [t.id, { teacher: t.name, status: "PENDING" }]));
  for (const e of evaluations) {
    const row = { teacher: e.teacher.user.name, status: e.complete ? "DONE" : "IN_PROGRESS" };
    if (e.complete) {
      Object.assign(row, {
        grade: toScale10(e.score, e.maxScore), score: num(e.score), max: num(e.maxScore),
        comment: comment(e) || null, criteria: criteriaOf(e.scores), evaluatedAt: e.updatedAt
      });
    }
    rows.set(e.teacherId, row);
  }
  const list = [...rows.values()].sort((a, b) => a.teacher.localeCompare(b.teacher, "pt-BR"));
  const done = list.filter(r => r.status === "DONE");
  return {
    teachers: list,
    done: done.length, total: list.length,
    average: average(done.map(r => r.grade)),
    // Média sem todos os professores: mostrada como parcial.
    partial: done.length > 0 && done.length < list.length,
    lastEvaluatedAt: done.reduce((m, r) => (!m || r.evaluatedAt > m ? r.evaluatedAt : m), null)
  };
}

// Situação real de uma parte da avaliação.
//   AWAITING_SUBMISSION  documentos ainda não entregues
//   AWAITING             entregue (ou apresentada), nenhum professor concluiu
//   IN_PROGRESS          algum professor iniciou ou concluiu, mas não todos
//   DONE                 todos os professores atribuídos concluíram
function stage(part, { submitted = true } = {}) {
  if (part.total && part.done === part.total) return "DONE";
  if (part.teachers.some(t => t.status !== "PENDING")) return "IN_PROGRESS";
  return submitted ? "AWAITING" : "AWAITING_SUBMISSION";
}

export async function myEvaluations({ studentId }) {
  const enrollments = await prisma.enrollment.findMany({ where: { studentId, status: "ACTIVE" }, select: { classId: true } });
  const activities = await prisma.activity.findMany({
    where: { classId: { in: enrollments.map(e => e.classId) }, status: { in: ["OPEN", "CLOSED"] } },
    orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
    include: { evaluators: { include: { teacher: { select: { id: true, user: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } } }
  });
  const memberships = await prisma.groupMember.findMany({ where: { studentId }, orderBy: { joinedAt: "desc" }, include: { group: { select: { id: true, name: true, classId: true } } } });

  const out = [];
  for (const a of activities) {
    const group = a.mode === "GROUP" ? (memberships.find(m => m.group.classId === a.classId) || memberships[0])?.group || null : null;
    const submission = a.mode === "GROUP"
      ? (group ? await prisma.submission.findUnique({ where: { activityId_groupId: { activityId: a.id, groupId: group.id } } }) : null)
      : await prisma.submission.findUnique({ where: { activityId_studentId: { activityId: a.id, studentId } } });
    const [docEvals, presEvals, result, consolidation] = await Promise.all([
      submission ? prisma.documentEvaluation.findMany({ where: { submissionId: submission.id }, include: teacherInclude, orderBy: { createdAt: "asc" } }) : [],
      prisma.presentationEvaluation.findMany({ where: { activityId: a.id, studentId }, include: teacherInclude, orderBy: { createdAt: "asc" } }),
      prisma.evaluationResult.findFirst({ where: { studentId, evaluation: { activityId: a.id } }, select: { id: true, status: true, publishedAt: true } }),
      group ? prisma.studentConsolidation.findFirst({
        where: { studentId, consolidation: { activityId: a.id, groupId: group.id } },
        orderBy: { consolidation: { version: "desc" } },
        select: { finalGrade: true, individualAverage: true, consolidation: { select: { version: true, publishedAt: true, groupGrade: true } } }
      }) : null
    ]);
    const assigned = (role) => a.evaluators.filter(e => e[role]).map(e => ({ id: e.teacher.id, name: e.teacher.user.name }));
    const documents = byTeacher(assigned("documents"), docEvals, (e) => e.feedback);
    const presentation = byTeacher(assigned("presentation"), presEvals, (e) => e.notes);
    const submitted = !!submission && (RECEIVED.includes(submission.status) || docEvals.length > 0);
    const published = !!result && PUBLISHED.includes(result.status);

    // Atividade sem nenhuma etapa iniciada e sem professor atribuído: nada a acompanhar.
    if (!documents.total && !presentation.total && !submission) continue;
    out.push({
      activity: { id: a.id, title: a.title, mode: a.mode, status: a.status, dueDate: a.dueDate },
      group: group ? { name: group.name } : null,
      submission: submission ? { status: submission.status, submittedAt: submission.submittedAt } : null,
      documents: { ...documents, stage: stage(documents, { submitted }) },
      presentation: { ...presentation, stage: stage(presentation) },
      published: published ? { at: result.publishedAt, resultId: result.id } : null,
      consolidated: consolidation ? {
        finalGrade: num(consolidation.finalGrade), individualAverage: num(consolidation.individualAverage),
        groupGrade: num(consolidation.consolidation.groupGrade), version: consolidation.consolidation.version, at: consolidation.consolidation.publishedAt
      } : null
    });
  }

  // Média geral individual: todas as notas individuais (apresentação) concluídas ÷ quantidade, como no relatório final.
  const individual = out.flatMap(x => x.presentation.teachers.filter(t => t.status === "DONE").map(t => t.grade));
  const documentGrades = out.flatMap(x => x.documents.teachers.filter(t => t.status === "DONE").map(t => t.grade));
  return {
    activities: out,
    summary: {
      individualAverage: average(individual), individualCount: individual.length,
      documentsAverage: average(documentGrades), documentsCount: documentGrades.length,
      pending: out.reduce((s, x) => s + x.documents.total - x.documents.done + x.presentation.total - x.presentation.done, 0),
      partial: out.some(x => x.presentation.partial || x.documents.partial)
    },
    checkedAt: new Date()
  };
}

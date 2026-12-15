// =====================================================================
// MEU DESEMPENHO (aluno)
// Recebe SOMENTE o escopo definido pelo servidor (middlewares/studentScope.js).
//  • Notas, professores e comentários: só depois que os professores publicam.
//  • Nota de apresentação do grupo, nota geral e nota final: só da consolidação PUBLICADA pelo ADMIN.
//  • Dos colegas sai apenas o nome; nunca notas individuais.
// =====================================================================
import prisma from "../config/database.js";
import { teacherGrades, breakdown } from "./gradeService.js";
import { consolidate, isPublished } from "./consolidationService.js";
import { myEvaluations } from "./studentEvaluationService.js";
import { toScale10 } from "../utils/rubricCalculation.js";

const num = (v) => (v === null || v === undefined ? null : Number(v));

export async function myPerformance({ studentId, name, group }) {
  const members = group ? (await prisma.groupMember.findMany({
    where: { groupId: group.id }, include: { student: { select: { id: true, user: { select: { name: true } } } } }
  })).map(m => ({ name: m.student.user.name, me: m.student.id === studentId })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")) : [];

  const base = { student: { name }, group: group ? { name: group.name, members } : null, activities: [] };
  if (!group) return base;

  const { activities } = await consolidate({ groupId: group.id });
  const evaluations = new Map((await myEvaluations({ studentId })).activities.map(x => [x.activity.id, x]));
  for (const { activity, groups: [g] } of activities) {
    const me = g?.students.find(s => s.id === studentId);
    if (!me) continue;
    const result = await prisma.evaluationResult.findFirst({
      where: { studentId, evaluation: { activityId: activity.id } },
      include: { revisions: { orderBy: { createdAt: "asc" }, include: { author: { select: { name: true } } } }, feedbacks: { where: { type: "FINAL" } } }
    });
    const released = isPublished(result);
    const roles = (r) => activity.teachers.filter(t => t[r]).length;
    const versions = await prisma.groupConsolidation.findMany({
      where: { activityId: activity.id, groupId: group.id, students: { some: { studentId } } },
      orderBy: { version: "asc" },
      include: { students: { where: { studentId } }, rule: { select: { individualFormula: true } } }
    });
    const latest = versions[versions.length - 1] || null;
    const mine = latest?.students[0];

    // Andamento sem revelar nenhuma nota.
    const progress = {
      documents: { done: g.documents.evaluations.length, total: Math.max(roles("documents"), g.documents.evaluations.length), complete: g.documents.complete },
      presentation: { done: me.evaluations.length, total: Math.max(roles("presentation"), me.evaluations.length), complete: me.complete },
      released, consolidated: !!latest
    };

    let grades = null;
    if (released) {
      const teachers = await teacherGrades(prisma, { activityId: activity.id, studentId, submissionId: result.submissionId });
      const { groupScore, groupMax, grade10 } = await breakdown(prisma, result);
      grades = {
        documentGrade: toScale10(groupScore, groupMax),
        individualAverage: me.average,
        platformGrade: grade10, // média geral original, a mesma de "Notas e feedback"
        generalFeedback: result.feedbacks[0]?.content || null,
        teachers: teachers.map(t => ({
          teacher: t.teacher,
          documents: t.documents?.complete ? { grade: toScale10(t.documents.score, t.documents.max), score: t.documents.score, max: t.documents.max, comment: t.documents.comment, criteria: t.documents.criteria } : null,
          individual: t.presentation?.complete ? { grade: toScale10(t.presentation.score, t.presentation.max), score: t.presentation.score, max: t.presentation.max, comment: t.presentation.comment, criteria: t.presentation.criteria } : null
        })).filter(t => t.documents || t.individual)
      };
    }

    const consolidated = latest && {
      version: latest.version, publishedAt: latest.publishedAt,
      documentGrade: num(latest.documentGrade), presentationGrade: num(latest.presentationGrade), groupGrade: num(latest.groupGrade),
      individualAverage: num(mine.individualAverage), finalGrade: num(mine.finalGrade),
      evaluations: (mine.memory?.evaluations || []).map(e => ({ teacher: e.teacher, grade: e.grade })),
      ruleText: latest.memory?.ruleText || null, individualFormula: latest.rule.individualFormula, rounding: latest.memory?.rounding || null,
      // Alguma nota mudou depois da publicação: vale a publicada até o administrador republicar.
      underReview: !!g.published?.outdated
    };

    const history = [
      ...(result?.publishedAt ? [{ at: result.publishedAt, event: "Notas publicadas pelos professores" }] : []),
      ...(result?.revisions || []).map(r => ({ at: r.createdAt, event: `Nota revisada por ${r.author.name}`, before: toScale10(r.previousScore, result.maxScore), after: toScale10(r.newScore, result.maxScore) })),
      ...versions.map((v, i) => ({ at: v.publishedAt, event: i ? "Nota final atualizada" : "Nota final consolidada publicada", before: i ? num(versions[i - 1].students[0].finalGrade) : null, after: num(v.students[0].finalGrade) }))
    ].sort((a, b) => new Date(b.at) - new Date(a.at));

    base.activities.push({ activity: { id: activity.id, title: activity.title }, progress, evaluations: evaluations.get(activity.id) || null, grades, consolidated, history: released || latest ? history : [] });
  }
  return base;
}

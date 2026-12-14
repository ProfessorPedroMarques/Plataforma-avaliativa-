// =====================================================================
// AVALIAÇÃO DA APRESENTAÇÃO — estrutura independente dos critérios de documento
//  ADMIN:     cadastra/edita/exclui/ordena/ativa os critérios da apresentação.
//  PROFESSOR: (banca da atividade) avalia CADA aluno individualmente pelos
//             critérios ativos; cada professor tem a sua avaliação por aluno.
// =====================================================================
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { allowedActivityIds, notArchived } from "./teacherService.js";
import { getOrCreateEvaluation } from "./evaluationService.js";
import { activePresentationCriteria, scoreEvaluation, presentationOf, refreshResult, syncDocumentAverage } from "./gradeService.js";
import { recalculate } from "./recalculationService.js";
import { calculatePresentation, toScale10 } from "../utils/rubricCalculation.js";

const isEmpty = v => v === null || v === undefined || v === "";
const key = t => String(t).trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[̀-ͯ]/g, "");
const critDto = (c, usage = 0) => ({
  id: c.id, title: c.title, description: c.description, guidance: c.guidance || null, maxPoints: Number(c.maxPoints), weight: Number(c.weight),
  active: c.active, position: c.position, used: usage > 0, usage
});

// ======================= ADMIN: CRITÉRIOS =======================

export async function listCriteria() {
  const list = await prisma.presentationCriterion.findMany({
    where: { archived: false }, orderBy: { position: "asc" },
    include: { _count: { select: { scores: true } } }
  });
  const items = list.map(c => critDto(c, c._count.scores));
  const active = items.filter(c => c.active);
  return { criteria: items, maxScore: calculatePresentation({ criteria: active, scores: {} }).max };
}

function parseCriterion(body) {
  const title = String(body.title ?? "").trim();
  if (!title) throw new HttpError(400, "Informe o nome do critério.");
  if (title.length > 150) throw new HttpError(400, "Nome do critério muito longo (máx. 150).");
  const maxPoints = Number(body.maxPoints ?? 10);
  if (!Number.isFinite(maxPoints) || maxPoints <= 0 || maxPoints > 1000) throw new HttpError(400, "Pontuação máxima inválida (maior que 0).");
  const weight = Number(body.weight ?? 1);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 100) throw new HttpError(400, "Peso inválido (maior que 0).");
  return {
    title, maxPoints, weight,
    description: body.description ? String(body.description).trim() : null,
    guidance: body.guidance ? String(body.guidance).trim() : null,
    ...(body.active !== undefined ? { active: Boolean(body.active) } : {})
  };
}

async function assertUniqueTitle(title) {
  const all = await prisma.presentationCriterion.findMany({ where: { archived: false }, select: { id: true, title: true } });
  if (all.some(c => key(c.title) === key(title))) throw new HttpError(409, `Já existe um critério de apresentação chamado "${title}".`);
}

export async function createCriterion(adminId, body) {
  const data = parseCriterion(body);
  await assertUniqueTitle(data.title);
  const last = await prisma.presentationCriterion.aggregate({ _max: { position: true } });
  // Critério novo muda o que é "completo": recalcula o que ainda NÃO foi publicado.
  await prisma.$transaction(async (tx) => {
    await tx.presentationCriterion.create({ data: { ...data, position: (last._max.position || 0) + 1, createdById: adminId } });
    await recalculate(tx, { type: "presentation" });
  }, { timeout: 60000, maxWait: 10000 });
  return listCriteria();
}

// Editar, ativar/desativar, excluir e reordenar: criteriaService.js (com impacto, confirmação e auditoria).

// ======================= PROFESSOR: AVALIAÇÃO =======================

async function assertPresentationActivity(teacher, activityId) {
  const ids = await allowedActivityIds(teacher, "presentation");
  if (!ids.includes(activityId)) throw new HttpError(404, "Você não faz parte da banca de apresentação desta atividade.");
  const activity = await prisma.activity.findUnique({ where: { id: activityId } });
  if (!activity) throw new HttpError(404, "Atividade não encontrada.");
  return activity;
}

// Valida que o aluno pertence ao projeto (grupo da atividade) e devolve o grupo.
async function assertStudentInProject(activity, studentId) {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: { user: { select: { name: true } }, enrollments: { where: { classId: activity.classId, status: "ACTIVE" } } }
  });
  if (!student || student.enrollments.length === 0) throw new HttpError(404, "Aluno não pertence à turma desta atividade.");
  let group = null;
  if (activity.mode === "GROUP") {
    const m = await prisma.groupMember.findFirst({ where: { studentId, group: { classId: activity.classId } }, include: { group: true } });
    if (!m) throw new HttpError(409, "Este aluno não está em nenhum grupo do projeto.");
    group = m.group;
  }
  return { student, group };
}

// Garante o resultado do aluno (onde fica a nota final = grupo + apresentação).
async function ensureResult(teacher, activity, studentId, group) {
  const evaluation = await getOrCreateEvaluation(teacher, activity);
  const submission = await prisma.submission.findFirst({
    where: { activityId: activity.id, ...(group ? { groupId: group.id } : { studentId }) }, select: { id: true }
  });
  const existing = await prisma.evaluationResult.findUnique({ where: { evaluationId_studentId: { evaluationId: evaluation.id, studentId } } });
  if (existing) {
    if ((group && !existing.groupId) || (submission && !existing.submissionId)) {
      return prisma.evaluationResult.update({ where: { id: existing.id }, data: {
        ...(group && !existing.groupId ? { groupId: group.id } : {}), ...(submission && !existing.submissionId ? { submissionId: submission.id } : {}) } });
    }
    return existing;
  }
  return prisma.evaluationResult.create({ data: {
    evaluationId: evaluation.id, studentId, groupId: group?.id || null, submissionId: submission?.id || null, maxScore: 0, status: "DRAFT" } });
}

const stateOf = (result) => !result ? "NOT_STARTED"
  : (result.status === "PUBLISHED" || result.status === "REVISED") ? "PUBLISHED"
  : result.finalizedAt ? "READY" : "IN_PROGRESS";

// Projetos (atividades) da banca do professor → grupos → integrantes, com a situação de cada aluno.
export async function teacherProjects(teacher) {
  const ids = await allowedActivityIds(teacher, "presentation");
  const activities = await prisma.activity.findMany({ where: { id: { in: ids.length ? ids : ["__none__"] }, ...notArchived }, orderBy: { createdAt: "desc" },
    include: { evaluators: { select: { teacherId: true, documents: true, presentation: true, teacher: { select: { user: { select: { name: true } } } } } } } });
  const { criteria, maxScore } = await listCriteria();
  const active = criteria.filter(c => c.active);
  const out = [];
  for (const a of activities) {
    const evaluation = await prisma.evaluation.findUnique({ where: { activityId: a.id } });
    const results = evaluation ? await prisma.evaluationResult.findMany({
      where: { evaluationId: evaluation.id },
      include: { _count: { select: { criterionScores: { where: { criterion: { scope: { not: "INDIVIDUAL" } } } } } } }
    }) : [];
    const resultBy = new Map(results.map(r => [r.studentId, r]));
    const evals = await prisma.presentationEvaluation.findMany({ where: { activityId: a.id } });
    const docEvals = await prisma.documentEvaluation.findMany({ where: { activityId: a.id }, select: { teacherId: true, complete: true, submission: { select: { groupId: true, studentId: true } } } });
    // O que ainda impede a nota de ficar pronta para publicar.
    const missing = (role, list) => {
      const done = new Set(list.filter(e => e.complete).map(e => e.teacherId));
      const names = a.evaluators.filter(e => e[role] && !done.has(e.teacherId)).map(e => e.teacher.user.name);
      return { none: !done.size, names };
    };
    const row = (st, groupId) => {
      const mine = evals.find(e => e.studentId === st.id && e.teacherId === teacher.id);
      const all = evals.filter(e => e.studentId === st.id);
      const r = resultBy.get(st.id);
      return {
        id: st.id, name: st.user.name,
        myEvaluation: mine ? { score: Number(mine.score ?? 0), complete: mine.complete } : null,
        evaluators: all.length,
        groupScore: r?._count?.criterionScores ? Number(r.groupScore ?? 0) : null,
        presentationScore: r?.presentationScore !== null && r?.presentationScore !== undefined ? Number(r.presentationScore) : null,
        finalScore: r?.score !== null && r?.score !== undefined ? Number(r.score) : null,
        grade10: r?.score !== null && r?.score !== undefined ? toScale10(r.score, r.maxScore) : null,
        state: stateOf(r),
        missing: r?.finalizedAt ? null : {
          documents: missing("documents", docEvals.filter(e => groupId ? e.submission.groupId === groupId : e.submission.studentId === st.id)),
          presentation: missing("presentation", all)
        }
      };
    };
    let groups = [];
    if (a.mode === "GROUP") {
      const gs = await prisma.studentGroup.findMany({
        where: { classId: a.classId }, orderBy: { name: "asc" },
        include: { members: { include: { student: { include: { user: { select: { name: true } } } } } } }
      });
      groups = gs.map(g => ({ id: g.id, name: g.name, members: g.members.map(m => row(m.student, g.id)).sort((x, y) => x.name.localeCompare(y.name)) }));
    } else {
      const ens = await prisma.enrollment.findMany({ where: { classId: a.classId, status: "ACTIVE" }, include: { student: { include: { user: { select: { name: true } } } } } });
      groups = [{ id: null, name: "Alunos", members: ens.map(e => row(e.student)).sort((x, y) => x.name.localeCompare(y.name)) }];
    }
    out.push({ activity: { id: a.id, title: a.title, mode: a.mode, status: a.status }, criteriaCount: active.length, maxScore, groups });
  }
  return out;
}

// Abre a avaliação de UM aluno: critérios ativos (do ADMIN) + a avaliação deste professor.
export async function openStudent(teacher, activityId, studentId) {
  const activity = await assertPresentationActivity(teacher, activityId);
  const { student, group } = await assertStudentInProject(activity, studentId);
  const criteria = await activePresentationCriteria();
  const mine = await prisma.presentationEvaluation.findUnique({
    where: { activityId_studentId_teacherId: { activityId, studentId, teacherId: teacher.id } }, include: { scores: true }
  });
  const byCrit = new Map((mine?.scores || []).map(s => [s.criterionId, Number(s.score)]));
  const pres = await presentationOf(prisma, activityId, studentId);
  const evaluation = await prisma.evaluation.findUnique({ where: { activityId } });
  const result = evaluation ? await prisma.evaluationResult.findUnique({
    where: { evaluationId_studentId: { evaluationId: evaluation.id, studentId } },
    include: { _count: { select: { criterionScores: { where: { criterion: { scope: { not: "INDIVIDUAL" } } } } } } }
  }) : null;
  const members = group ? (await prisma.groupMember.findMany({ where: { groupId: group.id }, include: { student: { include: { user: { select: { name: true } } } } } }))
    .map(m => ({ id: m.student.id, name: m.student.user.name })).sort((x, y) => x.name.localeCompare(y.name)) : [];
  return {
    activity: { id: activity.id, title: activity.title },
    student: { id: student.id, name: student.user.name },
    group: group ? { id: group.id, name: group.name, members } : null,
    criteria: criteria.map(c => ({ ...critDto(c), score: byCrit.has(c.id) ? byCrit.get(c.id) : null })),
    notes: mine?.notes || null,
    myScore: mine ? Number(mine.score ?? 0) : null, myComplete: mine?.complete || false,
    maxScore: pres.max,
    banca: pres.evaluations.map(e => ({ teacher: e.teacher.user.name, mine: e.teacherId === teacher.id, score: Number(e.score ?? 0), complete: e.complete })),
    presentationScore: pres.score, presentationComplete: pres.complete,
    groupScore: result?._count?.criterionScores ? Number(result.groupScore ?? 0) : null,
    finalScore: result?.score !== null && result?.score !== undefined ? Number(result.score) : null,
    grade10: result?.score !== null && result?.score !== undefined ? toScale10(result.score, result.maxScore) : null,
    state: stateOf(result)
  };
}

// Salva a avaliação individual de UM aluno feita por ESTE professor.
// Não altera a avaliação dos outros integrantes nem a dos outros professores.
export async function saveStudent(teacher, activityId, studentId, { scores, notes, justification }) {
  const activity = await assertPresentationActivity(teacher, activityId);
  const { group } = await assertStudentInProject(activity, studentId);
  if (!Array.isArray(scores)) throw new HttpError(400, "Envie as notas dos critérios.");
  const criteria = await activePresentationCriteria();
  if (!criteria.length) throw new HttpError(409, "O administrador ainda não cadastrou critérios de apresentação ativos.");
  const byId = new Map(criteria.map(c => [c.id, c]));
  for (const item of scores) {
    const c = byId.get(item?.criterionId);
    if (!c) throw new HttpError(400, "Critério inexistente ou inativo.");
    if (!isEmpty(item.score)) {
      const v = Number(item.score);
      if (!Number.isFinite(v) || v < 0) throw new HttpError(400, `${c.title}: a nota não pode ser negativa.`);
      if (v > Number(c.maxPoints)) throw new HttpError(400, `${c.title}: a nota ${v} passa do máximo (${Number(c.maxPoints)}).`);
    }
  }

  const result = await ensureResult(teacher, activity, studentId, group);
  const published = result.status === "PUBLISHED" || result.status === "REVISED";
  if (published && !String(justification || "").trim()) {
    throw new HttpError(409, "A nota deste aluno já foi publicada. Para alterar, informe a justificativa da revisão.");
  }

  await prisma.$transaction(async (tx) => {
    const ev = await tx.presentationEvaluation.upsert({
      where: { activityId_studentId_teacherId: { activityId, studentId, teacherId: teacher.id } },
      update: { notes: notes === undefined ? undefined : (notes ? String(notes).trim() : null), groupId: group?.id || null },
      create: { activityId, studentId, teacherId: teacher.id, groupId: group?.id || null, notes: notes ? String(notes).trim() : null }
    });
    for (const item of scores) {
      if (isEmpty(item.score)) { await tx.presentationScore.deleteMany({ where: { evaluationId: ev.id, criterionId: item.criterionId } }); continue; }
      await tx.presentationScore.upsert({
        where: { evaluationId_criterionId: { evaluationId: ev.id, criterionId: item.criterionId } },
        update: { score: Number(item.score) }, create: { evaluationId: ev.id, criterionId: item.criterionId, score: Number(item.score) }
      });
    }
    await scoreEvaluation(tx, ev.id, criteria);
    // Aluno que entrou no grupo depois da avaliação dos documentos também recebe a nota do grupo.
    if (!published && result.submissionId) await syncDocumentAverage(tx, result.id, result.submissionId);
    const fresh = await refreshResult(tx, result.id, { force: published });
    if (published) {
      await tx.gradeRevision.create({ data: { resultId: result.id, authorId: teacher.userId, previousScore: result.score, newScore: fresh.score, justification: String(justification).trim() } });
      await tx.evaluationResult.update({ where: { id: result.id }, data: { status: "REVISED" } });
    }
  });
  return openStudent(teacher, activityId, studentId);
}

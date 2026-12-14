// =====================================================================
// GERENCIAMENTO DE CRITÉRIOS (ADMIN) — documentos e apresentação
//
// Toda mudança que pode afetar notas (peso, situação, exclusão) passa por:
//   1) previewChange: executa a mudança numa transação que é DESFEITA e devolve o impacto real;
//   2) updateCriterion / deleteCriterion: exige confirm + justificativa quando há notas lançadas.
// Critério com notas nunca é apagado: é arquivado (some das telas, o histórico fica).
// =====================================================================
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { recordAudit } from "./auditService.js";
import { recalculate } from "./recalculationService.js";

const TYPES = {
  documents: { entity: "Criterion", model: "criterion", scores: "documentScore" },
  presentation: { entity: "PresentationCriterion", model: "presentationCriterion", scores: "presentationScore" }
};
const typeOf = (type) => { const t = TYPES[type]; if (!t) throw new HttpError(400, "Tipo de critério inválido."); return t; };
const key = (t) => String(t).trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[̀-ͯ]/g, "");
const TX = { timeout: 60000, maxWait: 10000 };

const values = (c) => ({
  title: c.title, description: c.description || null, guidance: c.guidance || null,
  weight: Number(c.weight), maxPoints: Number(c.maxPoints), active: c.active, archived: c.archived, position: c.position
});

// Condição das notas dos alunos que usam o critério. Documentos: inclui notas antigas, sem professor identificado.
async function usage(db, type, id) {
  if (type === "documents") {
    const [byTeacher, results] = await Promise.all([
      db.documentScore.findMany({ where: { criterionId: id }, select: { evaluation: { select: { teacherId: true, activity: { select: { title: true } }, submission: { select: { groupId: true, group: { select: { name: true } }, student: { select: { user: { select: { name: true } } } } } } } } } }),
      db.criterionScore.findMany({ where: { criterionId: id }, select: { result: { select: { status: true, group: { select: { name: true } }, evaluation: { select: { activityId: true, activity: { select: { title: true } } } } } } } })
    ]);
    const published = results.filter(r => ["PUBLISHED", "REVISED"].includes(r.result.status));
    return {
      scores: byTeacher.length || results.length, teachers: new Set(byTeacher.map(s => s.evaluation.teacherId)).size,
      groups: [...new Set([...byTeacher.map(s => s.evaluation.submission.group?.name || s.evaluation.submission.student?.user?.name), ...results.map(r => r.result.group?.name)].filter(Boolean))].sort(),
      activities: [...new Set([...byTeacher.map(s => s.evaluation.activity.title), ...results.map(r => r.result.evaluation.activity?.title)].filter(Boolean))],
      activityIds: [...new Set(results.map(r => r.result.evaluation.activityId).filter(Boolean))],
      publishedResults: published.length
    };
  }
  const scores = await db.presentationScore.findMany({
    where: { criterionId: id },
    select: { evaluation: { select: { teacherId: true, studentId: true, activityId: true, activity: { select: { title: true } }, group: { select: { name: true } } } } }
  });
  const pairs = scores.map(s => s.evaluation);
  const published = pairs.length ? await db.evaluationResult.findMany({
    where: { status: { in: ["PUBLISHED", "REVISED"] }, studentId: { in: pairs.map(p => p.studentId) }, evaluation: { activityId: { in: pairs.map(p => p.activityId) } } },
    select: { studentId: true, evaluation: { select: { activityId: true } } }
  }) : [];
  return {
    scores: scores.length, teachers: new Set(pairs.map(p => p.teacherId)).size,
    groups: [...new Set(pairs.map(p => p.group?.name).filter(Boolean))].sort(),
    activities: [...new Set(pairs.map(p => p.activity.title))], activityIds: [...new Set(pairs.map(p => p.activityId))],
    publishedResults: published.filter(r => pairs.some(p => p.studentId === r.studentId && p.activityId === r.evaluation.activityId)).length
  };
}

// Relatórios consolidados já publicados que consideraram o critério.
const reportsUsing = (db, u) => u.activityIds.length ? db.groupConsolidation.count({ where: { activityId: { in: u.activityIds } } }) : 0;

async function dto(c, type) {
  const u = await usage(prisma, type, c.id);
  return { id: c.id, type, ...values(c), usage: { scores: u.scores, teachers: u.teachers, groups: u.groups, activities: u.activities, publishedResults: u.publishedResults, reports: await reportsUsing(prisma, u) } };
}

async function documentActivity(activityId) {
  const activity = await prisma.activity.findUnique({ where: { id: String(activityId || "") }, select: { id: true, title: true, rubricVersionId: true } });
  if (!activity) throw new HttpError(404, "Atividade não encontrada.");
  return activity;
}

export async function listCriteria(type, { activityId } = {}) {
  typeOf(type);
  let rows, sharedWith = [];
  if (type === "documents") {
    const activity = await documentActivity(activityId);
    rows = activity.rubricVersionId
      ? await prisma.criterion.findMany({ where: { rubricVersionId: activity.rubricVersionId, scope: { not: "INDIVIDUAL" } }, orderBy: { position: "asc" } }) : [];
    if (activity.rubricVersionId) {
      sharedWith = (await prisma.activity.findMany({ where: { rubricVersionId: activity.rubricVersionId, NOT: { id: activity.id } }, select: { title: true } })).map(a => a.title);
    }
  } else {
    rows = await prisma.presentationCriterion.findMany({ orderBy: { position: "asc" } });
  }
  const items = [];
  for (const c of rows) items.push(await dto(c, type));
  return {
    criteria: items.filter(c => !c.archived), history: items.filter(c => c.archived), sharedWith,
    maxScore: items.filter(c => c.active && !c.archived).reduce((s, c) => Math.round((s + c.maxPoints * c.weight) * 100) / 100, 0)
  };
}

async function find(db, type, id) {
  const c = await db[typeOf(type).model].findUnique({ where: { id } });
  if (!c || c.archived || (type === "documents" && c.scope === "INDIVIDUAL")) throw new HttpError(404, "Critério não encontrado.");
  return c;
}

// Só os campos realmente alterados.
function parseChanges(body, current) {
  const data = {};
  const text = (field, max, label) => {
    if (body[field] === undefined) return;
    const v = body[field] === null ? null : String(body[field]).trim() || null;
    if (v && v.length > max) throw new HttpError(400, `${label}: máximo de ${max} caracteres.`);
    data[field] = v;
  };
  text("title", 150, "Nome"); text("description", 1000, "Descrição"); text("guidance", 2000, "Orientações");
  if (data.title === null) throw new HttpError(400, "Informe o nome do critério.");
  const number = (field, max, label) => {
    if (body[field] === undefined) return;
    const v = Math.round(Number(body[field]) * 100) / 100;
    if (body[field] === null || body[field] === "" || !Number.isFinite(v) || v <= 0 || v > max) throw new HttpError(400, `${label}: informe um número maior que 0 e até ${max}.`);
    data[field] = v;
  };
  number("weight", 100, "Peso"); number("maxPoints", 1000, "Nota máxima");
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") throw new HttpError(400, "Campo 'active' deve ser verdadeiro ou falso.");
    data.active = body.active;
  }
  const now = values(current);
  for (const f of Object.keys(data)) if (data[f] === now[f]) delete data[f];
  return data;
}

const affectsGrades = (data) => ["weight", "maxPoints", "active", "archived"].some(f => data[f] !== undefined);
const scopeOf = (type, c) => type === "documents" ? { type, rubricVersionId: c.rubricVersionId } : { type };

async function validate(db, type, current, data, u) {
  if (data.maxPoints !== undefined && u.scores > 0) {
    throw new HttpError(409, "Este critério já tem notas lançadas: a nota máxima não pode mudar, porque as notas foram dadas nessa escala. Ajuste o peso ou crie um novo critério e desative este.");
  }
  if (data.title) {
    const others = await db[typeOf(type).model].findMany({
      where: { archived: false, NOT: { id: current.id }, ...(type === "documents" ? { rubricVersionId: current.rubricVersionId, scope: { not: "INDIVIDUAL" } } : {}) }, select: { title: true }
    });
    if (others.some(o => key(o.title) === key(data.title))) throw new HttpError(409, `Já existe um critério chamado "${data.title}".`);
  }
  if (data.active === false || data.archived) {
    const left = await db[typeOf(type).model].count({
      where: { active: true, archived: false, NOT: { id: current.id }, ...(type === "documents" ? { rubricVersionId: current.rubricVersionId, scope: { not: "INDIVIDUAL" } } : {}) }
    });
    if (current.active && left === 0 && u.scores > 0) throw new HttpError(409, "Este é o único critério ativo e já tem notas. Ative ou cadastre outro antes de retirá-lo.");
  }
}

const impactOf = (u, reports, changes) => ({
  scores: u.scores, teachers: u.teachers, groups: u.groups, activities: u.activities,
  publishedResults: u.publishedResults, reports, changes
});

// change: { remove: true } ou { ...campos }. Roda de verdade e desfaz: o impacto mostrado é o que vai acontecer.
export async function previewChange(type, id, change = {}) {
  const t = typeOf(type);
  const undo = Symbol("undo");
  let impact;
  try {
    await prisma.$transaction(async (tx) => {
      const current = await find(tx, type, id);
      const u = await usage(tx, type, id);
      const data = change.remove ? { active: false, archived: true } : parseChanges(change, current);
      await validate(tx, type, current, data, u);
      let changes = [];
      if (affectsGrades(data)) {
        await tx[t.model].update({ where: { id }, data });
        // applyToPublished: mostra também o que aconteceria com as notas já publicadas.
        const admin = await tx.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } });
        changes = await recalculate(tx, scopeOf(type, current), { applyToPublished: true, actorUserId: admin.id, justification: "prévia" });
      }
      impact = { ...impactOf(u, await reportsUsing(tx, u), changes), requiresConfirmation: affectsGrades(data) && (u.scores > 0 || changes.length > 0), physicalDelete: !!change.remove && u.scores === 0 };
      throw undo;
    }, TX);
  } catch (e) {
    if (e !== undo) throw e;
  }
  return impact;
}

async function applyChange(adminId, type, id, data, action, options) {
  const t = typeOf(type);
  return prisma.$transaction(async (tx) => {
    const current = await find(tx, type, id);
    const u = await usage(tx, type, id);
    await validate(tx, type, current, data, u);
    const justification = String(options.justification || "").trim();
    const updated = await tx[t.model].update({ where: { id }, data });
    let changes = [];
    if (affectsGrades(data)) {
      changes = await recalculate(tx, scopeOf(type, current), { applyToPublished: options.applyToPublished === true, actorUserId: adminId, justification: `Mudança no critério "${current.title}": ${justification}` });
    }
    if (affectsGrades(data) && (u.scores > 0 || changes.length)) {
      if (options.confirm !== true) throw new HttpError(409, "Esta mudança afeta avaliações existentes. Confira o impacto e confirme.", { impact: impactOf(u, await reportsUsing(tx, u), changes) });
      if (!justification) throw new HttpError(400, "Informe o motivo da mudança.");
    }
    await recordAudit({ actorUserId: adminId, action, entity: t.entity, entityId: id, details: {
      title: current.title, before: values(current), after: values(updated), ...(justification ? { justification } : {}),
      ...(u.scores ? { scoresPreserved: u.scores, groups: u.groups } : {}) } }, tx);
    if (changes.length) {
      await recordAudit({ actorUserId: adminId, action: "RECALCULATE_GRADES", entity: t.entity, entityId: id, details: {
        title: current.title, justification, appliedToPublished: options.applyToPublished === true,
        before: changes.map(c => ({ resultId: c.resultId, student: c.student, ...c.before })),
        after: changes.map(c => ({ resultId: c.resultId, student: c.student, ...c.after })) } }, tx);
    }
    return { archived: updated.archived, recalculated: changes.length };
  }, TX);
}

export async function updateCriterion(adminId, type, id, body = {}) {
  const data = parseChanges(body, await find(prisma, type, id));
  if (!Object.keys(data).length) return { archived: false, recalculated: 0, unchanged: true };
  const action = data.active === undefined || Object.keys(data).length > 1 ? "UPDATE_CRITERION" : data.active ? "ACTIVATE_CRITERION" : "DEACTIVATE_CRITERION";
  return applyChange(adminId, type, id, data, action, body);
}

// Sem notas: apaga. Com notas: arquiva, preservando notas, comentários, histórico e relatórios.
export async function deleteCriterion(adminId, type, id, options = {}) {
  if (options.confirm !== true) throw new HttpError(409, "Confirme a exclusão do critério.", { impact: await previewChange(type, id, { remove: true }) });
  const current = await find(prisma, type, id);
  const u = await usage(prisma, type, id);
  const r = await applyChange(adminId, type, id, { active: false, archived: true }, u.scores ? "ARCHIVE_CRITERION" : "DELETE_CRITERION", options);
  if (u.scores) return r;
  // Se uma nota foi lançada neste instante, a chave estrangeira impede a exclusão e o critério fica arquivado.
  try { await prisma[typeOf(type).model].delete({ where: { id: current.id } }); } catch (e) { if (e.code !== "P2003") throw e; return { ...r, archived: true }; }
  return { ...r, archived: false };
}

export async function reorderCriteria(adminId, type, ids, { activityId } = {}) {
  const t = typeOf(type);
  if (!Array.isArray(ids) || ids.some(i => typeof i !== "string")) throw new HttpError(400, "Envie a lista de critérios na nova ordem.");
  const where = type === "documents" ? { rubricVersionId: (await documentActivity(activityId)).rubricVersionId || "__none__" } : {};
  await prisma.$transaction(async (tx) => {
    const all = await tx[t.model].findMany({ where, orderBy: { position: "asc" } });
    const visible = all.filter(c => !c.archived && c.scope !== "INDIVIDUAL");
    if (ids.length !== visible.length || new Set(ids).size !== ids.length || ids.some(i => !visible.some(c => c.id === i))) throw new HttpError(400, "A nova ordem deve conter todos os critérios.");
    // Arquivados vão para o fim. Duas passadas: a posição é única dentro de cada conjunto de critérios.
    const order = [...ids, ...all.filter(c => !ids.includes(c.id)).map(c => c.id)];
    const base = Math.max(0, ...all.map(c => c.position)) + 1;
    for (const [i, id] of order.entries()) await tx[t.model].update({ where: { id }, data: { position: base + i } });
    for (const [i, id] of order.entries()) await tx[t.model].update({ where: { id }, data: { position: i + 1 } });
    await recordAudit({ actorUserId: adminId, action: "REORDER_CRITERIA", entity: t.entity, details: {
      ...(activityId ? { activityId } : {}), before: visible.map(c => c.title), after: ids.map(i => visible.find(c => c.id === i).title) } }, tx);
  }, TX);
}

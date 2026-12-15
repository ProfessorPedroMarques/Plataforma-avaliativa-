// Fluxo completo pela API: avaliação → consolidação → publicação → aluno, critérios, PDF e isolamento.
// Os testes dependem da ordem (cada um parte do estado deixado pelo anterior).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { start, stop, login, prisma, pdfText } from "./helpers.js";
const { finalSummary } = await import("../src/services/consolidationService.js"); // depois do helpers (banco temporário)

const PASS = "Senha-de-teste-1";
const u = {}; // clientes HTTP por pessoa
const id = {};
let activityId, presCriteria, docCriteria;

const people = [
  ["admin", "Administrador", "ADMIN"], ["paula", "Paula Professora", "TEACHER"], ["raul", "Raul Professor", "TEACHER"], ["olga", "Olga Externa", "TEACHER"],
  ["ana", "Ana Souza", "STUDENT"], ["bruno", "Bruno Lima", "STUDENT"], ["caio", "Caio Reis", "STUDENT"], ["davi", "Davi Melo", "STUDENT"]
];

const groupOf = async (name) => (await u.admin.get(`/api/admin/consolidation?activityId=${activityId}`)).data.activities[0].groups.find(g => g.name === name);
const publishRoute = (groupId) => `/api/admin/consolidation/activities/${activityId}/groups/${groupId}/publish`;
const evaluateDocs = async (who, groupId, scores) => {
  const open = await u[who].post(`/api/teacher/activities/${activityId}/documents/open`, { groupId });
  assert.equal(open.status, 200, open.message);
  return u[who].put(`/api/teacher/submissions/${open.data.submission.id}/document-evaluation`, {
    scores: open.data.documentCriteria.map((c, i) => ({ criterionId: c.id, score: scores[i] })), feedback: `Documentos: ${who}`
  });
};
const evaluateStudent = (who, student, scores, extra = {}) => u[who].put(`/api/teacher/presentation/activities/${activityId}/students/${id[student]}`, {
  scores: presCriteria.map((c, i) => ({ criterionId: c.id, score: scores[i] })), notes: `Observação de ${who} para ${student}`, ...extra
});

before(async () => {
  await start();
  const passwordHash = await bcrypt.hash(PASS, 4);
  for (const [k, name, role] of people) {
    const profile = role === "TEACHER" ? { teacher: { create: {} } } : role === "STUDENT" ? { student: { create: {} } } : {};
    const user = await prisma.user.create({ data: { name, email: `${k}@teste.dev`, passwordHash, role, ...profile }, include: { teacher: true, student: true } });
    id[k] = user.teacher?.id || user.student?.id || user.id;
    u[k] = await login(`${k}@teste.dev`, PASS);
  }
  id.g1 = (await u.admin.post("/api/admin/groups", { name: "Grupo Um", studentIds: [id.ana, id.bruno] })).data.id;
  id.g2 = (await u.admin.post("/api/admin/groups", { name: "Grupo Dois", studentIds: [id.caio, id.davi] })).data.id;
  for (const title of ["Oratória", "Domínio"]) await u.admin.post("/api/admin/presentation-criteria", { title, guidance: `Como avaliar ${title}` });
  presCriteria = (await u.admin.get("/api/admin/criteria/presentation")).data.criteria;
  const a = await u.admin.post("/api/activities", {
    title: "TCC Final", mode: "GROUP", status: "OPEN", documentCriteria: [{ title: "Estrutura", maxPoints: 10 }, { title: "Conteúdo", maxPoints: 10 }],
    documentTeacherIds: [id.paula, id.raul], presentationTeacherIds: [id.paula, id.raul]
  });
  assert.equal(a.status, 201, a.message);
  activityId = a.data.id;
  docCriteria = a.data.documentCriteria;
});
after(stop);

// -------------------------- CONSOLIDAÇÃO --------------------------

test("grupo sem avaliações fica pendente, sem notas zeradas", async () => {
  const g = await groupOf("Grupo Um");
  assert.equal(g.status, "PENDING");
  for (const v of [g.documents.grade, g.presentation.grade, g.groupGrade, g.students[0].average, g.students[0].finalGrade]) assert.equal(v, null);
});

test("avaliação parcial de um professor não vale e o outro aparece como pendente", async () => {
  assert.equal((await evaluateStudent("paula", "ana", [9, null])).status, 200);
  let ana = (await groupOf("Grupo Um")).students.find(s => s.name === "Ana Souza");
  assert.equal(ana.average, null);
  assert.deepEqual(ana.pendingTeachers, ["Paula Professora", "Raul Professor"]);
  await evaluateStudent("paula", "ana", [9, 9]);
  ana = (await groupOf("Grupo Um")).students.find(s => s.name === "Ana Souza");
  assert.equal(ana.average, 9);
  assert.equal(ana.complete, false);
  assert.deepEqual(ana.pendingTeachers, ["Raul Professor"]);
  assert.equal(ana.finalGrade, null);
});

test("resultado pendente não aparece com nota parcial no impacto de um critério", async () => {
  // Ana só tem a nota de uma professora: a soma parcial não pode virar nota.
  const { data } = await u.admin.post(`/api/admin/criteria/presentation/${presCriteria[0].id}/preview`, { weight: 2 });
  assert.equal(data.scores, 1);
  assert.equal(data.requiresConfirmation, true);
  assert.deepEqual(data.changes, []);
});

test("médias individuais e notas do grupo com dois professores", async () => {
  await evaluateStudent("raul", "ana", [8, 7.5]);  // 7,75
  await evaluateStudent("paula", "bruno", [6, 7]); // 6,5
  await evaluateStudent("raul", "bruno", [7, 8]);  // 7,5
  await evaluateDocs("paula", id.g1, [8, 8]);      // 16/20
  await evaluateDocs("raul", id.g1, [9, 8]);       // 17/20
  for (const [s, p, r] of [["caio", [5, 5], [6, 6]], ["davi", [10, 10], [9, 9]]]) { await evaluateStudent("paula", s, p); await evaluateStudent("raul", s, r); }
  await evaluateDocs("paula", id.g2, [4, 4]);
  await evaluateDocs("raul", id.g2, [6, 6]);
  const g = await groupOf("Grupo Um");
  const [ana, bruno] = g.students;
  assert.equal(g.documents.grade, 8.25);    // 16,5 de 20
  assert.equal(ana.average, 8.38);          // (9 + 7,75) ÷ 2 = 8,375
  assert.equal(bruno.average, 7);
  assert.equal(g.presentation.grade, 7.69); // (9 + 7,75 + 6,5 + 7,5) ÷ 4 = 7,6875
  assert.deepEqual(ana.evaluations.map(e => [e.teacher, e.grade]), [["Paula Professora", 9], ["Raul Professor", 7.75]]);
});

test("sem regra confirmada nada é consolidado nem publicado", async () => {
  const g = await groupOf("Grupo Um");
  assert.equal(g.groupGrade, null);
  assert.ok(g.pending.some(p => p.includes("regra de consolidação")));
  assert.equal((await u.admin.post(publishRoute(id.g1))).status, 409);
  assert.equal((await u.admin.post("/api/admin/consolidation/rule", { groupFormula: "WEIGHTS", individualFormula: "GROUP_AVERAGE", documentWeight: 60, presentationWeight: 40 })).status, 400);
  assert.equal(await prisma.gradingRule.count(), 0);
});

test("a prévia mostra a divergência com a regra original e não grava nada", async () => {
  const r = await u.admin.post("/api/admin/consolidation/rule/preview", { groupFormula: "WEIGHTS", individualFormula: "GROUP_AVERAGE", documentWeight: 60, presentationWeight: 40 });
  const ana = r.data.rows.find(x => x.student === "Ana Souza");
  assert.equal(ana.platformGrade, 8.31); // (16,5 + 16,75) ÷ 40 × 10 = 8,3125
  assert.equal(ana.groupGrade, 8.03);    // 8,25 × 0,6 + 7,69 × 0,4 = 8,026
  assert.equal(ana.finalGrade, 8.21);    // (8,38 + 8,03) ÷ 2 = 8,205
  assert.equal(ana.difference, -0.1);
  assert.equal(await prisma.gradingRule.count(), 0);
});

test("regra confirmada: nota do grupo e nota final individual", async () => {
  const r = await u.admin.post("/api/admin/consolidation/rule", { groupFormula: "WEIGHTS", individualFormula: "GROUP_AVERAGE", documentWeight: 60, presentationWeight: 40, confirm: true });
  assert.equal(r.status, 201, r.message);
  const g = await groupOf("Grupo Um");
  assert.equal(g.groupGrade, 8.03);
  assert.deepEqual(g.students.map(s => s.finalGrade), [8.21, 7.52]); // Bruno: (7 + 8,03) ÷ 2 = 7,515
  assert.equal(g.status, "READY");
});

test("mudar a regra depois exige justificativa", async () => {
  assert.equal((await u.admin.post("/api/admin/consolidation/rule", { groupFormula: "POINTS", individualFormula: "GROUP_AVERAGE", confirm: true })).status, 400);
  assert.equal(await prisma.gradingRule.count(), 1);
});

test("antes da publicação o aluno vê as próprias avaliações concluídas, nunca as dos colegas nem a nota final", async () => {
  const r = await u.ana.get("/api/student/performance");
  const a = r.data.activities[0];
  assert.equal(a.consolidated, null);
  assert.deepEqual(a.history, []);
  assert.deepEqual(a.progress.presentation, { done: 2, total: 2, complete: true });
  // As notas dela (9 e 7,75) aparecem assim que cada professor conclui.
  assert.deepEqual(a.evaluations.presentation.teachers.map(t => t.grade), [9, 7.75]);
  assert.equal(a.evaluations.presentation.average, 8.38);
  // Bruno é do mesmo grupo: nenhuma nota ou observação da apresentação dele pode aparecer.
  const raw = JSON.stringify(a.evaluations);
  assert.ok(!raw.includes("para bruno") && !raw.includes(id.bruno));
  assert.ok(raw.includes("Observação de paula para ana"));
});

test("a consolidação só é publicada depois das notas dos professores", async () => {
  assert.match((await u.admin.post(publishRoute(id.g1))).message, /professores ainda não publicaram/);
  assert.equal((await u.paula.post(`/api/teacher/activities/${activityId}/publish-all`)).data.published, 4);
  const a = (await u.ana.get("/api/student/performance")).data.activities[0];
  assert.equal(a.grades.individualAverage, 8.38);
  assert.equal(a.consolidated, null);
  for (const g of [id.g1, id.g2]) assert.equal((await u.admin.post(publishRoute(g))).status, 200);
  assert.equal((await u.admin.post(publishRoute(id.g1))).status, 409); // nada mudou
});

test("Meu desempenho mostra o cálculo completo do próprio aluno", async () => {
  const { data } = await u.ana.get("/api/student/performance");
  assert.equal(data.group.name, "Grupo Um");
  assert.deepEqual(data.group.members, [{ name: "Ana Souza", me: true }, { name: "Bruno Lima", me: false }]);
  const { consolidated: c, grades } = data.activities[0];
  assert.deepEqual([c.documentGrade, c.presentationGrade, c.groupGrade, c.individualAverage, c.finalGrade], [8.25, 7.69, 8.03, 8.38, 8.21]);
  assert.deepEqual(c.evaluations, [{ teacher: "Paula Professora", grade: 9 }, { teacher: "Raul Professor", grade: 7.75 }]);
  assert.equal(grades.teachers.find(t => t.teacher === "Paula Professora").individual.comment, "Observação de paula para ana");
});

// -------------------------- ISOLAMENTO --------------------------

test("a resposta do aluno não traz dados de outro grupo nem notas de colegas", async () => {
  const { raw } = await u.ana.get("/api/student/performance");
  for (const forbidden of ["Grupo Dois", "Caio", "Davi", id.g2, id.caio, id.bruno, "para bruno", "para caio", "7.52"]) assert.ok(!raw.includes(forbidden), `vazou: ${forbidden}`);
});

test("IDOR: groupId e studentId de terceiros na URL ou no corpo → 403", async () => {
  for (const q of [`groupId=${id.g2}`, `studentId=${id.caio}`, `studentId=${id.bruno}`, `groupId=${id.g1}&groupId=${id.g2}`, "groupId=qualquer"]) {
    for (const route of ["performance", "grades", "submissions"]) assert.equal((await u.ana.get(`/api/student/${route}?${q}`)).status, 403, `${route}?${q}`);
  }
  assert.equal((await u.ana.post("/api/student/submissions", { activityId, title: "x", groupId: id.g2 })).status, 403);
  assert.equal((await u.ana.get(`/api/student/performance?groupId=${id.g1}`)).status, 200);
});

test("IDOR: resultado, entrega e arquivo de outros alunos → 403", async () => {
  const resultId = async (student) => (await prisma.evaluationResult.findFirst({ where: { studentId: id[student] } })).id;
  assert.equal((await u.ana.get(`/api/student/grades/${await resultId("caio")}`)).status, 403);
  assert.equal((await u.ana.get(`/api/student/grades/${await resultId("bruno")}`)).status, 403); // mesmo grupo
  assert.equal((await u.ana.get(`/api/student/grades/${await resultId("ana")}`)).status, 200);
  const sub = await prisma.submission.findFirst({ where: { groupId: id.g2 } });
  const version = await prisma.submissionVersion.create({
    data: { submissionId: sub.id, versionNumber: 1, files: { create: { originalName: "tcc.pdf", storedName: "teste.pdf", mimeType: "application/pdf", sizeBytes: 3, content: { create: { data: Buffer.from("abc") } } } } },
    include: { files: true }
  });
  assert.equal((await u.ana.get(`/api/student/submissions/${sub.id}`)).status, 403);
  assert.equal((await u.ana.patch(`/api/student/submissions/${sub.id}`, { title: "invadido" })).status, 403);
  assert.equal((await u.ana.get(`/api/student/files/${version.files[0].id}/download`)).status, 403);
});

test("aluno não acessa área administrativa nem de professor, nem altera nota ou vínculo", async () => {
  const scores = await prisma.presentationScore.findMany({ orderBy: { id: "asc" } });
  const blocked = [
    ["get", "/api/admin/consolidation"], ["get", "/api/admin/audit"], ["get", "/api/admin/reports/grades.pdf"], ["get", "/api/admin/criteria/presentation"], ["get", "/api/admin/groups"],
    ["post", "/api/admin/consolidation/rule"], ["post", publishRoute(id.g1)],
    ["put", `/api/admin/students/${id.ana}/group`, { groupId: id.g2 }], ["post", `/api/admin/groups/${id.g2}/members`, { studentId: id.ana }],
    ["patch", `/api/admin/criteria/presentation/${presCriteria[0].id}`, { weight: 5 }], ["del", `/api/admin/criteria/presentation/${presCriteria[0].id}`, { confirm: true }],
    ["put", `/api/teacher/presentation/activities/${activityId}/students/${id.ana}`, { scores: [{ criterionId: presCriteria[0].id, score: 10 }] }],
    ["get", "/api/teacher/presentation/activities"], ["get", `/api/activities/${activityId}`]
  ];
  for (const [method, route, body] of blocked) assert.equal((await u.ana[method](route, body)).status, 403, `${method} ${route}`);
  assert.deepEqual(await prisma.presentationScore.findMany({ orderBy: { id: "asc" } }), scores);
  assert.equal((await prisma.groupMember.findFirst({ where: { studentId: id.ana } })).groupId, id.g1);
  assert.equal((await (await login()).get("/api/student/performance")).status, 401);
});

test("papel vale o do banco, não o do token", async () => {
  await prisma.user.update({ where: { email: "davi@teste.dev" }, data: { role: "TEACHER" } });
  assert.equal((await u.davi.get("/api/student/performance")).status, 403);
  await prisma.user.update({ where: { email: "davi@teste.dev" }, data: { role: "STUDENT" } });
  assert.equal((await u.davi.get("/api/student/performance")).status, 200);
});

test("professor fora da atividade não a acessa e nenhum professor entra no ADMIN", async () => {
  assert.equal((await u.olga.get(`/api/activities/${activityId}`)).status, 403);
  assert.equal((await u.paula.get(`/api/activities/${activityId}`)).status, 200);
  assert.equal((await u.olga.get(`/api/teacher/presentation/activities/${activityId}/students/${id.ana}`)).status, 404);
  for (const r of ["consolidation", "audit", "reports/grades.pdf", "criteria/presentation"]) assert.equal((await u.paula.get(`/api/admin/${r}`)).status, 403);
  assert.equal((await u.paula.get("/api/student/performance")).status, 403);
});

test("aluno transferido deixa de ver o grupo anterior", async () => {
  await u.admin.put(`/api/admin/students/${id.davi}/group`, { groupId: id.g1 });
  const { data, raw } = await u.davi.get("/api/student/performance");
  assert.equal(data.group.name, "Grupo Um");
  assert.equal(data.activities[0].consolidated, null);
  assert.ok(!raw.includes("Grupo Dois"));
  const log = await prisma.auditLog.findFirst({ where: { action: "SET_GROUP", entityId: id.davi }, orderBy: { createdAt: "desc" } });
  assert.equal(log.details.before.group, "Grupo Dois");
  assert.equal(log.details.after.group, "Grupo Um");
  await u.admin.put(`/api/admin/students/${id.davi}/group`, { groupId: id.g2 });
  assert.equal((await groupOf("Grupo Um")).status, "PUBLISHED");
});

// -------------------------- CRITÉRIOS --------------------------

test("a prévia de peso mostra os grupos afetados e não altera nada", async () => {
  const c = presCriteria[0];
  const r = await u.admin.post(`/api/admin/criteria/presentation/${c.id}/preview`, { weight: 3 });
  assert.equal(r.status, 200, r.message);
  assert.equal(r.data.scores, 8);
  assert.deepEqual(r.data.groups, ["Grupo Dois", "Grupo Um"]);
  assert.equal(r.data.publishedResults, 4);
  assert.equal(r.data.reports, 2);
  assert.equal(r.data.requiresConfirmation, true);
  const ana = r.data.changes.find(x => x.student === "Ana Souza");
  assert.equal(ana.published, true);
  assert.equal(ana.before.grade, 8.31);
  assert.equal(Number((await prisma.presentationCriterion.findUnique({ where: { id: c.id } })).weight), 1);
  assert.equal(await prisma.gradeRevision.count(), 0);
  assert.equal((await groupOf("Grupo Um")).status, "PUBLISHED");
});

test("peso com notas lançadas: exige confirmação e justificativa, e preserva o que foi publicado", async () => {
  const route = `/api/admin/criteria/presentation/${presCriteria[0].id}`;
  assert.equal((await u.admin.patch(route, { weight: 3 })).status, 409);
  assert.equal((await u.admin.patch(route, { weight: 3, confirm: true })).status, 400);
  const raw = await prisma.presentationScore.findMany({ orderBy: { id: "asc" } });
  const r = await u.admin.patch(route, { weight: 3, confirm: true, justification: "Novo peso da coordenação" });
  assert.equal(r.status, 200, r.message);
  assert.deepEqual(await prisma.presentationScore.findMany({ orderBy: { id: "asc" } }), raw); // notas originais
  const g = await groupOf("Grupo Um");
  assert.equal(g.status, "PUBLISHED");
  assert.equal(g.students[0].average, 8.38);
  assert.equal((await u.ana.get("/api/student/performance")).data.activities[0].consolidated.finalGrade, 8.21);
  const log = await prisma.auditLog.findFirst({ where: { action: "UPDATE_CRITERION" }, orderBy: { createdAt: "desc" }, include: { actor: true } });
  assert.equal(log.actor.name, "Administrador");
  assert.equal(log.details.before.weight, 1);
  assert.equal(log.details.after.weight, 3);
  assert.equal((await u.admin.patch(route, { weight: 1, confirm: true, justification: "volta" })).status, 200);
});

test("aplicar às notas publicadas gera revisão; o aluno só vê a nova nota após republicação justificada", async () => {
  const r = await u.admin.patch(`/api/admin/criteria/presentation/${presCriteria[1].id}`, { weight: 2, confirm: true, applyToPublished: true, justification: "Domínio vale o dobro" });
  assert.equal(r.status, 200, r.message);
  const g = await groupOf("Grupo Um");
  assert.equal(g.status, "OUTDATED");
  assert.equal(g.students[0].average, 8.34); // Paula 9; Raul (8 + 7,5 × 2) ÷ 30 × 10 = 7,67 → 8,335
  assert.ok(await prisma.gradeRevision.count() >= 2);
  const recalc = await prisma.auditLog.findFirst({ where: { action: "RECALCULATE_GRADES" }, orderBy: { createdAt: "desc" } });
  assert.ok(recalc.details.before.length && recalc.details.after.length);
  const mine = (await u.ana.get("/api/student/performance")).data.activities[0].consolidated;
  assert.equal(mine.finalGrade, 8.21);
  assert.equal(mine.underReview, true);
  assert.equal((await u.admin.post(publishRoute(id.g1))).status, 400);
  assert.equal((await u.admin.post(publishRoute(id.g1), { justification: "Novo peso aprovado" })).status, 200);
  const updated = (await u.ana.get("/api/student/performance")).data.activities[0];
  assert.equal(updated.consolidated.version, 2);
  assert.equal(updated.history[0].before, 8.21);
  assert.equal(updated.history[0].after, updated.consolidated.finalGrade);
});

test("nota máxima de critério com notas não muda", async () => {
  assert.equal((await u.admin.patch(`/api/admin/criteria/presentation/${presCriteria[0].id}`, { maxPoints: 20, confirm: true, justification: "x" })).status, 409);
});

test("nome, descrição e orientações mudam sem recalcular", async () => {
  const r = await u.admin.patch(`/api/admin/criteria/documents/${docCriteria[0].id}`, { title: "Estrutura do texto", description: "Capítulos", guidance: "Ver normas" });
  assert.equal(r.status, 200, r.message);
  assert.equal(r.data.recalculated, 0);
  const c = (await u.admin.get(`/api/admin/criteria/documents?activityId=${activityId}`)).data.criteria[0];
  assert.deepEqual([c.title, c.description, c.guidance], ["Estrutura do texto", "Capítulos", "Ver normas"]);
  assert.equal((await u.admin.patch(`/api/admin/criteria/documents/${c.id}`, { title: "conteudo" })).status, 409); // nome repetido
  assert.equal((await u.admin.patch(`/api/admin/criteria/documents/${c.id}`, { weight: 0 })).status, 400);
});

test("critério de documento desativado some das novas avaliações e mantém as notas publicadas", async () => {
  const c = docCriteria[1];
  const previous = await groupOf("Grupo Um");
  const r = await u.admin.patch(`/api/admin/criteria/documents/${c.id}`, { active: false, confirm: true, justification: "Não será mais avaliado" });
  assert.equal(r.status, 200, r.message);
  const open = (await u.paula.post(`/api/teacher/activities/${activityId}/documents/open`, { groupId: id.g1 })).data;
  assert.deepEqual(open.documentCriteria.map(x => x.id), [docCriteria[0].id]);
  assert.equal(open.groupScore, 16.5); // nota publicada congelada
  const now = await groupOf("Grupo Um");
  assert.equal(now.documents.grade, previous.documents.grade);
  assert.equal(now.status, "PUBLISHED");
  assert.equal(await prisma.documentScore.count({ where: { criterionId: c.id } }), 4);
  const result = await prisma.evaluationResult.findFirst({ where: { studentId: id.ana } });
  const detail = (await u.ana.get(`/api/student/grades/${result.id}`)).data;
  assert.ok(detail.documentCriteria.some(x => x.title === "Conteúdo")); // histórico continua consultável
});

test("excluir critério com notas arquiva; sem notas apaga", async () => {
  const c = docCriteria[1];
  assert.equal((await u.admin.del(`/api/admin/criteria/documents/${c.id}`)).status, 409);
  const r = await u.admin.del(`/api/admin/criteria/documents/${c.id}`, { confirm: true, justification: "Fora do plano" });
  assert.equal(r.data?.archived, true, r.message);
  const list = (await u.admin.get(`/api/admin/criteria/documents?activityId=${activityId}`)).data;
  assert.ok(!list.criteria.some(x => x.id === c.id));
  assert.ok(list.history.some(x => x.id === c.id));
  assert.equal(await prisma.documentScore.count({ where: { criterionId: c.id } }), 4);

  await u.admin.post("/api/admin/presentation-criteria", { title: "Provisório", active: false });
  const temp = (await u.admin.get("/api/admin/criteria/presentation")).data.criteria.find(x => x.title === "Provisório");
  assert.equal((await u.admin.del(`/api/admin/criteria/presentation/${temp.id}`, { confirm: true })).data.archived, false);
  assert.equal(await prisma.presentationCriterion.count({ where: { id: temp.id } }), 0);
});

test("não deixa a avaliação sem nenhum critério ativo", async () => {
  assert.equal((await u.admin.patch(`/api/admin/criteria/documents/${docCriteria[0].id}`, { active: false, confirm: true, justification: "x" })).status, 409);
});

test("reordenar critérios", async () => {
  const ids = presCriteria.map(c => c.id).reverse();
  const r = await u.admin.put("/api/admin/criteria/presentation/order", { ids });
  assert.deepEqual(r.data.criteria.map(c => c.id), ids);
  assert.equal((await u.admin.put("/api/admin/criteria/presentation/order", { ids: [ids[0], ids[0]] })).status, 400);
  assert.equal((await u.admin.put("/api/admin/criteria/documents/order", { ids: [docCriteria[0].id], activityId })).status, 200);
});

test("critério novo não reabre notas publicadas", async () => {
  const r = await u.admin.post("/api/admin/presentation-criteria", { title: "Postura" });
  assert.equal(r.status, 201, r.message);
  assert.equal((await groupOf("Grupo Um")).status, "PUBLISHED");
});

// -------------------------- PDF E AUDITORIA --------------------------

const fmt = (n) => Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test("PDF geral: só a média final de cada aluno e a nota do grupo pela documentação", async () => {
  const r = await u.admin.get("/api/admin/reports/grades.pdf");
  assert.equal(r.status, 200);
  assert.equal(r.pdf.subarray(0, 5).toString(), "%PDF-");
  const text = pdfText(r.pdf);
  for (const t of ["Relatório final de notas", "E.E. Coronel Ary Gomes", "Página 1 de 1"]) assert.ok(text.includes(t), `faltou: ${t}`);
  // Confere com as notas lidas direto do banco.
  const mean = (list) => Math.round(list.reduce((s, e) => s + Math.round(Number(e.score) / Number(e.maxScore) * 1000), 0) / list.length) / 100;
  const groups = await prisma.studentGroup.findMany({ include: { members: { include: { student: { include: { user: true } } } } } });
  for (const g of groups) {
    const docs = await prisma.documentEvaluation.findMany({ where: { complete: true, submission: { groupId: g.id } } });
    assert.ok(text.includes(`(documentação): ${fmt(mean(docs))}`), `${g.name}: ${mean(docs)}`);
    for (const m of g.members) {
      const evals = await prisma.presentationEvaluation.findMany({ where: { complete: true, studentId: m.studentId } });
      const line = text.slice(text.indexOf(m.student.user.name)).split("\n")[1];
      assert.equal(line.replace(" *", ""), evals.length ? fmt(mean(evals)) : "Pendente", m.student.user.name);
    }
  }
  for (const t of ["Paula", "Raul", "Memória de cálculo"]) assert.ok(!text.includes(t), `não deveria citar: ${t}`);
});

test("a média final junta as notas de todas as atividades e pendência não vira zero", () => {
  const ev = (...l) => l.map(g => ({ grade: g }));
  const act = (docs, notes, pendingTeachers = []) => ({ groups: [{ id: "g", name: "G", documents: { evaluations: ev(...docs), grade: docs.length ? 1 : null, pendingTeachers: [] },
    students: [{ id: "a", name: "A", evaluations: ev(...notes), pendingTeachers }, { id: "b", name: "B", evaluations: [], pendingTeachers: ["P"] }] }] });
  const [g] = finalSummary([act([], [8, 9]), act([7, 8], []), act([6], [10], ["P"])]);
  assert.equal(g.grade, 7);                 // (7 + 8 + 6) ÷ 3
  assert.equal(g.students[0].grade, 9);     // (8 + 9 + 10) ÷ 3
  assert.equal(g.students[0].partial, true);
  assert.deepEqual([g.students[1].grade, g.students[1].partial], [null, false]);
});

test("PDF por grupo e por aluno trazem só o escopo pedido", async () => {
  const group = pdfText((await u.admin.get(`/api/admin/reports/grades.pdf?groupId=${id.g1}`)).pdf);
  assert.ok(group.includes("Ana Souza") && group.includes("Bruno Lima") && !group.includes("Caio Reis"));
  const student = pdfText((await u.admin.get(`/api/admin/reports/grades.pdf?studentId=${id.ana}`)).pdf);
  assert.ok(student.includes("Aluno: Ana Souza") && !student.includes("Bruno Lima"));
  assert.equal((await u.admin.get("/api/admin/reports/grades.pdf?groupId=nao-existe")).status, 404);
});

test("auditoria registra responsável, data, valor anterior e posterior", async () => {
  const saved = await u.paula.put(`/api/teacher/presentation/activities/${activityId}/students/${id.ana}`, { scores: [{ criterionId: presCriteria[0].id, score: 8 }], justification: "Revisão da banca" });
  assert.equal(saved.status, 200, saved.message);
  const { items, total, actions } = (await u.admin.get("/api/admin/audit")).data;
  assert.ok(total > 20);
  const save = items.find(i => i.action === "SAVE_PRESENTATION");
  assert.equal(save.actor, "Paula Professora");
  assert.ok(save.at);
  assert.equal(save.details.before.scores["Oratória"], 9);
  assert.equal(save.details.after.scores["Oratória"], 8);
  for (const a of ["CONFIRM_GRADING_RULE", "PUBLISH_CONSOLIDATION", "REPUBLISH_CONSOLIDATION", "GENERATE_REPORT", "UPDATE_CRITERION", "ARCHIVE_CRITERION", "DELETE_CRITERION", "REORDER_CRITERIA", "RECALCULATE_GRADES", "SET_GROUP", "PUBLISH_ALL"]) assert.ok(actions.includes(a), a);
  assert.ok((await u.admin.get("/api/admin/audit?action=SET_GROUP")).data.items.every(i => i.action === "SET_GROUP"));
});

// -------------------------- ATIVIDADES DUPLICADAS --------------------------
// Caso real: documentos avaliados em "MVP" e apresentação em "MVP.1"; nenhuma das duas podia ser publicada.

test("unificar atividades duplicadas libera a publicação sem alterar as notas lançadas", async () => {
  const make = async (title, criteria = ["Estrutura", "Conteúdo"]) => (await u.admin.post("/api/activities", {
    title, mode: "GROUP", status: "OPEN", documentCriteria: criteria.map(t => ({ title: t, maxPoints: 10 })),
    documentTeacherIds: [id.paula], presentationTeacherIds: [id.paula]
  })).data.id;
  const [docs, pres, other] = [await make("MVP", ["Conteúdo", "Estrutura"]), await make("MVP.1"), await make("Outra", ["Design"])];
  const criteria = (await u.admin.get("/api/admin/criteria/presentation")).data.criteria.filter(c => c.active);
  const doDocs = async (activity, groupId, scores) => {
    const open = await u.paula.post(`/api/teacher/activities/${activity}/documents/open`, { groupId });
    return u.paula.put(`/api/teacher/submissions/${open.data.submission.id}/document-evaluation`, { scores: open.data.documentCriteria.map(c => ({ criterionId: c.id, score: scores[c.title], comment: `obs ${c.title}` })) });
  };
  await doDocs(docs, id.g2, { Estrutura: 9, "Conteúdo": 6 });
  const members = (await u.admin.get("/api/admin/groups")).data.find(g => g.id === id.g2).members;
  for (const m of members) {
    const r = await u.paula.put(`/api/teacher/presentation/activities/${pres}/students/${m.studentId}`, { scores: criteria.map(c => ({ criterionId: c.id, score: 8 })) });
    assert.equal(r.status, 200, r.message);
  }
  // Um professor abriu o grupo no destino: existe uma entrega vazia lá.
  await u.paula.post(`/api/teacher/activities/${pres}/documents/open`, { groupId: id.g2 });

  const row = async () => (await u.paula.get("/api/teacher/presentation/activities")).data.find(p => p.activity.id === pres).groups.find(g => g.id === id.g2).members[0];
  let m = await row();
  assert.equal(m.state, "IN_PROGRESS");
  assert.deepEqual([m.missing.documents.none, m.missing.presentation.names], [true, []]);
  let pub = await u.paula.post(`/api/teacher/activities/${pres}/publish-all`);
  assert.equal(pub.data.published, 0);
  assert.equal(pub.data.pending, members.length);

  const route = `/api/admin/consolidation/activities/${docs}/merge`;
  assert.equal((await u.paula.post(route, { targetId: pres, confirm: true })).status, 403);
  assert.equal((await u.admin.post(`${route}/preview`, { targetId: docs })).status, 400);
  assert.equal((await u.admin.post(`${route}/preview`, { targetId: other })).status, 409); // critérios diferentes
  assert.equal((await u.admin.post(`/api/admin/consolidation/activities/${activityId}/merge/preview`, { targetId: pres })).status, 409); // origem publicada

  const state = async () => JSON.stringify([
    await prisma.documentEvaluation.findMany({ orderBy: { id: "asc" } }), await prisma.documentScore.findMany({ orderBy: { id: "asc" } }),
    await prisma.submission.findMany({ orderBy: { id: "asc" } }), await prisma.evaluationResult.findMany({ orderBy: { id: "asc" } }), await prisma.activity.findMany({ orderBy: { id: "asc" } })
  ]);
  const before = await state();
  const p = await u.admin.post(`${route}/preview`, { targetId: pres });
  assert.equal(p.status, 200, p.message);
  assert.equal(p.data.documents, 1);
  const g = p.data.groups.find(x => x.name === "Grupo Dois");
  assert.equal(g.complete, true);
  assert.equal(g.documents, 7.5);
  assert.equal(await state(), before, "a prévia não pode gravar nada");
  assert.equal((await u.admin.post(route, { targetId: pres })).status, 400); // sem confirmação

  const scores = await prisma.documentScore.count();
  const done = await u.admin.post(route, { targetId: pres, confirm: true });
  assert.equal(done.status, 200, done.message);
  assert.equal(await prisma.documentScore.count(), scores);
  const moved = await prisma.documentEvaluation.findFirst({ where: { activityId: pres }, include: { scores: { include: { criterion: true } } } });
  assert.deepEqual(Object.fromEntries(moved.scores.map(s => [s.criterion.title, Number(s.score)])), { Estrutura: 9, "Conteúdo": 6 });
  assert.ok(moved.scores.every(s => s.comment === `obs ${s.criterion.title}`));
  const target = await prisma.activity.findUnique({ where: { id: pres } });
  assert.ok(moved.scores.every(s => s.criterion.rubricVersionId === target.rubricVersionId));
  assert.equal((await prisma.activity.findUnique({ where: { id: docs } })).status, "ARCHIVED");
  assert.ok(!(await u.paula.get("/api/teacher/presentation/activities")).data.some(x => x.activity.id === docs));
  assert.ok(!(await u.admin.get("/api/admin/consolidation")).data.activities.some(x => x.activity.id === docs));
  assert.equal((await prisma.auditLog.findFirst({ where: { action: "MERGE_ACTIVITIES" } })).entityId, pres);

  m = await row();
  assert.equal(m.state, "READY");
  assert.equal(m.groupScore, 15);
  pub = await u.paula.post(`/api/teacher/activities/${pres}/publish-all`);
  assert.equal(pub.data.published, members.length);
});

test("aluno incluído no grupo depois dos documentos recebe a nota do grupo", async () => {
  const a = (await u.admin.post("/api/activities", { title: "Tardio", mode: "GROUP", status: "OPEN", documentCriteria: [{ title: "Único", maxPoints: 10 }], documentTeacherIds: [id.paula], presentationTeacherIds: [id.paula] })).data.id;
  const open = await u.paula.post(`/api/teacher/activities/${a}/documents/open`, { groupId: id.g2 });
  await u.paula.put(`/api/teacher/submissions/${open.data.submission.id}/document-evaluation`, { scores: [{ criterionId: open.data.documentCriteria[0].id, score: 7 }] });
  const novo = (await u.admin.post("/api/admin/students", { name: "Nina Nova", email: "nina@teste.dev", password: "Senha-de-teste-1", groupId: id.g2 }));
  assert.equal(novo.status, 201, novo.message);
  const criteria = (await u.admin.get("/api/admin/criteria/presentation")).data.criteria.filter(c => c.active);
  await u.paula.put(`/api/teacher/presentation/activities/${a}/students/${novo.data.id}`, { scores: criteria.map(c => ({ criterionId: c.id, score: 8 })) });
  const r = await prisma.evaluationResult.findFirst({ where: { studentId: novo.data.id, evaluation: { activityId: a } } });
  assert.equal(Number(r.groupScore), 7);
  assert.ok(r.finalizedAt);
});

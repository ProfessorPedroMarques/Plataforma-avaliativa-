// Área do aluno: notas e feedback por professor e situação real em "Meu desempenho".
// Reproduz as falhas relatadas: avaliação concluída pelo professor não aparecia para o aluno
// e trabalho corrigido continuava "pendente" até a publicação.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { start, stop, login, prisma } from "./helpers.js";

const PASS = "Senha-de-teste-1";
const u = {}, id = {};
let activity, criteria, docCriterion, submissionId;

const people = [["admin", "Administrador", "ADMIN"], ["paula", "Paula Professora", "TEACHER"], ["raul", "Raul Professor", "TEACHER"],
  ["ana", "Ana Souza", "STUDENT"], ["bia", "Bia Lima", "STUDENT"], ["caio", "Caio Reis", "STUDENT"]];

const evaluations = async (who) => (await u[who].get("/api/student/evaluations")).data;
const mine = async (who) => (await evaluations(who)).activities.find(x => x.activity.id === activity);
const teacher = (part, name) => part.teachers.find(t => t.teacher === name);
const present = (who, student, scores, notes) => u[who].put(`/api/teacher/presentation/activities/${activity}/students/${id[student]}`, {
  scores: criteria.map((c, i) => ({ criterionId: c.id, score: scores[i] })), notes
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
  id.g1 = (await u.admin.post("/api/admin/groups", { name: "Grupo Um", studentIds: [id.ana, id.bia] })).data.id;
  id.g2 = (await u.admin.post("/api/admin/groups", { name: "Grupo Dois", studentIds: [id.caio] })).data.id;
  for (const title of ["Oratória", "Domínio"]) await u.admin.post("/api/admin/presentation-criteria", { title });
  criteria = (await u.admin.get("/api/admin/criteria/presentation")).data.criteria;
  const a = await u.admin.post("/api/activities", {
    title: "TCC", mode: "GROUP", status: "OPEN", documentCriteria: [{ title: "Estrutura", maxPoints: 10 }],
    documentTeacherIds: [id.paula, id.raul], presentationTeacherIds: [id.paula, id.raul]
  });
  activity = a.data.id;
});
after(stop);

test("antes de qualquer correção: tudo aguardando, nenhuma nota zero", async () => {
  const x = await mine("ana");
  assert.equal(x.documents.stage, "AWAITING_SUBMISSION");
  assert.equal(x.presentation.stage, "AWAITING");
  assert.deepEqual(x.presentation.teachers.map(t => [t.teacher, t.status, t.grade]), [["Paula Professora", "PENDING", undefined], ["Raul Professor", "PENDING", undefined]]);
  assert.equal(x.presentation.average, null);
  assert.equal((await evaluations("ana")).summary.individualAverage, null);
});

test("professor conclui: nota e feedback gravados e visíveis ao aluno na hora, com professor e data", async () => {
  const open = await u.paula.post(`/api/teacher/activities/${activity}/documents/open`, { groupId: id.g1 });
  submissionId = open.data.submission.id;
  docCriterion = open.data.documentCriteria[0].id;
  assert.equal((await u.paula.put(`/api/teacher/submissions/${submissionId}/document-evaluation`, { scores: [{ criterionId: docCriterion, score: 8, comment: "Boa estrutura" }], feedback: "Documento bem organizado" })).status, 200);
  assert.equal((await present("paula", "ana", [9, 9], "Ótima apresentação")).status, 200);

  // Persistência
  const saved = await prisma.presentationEvaluation.findFirst({ where: { studentId: id.ana, teacherId: id.paula } });
  assert.deepEqual([Number(saved.score), saved.complete, saved.notes], [18, true, "Ótima apresentação"]);
  const doc = await prisma.documentEvaluation.findFirst({ where: { submissionId, teacherId: id.paula } });
  assert.deepEqual([Number(doc.score), doc.complete, doc.feedback], [8, true, "Documento bem organizado"]);

  // O aluno vê sem publicação nem ação do administrador.
  const x = await mine("ana");
  const p = teacher(x.presentation, "Paula Professora");
  assert.deepEqual([p.status, p.grade, p.comment], ["DONE", 9, "Ótima apresentação"]);
  assert.ok(p.evaluatedAt);
  assert.deepEqual(p.criteria.map(c => [c.title, c.score]), [["Oratória", 9], ["Domínio", 9]]);
  const d = teacher(x.documents, "Paula Professora");
  assert.deepEqual([d.status, d.grade, d.comment, d.criteria[0].comment], ["DONE", 8, "Documento bem organizado", "Boa estrutura"]);
  assert.equal(x.published, null);
});

test("trabalho com correção parcial fica 'em correção' e o professor que falta não vira zero", async () => {
  const x = await mine("ana");
  assert.equal(x.documents.stage, "IN_PROGRESS");
  assert.equal(x.presentation.stage, "IN_PROGRESS");
  assert.equal(teacher(x.presentation, "Raul Professor").status, "PENDING");
  assert.equal(teacher(x.presentation, "Raul Professor").grade, undefined);
  assert.deepEqual([x.presentation.average, x.presentation.partial, x.presentation.done, x.presentation.total], [9, true, 1, 2]);
});

test("avaliação não finalizada aparece em andamento, sem nota e fora da média", async () => {
  assert.equal((await present("raul", "ana", [2, null], "rascunho")).status, 200);
  const x = await mine("ana");
  const r = teacher(x.presentation, "Raul Professor");
  assert.deepEqual([r.status, r.grade, r.comment], ["IN_PROGRESS", undefined, undefined]);
  assert.equal(x.presentation.average, 9);
  assert.equal(x.presentation.stage, "IN_PROGRESS");
});

test("média individual recalculada quando o segundo professor conclui; corrigido deixa de ser pendente", async () => {
  await present("raul", "ana", [7, 7], "Pode melhorar a postura");
  await u.raul.put(`/api/teacher/submissions/${submissionId}/document-evaluation`, { scores: [{ criterionId: docCriterion, score: 6 }], feedback: "Faltou bibliografia" });
  const x = await mine("ana");
  assert.deepEqual([x.presentation.stage, x.presentation.average, x.presentation.partial], ["DONE", 8, false]);
  assert.deepEqual([x.documents.stage, x.documents.average], ["DONE", 7]);
  assert.equal((await evaluations("ana")).summary.individualAverage, 8);

  // Meu desempenho usa a mesma situação real.
  const perf = (await u.ana.get("/api/student/performance")).data.activities.find(a => a.activity.id === activity);
  assert.equal(perf.evaluations.documents.stage, "DONE");
  assert.equal(perf.evaluations.presentation.stage, "DONE");
});

test("colega do grupo: vê os documentos do grupo, mas não a nota nem as observações da apresentação dos outros", async () => {
  const x = await mine("bia");
  assert.equal(x.documents.average, 7);
  assert.equal(x.presentation.stage, "AWAITING");
  assert.ok(x.presentation.teachers.every(t => t.status === "PENDING"));
  const raw = JSON.stringify(await evaluations("bia"));
  for (const t of ["Ótima apresentação", "Pode melhorar a postura", id.ana]) assert.ok(!raw.includes(t), `vazou: ${t}`);
  // Aluno de outro grupo não vê nada do Grupo Um.
  const other = JSON.stringify(await evaluations("caio"));
  for (const t of ["Documento bem organizado", "Faltou bibliografia", "Ótima apresentação"]) assert.ok(!other.includes(t), `vazou: ${t}`);
});

test("aluno não acessa notas de outro nem altera notas", async () => {
  assert.equal((await u.bia.get(`/api/student/evaluations?studentId=${id.ana}`)).status, 403);
  assert.equal((await u.caio.get(`/api/student/evaluations?groupId=${id.g1}`)).status, 403);
  assert.equal((await u.ana.put(`/api/teacher/presentation/activities/${activity}/students/${id.ana}`, { scores: criteria.map(c => ({ criterionId: c.id, score: 10 })) })).status, 403);
  assert.equal((await u.ana.put(`/api/teacher/submissions/${submissionId}/document-evaluation`, { scores: [{ criterionId: docCriterion, score: 10 }] })).status, 403);
  assert.equal((await u.paula.get("/api/student/evaluations")).status, 403);
  assert.equal((await (await login()).get("/api/student/evaluations")).status, 401);
  const after = await prisma.presentationEvaluation.findFirst({ where: { studentId: id.ana, teacherId: id.paula } });
  assert.equal(Number(after.score), 18);
});

test("resposta nunca fica em cache e mostra a mudança na hora", async () => {
  const res = await fetch(`${(await import("./helpers.js")).baseUrl()}/api/student/evaluations`, { headers: { Authorization: `Bearer ${(await (await fetch(`${(await import("./helpers.js")).baseUrl()}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "ana@teste.dev", password: PASS }) })).json()).data.token}` } });
  assert.match(res.headers.get("cache-control") || "", /no-store/);
  await present("paula", "ana", [10, 10], "Revisada");
  assert.equal(teacher((await mine("ana")).presentation, "Paula Professora").grade, 10);
  assert.equal((await mine("ana")).presentation.average, 8.5);
});

test("publicação aparece como etapa separada", async () => {
  const r = await u.paula.post(`/api/teacher/activities/${activity}/publish-all`);
  assert.equal(r.status, 200, r.message);
  const x = await mine("ana");
  assert.ok(x.published?.at);
  assert.ok((await u.ana.get(`/api/student/grades/${x.published.resultId}`)).status === 200);
  assert.equal((await u.bia.get(`/api/student/grades/${x.published.resultId}`)).status, 403);
});

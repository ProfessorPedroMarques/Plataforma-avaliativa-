// =====================================================================
// RELATÓRIO DE NOTAS EM PDF (ADMIN)
// Os números vêm do consolidationService (os mesmos da tela, lidos do banco na hora);
// aqui só há montagem do documento. Nenhuma fórmula deve ser escrita neste arquivo.
// =====================================================================
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { overview } from "./consolidationService.js";

const LOGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "img", "logo-pei-ary-gomes-tela.png");
const INSTITUTION = "E.E. Coronel Ary Gomes";
const PROGRAM = "Programa Ensino Integral";
const COLOR = { purple: "#3A2160", yellow: "#F0A830", text: "#1B1722", muted: "#5E5869", line: "#DEDBE5", head: "#F4F0F9", warn: "#9A6200" };
const MARGIN = 40;

const grade = (n) => (n === null || n === undefined ? "Pendente" : Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const plain = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
// O servidor de produção roda em UTC: fixa o horário da escola.
const dateTime = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const slug = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60) || "relatorio";
const STATUS = { PENDING: "Pendente", READY: "Pronta para publicar", PUBLISHED: "Publicada", OUTDATED: "Desatualizada" };

async function load({ activityId, groupId, studentId }) {
  if (!studentId) {
    const data = await overview({ activityId, groupId });
    if (!groupId) return { data, scope: "geral", name: "geral" };
    const group = data.activities.flatMap(a => a.groups)[0];
    return { data, scope: "grupo", name: group.name };
  }
  const member = await prisma.groupMember.findFirst({ where: { studentId, ...(groupId ? { groupId } : {}) }, orderBy: { joinedAt: "desc" }, include: { student: { include: { user: { select: { name: true } } } } } });
  if (!member) throw new HttpError(404, "Aluno não encontrado ou sem grupo.");
  return { data: await overview({ activityId, groupId: member.groupId }), scope: "aluno", name: member.student.user.name, studentId };
}

export async function buildGradesReport(filter = {}) {
  const { data, scope, name, studentId } = await load(filter);
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true, info: { Title: "Relatório de consolidação de notas", Author: INSTITUTION } });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  const finished = new Promise((resolve, reject) => { doc.on("end", resolve); doc.on("error", reject); });
  const generatedAt = dateTime(new Date());
  render(doc, { data, scope, name, studentId, generatedAt });
  doc.end();
  await finished;
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  return { buffer: Buffer.concat(chunks), filename: `notas-${scope === "geral" ? "geral" : `${scope}-${slug(name)}`}-${day}.pdf`, scope };
}

// Formato compacto: sem capa, uma tabela por grupo e uma linha por aluno, com as mesmas colunas
// em todos os grupos da atividade. A memória de cálculo detalhada sai só nos PDFs de grupo e de aluno.
function render(doc, { data, scope, name, studentId, generatedAt }) {
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - 18;
  const newPage = () => { doc.addPage(); doc.y = MARGIN + 12; };
  const room = (h) => { if (doc.y + h > bottom()) newPage(); };
  const font = (bold, size) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
  const text = (t, { size = 8.5, color = COLOR.text, bold = false, gap = 3 } = {}) => {
    font(bold, size);
    room(doc.heightOfString(t, { width }));
    doc.fillColor(color).text(t, MARGIN, doc.y, { width });
    doc.y += gap;
  };
  // Encolhe o texto até caber em uma linha (nomes compridos não aumentam a altura da tabela).
  const oneLine = (t, w, bold, size) => {
    font(bold, size);
    if (doc.widthOfString(t) <= w) return t;
    let s = t;
    while (s.length > 1 && doc.widthOfString(`${s}…`) > w) s = s.slice(0, -1);
    return `${s.trimEnd()}…`;
  };
  const ROW = 15, PAD = 4;
  const short = (n) => n === null ? "-" : grade(n);
  const row = (cols, cells, { head = false } = {}) => {
    const y = doc.y;
    if (head) doc.rect(MARGIN, y, width, ROW).fill(COLOR.head);
    let x = MARGIN;
    cells.forEach((c, i) => {
      const bold = head || cols[i].bold, w = cols[i].w * width;
      const t = oneLine(String(c), w - PAD * 2, bold, 8.5);
      doc.fillColor(head ? COLOR.purple : c === "Pendente" ? COLOR.warn : COLOR.text)
        .text(t, x + PAD, y + 4, { width: w - PAD * 2 + 1, align: cols[i].align || "left", lineBreak: false });
      x += w;
    });
    doc.moveTo(MARGIN, y + ROW).lineTo(MARGIN + width, y + ROW).lineWidth(0.5).strokeColor(COLOR.line).stroke();
    doc.y = y + ROW;
  };

  const { activities, summary, rule, ruleText } = data;
  const detailed = scope !== "geral";

  // ------------------------------ Título ------------------------------
  doc.rect(0, 0, doc.page.width, 8).fill(COLOR.purple).rect(0, 8, doc.page.width, 3).fill(COLOR.yellow);
  doc.image(LOGO, MARGIN, 24, { fit: [88, 46] });
  font(true, 15).fillColor(COLOR.purple).text("Relatório de consolidação de notas", MARGIN + 102, 27, { width: width - 102 });
  font(false, 9).fillColor(COLOR.muted)
    .text(`${scope === "geral" ? "Todos os grupos" : scope === "grupo" ? `Grupo: ${name}` : `Aluno: ${name}`} · ${INSTITUTION} · ${PROGRAM}`, MARGIN + 102, 46, { width: width - 102 })
    .text([activities[0]?.activity.className, activities[0] && activities[0].activity.schoolYear].filter(Boolean).join(" · ") || "Desenvolvimento de Sistemas", MARGIN + 102, 58, { width: width - 102 });
  doc.y = 82;
  if (scope === "geral") {
    text(`${summary.groups} grupo(s) · ${summary.students} aluno(s) · ${summary.teachers} professor(es) · ${summary.evaluationsDone} avaliação(ões) concluída(s) · ${summary.evaluationsPending} pendente(s)`, { bold: true, gap: 4 });
  }
  if (!rule) text("Regra de cálculo ainda não confirmada pelo administrador: a nota do grupo e a nota final aparecem como pendentes.", { color: COLOR.warn });
  else text(`${ruleText.group}. ${ruleText.individual}. Regra confirmada por ${rule.confirmedBy} em ${dateTime(rule.confirmedAt)}.`, { size: 8, color: COLOR.muted });
  text("Notas de 0 a 10, com 2 casas decimais. Colunas com nome de professor: nota dada ao aluno na apresentação. Traço (-) indica avaliação ainda não lançada, que não conta como zero.", { size: 8, color: COLOR.muted, gap: 2 });

  // No PDF geral, atividade sem nenhuma avaliação não ocupa espaço: é só citada no fim.
  const started = (a) => a.groups.some(g => g.documents.grade !== null || g.presentation.count);
  const shown = detailed ? activities : activities.filter(started);
  const empty = activities.filter(a => !shown.includes(a));
  if (!activities.length) text("Não há atividades em grupo para apresentar.");

  for (const { activity, groups } of shown) {
    room(60);
    doc.y += 8;
    text(activity.title, { size: 12, color: COLOR.purple, bold: true, gap: 4 });
    if (!groups.length) { text("Nenhum grupo cadastrado."); continue; }

    // Uma coluna por professor da banca, igual em todos os grupos.
    const all = groups.flatMap(g => g.students);
    const full = [...new Set([...activity.teachers.filter(t => t.presentation).map(t => t.name), ...all.flatMap(s => s.evaluations.map(e => e.teacher))])];
    const firsts = full.map(n => n.split(" ")[0]);
    const label = (n, i) => firsts.filter(f => f === firsts[i]).length > 1 ? `${firsts[i]} ${n.split(" ").slice(-1)[0]}` : firsts[i];
    const wide = full.length <= 6; // com muitos professores, as notas vão em uma coluna só
    const fixed = [0.11, 0.11, 0.11], nameW = wide ? Math.max(0.22, 0.4 - full.length * 0.04) : 0.24;
    const rest = 1 - nameW - fixed.reduce((a, b) => a + b, 0);
    const cols = [{ w: nameW }, ...(wide ? full.map(() => ({ w: rest / full.length, align: "right" })) : [{ w: rest }]),
      { w: fixed[0], align: "right" }, { w: fixed[1], align: "right" }, { w: fixed[2], align: "right", bold: true }];
    if (!full.length) cols[0].w = nameW + rest;
    const head = ["Aluno", ...(wide ? full.map(label) : ["Notas dos professores"]), "Média indiv.", "Nota grupo", "Nota final"];

    for (const g of groups) {
      const students = studentId ? g.students.filter(s => s.id === studentId) : g.students;
      // Grupo sem nenhuma apresentação avaliada: no geral, a linha de situação já diz tudo.
      const list = detailed || g.presentation.count ? students : [];
      room(34 + (list.length ? ROW * (Math.min(list.length, 5) + 1) : 0));
      // Faixa do grupo: situação e notas do grupo em uma linha.
      const y = doc.y;
      font(true, 9.5).fillColor(COLOR.text).text(oneLine(g.name, width * 0.3, true, 9.5), MARGIN, y + 3, { width: width * 0.32, lineBreak: false });
      const status = [`Documentos ${grade(g.documents.grade)}`, `Apresentação ${grade(g.presentation.grade)}`, `Nota do grupo ${grade(g.groupGrade)}`,
        g.status !== "PENDING" && `${STATUS[g.status]}${g.published ? ` (versão ${g.published.version})` : ""}`].filter(Boolean).join(" · ");
      const line = oneLine(status, width * 0.69, false, 8.5);
      doc.fillColor(COLOR.muted).text(line, MARGIN + width * 0.3, y + 4, { width: width * 0.7, align: "right", lineBreak: false });
      doc.y = y + 17;
      if (!students.length) { text("O grupo não tem integrantes.", { color: COLOR.muted, gap: 8 }); continue; }
      if (list.length) row(cols, head, { head: true });
      for (const s of list) {
        if (doc.y + ROW > bottom()) { newPage(); row(cols, head, { head: true }); }
        const by = new Map(s.evaluations.map(e => [e.teacher, e.grade]));
        const marks = wide ? full.map(n => by.has(n) ? grade(by.get(n)) : "-") : [s.evaluations.map(e => grade(e.grade)).join(" · ") || "-"];
        row(cols, [s.name, ...marks, short(s.average), short(g.groupGrade), grade(s.finalGrade)]);
      }
      doc.y += 3;
      if (g.status === "OUTDATED") text("As notas mudaram depois da última publicação; os alunos ainda veem a versão publicada.", { size: 8, color: COLOR.warn });
      const pending = pendingText(g, studentId);
      if (pending) text(pending, { size: 8, color: COLOR.warn });
      if (detailed) memory(g, students);
      doc.y += 5;
    }
  }
  if (empty.length) { doc.y += 4; text(`Sem avaliações lançadas: ${empty.map(a => a.activity.title).join(", ")}.`, { size: 8, color: COLOR.muted }); }

  function memory(g, students) {
    const d = g.documents, p = g.presentation, small = { size: 8, gap: 2 };
    if (d.grade === null && !p.count) return;
    room(40);
    text("Memória de cálculo", { size: 8.5, bold: true, color: COLOR.purple, gap: 2 });
    if (d.evaluations.length) text(`Documentos: ${d.evaluations.map(e => `${e.teacher} ${plain(e.score)} de ${plain(e.max)}`).join("; ")}. Média de ${plain(d.points)} em ${plain(d.max)} = ${grade(d.grade)}.`, small);
    else if (d.grade !== null) text(`Documentos: ${plain(d.points)} de ${plain(d.max)} pontos = ${grade(d.grade)} (nota anterior ao registro por professor).`, small);
    if (p.count) text(`Apresentação do grupo: média de ${p.count} avaliação(ões) individual(is) = ${grade(p.grade)}.`, small);
    if (g.groupGrade !== null) {
      const [wd, wp] = rule.groupFormula === "WEIGHTS" ? [rule.documentWeight, rule.presentationWeight] : [d.max, p.max];
      text(`Nota do grupo: (${grade(d.grade)} × ${plain(wd)} + ${grade(p.grade)} × ${plain(wp)}) ÷ ${plain(wd + wp)} = ${grade(g.groupGrade)}.`, small);
    }
    for (const s of students) {
      if (!s.evaluations.length) continue;
      let line = `${s.name}: média individual (${s.evaluations.map(e => grade(e.grade)).join(" + ")}) ÷ ${s.evaluations.length} = ${grade(s.average)}`;
      if (s.finalGrade !== null) line += rule.individualFormula === "GROUP_AVERAGE" ? `; nota final (${grade(s.average)} + ${grade(g.groupGrade)}) ÷ 2 = ${grade(s.finalGrade)}` : `; nota final pela média por pontos da plataforma = ${grade(s.finalGrade)}`;
      text(`${line}.`, small);
    }
  }

  // ------------------------------ Rodapé ------------------------------
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // permite escrever no rodapé sem criar página
    const y = doc.page.height - MARGIN + 4;
    if (i > 0) doc.rect(0, 0, doc.page.width, 8).fill(COLOR.purple).rect(0, 8, doc.page.width, 3).fill(COLOR.yellow);
    font(false, 8).fillColor(COLOR.muted)
      .text(`${INSTITUTION} · Gerado em ${generatedAt} (horário de Brasília)`, MARGIN, y, { width: width * 0.7, lineBreak: false })
      .text(`Página ${i + 1} de ${count}`, MARGIN + width * 0.7, y, { width: width * 0.3, align: "right", lineBreak: false });
  }
}

// Pendências do grupo em uma frase. No relatório de um aluno, não cita as dos colegas.
function pendingText(g, studentId) {
  const parts = [];
  if (!g.documents.complete) {
    parts.push(g.documents.pendingTeachers.length ? `documentos (${g.documents.pendingTeachers.join(", ")})`
      : g.documents.grade === null ? "documentos (ninguém avaliou)" : "documentos (nota diferente entre os integrantes: um professor precisa salvar novamente)");
  }
  const mine = studentId ? g.students.filter(s => s.id === studentId) : g.students;
  const by = new Map();
  for (const s of mine) for (const t of s.pendingTeachers) by.set(t, (by.get(t) || 0) + 1);
  if (by.size) parts.push(`apresentação (${[...by].map(([t, n]) => studentId ? t : `${t}: ${n} aluno(s)`).join(", ")})`);
  else if (mine.some(s => !s.complete)) parts.push("apresentação (ninguém avaliou)");
  if (studentId && g.students.some(s => s.id !== studentId && !s.complete)) parts.push("avaliações de outros integrantes do grupo");
  return parts.length ? `Falta: ${parts.join("; ")}.` : "";
}

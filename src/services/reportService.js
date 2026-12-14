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
const MARGIN = 46;

const grade = (n) => (n === null || n === undefined ? "Pendente" : Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const plain = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
// O servidor de produção roda em UTC: fixa o horário da escola.
const dateTime = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const slug = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60) || "relatorio";
const STATUS = { PENDING: "Pendente", READY: "Pronta para publicar", PUBLISHED: "Publicada", OUTDATED: "Publicada (desatualizada)" };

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

function render(doc, { data, scope, name, studentId, generatedAt }) {
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - 26;
  const room = (h) => { if (doc.y + h > bottom()) newPage(); };
  const newPage = () => { doc.addPage(); doc.y = MARGIN + 34; };
  const text = (t, { size = 10, color = COLOR.text, bold = false, gap = 4, indent = 0 } = {}) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
    room(Math.min(doc.heightOfString(t, { width: width - indent }), 200));
    doc.fillColor(color).text(t, MARGIN + indent, doc.y, { width: width - indent });
    doc.y += gap;
  };
  const title = (t, keep = 90) => { room(keep); doc.y += 8; text(t, { size: 14, color: COLOR.purple, bold: true, gap: 6 }); };
  const subtitle = (t, keep = 70) => { room(keep); doc.y += 6; text(t, { size: 11, color: COLOR.purple, bold: true, gap: 4 }); };

  // cols: [{ label, w (fração), align }]; rows: matriz de textos. Repete o cabeçalho ao quebrar a página.
  const table = (cols, rows, { boldLast = false } = {}) => {
    const widths = cols.map(c => c.w * width), pad = 5;
    const line = (cells, head) => {
      doc.fontSize(9);
      const font = (i) => head || (boldLast && i === cells.length - 1) ? "Helvetica-Bold" : "Helvetica";
      const h = Math.max(...cells.map((c, i) => doc.font(font(i)).heightOfString(String(c), { width: widths[i] - pad * 2 }))) + pad * 2;
      if (doc.y + h > bottom()) { newPage(); if (!head) line(cols.map(c => c.label), true); }
      const y = doc.y;
      if (head) doc.rect(MARGIN, y, width, h).fill(COLOR.head);
      let x = MARGIN;
      cells.forEach((c, i) => {
        doc.font(font(i)).fillColor(head ? COLOR.purple : c === "Pendente" ? COLOR.warn : COLOR.text)
          .text(String(c), x + pad, y + pad, { width: widths[i] - pad * 2, align: cols[i].align || "left" });
        x += widths[i];
      });
      doc.moveTo(MARGIN, y + h).lineTo(MARGIN + width, y + h).lineWidth(0.5).strokeColor(COLOR.line).stroke();
      doc.y = y + h;
    };
    line(cols.map(c => c.label), true);
    rows.forEach(r => line(r, false));
    doc.y += 8;
  };

  const { activities, summary, rule, ruleText, rounding } = data;
  const first = activities[0]?.activity;

  // ------------------------------ Capa ------------------------------
  doc.rect(0, 0, doc.page.width, 12).fill(COLOR.purple).rect(0, 12, doc.page.width, 4).fill(COLOR.yellow);
  doc.image(LOGO, (doc.page.width - 190) / 2, 92, { width: 190 });
  doc.y = 300;
  const center = (t, size, color, bold, gap) => { doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color).text(t, MARGIN, doc.y, { width, align: "center" }); doc.y += gap; };
  center("Relatório de consolidação de notas", 24, COLOR.purple, true, 6);
  center(scope === "geral" ? "Todos os grupos" : scope === "grupo" ? `Grupo: ${name}` : `Aluno: ${name}`, 13, COLOR.muted, false, 34);
  const evaluators = new Map();
  for (const a of activities) for (const t of a.activity.teachers) {
    const e = evaluators.get(t.name) || { documents: false, presentation: false };
    evaluators.set(t.name, { documents: e.documents || t.documents, presentation: e.presentation || t.presentation });
  }
  const role = (e) => [e.documents && "documentos", e.presentation && "apresentação"].filter(Boolean).join(" e ");
  const cover = [
    ["Instituição", `${INSTITUTION} · ${PROGRAM}`],
    ["Curso", first?.className || "Desenvolvimento de Sistemas"],
    ["Período letivo", first?.schoolYear || "Não informado"],
    ["Atividades", activities.map(a => a.activity.title).join(", ") || "Nenhuma atividade em grupo"],
    ["Professores avaliadores", [...evaluators].map(([n, e]) => `${n} (${role(e)})`).join("; ") || "Nenhum professor atribuído"],
    ["Gerado em", `${generatedAt} (horário de Brasília)`]
  ];
  for (const [label, value] of cover) {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(COLOR.purple).text(label, MARGIN + 30, y, { width: 140 });
    const after = doc.y;
    doc.font("Helvetica").fillColor(COLOR.text).text(value, MARGIN + 176, y, { width: width - 206 });
    doc.y = Math.max(after, doc.y) + 9;
  }

  // ------------------------------ Resumo ------------------------------
  newPage();
  title("Resumo geral");
  table([{ label: "Indicador", w: 0.75 }, { label: "Quantidade", w: 0.25, align: "right" }], [
    ["Grupos", summary.groups], ["Alunos em grupos", summary.students], ["Professores avaliadores", summary.teachers],
    ["Avaliações concluídas", summary.evaluationsDone], ["Avaliações pendentes", summary.evaluationsPending]
  ]);
  text("Cada avaliação corresponde a um professor avaliando os documentos de um grupo ou a apresentação de um aluno.", { size: 8.5, color: COLOR.muted, gap: 8 });

  title("Regra de cálculo");
  if (!rule) text("A regra de consolidação ainda não foi confirmada pelo administrador. Por isso, a nota geral do grupo e a nota final individual aparecem como pendentes.", { color: COLOR.warn });
  else {
    text(ruleText.group); text(ruleText.individual);
    text(`Regra confirmada por ${rule.confirmedBy} em ${dateTime(rule.confirmedAt)}.`, { size: 9, color: COLOR.muted });
  }
  text("Nota documental = média dos pontos dados pelos professores ÷ pontuação máxima × 10. Nota de apresentação do grupo = média das avaliações individuais válidas dos integrantes.", {});
  text(rounding, { size: 9, color: COLOR.muted });
  text("Somente avaliações concluídas entram nas médias. Avaliações pendentes não contam como zero.", { size: 9, color: COLOR.muted });

  if (!activities.length) text("Não há atividades em grupo para apresentar.");

  for (const { activity, groups } of activities) {
    newPage();
    title(`Atividade: ${activity.title}`);
    subtitle("Notas por grupo");
    if (!groups.length) { text("Nenhum grupo cadastrado."); continue; }
    table([{ label: "Grupo", w: 0.18 }, { label: "Integrantes", w: 0.34 }, { label: "Nota documental", w: 0.16, align: "right" }, { label: "Nota apresentação", w: 0.16, align: "right" }, { label: "Nota geral do grupo", w: 0.16, align: "right" }],
      groups.map(g => [g.name, g.students.map(s => s.name).join(", ") || "Sem integrantes", grade(g.documents.grade), grade(g.presentation.grade), grade(g.groupGrade)]), { boldLast: true });

    for (const g of groups) {
      const students = studentId ? g.students.filter(s => s.id === studentId) : g.students;
      title(`Grupo: ${g.name}`, 130);
      text(`Situação: ${STATUS[g.status]}${g.published ? `, versão ${g.published.version} de ${dateTime(g.published.at)}` : ""}.`, { size: 9, color: COLOR.muted });
      if (g.status === "OUTDATED") text("As notas mudaram depois da última publicação. Este relatório traz os valores atuais do banco; os alunos ainda veem a versão publicada.", { size: 9, color: COLOR.warn });

      subtitle("Avaliações individuais por aluno");
      const rows = students.flatMap(s => [
        ...s.evaluations.map(e => [s.name, e.teacher, grade(e.grade)]), ...s.pendingTeachers.map(t => [s.name, t, "Pendente"]),
        ...(!s.evaluations.length && !s.pendingTeachers.length ? [[s.name, "Nenhum professor", "Pendente"]] : [])
      ]);
      if (rows.length) table([{ label: "Aluno", w: 0.4 }, { label: "Professor", w: 0.38 }, { label: "Nota individual", w: 0.22, align: "right" }], rows);
      else text("O grupo não tem integrantes.");

      if (students.length) {
        subtitle("Consolidação individual");
        table([{ label: "Aluno", w: 0.34 }, { label: "Média individual dos professores", w: 0.24, align: "right" }, { label: "Nota do grupo", w: 0.2, align: "right" }, { label: "Nota final individual", w: 0.22, align: "right" }],
          students.map(s => [s.name, grade(s.average), grade(g.groupGrade), grade(s.finalGrade)]), { boldLast: true });
      }

      subtitle("Memória de cálculo");
      const d = g.documents, p = g.presentation, small = { size: 9, gap: 3 };
      if (d.evaluations.length) text(`Documentos: ${d.evaluations.map(e => `${e.teacher} ${plain(e.score)} de ${plain(e.max)}`).join("; ")}. ${d.evaluations.length} avaliação(ões) válida(s), média de ${plain(d.points)} ponto(s) em ${plain(d.max)} = ${grade(d.grade)}.`, small);
      else if (d.grade !== null) text(`Documentos: ${plain(d.points)} de ${plain(d.max)} pontos = ${grade(d.grade)} (nota anterior ao registro por professor).`, small);
      if (p.count) text(`Apresentação do grupo: média de ${p.count} avaliação(ões) individual(is) válida(s) = ${grade(p.grade)}.`, small);
      if (g.groupGrade !== null) {
        const [wd, wp] = rule.groupFormula === "WEIGHTS" ? [rule.documentWeight, rule.presentationWeight] : [d.max, p.max];
        text(`Nota geral do grupo: (${grade(d.grade)} × ${plain(wd)} + ${grade(p.grade)} × ${plain(wp)}) ÷ ${plain(wd + wp)} = ${grade(g.groupGrade)}.`, small);
      }
      for (const s of students) {
        if (!s.evaluations.length) continue;
        const list = s.evaluations.map(e => grade(e.grade)).join(" + ");
        let line = `${s.name}: média individual (${list}) ÷ ${s.evaluations.length} = ${grade(s.average)}`;
        if (s.finalGrade !== null) line += rule.individualFormula === "GROUP_AVERAGE" ? `; nota final (${grade(s.average)} + ${grade(g.groupGrade)}) ÷ 2 = ${grade(s.finalGrade)}` : `; nota final pela regra original da plataforma = ${grade(s.finalGrade)}`;
        text(`${line}.`, small);
      }
      // No relatório de um aluno, não cita pendências nominais dos colegas.
      const others = studentId ? g.students.filter(s => s.id !== studentId).map(s => `${s.name}: `) : [];
      const pending = g.pending.filter(t => !others.some(o => t.startsWith(o)));
      if (pending.length < g.pending.length) pending.push("Há avaliações pendentes de outros integrantes do grupo.");
      if (pending.length) { text("Componentes pendentes", { size: 9, bold: true, color: COLOR.warn, gap: 2 }); pending.forEach(t => text(`• ${t}`, { size: 9, gap: 2, indent: 8 })); }
    }
  }

  // ------------------------ Cabeçalho e rodapé ------------------------
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // permite escrever no rodapé sem criar página
    const y = doc.page.height - MARGIN;
    if (i > 0) {
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(COLOR.purple).text(INSTITUTION, MARGIN, 28, { width: width / 2, lineBreak: false });
      doc.font("Helvetica").fillColor(COLOR.muted).text("Relatório de consolidação de notas", MARGIN + width / 2, 28, { width: width / 2, align: "right", lineBreak: false });
      doc.moveTo(MARGIN, 44).lineTo(MARGIN + width, 44).lineWidth(1).strokeColor(COLOR.yellow).stroke();
    }
    doc.font("Helvetica").fontSize(8.5).fillColor(COLOR.muted)
      .text(`Gerado em ${generatedAt}`, MARGIN, y, { width: width / 2, lineBreak: false })
      .text(`Página ${i + 1} de ${count}`, MARGIN + width / 2, y, { width: width / 2, align: "right", lineBreak: false });
  }
}

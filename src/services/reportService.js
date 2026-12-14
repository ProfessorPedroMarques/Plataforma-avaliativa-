// =====================================================================
// RELATÓRIO FINAL DE NOTAS EM PDF (ADMIN)
// Os números vêm do consolidationService (os mesmos da tela, lidos do banco na hora);
// aqui só há montagem do documento. Nenhuma fórmula deve ser escrita neste arquivo.
// =====================================================================
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";
import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";
import { overview, finalSummary } from "./consolidationService.js";

const LOGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "img", "logo-pei-ary-gomes-tela.png");
const INSTITUTION = "E.E. Coronel Ary Gomes";
const PROGRAM = "Programa Ensino Integral";
const COLOR = { purple: "#3A2160", yellow: "#F0A830", text: "#1B1722", muted: "#5E5869", line: "#DEDBE5", head: "#F4F0F9", warn: "#9A6200" };
const MARGIN = 40;

const grade = (n) => (n === null || n === undefined ? "Pendente" : Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
// O servidor de produção roda em UTC: fixa o horário da escola.
const dateTime = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const slug = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60) || "relatorio";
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
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true, info: { Title: "Relatório final de notas", Author: INSTITUTION } });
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

// Só o resultado: média final de cada aluno e nota geral do grupo (documentação).
// O detalhamento por professor e a memória de cálculo ficam na tela do administrador.
function render(doc, { data, scope, name, studentId, generatedAt }) {
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - 14;
  const bar = () => doc.rect(0, 0, doc.page.width, 8).fill(COLOR.purple).rect(0, 8, doc.page.width, 3).fill(COLOR.yellow);
  const newPage = () => { doc.addPage(); bar(); doc.y = MARGIN; };
  const font = (bold, size) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
  // Encolhe o texto até caber em uma linha.
  const oneLine = (t, w) => {
    if (doc.widthOfString(t) <= w) return t;
    let s = t;
    while (s.length > 1 && doc.widthOfString(`${s}…`) > w) s = s.slice(0, -1);
    return `${s.trimEnd()}…`;
  };
  const ROW = 18, BAND = 24, GRADE = 90;
  const value = (x) => `${grade(x.grade)}${x.partial ? " *" : ""}`;

  const { activities } = data;
  const groups = finalSummary(activities);
  const visible = (g) => studentId ? g.students.filter(s => s.id === studentId) : g.students;

  // ------------------------------ Título ------------------------------
  bar();
  doc.image(LOGO, MARGIN, 24, { fit: [88, 46] });
  font(true, 16).fillColor(COLOR.purple).text("Relatório final de notas", MARGIN + 102, 27, { width: width - 102 });
  font(false, 9).fillColor(COLOR.muted)
    .text(`${scope === "geral" ? "Todos os grupos" : scope === "grupo" ? `Grupo: ${name}` : `Aluno: ${name}`} · ${INSTITUTION} · ${PROGRAM}`, MARGIN + 102, 47, { width: width - 102 })
    .text([activities[0]?.activity.className, activities[0]?.activity.schoolYear].filter(Boolean).join(" · ") || "Desenvolvimento de Sistemas", MARGIN + 102, 59, { width: width - 102 });
  doc.y = 84;

  // ------------------------------ Grupos ------------------------------
  const band = (g, again) => {
    const y = doc.y;
    doc.rect(MARGIN, y, width, BAND).fill(COLOR.head);
    font(true, 11).fillColor(COLOR.purple).text(oneLine(`${g.name}${again ? " (continuação)" : ""}`, width * 0.45), MARGIN + 8, y + 7, { lineBreak: false });
    font(true, 10).text(`Nota geral do grupo (documentação): ${value(g)}`, MARGIN + width * 0.45, y + 7.5, { width: width * 0.55 - 8, align: "right", lineBreak: false });
    doc.y = y + BAND;
  };
  const header = () => {
    const y = doc.y;
    font(true, 8.5).fillColor(COLOR.muted).text("Aluno", MARGIN + 8, y + 5, { lineBreak: false })
      .text("Média final", MARGIN + width - GRADE - 8, y + 5, { width: GRADE, align: "right", lineBreak: false });
    doc.y = y + ROW - 2;
  };
  if (!groups.length) font(false, 10).fillColor(COLOR.text).text("Não há grupos para apresentar.", MARGIN, doc.y);
  for (const g of groups) {
    const students = visible(g);
    if (doc.y + BAND + ROW * (Math.min(students.length, 6) + 1) > bottom()) newPage();
    band(g);
    if (students.length) header();
    for (const s of students) {
      if (doc.y + ROW > bottom()) { newPage(); band(g, true); header(); }
      const y = doc.y;
      font(false, 10).fillColor(COLOR.text).text(oneLine(s.name, width - GRADE - 30), MARGIN + 8, y + 5, { lineBreak: false });
      font(true, 10).fillColor(s.grade === null ? COLOR.warn : COLOR.text).text(value(s), MARGIN + width - GRADE - 8, y + 5, { width: GRADE, align: "right", lineBreak: false });
      doc.moveTo(MARGIN, y + ROW).lineTo(MARGIN + width, y + ROW).lineWidth(0.5).strokeColor(COLOR.line).stroke();
      doc.y = y + ROW;
    }
    doc.y += 10;
  }

  // ------------------------------ Legenda ------------------------------
  const partial = groups.some(g => g.partial || visible(g).some(s => s.partial));
  const notes = [
    "Média final do aluno = soma de todas as notas individuais recebidas dos professores ÷ quantidade de notas.",
    "Nota geral do grupo = soma de todas as notas dadas à documentação ÷ quantidade de notas. Escala de 0 a 10.",
    ...(partial ? ["* Nota parcial: ainda falta a avaliação de algum professor, que não conta como zero."] : [])
  ];
  if (doc.y + notes.length * 11 > bottom()) newPage();
  font(false, 8).fillColor(COLOR.muted);
  for (const n of notes) doc.text(n, MARGIN, doc.y, { width });

  // ------------------------------ Rodapé ------------------------------
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // permite escrever no rodapé sem criar página
    const y = doc.page.height - MARGIN + 4;
    font(false, 8).fillColor(COLOR.muted)
      .text(`Gerado em ${generatedAt} (horário de Brasília)`, MARGIN, y, { width: width * 0.7, lineBreak: false })
      .text(`Página ${i + 1} de ${count}`, MARGIN + width * 0.7, y, { width: width * 0.3, align: "right", lineBreak: false });
  }
}

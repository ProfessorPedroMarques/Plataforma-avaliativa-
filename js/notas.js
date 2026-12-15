// =====================================================================
// Telas de CONSOLIDAÇÃO DE NOTAS (carregado antes do app.js, que chama estes objetos):
//   Desempenho   → aluno: "Meu desempenho"
//   Consolidacao → admin: "Relatórios e consolidação de notas"
//   Criterios    → admin: "Critérios avaliativos"
//   Auditoria    → admin: "Auditoria"
// Nenhum cálculo é feito aqui: os valores vêm prontos e autorizados do backend.
// =====================================================================

// Nota de 0 a 10, sempre com 2 casas. Pendente aparece como "—", nunca como zero.
const nota = (n) => n === null || n === undefined ? "—" : Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Barras horizontais na escala de 0 a 10 (uma série só; o valor fica escrito ao lado).
function gradeBars(rows, label) {
  return `<div class="gbars" role="img" aria-label="${esc(label)}: ${esc(rows.map(r => `${r.label} ${nota(r.value)}`).join("; "))}">
    ${rows.map(r => `<div class="gbar ${r.strong ? "strong" : ""}" title="${esc(r.label)}: ${nota(r.value)} de 10"><span class="gl">${esc(r.label)}</span>
      <span class="gt"><i style="width:${Math.max(0, Math.min(100, Number(r.value || 0) * 10))}%"></i></span><span class="gv">${nota(r.value)}</span></div>`).join("")}
    <div class="gaxis" aria-hidden="true"><span></span><span class="gticks"><b>0</b><b>5</b><b>10</b></span><span></span></div></div>`;
}

// ============ ALUNO: MEU DESEMPENHO ============
const Desempenho = {
  activityId: null,

  async view(view, quiet) {
    await guard(async () => {
      const d = await api.stPerformance();
      const head = pageHead("Meu desempenho", "Suas notas, as notas do seu grupo e o cálculo da nota final. Seus colegas não têm acesso às suas notas individuais.");
      if (!d.group) { view.innerHTML = head + emptyBox("Você ainda não está em um grupo. Fale com o administrador.", "users"); return; }
      const groupLine = `<div class="card subtle"><div class="kv"><b>Grupo ${esc(d.group.name)}</b> · ${d.group.members.map(m => m.me ? `<b>${esc(m.name)} (você)</b>` : esc(m.name)).join(", ")}</div></div>`;
      if (!d.activities.length) { view.innerHTML = head + groupLine + emptyBox("Nenhuma atividade em grupo disponível ainda.", "folder"); return; }
      const cur = d.activities.find(a => a.activity.id === this.activityId)
        || d.activities.find(a => a.consolidated) || d.activities.find(a => a.grades) || d.activities[0];
      const final = d.activities.filter(a => a.consolidated);
      view.innerHTML = head + groupLine
        + (d.activities.length > 1 ? `<div class="nav-tabs">${d.activities.map(a => `<button class="${a === cur ? "active" : ""}" ${a === cur ? 'aria-current="true"' : ""} data-act="${a.activity.id}">${esc(a.activity.title)}</button>`).join("")}</div>` : `<h4 class="sec-h">${icon("folder", "sm")} ${esc(cur.activity.title)}</h4>`)
        + this.activity(cur)
        + (final.length > 1 ? `<div class="card"><h3>${icon("chart")} Nota final por atividade</h3>${gradeBars(final.map(a => ({ label: a.activity.title, value: a.consolidated.finalGrade, strong: a === cur })), "Nota final por atividade")}</div>` : "");
      view.querySelectorAll("[data-act]").forEach(b => b.onclick = () => { this.activityId = b.dataset.act; this.view(view); });
    }, quiet);
  },

  activity({ progress: p, grades: g, consolidated: c, history, evaluations: ev }) {
    const cards = `<div class="grid cols-4">
      ${stat("Nota final", nota(c?.finalGrade), c ? (c.underReview ? "em revisão" : `publicada em ${fmtDay(c.publishedAt)}`) : "aguardando publicação", "t-yellow")}
      ${stat("Minha média individual", nota(c ? c.individualAverage : ev?.presentation.average), c ? "publicada" : ev?.presentation.done ? `${ev.presentation.done} de ${ev.presentation.total} professor(es)${ev.presentation.partial ? " · parcial" : ""}` : "aguardando avaliação")}
      ${stat("Nota geral do grupo", nota(c?.groupGrade), c ? "documentos e apresentação" : "aguardando publicação", "t-blue")}
      ${stat("Documentos do grupo", nota(c ? c.documentGrade : ev?.documents.average), c ? `apresentação do grupo: ${nota(c.presentationGrade)}` : ev?.documents.done ? `${ev.documents.done} de ${ev.documents.total} professor(es)${ev.documents.partial ? " · parcial" : ""}` : "aguardando correção", "t-blue")}
    </div>`;
    return cards
      + (c?.underReview ? `<div style="margin-top:16px">${alertBox("warn", "<b>Nota em revisão.</b> Uma avaliação mudou depois da publicação. Valem as notas abaixo até o administrador publicar a atualização.")}</div>` : "")
      + `<div class="grid cols-2" style="margin-top:16px">${this.status(p, ev)}${c ? `<div class="card"><h3>${icon("chart")} Comparativo das notas</h3>${gradeBars([
          { label: "Documentos do grupo", value: c.documentGrade }, { label: "Apresentação do grupo", value: c.presentationGrade },
          { label: "Nota geral do grupo", value: c.groupGrade }, { label: "Minha média individual", value: c.individualAverage },
          { label: "Nota final", value: c.finalGrade, strong: true }], "Comparativo das notas")}</div>`
          : `<div class="card"><h3>${icon("award")} Nota final</h3>${emptyBox("A nota final aparece aqui quando o administrador publicar a consolidação do seu grupo.", "clock")}</div>`}</div>`
      + (c ? this.calculation(c) : "")
      + (ev ? `<div class="card"><h3>${icon("users")} Avaliação de cada professor</h3>${evalPart(ev.documents, "documents")}${evalPart(ev.presentation, "presentation")}
          ${g?.generalFeedback ? `<div class="tg-comment"><b>Comentário geral:</b> ${esc(g.generalFeedback)}</div>` : ""}</div>` : g ? this.teachers(g, c) : "")
      + this.history(history);
  },

  // Situação real de cada etapa: entregue, em correção, corrigido por todos, publicado.
  status(p, ev) {
    const row = (name, sub, state) => `<div class="list-item"><div class="info"><div class="title">${name}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div><div>${state}</div></div>`;
    const part = (x, kind) => {
      const who = x.teachers.filter(t => t.status !== "DONE").map(t => t.teacher);
      return `${x.done} de ${x.total} professor(es) concluíram${who.length && x.stage !== "AWAITING_SUBMISSION" ? ` · falta: ${esc(who.join(", "))}` : ""}`;
    };
    const docs = ev ? row("Documentos do grupo", (ev.submission?.submittedAt ? `Entregue em ${fmtDay(ev.submission.submittedAt)} · ` : "") + part(ev.documents), evalStage(ev.documents, "documents"))
      : row("Documentos do grupo", `${p.documents.done} de ${p.documents.total}`, p.documents.complete ? tag("EVALUATED", "Corrigido") : tag("WARN", "Em correção"));
    const pres = ev ? row("Minha apresentação", part(ev.presentation), evalStage(ev.presentation, "presentation"))
      : row("Minha apresentação", `${p.presentation.done} de ${p.presentation.total}`, p.presentation.complete ? tag("EVALUATED", "Avaliada") : tag("WARN", "Em avaliação"));
    return `<div class="card"><h3>${icon("checkCircle")} Situação das avaliações</h3>${docs}${pres}
      ${row("Notas publicadas pelos professores", p.released ? "" : "As notas ficam oficiais depois que todos concluírem e publicarem.", p.released ? tag("PUBLISHED", "Publicadas") : tag("DRAFT", "Ainda não publicadas"))}
      ${row("Nota final consolidada", p.consolidated ? "" : "Publicada pelo administrador.", p.consolidated ? tag("PUBLISHED", "Publicada") : tag("DRAFT", "Aguardando publicação"))}</div>`;
  },

  calculation(c) {
    const ev = c.evaluations;
    const step = (n, title, rule, calc) => `<li><span class="cn">${n}</span><div><b>${title}</b>${rule ? `<div class="cell-sub">${esc(rule)}</div>` : ""}<div class="calc">${calc}</div></div></li>`;
    return `<div class="card"><h3>${icon("criteria")} Como minha nota foi calculada</h3><ol class="steps">
      ${step(1, "Média individual", "Soma das notas que os professores deram a você ÷ quantidade de avaliações", ev.length ? `(${ev.map(e => nota(e.grade)).join(" + ")}) ÷ ${ev.length} = <b>${nota(c.individualAverage)}</b>` : `<b>${nota(c.individualAverage)}</b>`)}
      ${step(2, "Nota geral do grupo", c.ruleText?.group, `documentos ${nota(c.documentGrade)} · apresentação ${nota(c.presentationGrade)} → <b>${nota(c.groupGrade)}</b>`)}
      ${step(3, "Nota final", c.ruleText?.individual, c.individualFormula === "GROUP_AVERAGE" ? `(${nota(c.individualAverage)} + ${nota(c.groupGrade)}) ÷ 2 = <b>${nota(c.finalGrade)}</b>` : `<b>${nota(c.finalGrade)}</b>`)}
      </ol>${c.rounding ? `<p class="help">${esc(c.rounding)}</p>` : ""}</div>`;
  },

  teachers(g, c) {
    const crit = (part) => `<ul class="crit-ul">${part.criteria.map(x => `<li><span>${esc(x.title)}${x.comment ? `<span class="cell-sub" style="display:block;white-space:pre-line">${esc(x.comment)}</span>` : ""}</span><span class="nowrap"><b>${num(x.score)}</b> / ${num(x.maxPoints)}</span></li>`).join("")}</ul>${part.comment ? `<div class="tg-comment"><b>Comentário:</b> ${esc(part.comment)}</div>` : ""}`;
    if (!g.teachers.length) return "";
    return `<div class="card"><h3>${icon("users")} Avaliação de cada professor</h3>
      <div class="table-wrap"><table class="sheet tight"><thead><tr><th>Professor</th><th class="num">Documentos (0 a 10)</th><th class="num">Minha apresentação (0 a 10)</th></tr></thead><tbody>
        ${g.teachers.map(t => `<tr><td><b>${esc(t.teacher)}</b></td><td class="num">${nota(t.documents?.grade)}</td><td class="num">${nota(t.individual?.grade)}</td></tr>`).join("")}
        </tbody></table></div>
      ${g.generalFeedback ? `<div class="tg-comment"><b>Comentário geral:</b> ${esc(g.generalFeedback)}</div>` : ""}
      ${g.teachers.map(t => `<details class="fold"><summary>Critérios e comentários de ${esc(t.teacher)}</summary>
        ${t.documents ? `<div class="kv" style="margin-top:8px"><b>Documentos do grupo</b> · ${num(t.documents.score)} de ${num(t.documents.max)} pontos</div>${crit(t.documents)}` : ""}
        ${t.individual ? `<div class="kv" style="margin-top:10px"><b>Minha apresentação</b> · ${num(t.individual.score)} de ${num(t.individual.max)} pontos</div>${crit(t.individual)}` : ""}</details>`).join("")}
      ${c && g.platformGrade !== null && g.platformGrade !== c.finalGrade ? `<p class="help">A média por pontos de "Notas e feedback" (${nota(g.platformGrade)}) usa outro cálculo. A nota final da atividade é a consolidada: <b>${nota(c.finalGrade)}</b>.</p>` : ""}</div>`;
  },

  history(list) {
    if (!list.length) return "";
    return `<div class="card"><h3>${icon("history")} Histórico</h3>${list.map(h => `<div class="list-item"><div class="info"><div class="title">${esc(h.event)}</div><div class="sub">${fmtDate(h.at)}</div></div>
      ${h.after === undefined ? "" : `<div class="num-tab">${h.before === null || h.before === undefined ? "" : `${nota(h.before)} → `}<b>${nota(h.after)}</b></div>`}</div>`).join("")}</div>`;
  }
};

// ============ ADMIN: RELATÓRIOS E CONSOLIDAÇÃO ============
const CONS_STATUS = { PENDING: ["WARN", "Pendente"], READY: ["SUBMITTED", "Pronta para publicar"], PUBLISHED: ["EVALUATED", "Publicada"], OUTDATED: ["DANGER", "Desatualizada"] };

const Consolidacao = {
  activityId: "", groupId: "",

  query(extra = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ activityId: this.activityId, groupId: this.groupId, ...extra })) if (v) q.set(k, v);
    return q.size ? `?${q}` : "";
  },

  async view(view) {
    await guard(async () => {
      this._view = view;
      const [acts, groups] = await Promise.all([api.activitiesList(), api.adGroups()]);
      const groupActs = this._acts = acts.filter(a => a.mode === "GROUP" && a.status !== "ARCHIVED" && a.status !== "DRAFT");
      // Filtro salvo que não existe mais (atividade ou grupo excluído).
      if (!groupActs.some(a => a.id === this.activityId)) this.activityId = "";
      if (!groups.some(g => g.id === this.groupId)) this.groupId = "";
      const d = this._data = await api.adConsolidation(this.query());
      const opts = (list, sel, label) => list.map(x => `<option value="${x.id}" ${x.id === sel ? "selected" : ""}>${esc(x[label])}</option>`).join("");
      const s = d.summary;
      view.innerHTML = pageHead("Relatórios e consolidação de notas", "Confira as notas de cada grupo e aluno, publique a nota final e gere os relatórios em PDF. Avaliação pendente nunca conta como zero.")
        + this.duplicates(d.activities).map(([from, to]) => alertBox("warn", `<b>"${esc(from.activity.title)}" e "${esc(to.activity.title)}" parecem ser a mesma atividade.</b> Enquanto documentos e apresentação estiverem separados, as notas não podem ser publicadas. <a href="#" onclick="Consolidacao.merge('${from.activity.id}','${to.activity.id}');return false">Ver como fica unificando</a>`)).join("")
        + this.ruleCard(d)
        + `<div class="card"><div class="row">
            <div><label class="muted" for="cfa">Atividade</label><select id="cfa"><option value="">Todas as atividades em grupo</option>${opts(groupActs, this.activityId, "title")}</select></div>
            <div><label class="muted" for="cfg">Grupo</label><select id="cfg"><option value="">Todos os grupos</option>${opts(groups, this.groupId, "name")}</select></div>
            <div><button class="btn secondary block" id="cpdf">${icon("download")} ${this.groupId ? "PDF do grupo" : "PDF geral"}</button></div></div>
            ${groupActs.length > 1 ? `<div class="form-foot" style="margin-top:12px"><button class="btn sm ghost" id="cmerge">${icon("folder", "sm")} Unificar atividades duplicadas</button></div>` : ""}</div>
        <div class="grid cols-4">${stat("Grupos", s.groups)}${stat("Alunos", s.students)}${stat("Avaliações concluídas", s.evaluationsDone, `${s.teachers} professor(es)`, "t-green")}${stat("Avaliações pendentes", s.evaluationsPending, "", "t-yellow")}</div>
        ${d.activities.map(a => `<h4 class="sec-h">${icon("folder", "sm")} ${esc(a.activity.title)}</h4>${a.groups.length ? a.groups.map(g => this.groupCard(a.activity, g, d.rule)).join("") : emptyBox("Nenhum grupo nesta turma.", "users")}`).join("")
          || `<div style="margin-top:16px">${emptyBox("Nenhuma atividade em grupo aberta ou encerrada.", "folder")}</div>`}`;
      $("#cfa").onchange = (e) => { this.activityId = e.target.value; this.view(view); };
      $("#cfg").onchange = (e) => { this.groupId = e.target.value; this.view(view); };
      $("#cpdf").onclick = (e) => this.pdf(e.currentTarget, {});
      if ($("#cmerge")) $("#cmerge").onclick = () => this.merge();
    });
  },

  async pdf(btn, extra) {
    btn.disabled = true;
    try { await downloadFile(`/api/admin/reports/grades.pdf${this.query(extra)}`, "relatorio-de-notas.pdf"); } finally { btn.disabled = false; }
  },

  // Atividades com o mesmo nome (ignorando o número final, ex.: "Mvp" e "Mvp.1"): [origem, destino].
  duplicates(activities) {
    const key = (t) => t.trim().toLowerCase().replace(/[\s\d._()-]+$/, "");
    const count = (a, f) => a.groups.reduce((s, g) => s + f(g), 0);
    const published = (a) => count(a, g => (g.published ? 1 : 0) + g.students.filter(s => s.teacherPublished).length);
    const weight = (a) => [published(a), count(a, g => g.presentation.count), count(a, g => g.documents.evaluations.length)];
    const out = [];
    activities.forEach((a, i) => activities.slice(i + 1).forEach(b => {
      if (!key(a.activity.title) || key(a.activity.title) !== key(b.activity.title) || (published(a) && published(b))) return;
      const [x, y] = [weight(a), weight(b)], d = x.map((v, k) => v - y[k]).find(v => v) || 0;
      out.push(d > 0 ? [b, a] : [a, b]);
    }));
    return out;
  },

  // Move as avaliações de uma atividade para outra igual. Sempre com prévia.
  merge(from = "", to = "") {
    const opts = (sel) => `<option value="">Escolha</option>${this._acts.map(a => `<option value="${a.id}" ${a.id === sel ? "selected" : ""}>${esc(a.title)} · ${a.dueDate ? `prazo ${fmtDay(a.dueDate)}` : "sem prazo"} · criada em ${fmtDay(a.createdAt)}</option>`).join("")}`;
    openModal("Unificar atividades duplicadas", `<p class="muted">As avaliações da primeira atividade passam para a segunda, e a primeira é arquivada. As notas dadas pelos professores não são alteradas.</p>
      <div class="field" style="margin-top:12px"><label for="mfrom">Atividade a arquivar (origem)</label><select id="mfrom">${opts(from)}</select></div>
      <div class="field"><label for="mto">Atividade que permanece (destino)</label><select id="mto">${opts(to)}</select></div>
      <button class="btn secondary" id="mprev">Ver como fica</button><div id="mout" style="margin-top:14px"></div>`);
    const out = $("#mout");
    $("#mfrom").onchange = $("#mto").onchange = () => { out.innerHTML = ""; };
    const preview = () => guard(async () => {
      const a = $("#mfrom").value, b = $("#mto").value;
      if (!a || !b || a === b) return toast("Escolha duas atividades diferentes.", "err");
      const r = await api.adMergePreview(a, b);
      out.innerHTML = `${alertBox("info", `<b>${r.documents} avaliação(ões) de documentos</b>${r.movedGroups.length ? ` (${r.movedGroups.map(esc).join(", ")})` : ""} e <b>${r.presentation} de apresentação</b> passam para "${esc(r.target.title)}".`)}
        ${r.kept.length ? alertBox("warn", `Não serão movidas: ${r.kept.map(esc).join(" ")}`) : ""}
        ${r.outside.length ? alertBox("warn", `Avaliaram na origem, mas não são avaliadores no destino: ${r.outside.map(esc).join(", ")}. As notas contam na média; para editá-las, inclua esses professores na atividade.`) : ""}
        <div class="table-wrap"><table class="sheet"><thead><tr><th>Grupo</th><th class="num">Documentos</th><th class="num">Apresentação</th><th>Depois da unificação</th></tr></thead><tbody>
          ${r.groups.map(g => `<tr><td><b>${esc(g.name)}</b></td><td class="num">${nota(g.documents)}</td><td class="num">${nota(g.presentation)}</td><td>${g.complete ? tag("EVALUATED", "Avaliações completas") : `${tag("WARN", "Ainda falta")}<div class="cell-sub">${g.pending.map(esc).join("<br>")}</div>`}</td></tr>`).join("")}</tbody></table></div>
        <label class="check" style="margin:12px 0"><input type="checkbox" id="mok"> Conferi: são a mesma atividade</label>
        <button class="btn" id="msave">Unificar e arquivar "${esc(r.source.title)}"</button>`;
      $("#msave").onclick = () => guard(async () => {
        if (!$("#mok").checked) return toast("Marque que você conferiu a prévia.", "err");
        await api.adMerge(a, b);
        toast("Atividades unificadas."); closeModal(); this.view(this._view);
      });
    });
    $("#mprev").onclick = preview;
    if (from && to) preview();
  },

  ruleCard({ rule, ruleText }) {
    const button = `<button class="btn sm ${rule ? "ghost" : ""}" onclick="Consolidacao.editRule()">${rule ? "Alterar regra" : "Definir regra"}</button>`;
    if (!rule) return `<div class="card"><div class="card-head"><h3>${icon("alert")} Regra de cálculo ainda não confirmada</h3><span class="meta">${button}</span></div>
      <p class="muted">Enquanto você não confirmar a regra, nenhuma nota geral ou final é consolidada. A plataforma já calcula a média geral por pontos (documentos + apresentação); a regra solicitada tira a média entre a nota individual e a nota do grupo. O resultado pode ser diferente: compare antes de escolher.</p></div>`;
    return `<div class="card"><div class="card-head"><h3>${icon("criteria")} Regra de cálculo</h3><span class="meta">${button}</span></div>
      <div class="calc">${esc(ruleText.group)}</div><div class="calc">${esc(ruleText.individual)}</div>
      <p class="help">Confirmada por ${esc(rule.confirmedBy || "—")} em ${fmtDate(rule.confirmedAt)}${rule.justification ? ` · Motivo: ${esc(rule.justification)}` : ""}</p></div>`;
  },

  editRule() {
    const r = this._data.rule;
    const opt = (name, value, checked, title, text) => `<label class="opt"><input type="radio" name="${name}" value="${value}" ${checked ? "checked" : ""}><span><b>${title}</b><span class="cell-sub" style="display:block">${text}</span></span></label>`;
    openModal(r ? "Alterar regra de cálculo" : "Definir regra de cálculo", `<form id="frule">
      <h4 class="sec-h" style="margin-top:0">1. Nota geral do grupo</h4>
      ${opt("gf", "POINTS", r?.groupFormula === "POINTS", "Proporcional aos pontos", "Documentos e apresentação pesam conforme a pontuação máxima dos seus critérios, como a plataforma já faz.")}
      ${opt("gf", "WEIGHTS", r?.groupFormula === "WEIGHTS", "Pesos definidos por você", "(documentos × peso + apresentação × peso) ÷ soma dos pesos")}
      <div class="row hidden" id="rw" style="margin:4px 0 8px"><div><label class="muted" for="rwd">Peso dos documentos</label><input id="rwd" type="number" min="0" max="100" step="0.01" value="${r?.documentWeight ?? ""}"></div>
        <div><label class="muted" for="rwp">Peso da apresentação</label><input id="rwp" type="number" min="0" max="100" step="0.01" value="${r?.presentationWeight ?? ""}"></div></div>
      <h4 class="sec-h">2. Nota final do aluno</h4>
      ${opt("if", "GROUP_AVERAGE", r?.individualFormula === "GROUP_AVERAGE", "Média entre individual e grupo", "(média individual + nota geral do grupo) ÷ 2")}
      ${opt("if", "PLATFORM", r?.individualFormula === "PLATFORM", "Manter a média por pontos da plataforma", "(pontos dos documentos + pontos da apresentação do aluno) ÷ pontos máximos × 10")}
      <div class="form-foot" style="margin-top:14px"><button class="btn secondary">Ver diferenças</button></div></form><div id="rprev"></div>`);
    const form = $("#frule");
    const sync = () => { $("#rw").classList.toggle("hidden", form.gf.value !== "WEIGHTS"); $("#rprev").innerHTML = ""; };
    form.oninput = sync; sync();
    form.onsubmit = (e) => { e.preventDefault(); guard(async () => {
      const body = { groupFormula: form.gf.value, individualFormula: form.if.value };
      if (!body.groupFormula || !body.individualFormula) return toast("Escolha uma opção em cada etapa.", "err");
      if (body.groupFormula === "WEIGHTS") {
        if ($("#rwd").value === "" || $("#rwp").value === "") return toast("Informe os dois pesos.", "err");
        body.documentWeight = Number($("#rwd").value); body.presentationWeight = Number($("#rwp").value);
      }
      const p = await api.adRulePreview(body);
      const diff = p.rows.filter(x => x.difference).length;
      $("#rprev").innerHTML = `<h4 class="sec-h">3. Confira e confirme</h4>
        ${diff ? alertBox("warn", `<b>${diff} aluno(s) ficam com nota diferente</b> da média que a plataforma já calcula.`) : alertBox("info", p.rows.some(x => x.difference !== null) ? "Nenhuma nota concluída muda com esta regra." : "Ainda não há notas completas para comparar.")}
        ${p.rows.length ? `<div class="table-wrap"><table class="sheet"><thead><tr><th>Aluno</th><th class="num">Média por pontos (atual)</th><th class="num">Com esta regra</th><th class="num">Diferença</th></tr></thead><tbody>
          ${p.rows.map(x => `<tr><td><b>${esc(x.student)}</b><div class="cell-sub">${esc(x.activity)} · ${esc(x.group)}</div></td><td class="num">${nota(x.platformGrade)}</td><td class="num"><b>${nota(x.finalGrade)}</b></td><td class="num">${x.difference === null ? "—" : (x.difference > 0 ? "+" : "") + nota(x.difference)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${r ? '<div class="field" style="margin-top:14px"><label for="rj">Motivo da mudança</label><input id="rj"></div><p class="help">Notas já publicadas não mudam sozinhas: os grupos afetados ficam como "desatualizados" até você publicar de novo.</p>' : ""}
        <label class="check" style="margin:12px 0"><input type="checkbox" id="rok"> Conferi a regra e as diferenças</label>
        <button class="btn" id="rsave" type="button">Confirmar regra</button>`;
      $("#rsave").onclick = () => guard(async () => {
        if (!$("#rok").checked) return toast("Marque que você conferiu a regra.", "err");
        if (r && !$("#rj").value.trim()) return toast("Informe o motivo da mudança.", "err");
        await api.adRuleConfirm({ ...body, confirm: true, justification: $("#rj")?.value.trim() });
        toast("Regra confirmada."); closeModal(); this.view(this._view);
      });
      $("#rprev").scrollIntoView({ block: "nearest" });
    }); };
  },

  groupCard(activity, g, rule) {
    const st = CONS_STATUS[g.status];
    const ids = `'${activity.id}','${g.id}'`;
    const canPublish = g.ready && !g.unpublished.length && ["READY", "OUTDATED"].includes(g.status);
    const pending = g.pending.filter(p => rule || !p.startsWith("A regra de consolidação"));
    return `<div class="card"><div class="card-head"><h3>${icon("users")} ${esc(g.name)}</h3>${tag(st[0], st[1])}
        <span class="meta">${g.published ? `versão ${g.published.version}, publicada em ${fmtDate(g.published.at)} por ${esc(g.published.by)}` : ""}</span></div>
      ${g.status === "OUTDATED" ? alertBox("warn", "As notas mudaram depois da publicação. Os alunos continuam vendo a versão publicada até você publicar a atualização.") : ""}
      <div class="scorebox">
        <div class="sb"><div class="sb-l">Documentos<small>${g.documents.evaluations.length} avaliação(ões)</small></div><div class="sb-v">${nota(g.documents.grade)}</div></div><div class="sb-op">·</div>
        <div class="sb"><div class="sb-l">Apresentação<small>${g.presentation.count} avaliação(ões)</small></div><div class="sb-v">${nota(g.presentation.grade)}</div></div><div class="sb-op">→</div>
        <div class="sb final"><div class="sb-l">Nota geral do grupo<small>0 a 10</small></div><div class="sb-v">${nota(g.groupGrade)}</div></div></div>
      ${g.students.length ? `<div class="table-wrap"><table class="sheet tight"><thead><tr><th>Aluno</th><th>Nota de cada professor</th><th class="num">Média individual</th><th class="num">Média por pontos</th><th class="num">Nota final</th><th></th></tr></thead><tbody>
        ${g.students.map(s => { const pub = g.published?.students.find(p => p.studentId === s.id);
          return `<tr><td><b>${esc(s.name)}</b></td><td>${s.evaluations.map(e => `<div class="nowrap">${esc(e.teacher)}: <b>${nota(e.grade)}</b></div>`).join("") || '<span class="muted">Nenhuma concluída</span>'}${s.pendingTeachers.length ? `<div class="cell-sub">Falta: ${esc(s.pendingTeachers.join(", "))}</div>` : ""}</td>
          <td class="num">${nota(s.average)}</td><td class="num muted">${nota(s.platformGrade)}</td><td class="num"><b>${nota(s.finalGrade)}</b>${g.status === "OUTDATED" && pub && pub.finalGrade !== s.finalGrade ? `<div class="cell-sub">publicada: ${nota(pub.finalGrade)}</div>` : ""}</td>
          <td class="num"><button class="btn sm ghost" aria-label="PDF de ${esc(s.name)}" onclick="Consolidacao.pdf(this,{activityId:'${activity.id}',groupId:'',studentId:'${s.id}'})">${icon("download", "sm")} PDF</button></td></tr>`; }).join("")}
        </tbody></table></div>` : ""}
      ${pending.length ? `<details class="fold" ${pending.length <= 3 ? "open" : ""}><summary>${pending.length} pendência(s)</summary><ul class="plain">${pending.map(p => `<li>${esc(p)}</li>`).join("")}</ul></details>` : ""}
      ${g.ready && g.unpublished.length ? `<p class="help">Os professores ainda precisam publicar as notas de: ${esc(g.unpublished.join(", "))}.</p>` : ""}
      <div class="form-foot" style="margin-top:14px;justify-content:flex-end">
        <button class="btn sm ghost" onclick="Consolidacao.pdf(this,{activityId:'${activity.id}',groupId:'${g.id}'})">${icon("download", "sm")} PDF do grupo</button>
        ${g.status === "PUBLISHED" ? "" : `<button class="btn sm" ${canPublish ? "" : "disabled"} onclick="Consolidacao.publish(${ids})">${icon("publish", "sm")} ${g.published ? "Publicar atualização" : "Publicar notas finais"}</button>`}</div></div>`;
  },

  publish(activityId, groupId) {
    const a = this._data.activities.find(x => x.activity.id === activityId), g = a.groups.find(x => x.id === groupId);
    openModal(g.published ? "Publicar atualização das notas" : "Publicar notas finais", `
      <p class="kv"><b>${esc(a.activity.title)}</b> · Grupo ${esc(g.name)} · Nota geral do grupo: <b>${nota(g.groupGrade)}</b></p>
      <div class="table-wrap" style="margin:12px 0"><table class="sheet"><thead><tr><th>Aluno</th>${g.published ? '<th class="num">Publicada hoje</th>' : ""}<th class="num">Nota final</th></tr></thead><tbody>
        ${g.students.map(s => `<tr><td>${esc(s.name)}</td>${g.published ? `<td class="num">${nota(g.published.students.find(p => p.studentId === s.id)?.finalGrade)}</td>` : ""}<td class="num"><b>${nota(s.finalGrade)}</b></td></tr>`).join("")}</tbody></table></div>
      ${g.published ? '<div class="field"><label for="pubj">Justificativa da alteração (obrigatória)</label><input id="pubj"></div>' : ""}
      <p class="help" style="margin-bottom:14px">Cada aluno passa a ver a própria nota final e a nota do grupo. A publicação fica registrada na auditoria.</p>
      <button class="btn" id="pubok">${icon("publish")} Publicar</button>`);
    $("#pubok").onclick = () => guard(async () => {
      const justification = $("#pubj")?.value.trim();
      if (g.published && !justification) return toast("Informe a justificativa.", "err");
      const r = await api.adConsolidationPublish(activityId, groupId, { justification });
      toast(`Notas do grupo ${r.group} publicadas.`); closeModal(); this.view(this._view);
    });
  }
};

// ============ ADMIN: CRITÉRIOS AVALIATIVOS ============
const Criterios = {
  type: "documents", activityId: "",

  async view(view) {
    await guard(async () => {
      this._view = view;
      const acts = await api.activitiesList();
      if (!acts.some(a => a.id === this.activityId)) this.activityId = acts[0]?.id || "";
      const docs = this.type === "documents";
      const d = docs && !this.activityId ? { criteria: [], history: [], sharedWith: [], maxScore: 0 } : await api.adCriteria(this.type, docs ? this.activityId : "");
      this._list = d.criteria;
      const hasScores = [...d.criteria, ...d.history].some(c => c.usage.scores);
      view.innerHTML = pageHead("Gerenciamento de critérios avaliativos", "Edite, reordene, ative ou retire critérios. Se houver notas lançadas, você vê o impacto antes de confirmar. As notas dadas pelos professores nunca são apagadas.")
        + `<div class="nav-tabs"><button data-t="documents" class="${docs ? "active" : ""}">Documentos</button><button data-t="presentation" class="${docs ? "" : "active"}">Apresentação</button></div>
        ${docs ? `<div class="field" style="max-width:420px"><label for="cact">Atividade</label><select id="cact">${acts.map(a => `<option value="${a.id}" ${a.id === this.activityId ? "selected" : ""}>${esc(a.title)}</option>`).join("")}</select></div>` : alertBox("info", "Os critérios da apresentação valem para todas as atividades.")}
        ${d.sharedWith.length ? alertBox("warn", `Estes critérios também são usados em: ${d.sharedWith.map(esc).join(", ")}. A mudança vale para todas.`) : ""}
        <div class="card"><div class="card-head"><h3>${icon("criteria")} Critérios em uso</h3><span class="meta">pontuação máxima: <b>${num(d.maxScore)}</b></span></div>
          ${d.criteria.length ? `<div class="table-wrap"><table class="sheet tight"><thead><tr><th>Ordem</th><th>Critério</th><th class="num">Nota máx.</th><th class="num">Peso</th><th>Situação</th><th>Uso</th><th></th></tr></thead><tbody>${d.criteria.map((c, i) => this.row(c, i, d.criteria.length)).join("")}</tbody></table></div>` : emptyBox("Nenhum critério cadastrado.", "criteria")}</div>
        ${docs && (hasScores || !this.activityId) ? (hasScores ? `<p class="help">${icon("lock", "sm")} Esta atividade já tem notas, por isso não recebe novos critérios: as avaliações concluídas ficariam incompletas.</p>` : "") : this.addForm()}
        ${d.history.length ? `<div class="card"><details class="fold"><summary>Critérios retirados (${d.history.length})</summary><div class="table-wrap" style="margin-top:10px"><table class="sheet"><thead><tr><th>Critério</th><th class="num">Nota máx.</th><th class="num">Peso</th><th>Uso preservado</th></tr></thead><tbody>
          ${d.history.map(c => `<tr class="inactive"><td>${esc(c.title)}</td><td class="num">${num(c.maxPoints)}</td><td class="num">${num(c.weight)}</td><td>${this.usage(c.usage)}</td></tr>`).join("")}</tbody></table></div></details></div>` : ""}`;
      view.querySelectorAll("[data-t]").forEach(b => b.onclick = () => { this.type = b.dataset.t; this.view(view); });
      if ($("#cact")) $("#cact").onchange = (e) => { this.activityId = e.target.value; this.view(view); };
      if ($("#fcr")) $("#fcr").onsubmit = (e) => { e.preventDefault(); guard(async () => {
        if (!docs && !this.confirmNew(hasScores)) return;
        const body = this.read("novo");
        if (docs) await api.activityAddCriterion(this.activityId, { part: "DOCUMENT", ...body });
        else await api.adPresCreate({ ...body, active: true });
        toast("Critério cadastrado."); this.view(view);
      }); };
    });
  },

  usage(u) {
    if (!u.scores) return '<span class="muted">Sem avaliações</span>';
    return `<b>${u.scores}</b> nota(s) lançada(s)<div class="cell-sub">${u.teachers ? `${u.teachers} professor(es) · ` : ""}${esc(u.groups.join(", "))}${u.publishedResults ? ` · ${u.publishedResults} resultado(s) publicado(s)` : ""}${u.reports ? ` · ${u.reports} consolidação(ões)` : ""}</div>`;
  },

  row(c, i, total) {
    const t = `'${this.type}'`;
    return `<tr class="${c.active ? "" : "inactive"}"><td class="nowrap">
        <button class="btn sm ghost icon" aria-label="Subir ${esc(c.title)}" ${i ? "" : "disabled"} onclick="Criterios.move(${i},-1)">${icon("up", "sm")}</button> <button class="btn sm ghost icon" aria-label="Descer ${esc(c.title)}" ${i < total - 1 ? "" : "disabled"} onclick="Criterios.move(${i},1)">${icon("down", "sm")}</button></td>
      <td><b>${esc(c.title)}</b>${c.description ? `<div class="cell-sub">${esc(c.description)}</div>` : ""}${c.guidance ? `<div class="cell-sub">Orientação: ${esc(c.guidance)}</div>` : ""}</td>
      <td class="num">${num(c.maxPoints)}</td><td class="num">${num(c.weight)}</td><td>${c.active ? tag("EVALUATED", "Ativo") : tag("DRAFT", "Inativo")}</td><td>${this.usage(c.usage)}</td>
      <td class="num nowrap"><button class="btn sm ghost" onclick="Criterios.editById('${c.id}')">Editar</button><button class="btn sm ghost" onclick="Criterios.change(${t},'${c.id}',{active:${!c.active}},${js(c.title)})">${c.active ? "Desativar" : "Ativar"}</button><button class="btn sm danger" onclick="Criterios.change(${t},'${c.id}',{remove:true},${js(c.title)})">Excluir</button></td></tr>`;
  },

  // `p` evita IDs repetidos entre o cadastro (na página) e a edição (na janela).
  fields(p, c = {}, locked = false) {
    return `<div class="field"><label for="${p}-crt">Nome</label><input id="${p}-crt" required maxlength="150" value="${esc(c.title || "")}"></div>
      <div class="field"><label for="${p}-crd">Descrição (opcional)</label><textarea id="${p}-crd" maxlength="1000">${esc(c.description || "")}</textarea></div>
      <div class="field"><label for="${p}-crg">Orientação ao avaliador (opcional)</label><textarea id="${p}-crg" maxlength="2000">${esc(c.guidance || "")}</textarea></div>
      <div class="row"><div><label class="muted" for="${p}-crm">Nota máxima</label><input id="${p}-crm" type="number" required min="0.01" step="0.01" value="${c.maxPoints ?? 10}" ${locked ? "disabled" : ""}></div>
        <div><label class="muted" for="${p}-crw">Peso</label><input id="${p}-crw" type="number" required min="0.01" max="100" step="0.01" value="${c.weight ?? 1}"></div></div>
      ${locked ? `<p class="help">${icon("lock", "sm")} A nota máxima não muda porque os professores já deram notas nessa escala.</p>` : ""}`;
  },
  read(p) {
    const body = { title: $(`#${p}-crt`).value.trim(), description: $(`#${p}-crd`).value.trim(), guidance: $(`#${p}-crg`).value.trim(), weight: Number($(`#${p}-crw`).value) };
    if (!$(`#${p}-crm`).disabled) body.maxPoints = Number($(`#${p}-crm`).value);
    return body;
  },
  confirmNew(hasScores) {
    return !hasScores || confirm("Já há apresentações avaliadas. Com um critério novo, as avaliações ainda não publicadas ficam incompletas até os professores darem a nota dele. Cadastrar mesmo assim?");
  },
  addForm() { return `<div class="card"><h3>${icon("plus")} Novo critério</h3><form id="fcr">${this.fields("novo")}<div class="form-foot" style="margin-top:14px"><button class="btn">Cadastrar critério</button></div></form></div>`; },

  editById(id) { this.edit(this.type, this._list.find(c => c.id === id), this._list.find(c => c.id === id).usage.scores > 0); },
  edit(type, c, locked, done) {
    openModal("Editar critério", `<form id="fce">${this.fields("edit", c, locked)}<div class="form-foot" style="margin-top:16px"><button class="btn">${icon("save")} Salvar</button></div></form>`);
    $("#fce").onsubmit = (e) => { e.preventDefault(); this.change(type, c.id, this.read("edit"), c.title, done); };
  },

  move(i, dir) {
    guard(async () => {
      const ids = this._list.map(c => c.id);
      [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
      await api.adCriteriaOrder(this.type, { ids, activityId: this.type === "documents" ? this.activityId : undefined });
      this.view(this._view);
    });
  },

  // Toda mudança passa pela prévia do servidor. Com notas lançadas, exige motivo e confirmação.
  change(type, id, change, title, done = () => this.view(this._view)) {
    return guard(async () => {
      const im = await api.adCriterionPreview(type, id, change);
      const save = async (extra = {}) => {
        const r = change.remove ? await api.adCriterionRemove(type, id, { confirm: true, ...extra }) : await api.adCriterionUpdate(type, id, { ...change, confirm: true, ...extra });
        toast(change.remove ? (r.archived ? "Critério retirado. As notas e o histórico foram preservados." : "Critério excluído.") : `Critério atualizado.${r.recalculated ? ` ${r.recalculated} resultado(s) recalculado(s).` : ""}`);
        closeModal(); done();
      };
      if (!change.remove && !im.requiresConfirmation) return save();
      const published = im.changes.filter(c => c.published), drafts = im.changes.filter(c => !c.published);
      const verb = change.remove ? (im.physicalDelete ? "Excluir" : "Retirar") : change.active === true && Object.keys(change).length === 1 ? "Ativar" : change.active === false ? "Desativar" : "Alterar";
      const cell = (x) => x.ready ? `${nota(x.grade)}<div class="cell-sub">${num(x.score)} de ${num(x.max)} pontos</div>` : '<span class="muted">Pendente</span>';
      openModal(`${verb} critério`, `<p><b>${esc(title)}</b></p>
        ${im.scores ? `<div class="grid cols-4" style="margin:12px 0">${stat("Notas lançadas", im.scores)}${stat("Professores", im.teachers)}${stat("Resultados publicados", im.publishedResults)}${stat("Consolidações", im.reports)}</div>
          <p class="kv">Grupos: <b>${esc(im.groups.join(", ") || "—")}</b> · Atividades: <b>${esc(im.activities.join(", ") || "—")}</b></p>` : `<p class="muted" style="margin:8px 0">Nenhuma nota foi lançada neste critério.</p>`}
        ${change.remove && !im.physicalDelete ? `<div style="margin-top:12px">${alertBox("info", "Como já há notas, o critério não é apagado: ele sai das próximas avaliações e fica no histórico, com notas e comentários.")}</div>` : ""}
        ${im.changes.length ? `<h4 class="sec-h">Notas que mudam</h4><div class="table-wrap"><table class="sheet"><thead><tr><th>Aluno</th><th class="num">Antes (0 a 10)</th><th class="num">Depois (0 a 10)</th><th>Situação</th></tr></thead><tbody>
          ${im.changes.map(c => `<tr><td><b>${esc(c.student)}</b><div class="cell-sub">${esc(c.activity)}${c.group ? " · " + esc(c.group) : ""}</div></td><td class="num">${cell(c.before)}</td><td class="num">${cell(c.after)}</td><td>${c.published ? tag("PUBLISHED", "Publicada") : tag("DRAFT", "Não publicada")}</td></tr>`).join("")}</tbody></table></div>
          <p class="help">${drafts.length ? `${drafts.length} nota(s) não publicada(s) serão recalculadas.` : ""} ${published.length ? `${published.length} nota(s) publicada(s) ficam como estão, a menos que você marque a opção abaixo.` : ""}</p>
          ${published.length ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="imp"> Aplicar também às notas já publicadas (gera revisão visível ao aluno)</label>` : ""}` : im.scores ? '<p class="help">Nenhuma nota total muda: o que já foi avaliado continua valendo.</p>' : ""}
        ${im.requiresConfirmation ? '<div class="field" style="margin-top:14px"><label for="imj">Motivo da mudança (obrigatório)</label><input id="imj" maxlength="500"></div>' : ""}
        <div class="form-foot" style="margin-top:16px"><button class="btn ${change.remove ? "danger solid" : ""}" id="imok">${verb} critério</button><button class="btn ghost" onclick="closeModal()">Cancelar</button></div>`);
      $("#imok").onclick = () => guard(async () => {
        const justification = $("#imj")?.value.trim();
        if (im.requiresConfirmation && !justification) return toast("Informe o motivo da mudança.", "err");
        await save({ justification, applyToPublished: $("#imp")?.checked === true });
      });
    });
  }
};

// ============ ADMIN: AUDITORIA ============
const AUDIT_LABEL = {
  CREATE: "Cadastro", UPDATE: "Alteração", DELETE: "Exclusão", STATUS: "Mudança de situação", SUBMIT: "Envio", RESUBMIT: "Reenvio", UPLOAD: "Anexo de arquivo", NOTE: "Anotação", DUPLICATE: "Cópia", PUBLISH: "Publicação",
  ADD_CRITERION: "Critério cadastrado", UPDATE_CRITERION: "Critério alterado", ACTIVATE_CRITERION: "Critério ativado", DEACTIVATE_CRITERION: "Critério desativado", DELETE_CRITERION: "Critério excluído", ARCHIVE_CRITERION: "Critério retirado (notas preservadas)", REORDER_CRITERIA: "Critérios reordenados", RECALCULATE_GRADES: "Notas recalculadas", MERGE_ACTIVITIES: "Atividades unificadas",
  CONFIRM_GRADING_RULE: "Regra de cálculo confirmada", PUBLISH_CONSOLIDATION: "Notas finais publicadas", REPUBLISH_CONSOLIDATION: "Notas finais atualizadas", GENERATE_REPORT: "Relatório gerado", PUBLISH_RESULT: "Nota publicada", PUBLISH_ALL: "Notas publicadas em lote", REVISE_RESULT: "Nota revisada",
  SAVE_DOCUMENT_SCORES: "Avaliação dos documentos salva", SAVE_PRESENTATION: "Avaliação da apresentação salva", SAVE_EVALUATION: "Avaliação salva", FINALIZE_EVALUATION: "Avaliação finalizada", OPEN_EVALUATION: "Avaliação aberta", OPEN_GROUP_EVAL: "Avaliação do grupo aberta", RENAME_GROUP: "Grupo renomeado", SET_GROUP: "Mudança de grupo", RESET_PASSWORD: "Senha redefinida"
};
const ENTITY_LABEL = { Activity: "Atividade", Criterion: "Critério de documento", PresentationCriterion: "Critério de apresentação", Rubric: "Rubrica", RubricVersion: "Versão de rubrica", Student: "Aluno", Teacher: "Professor", User: "Usuário", StudentGroup: "Grupo", Submission: "Envio", Evaluation: "Avaliação", EvaluationResult: "Resultado", GradingRule: "Regra de cálculo", GroupConsolidation: "Consolidação do grupo", Report: "Relatório" };

const Auditoria = {
  page: 1, action: "", from: "", to: "",
  async view(view) {
    await guard(async () => {
      const q = new URLSearchParams({ page: this.page });
      for (const f of ["action", "from", "to"]) if (this[f]) q.set(f, this[f]);
      const d = await api.adAudit(`?${q}`);
      const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
      view.innerHTML = pageHead("Auditoria", "Quem fez cada operação, quando, em qual registro e o que mudou.")
        + `<div class="card"><div class="row"><div><label class="muted" for="aua">Operação</label><select id="aua"><option value="">Todas</option>${d.actions.map(a => `<option value="${esc(a)}" ${a === this.action ? "selected" : ""}>${esc(AUDIT_LABEL[a] || a)}</option>`).join("")}</select></div>
          <div><label class="muted" for="auf">De</label><input id="auf" type="date" value="${this.from}"></div><div><label class="muted" for="aut">Até</label><input id="aut" type="date" value="${this.to}"></div></div></div>
        <div class="card">${d.items.length ? `<div class="table-wrap"><table class="sheet"><thead><tr><th>Data</th><th>Responsável</th><th>Operação</th><th>Registro</th><th>Detalhes</th></tr></thead><tbody>
          ${d.items.map((r, i) => `<tr><td class="nowrap">${fmtDate(r.at)}</td><td>${esc(r.actor)}<div class="cell-sub">${esc(ROLE_LABEL[r.role] || "")}</div></td><td>${esc(AUDIT_LABEL[r.action] || r.action)}</td>
            <td>${esc(ENTITY_LABEL[r.entity] || r.entity)}<div class="cell-sub">${esc(r.details?.title || r.details?.student || r.details?.group || "")}</div></td>
            <td>${r.details ? `<button class="btn sm ghost" data-au="${i}">Ver detalhes</button>` : '<span class="muted">—</span>'}</td></tr>`).join("")}</tbody></table></div>
          <div class="form-foot" style="margin-top:14px;justify-content:flex-end"><span class="kv">${d.total} registro(s) · página ${d.page} de ${pages}</span>
            <button class="btn sm ghost" id="aup" ${d.page > 1 ? "" : "disabled"}>Anterior</button><button class="btn sm ghost" id="aun" ${d.page < pages ? "" : "disabled"}>Próxima</button></div>` : emptyBox("Nenhum registro com estes filtros.", "history")}</div>`;
      const set = (f) => (e) => { this[f] = e.target.value; this.page = 1; this.view(view); };
      $("#aua").onchange = set("action"); $("#auf").onchange = set("from"); $("#aut").onchange = set("to");
      if ($("#aup")) { $("#aup").onclick = () => { this.page--; this.view(view); }; $("#aun").onclick = () => { this.page++; this.view(view); }; }
      view.querySelectorAll("[data-au]").forEach(b => b.onclick = () => this.detail(d.items[b.dataset.au]));
    });
  },
  detail(r) {
    const { before, after, ...rest } = r.details;
    const box = (label, v) => `<div><h4 class="sec-h" style="margin-top:0">${label}</h4><pre class="json">${v === undefined || v === null ? "—" : esc(typeof v === "string" ? v : JSON.stringify(v, null, 2))}</pre></div>`;
    openModal(AUDIT_LABEL[r.action] || r.action, `<p class="kv"><b>${esc(r.actor)}</b> · ${fmtDate(r.at)} · ${esc(ENTITY_LABEL[r.entity] || r.entity)} <span class="mono">${esc(r.entityId || "")}</span></p>
      ${rest.justification ? `<p style="margin-top:8px"><b>Motivo:</b> ${esc(rest.justification)}</p>` : ""}
      ${before !== undefined || after !== undefined ? `<div class="grid cols-2" style="margin-top:14px">${box("Antes", before)}${box("Depois", after)}</div>` : ""}
      ${Object.keys(rest).some(k => k !== "justification") ? `<div style="margin-top:14px">${box("Outros dados", rest)}</div>` : ""}`);
  }
};

// ============ ALUNO: AVALIAÇÕES POR PROFESSOR (Notas e feedback · Meu desempenho) ============
// Os dados vêm de /api/student/evaluations: cada avaliação aparece assim que o professor a conclui.
const EVAL_STAGE = {
  documents: { AWAITING_SUBMISSION: ["DRAFT", "Aguardando entrega"], AWAITING: ["SUBMITTED", "Entregue, aguardando correção"], IN_PROGRESS: ["IN_PROGRESS", "Em correção"], DONE: ["EVALUATED", "Corrigido"] },
  presentation: { AWAITING_SUBMISSION: ["DRAFT", "Aguardando avaliação"], AWAITING: ["DRAFT", "Aguardando avaliação"], IN_PROGRESS: ["IN_PROGRESS", "Em avaliação"], DONE: ["EVALUATED", "Avaliada"] }
};
const EVAL_TEACHER = { PENDING: ["DRAFT", "Aguardando avaliação"], IN_PROGRESS: ["IN_PROGRESS", "Em andamento"], DONE: ["EVALUATED", "Concluída"] };
const evalStage = (part, kind) => { const [c, l] = EVAL_STAGE[kind][part.stage]; return tag(c, l); };

// Nota de cada professor numa parte (documentos do grupo ou apresentação do aluno), com critérios e comentário.
function evalPart(part, kind) {
  const title = kind === "documents" ? `${icon("file", "sm")} Documentos do grupo` : `${icon("presentation", "sm")} Minha apresentação (nota individual)`;
  if (!part.total) return "";
  const crit = (t) => t.criteria?.length ? `<ul class="crit-ul">${t.criteria.map(x => `<li><span>${esc(x.title)}${x.comment ? `<span class="cell-sub" style="display:block;white-space:pre-line">${esc(x.comment)}</span>` : ""}</span><span class="nowrap"><b>${num(x.score)}</b> / ${num(x.maxPoints)}</span></li>`).join("")}</ul>` : "";
  return `<div class="ev-part"><div class="ev-head"><b>${title}</b>${evalStage(part, kind)}<span class="meta">${part.done} de ${part.total} professor(es) concluíram</span></div>
    <div class="table-wrap"><table class="sheet tight"><thead><tr><th>Professor</th><th>Situação</th><th class="num">Nota (0 a 10)</th><th>Data</th></tr></thead><tbody>
      ${part.teachers.map(t => `<tr><td><b>${esc(t.teacher)}</b></td><td>${tag(...EVAL_TEACHER[t.status])}</td>
        <td class="num">${t.status === "DONE" ? `<b>${nota(t.grade)}</b>` : '<span class="muted">—</span>'}</td><td class="nowrap">${t.evaluatedAt ? fmtDay(t.evaluatedAt) : '<span class="muted">—</span>'}</td></tr>`).join("")}
      <tr class="tg-avg"><td colspan="2">${kind === "documents" ? "Média do grupo nos documentos" : "Minha média individual"}${part.partial ? " (parcial)" : ""}</td><td class="num"><b>${nota(part.average)}</b></td><td></td></tr>
    </tbody></table></div>
    ${part.partial ? `<p class="help">Média parcial: conta só os professores que já concluíram. Quem ainda não avaliou não entra como zero.</p>` : ""}
    ${part.teachers.filter(t => t.status === "DONE" && (t.comment || t.criteria?.length)).map(t => `<details class="fold" ${t.comment ? "open" : ""}><summary>Critérios e comentário de ${esc(t.teacher)}</summary>
      ${crit(t)}${t.comment ? `<div class="tg-comment"><b>${kind === "documents" ? "Comentário" : "Observações"}:</b> ${esc(t.comment)}</div>` : ""}</details>`).join("")}</div>`;
}

function evalCard(x, { compact = false } = {}) {
  const sub = x.submission?.submittedAt ? `entregue em ${fmtDay(x.submission.submittedAt)}` : x.activity.mode === "GROUP" ? "" : "";
  return `<div class="grade-card">
    <div class="gc-head"><div><div class="title">${esc(x.activity.title)}</div>
      <div class="sub">${x.group ? `Grupo ${esc(x.group.name)}` : "Entrega individual"}${sub ? ` · ${sub}` : ""}</div></div>
      <div class="ev-tags">${x.published ? tag("PUBLISHED", `Publicada em ${fmtDay(x.published.at)}`) : tag("DRAFT", "Ainda não publicada")}
        ${x.consolidated ? tag("EVALUATED", `Nota final ${nota(x.consolidated.finalGrade)}`) : ""}</div></div>
    ${compact ? "" : evalPart(x.documents, "documents")}${evalPart(x.presentation, "presentation")}
    ${x.published ? `<div class="form-foot" style="justify-content:flex-end"><button class="btn sm ghost" onclick="StudentArea.gradeDetail('${x.published.resultId}')">Ver a nota publicada</button></div>` : ""}</div>`;
}

// Atualização automática das telas do aluno: ao voltar para a aba e a cada minuto, sem recarregar a página.
const AutoRefresh = {
  timer: null,
  start(fn) {
    this.stop();
    this.fn = fn;
    this.timer = setInterval(() => this.run(), 60000);
    if (!this.bound) { document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.run(); }); this.bound = true; }
  },
  stop() { clearInterval(this.timer); this.timer = null; this.fn = null; },
  // Não atualiza com janela aberta nem com a aba escondida (não atrapalha a leitura).
  run() { if (this.fn && document.visibilityState === "visible" && !document.getElementById("modal-bg")) this.fn(); }
};

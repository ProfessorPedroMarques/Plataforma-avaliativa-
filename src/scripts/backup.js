// =====================================================================
// BACKUP INTEGRAL (banco PostgreSQL + código-fonte), com validação real.
//
//   npm run backup                    gera e valida o backup
//   npm run backup -- --skip-restore  não faz o teste de restauração
//
// O backup só é considerado concluído se:
//   1) os arquivos existem e não estão vazios;
//   2) o pg_restore consegue ler o índice do arquivo e todas as tabelas estão nele;
//   3) o arquivo é RESTAURADO num banco temporário e cada tabela tem a mesma
//      quantidade de linhas e o mesmo conteúdo (hash) do banco original.
//
// Variáveis opcionais:
//   BACKUP_DIR  pasta de destino (padrão: pasta "backups" fora do projeto)
//   PG_BIN      pasta do pg_dump/pg_restore/psql (senão procura no sistema)
//
// O arquivo do banco contém dados pessoais e hashes de senha: guarde em local privado.
// O .env e demais segredos NUNCA entram no backup do código.
// =====================================================================
import { spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(process.env.BACKUP_PROJECT_DIR || path.join(HERE, "..", ".."));
dotenv.config({ path: path.join(BACKEND, ".env"), quiet: true });

const win = process.platform === "win32";
const stamp = new Date().toLocaleString("sv-SE").replace(/[-:]/g, "").replace(" ", "_");
const ROOT = path.resolve(process.env.BACKUP_DIR || path.join(BACKEND, "..", "..", "backups"));
const DIR = path.join(ROOT, stamp);

function pgTool(name) {
  const exe = win ? `${name}.exe` : name;
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, exe);
  const base = "C:/Program Files/PostgreSQL";
  if (win && fs.existsSync(base)) {
    const versions = fs.readdirSync(base).filter(v => fs.existsSync(path.join(base, v, "bin", exe))).sort((a, b) => Number(b) - Number(a));
    if (versions.length) return path.join(base, versions[0], "bin", exe);
  }
  return exe;
}

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não configurada.");
const url = new URL(process.env.DATABASE_URL);
const schema = url.searchParams.get("schema") || "public";
const DB = decodeURIComponent(url.pathname.slice(1));
// A senha vai por variável de ambiente: não aparece na linha de comando, na tela nem no relatório.
const env = {
  ...process.env, PGHOST: url.hostname, PGPORT: url.port || "5432",
  PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGCLIENTENCODING: "UTF8",
  ...(url.searchParams.get("sslmode") ? { PGSSLMODE: url.searchParams.get("sslmode") } : {})
};

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
  if (r.error) throw new Error(`${path.basename(cmd)}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} falhou: ${(r.stderr || "").trim()}`);
  return r.stdout;
}
const sql = (database, query) => run(pgTool("psql"), ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-d", database, "-c", query]).trim();
const q = (s) => `"${s.replace(/"/g, '""')}"`;

// { tabela: { rows, hash } } — o hash cobre todas as colunas de todas as linhas.
function fingerprint(database) {
  const tables = sql(database, `select tablename from pg_tables where schemaname = '${schema.replace(/'/g, "''")}' order by 1`).split(/\r?\n/).filter(Boolean);
  const out = {};
  for (const t of tables) {
    const [rows, hash] = sql(database, `select count(*), coalesce(md5(string_agg(h, '' order by h)), '-') from (select md5(x::text) h from ${q(schema)}.${q(t)} x) s`).split("|");
    out[t] = { rows: Number(rows), hash };
  }
  return out;
}

const fileInfo = (file) => {
  const size = fs.statSync(file).size;
  return { file: path.basename(file), bytes: size, sha256: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
};
const human = (b) => b > 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;

function main() {
  fs.mkdirSync(DIR, { recursive: true });
  // Nunca versionar backups (contêm dados pessoais).
  const ignore = path.join(ROOT, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");

  const report = { startedAt: new Date().toISOString(), database: { name: DB, host: url.hostname, version: sql(DB, "show server_version") }, checks: [] };
  const check = (name, ok, detail = "") => { report.checks.push({ name, ok, detail }); console.log(`${ok ? "OK   " : "FALHA"} ${name}${detail ? ` — ${detail}` : ""}`); };

  // ---------- 1) Banco ----------
  const dump = path.join(DIR, `banco_${DB}.dump`);
  const before = fingerprint(DB);
  run(pgTool("pg_dump"), ["-Fc", "--no-owner", "--no-privileges", "-f", dump, DB]);
  const after = fingerprint(DB);
  const tables = Object.keys(before);
  check("Arquivo do banco gerado", fs.existsSync(dump) && fs.statSync(dump).size > 0, human(fs.statSync(dump).size));
  check("Banco estável durante o backup", JSON.stringify(before) === JSON.stringify(after));
  const toc = run(pgTool("pg_restore"), ["--list", dump]);
  const missing = tables.filter(t => !new RegExp(`TABLE DATA ${schema} ${t} `).test(toc));
  check("Todas as tabelas estão no arquivo", missing.length === 0, missing.length ? `faltando: ${missing.join(", ")}` : `${tables.length} tabelas`);

  if (process.argv.includes("--skip-restore")) {
    check("Teste de restauração", false, "não executado (--skip-restore)");
  } else {
    const temp = `restore_check_${stamp.toLowerCase()}`;
    sql("postgres", `create database ${q(temp)}`);
    try {
      run(pgTool("pg_restore"), ["--no-owner", "--no-privileges", "--exit-on-error", "-d", temp, dump]);
      const restored = fingerprint(temp);
      const diff = tables.filter(t => !restored[t] || restored[t].rows !== before[t].rows || restored[t].hash !== before[t].hash);
      check("Restauração testada em banco temporário", diff.length === 0,
        diff.length ? `diferenças em: ${diff.join(", ")}` : `${tables.length} tabelas e ${tables.reduce((s, t) => s + before[t].rows, 0)} linhas idênticas ao original`);
    } finally {
      sql("postgres", `drop database if exists ${q(temp)}`);
    }
  }

  // ---------- 2) Código-fonte ----------
  const parent = path.dirname(BACKEND);
  const folders = [path.basename(BACKEND), ...(fs.existsSync(path.join(parent, "frontend")) ? ["frontend"] : [])];
  const code = path.join(DIR, "codigo_fonte.tar.gz");
  const tar = win ? path.join(process.env.SystemRoot || "C:/Windows", "System32", "tar.exe") : "tar";
  const excludes = ["node_modules", ".git", ".env", ".env.local", ".env.production", "*.pem", "*.key", "backups"].map(e => `--exclude=${e}`);
  run(tar, ["-czf", code, ...excludes, "-C", parent, ...folders]);
  const entries = run(tar, ["-tzf", code]).split(/\r?\n/).filter(Boolean);
  check("Arquivo do código gerado", fs.statSync(code).size > 0, `${human(fs.statSync(code).size)}, ${entries.length} itens`);
  const b = path.basename(BACKEND);
  const needed = [`${b}/package.json`, `${b}/package-lock.json`, `${b}/prisma/schema.prisma`, `${b}/src/server.js`, `${b}/js/app.js`, `${b}/index.html`];
  const absent = needed.filter(n => !entries.includes(n));
  const migrations = fs.readdirSync(path.join(BACKEND, "prisma", "migrations"), { withFileTypes: true }).filter(d => d.isDirectory());
  const absentMig = migrations.filter(m => !entries.includes(`${b}/prisma/migrations/${m.name}/migration.sql`));
  check("Backend, telas, schema e migrations presentes", !absent.length && !absentMig.length, absent.concat(absentMig.map(m => m.name)).join(", ") || `${migrations.length} migrations`);
  // Segredos: nenhum .env e nenhum valor sensível do .env atual dentro do pacote.
  const leakedFiles = entries.filter(e => /(^|\/)\.env(\.(local|production))?$/.test(e));
  const raw = run(tar, ["-xzOf", code], { encoding: "latin1" });
  const secrets = ["DATABASE_URL", "JWT_SECRET", "BOOTSTRAP_ADMIN_PASSWORD"].filter(k => process.env[k] && raw.includes(process.env[k]));
  check("Sem credenciais no pacote do código", !leakedFiles.length && !secrets.length, [...leakedFiles, ...secrets].join(", "));

  // ---------- 3) Relatório ----------
  report.finishedAt = new Date().toISOString();
  report.directory = DIR;
  report.files = [fileInfo(dump), fileInfo(code)];
  report.tables = before;
  report.valid = report.checks.every(c => c.ok);
  fs.writeFileSync(path.join(DIR, "relatorio.json"), JSON.stringify(report, null, 2));
  const local = new Date(report.finishedAt).toLocaleString("pt-BR");
  fs.writeFileSync(path.join(DIR, "RELATORIO.md"), `# Relatório de backup

- **Situação:** ${report.valid ? "VALIDADO" : "NÃO VALIDADO — não use como garantia"}
- **Data e horário:** ${local}
- **Banco:** ${DB} em ${url.hostname} (PostgreSQL ${report.database.version})
- **Pasta:** ${DIR}

| Arquivo | Tamanho | SHA-256 |
|---|---:|---|
${report.files.map(f => `| ${f.file} | ${human(f.bytes)} | \`${f.sha256}\` |`).join("\n")}

## Verificações
${report.checks.map(c => `- ${c.ok ? "OK" : "**FALHA**"} — ${c.name}${c.detail ? ` (${c.detail})` : ""}`).join("\n")}

## Conteúdo do banco
| Tabela | Linhas |
|---|---:|
${tables.map(t => `| ${t} | ${before[t].rows} |`).join("\n")}

## Como restaurar
Os comandos pedem a senha do PostgreSQL. Restaure primeiro em um banco **novo** e confira antes de trocar.

1. Criar um banco vazio: \`createdb -h HOST -U USUARIO plataforma_restaurada\`
2. Restaurar: \`pg_restore --no-owner --no-privileges --exit-on-error -h HOST -U USUARIO -d plataforma_restaurada "banco_${DB}.dump"\`
3. Apontar a \`DATABASE_URL\` do \`.env\` para \`plataforma_restaurada\` e reiniciar o servidor.
4. Código: extrair \`codigo_fonte.tar.gz\` (\`tar -xzf codigo_fonte.tar.gz\`), criar o \`.env\` a partir do \`.env.example\` e rodar \`npm ci\` e \`npx prisma generate\`.

O \`.env\` não faz parte do backup (contém senhas): guarde-o separadamente.
`);
  console.log(`\n${report.valid ? "BACKUP VALIDADO" : "BACKUP NÃO VALIDADO"}: ${DIR}`);
  if (!report.valid) process.exitCode = 1;
}

try { main(); } catch (error) { console.error("Backup não concluído:", error.message); process.exitCode = 1; }

// Ambiente de teste ISOLADO: cria um banco temporário, aplica as migrations, sobe o servidor
// real numa porta livre e, no fim, apaga o banco. Nunca usa o banco da DATABASE_URL original.
import { spawn, spawnSync } from "child_process";
import net from "net";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });

const original = process.env.DATABASE_URL;
if (!original) throw new Error("DATABASE_URL não configurada.");
const url = new URL(original);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Os testes só rodam com um PostgreSQL local.");
const NAME = `avaliacao_teste_${process.pid}_${Date.now()}`;
url.pathname = `/${NAME}`;
process.env.DATABASE_URL = url.toString();
process.env.JWT_SECRET = "segredo-somente-para-testes-automatizados";

const { PrismaClient } = await import("@prisma/client");
const adminDb = new PrismaClient({ datasourceUrl: original });
const { default: prisma } = await import("../src/config/database.js");
export { prisma };

let server, base;
export const baseUrl = () => base;
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export async function start() {
  await adminDb.$executeRawUnsafe(`CREATE DATABASE "${NAME}"`);
  const migrate = spawnSync(process.execPath, [path.join(ROOT, "node_modules/prisma/build/index.js"), "migrate", "deploy"], { cwd: ROOT, env: process.env, encoding: "utf8" });
  if (migrate.status !== 0) throw new Error(`Migrations falharam: ${migrate.stderr}`);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  let log = "";
  server = spawn(process.execPath, ["src/server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(port) } });
  server.stdout.on("data", d => { log += d; });
  server.stderr.on("data", d => { log += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* ainda subindo */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Servidor não subiu: ${log}`);
}

export async function stop() {
  if (server) { const closed = new Promise(r => server.once("exit", r)); server.kill(); await closed; }
  await prisma.$disconnect();
  await adminDb.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${NAME}" WITH (FORCE)`);
  await adminDb.$disconnect();
}

async function call(method, route, body, token) {
  const res = await fetch(base + route, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (res.headers.get("content-type")?.includes("pdf")) return { status: res.status, pdf: Buffer.from(await res.arrayBuffer()) };
  const json = await res.json();
  return { status: res.status, data: json.data, message: json.message, details: json.details, raw: JSON.stringify(json) };
}

// Cliente HTTP de um usuário (sem e-mail = visitante). Devolve { status, data, message, details }.
export async function login(email, password) {
  if (!email) return { get: (p) => call("GET", p) };
  const r = await call("POST", "/api/auth/login", { email, password });
  if (r.status !== 200) throw new Error(`Login de ${email}: ${r.message}`);
  const t = r.data.token;
  return {
    get: (p) => call("GET", p, undefined, t), post: (p, b = {}) => call("POST", p, b, t), put: (p, b) => call("PUT", p, b, t),
    patch: (p, b) => call("PATCH", p, b, t), del: (p, b) => call("DELETE", p, b, t)
  };
}

// Texto de um PDF gerado pelo pdfkit (fontes padrão: texto em hexadecimal WinAnsi).
export function pdfText(buffer) {
  const out = [];
  let i = 0;
  while ((i = buffer.indexOf("stream\n", i)) !== -1) {
    if (buffer.subarray(i - 3, i).toString() === "end") { i += 7; continue; }
    const end = buffer.indexOf("endstream", i);
    try {
      const content = zlib.inflateSync(buffer.subarray(i + 7, end)).toString("latin1");
      for (const tj of content.matchAll(/\[((?:<[0-9a-f]*>|[-\d.\s])*)\]\s*TJ/gi)) {
        out.push([...tj[1].matchAll(/<([0-9a-f]*)>/gi)].map(h => Buffer.from(h[1], "hex").toString("latin1")).join(""));
      }
    } catch { /* imagens e fontes */ }
    i = end;
  }
  return out.join("\n");
}

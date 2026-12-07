#!/usr/bin/env node
/*
 * Bàn Vây — máy chủ tuỳ chọn (Node ≥ 18, không cần thư viện ngoài)
 *  - Phục vụ thư mục public/
 *  - Nối với engine GTP: GNU Go (tự dò) và KataGo (qua biến KATAGO_CMD)
 *
 *  Biến môi trường:
 *    PORT=8080  HOST=0.0.0.0
 *    GNUGO_PATH=/usr/games/gnugo          (bỏ trống để tự dò; đặt "off" để tắt)
 *    KATAGO_CMD="katago gtp -model /duong/dan/model.bin.gz -config /duong/dan/gtp.cfg"
 *    ENGINE_TIMEOUT_MS=60000
 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { createRooms } = require("./rooms.js");

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC = path.resolve(__dirname, "..", "public");
const TIMEOUT = Number(process.env.ENGINE_TIMEOUT_MS) || 60000;
const MAX_QUEUE = 16;
const ROOMS = createRooms({ file: process.env.ROOMS_FILE || path.resolve(__dirname, "..", "data", "rooms.json") });
setInterval(() => ROOMS.prune(), 3600e3).unref();

function findExecutable(names) {
  for (const n of names) {
    if (path.isAbsolute(n)) { if (isExec(n)) return n; continue; }
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      const p = path.join(dir, n); if (isExec(p)) return p;
    }
  }
  return null;
}
function isExec(p) { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch (e) { return false; } }

const GNUGO = process.env.GNUGO_PATH === "off" ? null
  : (process.env.GNUGO_PATH || findExecutable(["gnugo", "/usr/games/gnugo", "/usr/local/bin/gnugo", "/opt/homebrew/bin/gnugo"]));
const KATAGO_CMD = (process.env.KATAGO_CMD || "").trim();

// ---------- tiến trình GTP ----------
class GTP {
  constructor(label, cmd, args) { this.label = label; this.cmd = cmd; this.args = args; this.queue = Promise.resolve(); this.waiting = 0; this.proc = null; }
  start() {
    this.buf = ""; this.waiters = []; this.dead = false;
    const p = spawn(this.cmd, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = p;
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", d => {
      this.buf += d.replace(/\r/g, "");
      let i;
      while ((i = this.buf.indexOf("\n\n")) >= 0) {
        const r = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2);
        const w = this.waiters.shift(); if (w) w(r);
      }
    });
    p.stderr.on("data", () => { /* KataGo ghi log ra stderr */ });
    const fail = msg => { if (this.proc !== p) return; this.dead = true; const ws = this.waiters; this.waiters = []; ws.forEach(w => w("? " + msg)); };
    p.on("exit", code => fail(`engine dừng (mã ${code})`));
    p.on("error", e => fail(e.message));
    p.stdin.on("error", () => { });
  }
  send(c) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.dead) return reject(new Error(`${this.label} không chạy`));
      const timer = setTimeout(() => { reject(new Error(`${this.label} trả lời quá lâu`)); this.kill(); }, TIMEOUT);
      this.waiters.push(r => {
        clearTimeout(timer); r = r.trim();
        if (r.startsWith("=")) resolve(r.replace(/^=\d*\s*/, "").trim());
        else reject(new Error(`${this.label}: ${r.replace(/^\?\d*\s*/, "")} (lệnh “${c}”)`));
      });
      this.proc.stdin.write(c + "\n");
    });
  }
  kill() { try { this.proc && this.proc.kill(); } catch (e) { } this.dead = true; }
  // Chạy tuần tự từng yêu cầu trên một tiến trình
  run(fn) {
    if (this.waiting >= MAX_QUEUE) return Promise.reject(Object.assign(new Error("Máy chủ đang bận, thử lại sau ít giây"), { status: 503 }));
    this.waiting++;
    const job = this.queue.then(() => { if (!this.proc || this.dead) this.start(); return fn(this); });
    this.queue = job.catch(() => { }).then(() => { this.waiting--; });
    return job;
  }
}

const ENGINES = {};
if (GNUGO) {
  const procs = {
    chinese: new GTP("GNU Go", GNUGO, ["--mode", "gtp", "--chinese-rules"]),
    japanese: new GTP("GNU Go", GNUGO, ["--mode", "gtp", "--japanese-rules"])
  };
  ENGINES.gnugo = { id: "gnugo", name: "GNU Go", levels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], defaultLevel: 6, proc: rules => procs[rules] };
}
if (KATAGO_CMD) {
  const proc = new GTP("KataGo", "/bin/sh", ["-c", "exec " + KATAGO_CMD]);
  ENGINES.katago = { id: "katago", name: "KataGo", levels: [1], defaultLevel: 1, proc: () => proc };
}

// ---------- kiểm tra dữ liệu gửi lên ----------
const COLS = "ABCDEFGHJKLMNOPQRST";
function badRequest(msg) { return Object.assign(new Error(msg), { status: 400 }); }
function vertexOK(v, size) {
  if (typeof v !== "string") return false;
  if (/^pass$/i.test(v)) return true;
  const m = /^([A-HJ-T])(\d{1,2})$/i.exec(v); if (!m) return false;
  const c = COLS.indexOf(m[1].toUpperCase()), r = Number(m[2]);
  return c >= 0 && c < size && r >= 1 && r <= size;
}
function validate(b, needColor) {
  if (!b || typeof b !== "object") throw badRequest("Thiếu dữ liệu");
  const e = ENGINES[b.engine]; if (!e) throw badRequest("Engine không có trên máy chủ: " + b.engine);
  const size = Number(b.size); if (!Number.isInteger(size) || size < 5 || size > 19) throw badRequest("Kích thước bàn không hợp lệ");
  const komi = Number(b.komi); if (!Number.isFinite(komi) || Math.abs(komi) > 150) throw badRequest("Komi không hợp lệ");
  const rules = b.rules === "japanese" ? "japanese" : "chinese";
  const setup = Array.isArray(b.setup) ? b.setup : [];
  if (setup.length > size * size || !setup.every(v => vertexOK(v, size) && !/pass/i.test(v))) throw badRequest("Quân đặt sẵn không hợp lệ");
  const setupWhite = Array.isArray(b.setupWhite) ? b.setupWhite : [];
  if (setupWhite.length > size * size || !setupWhite.every(v => vertexOK(v, size) && !/pass/i.test(v))) throw badRequest("Quân đặt sẵn không hợp lệ");
  const moves = Array.isArray(b.moves) ? b.moves : [];
  if (moves.length > 1200) throw badRequest("Ván quá dài");
  for (const m of moves) if (!Array.isArray(m) || !/^[BW]$/.test(m[0]) || !vertexOK(m[1], size)) throw badRequest("Nước đi không hợp lệ");
  const level = Math.max(1, Math.min(10, Number(b.level) || 1));
  if (needColor && !/^[BW]$/.test(b.color)) throw badRequest("Thiếu màu quân");
  return { e, size, komi, rules, setup, setupWhite, moves, level, color: b.color };
}
async function loadPosition(g, q, engineId) {
  await g.send(`boardsize ${q.size}`);
  await g.send("clear_board");
  await g.send(`komi ${q.komi}`);
  if (engineId === "katago") { try { await g.send(`kata-set-rules ${q.rules}`); } catch (e) { /* bản cũ không hỗ trợ */ } }
  if (q.setup.length && !q.setupWhite.length) await g.send("set_free_handicap " + q.setup.join(" "));
  else for (const v of q.setup) await g.send(`play B ${v}`);
  for (const v of q.setupWhite) await g.send(`play W ${v}`);
  for (const [c, v] of q.moves) await g.send(`play ${c} ${v}`);
}

// ---------- HTTP ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".sgf": "application/x-go-sgf", ".txt": "text/plain; charset=utf-8" };

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 128 * 1024) { reject(badRequest("Dữ liệu quá lớn")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch (e) { reject(badRequest("JSON không hợp lệ")); } });
    req.on("error", reject);
  });
}
function serveStatic(req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.resolve(PUBLIC, "." + path.posix.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Không tìm thấy"); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": TYPES[ext] || "application/octet-stream", "Content-Length": st.size,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600", "X-Content-Type-Options": "nosniff"
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/engines" && req.method === "GET") {
      return sendJSON(res, 200, { engines: Object.values(ENGINES).map(({ id, name, levels, defaultLevel }) => ({ id, name, levels, defaultLevel })) });
    }
    if (url.pathname === "/api/genmove" && req.method === "POST") {
      const q = validate(await readBody(req), true);
      const move = await q.e.proc(q.rules).run(async g => {
        await loadPosition(g, q, q.e.id);
        if (q.e.id === "gnugo") await g.send(`level ${q.level}`);
        return g.send(`genmove ${q.color}`);
      });
      return sendJSON(res, 200, { move });
    }
    if (url.pathname === "/api/dead" && req.method === "POST") {
      const q = validate(await readBody(req), false);
      const out = await q.e.proc(q.rules).run(async g => { await loadPosition(g, q, q.e.id); return g.send("final_status_list dead"); });
      return sendJSON(res, 200, { dead: out.split(/\s+/).filter(Boolean) });
    }
    if (url.pathname === "/api/rooms" && req.method === "GET") return sendJSON(res, 200, { rooms: ROOMS.lobby() });
    if (url.pathname === "/api/rooms" && req.method === "POST") return sendJSON(res, 200, ROOMS.create(await readBody(req)));
    const m = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4,12})\/(join|action|events)$/);
    if (m) {
      if (m[2] === "events" && req.method === "GET") return ROOMS.subscribe(m[1], url.searchParams.get("token"), req, res);
      if (m[2] === "join" && req.method === "POST") return sendJSON(res, 200, ROOMS.join(m[1], await readBody(req)));
      if (m[2] === "action" && req.method === "POST") return sendJSON(res, 200, ROOMS.action(m[1], await readBody(req)));
    }
    if (url.pathname.startsWith("/api/")) return sendJSON(res, 404, { error: "Không có API này" });
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    serveStatic(req, res);
  } catch (e) {
    sendJSON(res, e.status || 500, { error: e.message || "Lỗi máy chủ" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Bàn Vây đang chạy tại http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  console.log("Engine trên máy chủ: " + (Object.values(ENGINES).map(e => e.name).join(", ") || "không có (chỉ dùng máy trong trình duyệt)"));
  if (GNUGO) console.log("  GNU Go: " + GNUGO);
  if (KATAGO_CMD) console.log("  KataGo: " + KATAGO_CMD);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  try { ROOMS.flush(); } catch (e) { console.error("Lưu phòng lỗi:", e.message); }
  for (const e of Object.values(ENGINES)) for (const r of ["chinese", "japanese"]) { const p = e.proc(r); if (p) p.kill(); }
  process.exit(0);
});

/*
 * Bàn Vây — phòng chơi trực tuyến
 *  - Sảnh công khai, phòng 2 người + người xem, máy chủ kiểm tra mọi nước đi bằng rules.js
 *  - Đẩy trạng thái qua Server-Sent Events, nhận thao tác qua POST JSON
 *  - Lưu phòng vào tệp JSON để khởi động lại máy chủ không mất ván
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Game } = require("../public/js/rules.js");

const MAX_ROOMS = 500;
const MAX_CONNS_PER_ROOM = 50;
const HOUR = 3600e3, DAY = 24 * HOUR;
const ID_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ERRORS = {
  occupied: "Điểm này đã có quân.", suicide: "Nước tự sát bị cấm: nhóm quân sẽ không còn khí.",
  ko: "Luật cướp (kô): nước này lặp lại thế cờ cũ. Hãy đi chỗ khác trước.", over: "Ván đã kết thúc."
};

function err(status, msg) { return Object.assign(new Error(msg), { status }); }
function cleanName(s) { return String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 24) || "Người chơi"; }
function cleanToken(t) {
  t = String(t || "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) throw err(400, "Thiếu mã người chơi");
  return t;
}

function createRooms(opt = {}) {
  const file = opt.file || null;
  const now = opt.now || (() => Date.now());
  const rooms = new Map();
  let saveTimer = null;

  // ---------- lưu trữ ----------
  function serialize(r) {
    const { conns, game, ...rest } = r; return rest;
  }
  function load() {
    if (!file) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return; }
    for (const r of data.rooms || []) {
      try { r.conns = new Set(); r.game = null; gameOf(r); rooms.set(r.id, r); } catch (e) { /* bỏ phòng hỏng */ }
    }
  }
  function flush() {
    if (!file) return;
    clearTimeout(saveTimer); saveTimer = null;
    const body = JSON.stringify({ v: 1, rooms: [...rooms.values()].map(serialize) });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
  }
  function scheduleSave() {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => { try { flush(); } catch (e) { console.error("Lưu phòng lỗi:", e.message); } }, 1000);
    if (saveTimer.unref) saveTimer.unref();
  }

  // ---------- ván cờ ----------
  function gameOf(r) {
    if (r.game) return r.game;
    const g = new Game(r.cfg);
    for (const p of r.moves) {
      const res = p < 0 ? g.pass() : g.play(p);
      if (res.err) throw new Error("Ván lưu không hợp lệ");
    }
    return (r.game = g);
  }
  function seatOf(r, token) { return r.seats[1] && r.seats[1].token === token ? 1 : r.seats[2] && r.seats[2].token === token ? 2 : 0; }
  function bothSeated(r) { return !!(r.seats[1] && r.seats[2]); }
  function clockRunning(r) { return r.phase === "play" && bothSeated(r); }
  function stopClock(r) {
    if (clockRunning(r)) { const g = gameOf(r); r.clocks[g.turn] += now() - r.turnStart; }
    r.turnStart = now();
  }
  function online(r, color) { const s = r.seats[color]; if (!s) return false; for (const c of r.conns) if (c.token === s.token) return true; return false; }

  function watchers(r) { return new Set([...r.conns].filter(c => !seatOf(r, c.token)).map(c => c.token)).size; }
  function publicState(r) {
    const g = gameOf(r);
    return {
      id: r.id, cfg: r.cfg, moves: r.moves, phase: r.phase, dead: r.dead, accept: r.accept,
      resigned: r.resigned, result: r.result, undoReq: r.undoReq,
      players: { 1: r.seats[1] ? { name: r.seats[1].name, online: online(r, 1) } : null, 2: r.seats[2] ? { name: r.seats[2].name, online: online(r, 2) } : null },
      clocks: r.clocks, running: clockRunning(r), elapsed: clockRunning(r) ? now() - r.turnStart : 0, turn: g.turn,
      watchers: watchers(r), updated: r.updated
    };
  }
  function lobbyEntry(r) {
    return {
      id: r.id, size: r.cfg.size, rules: r.cfg.rules, komi: r.cfg.komi, handicap: r.cfg.handicap,
      black: r.seats[1] ? r.seats[1].name : null, white: r.seats[2] ? r.seats[2].name : null,
      open: !bothSeated(r), phase: r.phase, moves: r.moves.length, watchers: watchers(r), updated: r.updated
    };
  }

  function broadcast(r) {
    const pub = publicState(r);
    for (const c of r.conns) send(c, "state", { ...pub, you: seatOf(r, c.token) });
  }
  function send(c, event, data) { try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) { /* kết nối đã đóng */ } }
  function changed(r) { r.updated = now(); scheduleSave(); broadcast(r); }

  // ---------- thao tác ----------
  function newId() {
    for (;;) {
      const b = crypto.randomBytes(6); let id = "";
      for (const x of b) id += ID_CHARS[x % ID_CHARS.length];
      if (!rooms.has(id)) return id;
    }
  }
  function get(id) {
    const r = rooms.get(String(id || "").toUpperCase());
    if (!r) throw err(404, "Không tìm thấy phòng (có thể đã bị xoá do lâu không chơi).");
    return r;
  }

  function create(b) {
    const token = cleanToken(b.token), name = cleanName(b.name);
    const size = Number(b.size);
    if (!Number.isInteger(size) || size < 5 || size > 19) throw err(400, "Kích thước bàn không hợp lệ");
    const komi = Number(b.komi);
    if (!Number.isFinite(komi) || Math.abs(komi) > 50 || Math.round(komi * 2) !== komi * 2) throw err(400, "Komi không hợp lệ");
    const rules = b.rules === "japanese" ? "japanese" : "chinese";
    const handicap = Number(b.handicap) || 0;
    if (!Number.isInteger(handicap) || handicap < 0 || handicap > 9) throw err(400, "Số quân chấp không hợp lệ");
    // Bỏ phòng cũ của người này nếu chưa ai vào và chưa đi nước nào
    for (const r of rooms.values()) if (!bothSeated(r) && !r.moves.length && seatOf(r, token)) { closeConns(r); rooms.delete(r.id); }
    if (rooms.size >= MAX_ROOMS) prune(true);
    if (rooms.size >= MAX_ROOMS) throw err(503, "Máy chủ đang có quá nhiều phòng, thử lại sau.");
    let color = b.color === 2 || b.color === "2" ? 2 : b.color === 1 || b.color === "1" ? 1 : (crypto.randomInt(2) + 1);
    const g = new Game({ size, komi, rules, handicap });
    const r = {
      id: newId(), cfg: { size, komi, rules, handicap: g.handicap }, seats: { 1: null, 2: null },
      moves: [], phase: "play", dead: [], accept: { 1: false, 2: false }, resigned: 0, result: null, undoReq: 0,
      clocks: { 1: 0, 2: 0 }, turnStart: now(), created: now(), updated: now(), conns: new Set(), game: g
    };
    r.seats[color] = { token, name };
    rooms.set(r.id, r); scheduleSave();
    return { id: r.id, color };
  }

  function join(id, b) {
    const r = get(id), token = cleanToken(b.token), name = cleanName(b.name);
    let seat = seatOf(r, token);
    if (!seat) {
      seat = !r.seats[1] ? 1 : !r.seats[2] ? 2 : 0;
      if (!seat) return { id: r.id, color: 0 };
      r.seats[seat] = { token, name };
      if (bothSeated(r)) r.turnStart = now();
    } else r.seats[seat].name = name;
    changed(r);
    return { id: r.id, color: seat };
  }

  function action(id, b) {
    const r = get(id), token = cleanToken(b.token), me = seatOf(r, token);
    if (!me) throw err(403, "Bạn đang xem, không phải người chơi trong phòng này.");
    const g = gameOf(r), opp = 3 - me;
    const type = String(b.type || "");
    if (type === "move" || type === "pass") {
      if (r.phase !== "play" || r.resigned) throw err(409, ERRORS.over);
      if (!bothSeated(r)) throw err(409, "Đang chờ đối thủ vào phòng.");
      if (g.turn !== me) throw err(409, "Chưa tới lượt bạn.");
      stopClock(r);
      if (type === "move") {
        const p = Number(b.p);
        if (!Number.isInteger(p) || p < 0 || p >= g.N) throw err(400, "Nước đi không hợp lệ");
        const res = g.play(p);
        if (res.err) throw err(409, ERRORS[res.err] || "Nước đi không hợp lệ.");
        r.moves.push(p);
      } else {
        g.pass(); r.moves.push(-1);
        if (g.passes >= 2) { r.phase = "scoring"; r.dead = []; r.accept = { 1: false, 2: false }; }
      }
      r.undoReq = 0;
    } else if (type === "resign") {
      if (r.phase === "over") throw err(409, ERRORS.over);
      stopClock(r);
      r.resigned = me; r.phase = "over"; r.undoReq = 0;
      r.result = { winner: opp, reason: "resign" };
    } else if (type === "toggle-dead") {
      if (r.phase !== "scoring") throw err(409, "Chưa tới phần đếm điểm.");
      const p = Number(b.p);
      if (!Number.isInteger(p) || p < 0 || p >= g.N || !g.board[p]) throw err(400, "Hãy bấm vào một nhóm quân.");
      const dead = new Set(r.dead), isDead = dead.has(p);
      for (const q of g.chain(g.board, p).stones) isDead ? dead.delete(q) : dead.add(q);
      r.dead = [...dead]; r.accept = { 1: false, 2: false };
    } else if (type === "accept-score") {
      if (r.phase !== "scoring") throw err(409, "Chưa tới phần đếm điểm.");
      r.accept[me] = true;
      if (r.accept[1] && r.accept[2]) {
        const sc = g.score(new Set(r.dead));
        r.phase = "over";
        r.result = { winner: sc.winner, reason: "score", margin: sc.margin, black: sc.black, white: sc.white };
      }
    } else if (type === "resume") {
      if (r.phase !== "scoring") throw err(409, "Không ở phần đếm điểm.");
      r.phase = "play"; r.dead = []; r.accept = { 1: false, 2: false };
      g.passes = 0; r.turnStart = now();
    } else if (type === "undo-request") {
      if (r.phase === "over") throw err(409, ERRORS.over);
      if (!g.moves.some(m => m.c === me)) throw err(409, "Bạn chưa đi nước nào để xin đi lại.");
      r.undoReq = me;
    } else if (type === "undo-answer") {
      if (r.undoReq !== opp) throw err(409, "Không có yêu cầu đi lại nào.");
      r.undoReq = 0;
      if (b.ok) {
        stopClock(r);
        let k = g.moves.length - 1;
        while (k >= 0 && g.moves[k].c !== opp) k--;
        if (k >= 0) {
          r.moves.length = k; r.game = null; gameOf(r);
          r.phase = "play"; r.dead = []; r.accept = { 1: false, 2: false };
          r.turnStart = now();
        }
      }
    } else throw err(400, "Thao tác không hợp lệ");
    changed(r);
    return { ok: true };
  }

  // ---------- SSE ----------
  function subscribe(id, token, req, res) {
    const r = get(id);
    if (r.conns.size >= MAX_CONNS_PER_ROOM) throw err(503, "Phòng đã quá đông người xem.");
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive", "X-Accel-Buffering": "no"
    });
    res.write("retry: 3000\n\n");
    const c = { res, token: String(token || "") };
    r.conns.add(c);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch (e) { } }, 20000);
    const bye = () => { clearInterval(ping); if (r.conns.delete(c)) broadcast(r); };
    req.on("close", bye); res.on("error", bye);
    broadcast(r);
  }
  function closeConns(r) { for (const c of r.conns) { try { c.res.end(); } catch (e) { } } r.conns.clear(); }

  // ---------- dọn dẹp ----------
  function prune(force) {
    const t = now(); let n = 0;
    for (const r of rooms.values()) {
      const idle = t - r.updated;
      const stale = (!bothSeated(r) && idle > DAY) || (r.phase === "over" && idle > 7 * DAY) || idle > 30 * DAY;
      if ((stale || (force && r.phase === "over")) && !r.conns.size) { rooms.delete(r.id); n++; }
    }
    if (n) scheduleSave();
    return n;
  }

  function lobby() {
    return [...rooms.values()].filter(r => r.phase !== "over")
      .sort((a, b) => (bothSeated(a) - bothSeated(b)) || b.updated - a.updated)
      .slice(0, 50).map(lobbyEntry);
  }

  load();
  return { create, join, action, subscribe, lobby, prune, flush, get, publicState, rooms };
}

module.exports = { createRooms };

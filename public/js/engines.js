/*
 * Bàn Vây — kết nối máy chơi
 *  - "local": nhiều Web Worker chạy MCTS song song (gộp thống kê ở gốc)
 *  - "gnugo" / "katago": gọi máy chủ Node (server/server.js) qua /api, máy chủ nói chuyện GTP với engine
 */
(function (root) {
  "use strict";

  const LOCAL_LEVELS = [
    { id: 1, name: "Nhập môn", timeMs: 400, maxIter: 300, temp: true },
    { id: 2, name: "Dễ", timeMs: 800, temp: true },
    { id: 3, name: "Vừa", timeMs: 1500 },
    { id: 4, name: "Khó", timeMs: 4000 },
    { id: 5, name: "Rất khó", timeMs: 9000 }
  ];

  class LocalPool {
    constructor() {
      this.size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      this.workers = [];
      this.seq = 0;
      this.pending = new Map();
      for (let i = 0; i < this.size; i++) {
        const w = new Worker("js/ai-worker.js");
        w.onmessage = e => { const cb = this.pending.get(e.data.id); if (cb) { this.pending.delete(e.data.id); cb(e.data); } };
        w.onerror = e => { console.error("AI worker", e.message); };
        this.workers.push(w);
      }
    }
    call(w, msg) { return new Promise((res, rej) => { const id = ++this.seq; this.pending.set(id, d => d.ok ? res(d) : rej(new Error(d.error))); w.postMessage({ ...msg, id }); }); }
    // Huỷ việc đang tính bằng cách tạo lại worker
    cancel() {
      if (!this.pending.size) return;
      this.workers.forEach(w => w.terminate());
      for (const cb of this.pending.values()) cb({ ok: false, error: "cancelled" });
      this.pending.clear();
      const fresh = new LocalPool(); this.workers = fresh.workers; this.size = fresh.size;
      this.workers.forEach(w => w.onmessage = e => { const cb = this.pending.get(e.data.id); if (cb) { this.pending.delete(e.data.id); cb(e.data); } });
    }
  }

  let pool = null;
  function getPool() { return pool || (pool = new LocalPool()); }

  function forbiddenFor(game) {
    const f = [];
    for (let p = 0; p < game.N; p++) if (!game.board[p] && game.check(p).err) f.push(p);
    return f;
  }

  async function localGenmove(game, level) {
    const L = LOCAL_LEVELS.find(l => l.id === level) || LOCAL_LEVELS[2];
    const P = getPool();
    const msg = {
      op: "genmove", size: game.size, board: Array.from(game.board), turn: game.turn,
      komi: game.komi, passes: game.passes, last: game.lastMove >= 0 ? game.lastMove : -1,
      forbidden: forbiddenFor(game), timeMs: L.timeMs, maxIter: L.maxIter ? Math.ceil(L.maxIter / P.size) : undefined
    };
    const res = await Promise.all(P.workers.map(w => P.call(w, msg)));
    const agg = new Map(); let playouts = 0, scoreSum = 0;
    for (const r of res) {
      playouts += r.playouts; scoreSum += r.scoreMean * r.playouts;
      for (const k of r.kids) { const a = agg.get(k.m) || { m: k.m, n: 0, w: 0 }; a.n += k.n; a.w += k.w; agg.set(k.m, a); }
    }
    const kids = [...agg.values()];
    if (!kids.length) return { move: -1, winrate: 0.5, lead: 0, playouts };
    let pick;
    if (L.temp) {
      const tot = kids.reduce((s, k) => s + k.n * k.n, 0); let r = Math.random() * tot;
      for (const k of kids) { r -= k.n * k.n; if (r <= 0) { pick = k; break; } }
    }
    if (!pick) pick = kids.reduce((a, b) => b.n > a.n ? b : a);
    const wrMover = pick.w / pick.n;
    const lead = playouts ? scoreSum / playouts : 0; // điểm Đen trừ Trắng (đã tính komi)
    return { move: pick.m, winrateBlack: game.turn === 1 ? wrMover : 1 - wrMover, lead, playouts,
      top: kids.sort((a, b) => b.n - a.n).slice(0, 5).map(k => ({ move: k.m, visits: k.n, winrate: k.w / k.n })) };
  }

  async function localOwnership(game, timeMs = 1200) {
    const P = getPool();
    const msg = { op: "ownership", size: game.size, board: Array.from(game.board), turn: game.turn, timeMs };
    const res = await Promise.all(P.workers.map(w => P.call(w, msg)));
    const own = new Array(game.N).fill(0); let tot = 0;
    for (const r of res) { tot += r.playouts; r.ownership.forEach((v, i) => own[i] += v * r.playouts); }
    return own.map(v => v / tot);
  }

  // ---------- Máy chủ ----------
  async function api(path, body) {
    const r = await fetch("api/" + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ("Máy chủ trả lỗi " + r.status));
    return j;
  }
  async function serverEngines() {
    try { const j = await api("engines"); return Array.isArray(j.engines) ? j.engines : []; }
    catch (e) { return []; }
  }
  function serverPayload(game, engine, level) {
    return {
      engine, level, size: game.size, komi: game.komi, rules: game.rules,
      setup: game.setup.map(p => game.toGTP(p)),
      setupWhite: game.setupWhite.map(p => game.toGTP(p)),
      moves: game.moves.map(m => [m.c === 1 ? "B" : "W", game.toGTP(m.p)])
    };
  }
  async function serverGenmove(game, engine, level) {
    const j = await api("genmove", { ...serverPayload(game, engine, level), color: game.turn === 1 ? "B" : "W" });
    const mv = String(j.move || "").toLowerCase();
    const move = mv === "pass" ? -1 : mv === "resign" ? -2 : game.fromGTP(j.move);
    if (move === null) throw new Error("Engine trả về nước không đọc được: " + j.move);
    return { move, winrateBlack: j.winrateBlack, lead: j.lead };
  }
  async function serverDead(game, engine) {
    const j = await api("dead", serverPayload(game, engine, 0));
    return (j.dead || []).map(v => game.fromGTP(v)).filter(p => p !== null && p >= 0);
  }

  root.Engines = {
    LOCAL_LEVELS,
    serverEngines,
    async genmove(game, engine, level) {
      if (engine === "local") return localGenmove(game, level);
      return serverGenmove(game, engine, level);
    },
    async deadStones(game, engine) {
      if (engine !== "local") {
        try { return { dead: await serverDead(game, engine), source: engine }; } catch (e) { /* dùng cách trong trình duyệt */ }
      }
      const own = await localOwnership(game);
      // Gom theo từng nhóm quân: nhóm có quyền sở hữu nghiêng hẳn về đối phương là quân chết
      const dead = [], seen = new Set();
      for (let p = 0; p < game.N; p++) {
        if (!game.board[p] || seen.has(p)) continue;
        const ch = game.chain(game.board, p).stones; ch.forEach(q => seen.add(q));
        const sign = game.board[p] === 1 ? 1 : -1;
        const avg = ch.reduce((s, q) => s + own[q], 0) / ch.length * sign;
        if (avg < -0.3) dead.push(...ch);
      }
      return { dead, source: "local" };
    },
    cancel() { if (pool) pool.cancel(); }
  };
})(self);

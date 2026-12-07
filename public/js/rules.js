/*
 * Bàn Vây — luật cờ vây
 * Bàn N×N, bắt quân, cấm tự sát, cấm lặp thế cờ (positional superko),
 * chấp quân, tính điểm Trung Quốc (diện tích) và Nhật – Hàn (đất + tù binh), SGF.
 * Chạy được cả trên trình duyệt (window.GoRules) lẫn Node (require).
 */
(function (root) {
  "use strict";

  const COLS = "ABCDEFGHJKLMNOPQRSTUVWXYZ"; // bỏ chữ I theo quy ước GTP
  const EMPTY = 0, BLACK = 1, WHITE = 2;

  function edgeLine(n) { return n >= 13 ? 3 : 2; }

  function starPoints(n) {
    if (n < 7) return [];
    const e = edgeLine(n), f = n - 1 - e, m = (n - 1) / 2;
    const pts = [[e, e], [e, f], [f, e], [f, f]];
    if (n % 2) {
      pts.push([m, m]);
      if (n >= 19) pts.push([e, m], [m, e], [m, f], [f, m]);
    }
    return pts;
  }

  // Vị trí chấp quân chuẩn, [hàng, cột] với hàng 0 ở trên cùng
  function handicapPoints(n, h) {
    if (h < 2 || n < 7) return [];
    const e = edgeLine(n), f = n - 1 - e, m = (n - 1) / 2;
    const ur = [e, f], ll = [f, e], lr = [f, f], ul = [e, e];
    const odd = n % 2 === 1;
    const c = [m, m], lm = [m, e], rm = [m, f], tm = [e, m], bm = [f, m];
    const table = {
      2: [ur, ll], 3: [ur, ll, lr], 4: [ur, ll, lr, ul],
      5: [ur, ll, lr, ul, c], 6: [ur, ll, lr, ul, lm, rm],
      7: [ur, ll, lr, ul, lm, rm, c], 8: [ur, ll, lr, ul, lm, rm, tm, bm],
      9: [ur, ll, lr, ul, lm, rm, tm, bm, c]
    };
    const max = maxHandicap(n);
    const pts = table[Math.min(h, max)] || [];
    return odd ? pts : pts.filter(p => Number.isInteger(p[0]) && Number.isInteger(p[1]));
  }
  function maxHandicap(n) { return n >= 13 ? 9 : n >= 9 ? 5 : 4; }

  // Bảng băm Zobrist cố định theo kích thước bàn
  const zobCache = {};
  function zobrist(n) {
    if (zobCache[n]) return zobCache[n];
    let s = 0x9e3779b9 ^ n;
    const rnd = () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
    const z = { 1: [], 2: [] };
    for (let i = 0; i < n * n; i++) { z[1].push([rnd(), rnd()]); z[2].push([rnd(), rnd()]); }
    return (zobCache[n] = z);
  }

  function buildAdj(n) {
    const adj = [];
    for (let p = 0; p < n * n; p++) {
      const r = (p / n) | 0, c = p % n, a = [];
      if (r > 0) a.push(p - n);
      if (r < n - 1) a.push(p + n);
      if (c > 0) a.push(p - 1);
      if (c < n - 1) a.push(p + 1);
      adj.push(a);
    }
    return adj;
  }

  class Game {
    constructor(opt = {}) {
      this.size = opt.size || 19;
      this.komi = opt.komi === undefined ? 7.5 : Number(opt.komi);
      this.rules = opt.rules === "japanese" ? "japanese" : "chinese";
      this.handicap = Math.max(0, Math.min(opt.handicap || 0, maxHandicap(this.size)));
      if (this.handicap === 1) this.handicap = 0;
      this.N = this.size * this.size;
      this.adj = buildAdj(this.size);
      this.zob = zobrist(this.size);
      this.setup = opt.setup ? opt.setup.slice()
        : handicapPoints(this.size, this.handicap).map(([r, c]) => r * this.size + c);
      this.setupWhite = opt.setupWhite ? opt.setupWhite.slice() : [];
      this.reset();
    }

    reset() {
      this.board = new Int8Array(this.N);
      this.h1 = 0; this.h2 = 0;
      for (const p of this.setup) { this.board[p] = BLACK; this._xor(BLACK, p); }
      for (const p of this.setupWhite) { this.board[p] = WHITE; this._xor(WHITE, p); }
      this.turn = this.setup.length && !this.setupWhite.length ? WHITE : BLACK;
      this.moves = [];
      this.captures = { 1: 0, 2: 0 };
      this.seen = new Set([this.key()]);
      this.passes = 0;
      this.lastMove = null;
      this.resigned = 0;
      this.states = [this._snap()];
    }

    _xor(color, p) { const z = this.zob[color][p]; this.h1 ^= z[0]; this.h2 ^= z[1]; }
    key() { return this.h1 + ":" + this.h2; }
    _snap() { return { board: this.board.slice(), captures: { ...this.captures }, last: this.lastMove, turn: this.turn }; }

    chain(board, p) {
      const col = board[p], stones = [p], libs = new Set(), seen = new Set([p]);
      for (let i = 0; i < stones.length; i++) {
        for (const q of this.adj[stones[i]]) {
          if (board[q] === EMPTY) libs.add(q);
          else if (board[q] === col && !seen.has(q)) { seen.add(q); stones.push(q); }
        }
      }
      return { stones, libs };
    }

    hasLiberty(board, p) {
      const col = board[p], stack = [p], seen = new Set([p]);
      while (stack.length) {
        const x = stack.pop();
        for (const q of this.adj[x]) {
          if (board[q] === EMPTY) return true;
          if (board[q] === col && !seen.has(q)) { seen.add(q); stack.push(q); }
        }
      }
      return false;
    }

    // Kiểm tra một nước đi mà không đổi trạng thái ván cờ
    check(p, color = this.turn) {
      if (this.resigned) return { err: "over" };
      if (!(p >= 0 && p < this.N)) return { err: "range" };
      if (this.board[p] !== EMPTY) return { err: "occupied" };
      const b = this.board.slice(), op = 3 - color;
      let h1 = this.h1, h2 = this.h2;
      const xor = (c, q) => { const z = this.zob[c][q]; h1 ^= z[0]; h2 ^= z[1]; };
      b[p] = color; xor(color, p);
      const captured = [];
      for (const q of this.adj[p]) {
        if (b[q] === op && !this.hasLiberty(b, q)) {
          for (const s of this.chain(b, q).stones) { b[s] = EMPTY; xor(op, s); captured.push(s); }
        }
      }
      if (!this.hasLiberty(b, p)) return { err: "suicide" };
      const key = h1 + ":" + h2;
      if (this.seen.has(key)) return { err: "ko" };
      return { board: b, captured, h1, h2, key };
    }

    isLegal(p, color = this.turn) { return !this.check(p, color).err; }

    play(p) {
      const r = this.check(p, this.turn);
      if (r.err) return r;
      this.board = r.board; this.h1 = r.h1; this.h2 = r.h2;
      this.captures[this.turn] += r.captured.length;
      this.moves.push({ c: this.turn, p, cap: r.captured });
      this.seen.add(r.key);
      this.passes = 0;
      this.lastMove = p;
      this.turn = 3 - this.turn;
      this.states.push(this._snap());
      return r;
    }

    pass() {
      if (this.resigned) return { err: "over" };
      this.moves.push({ c: this.turn, p: -1, cap: [] });
      this.passes++;
      this.lastMove = -1;
      this.turn = 3 - this.turn;
      this.states.push(this._snap());
      return { pass: true, ended: this.passes >= 2 };
    }

    resign(color) { this.resigned = color; }

    // Lùi n nước bằng cách đánh lại từ đầu, đảm bảo trạng thái luôn nhất quán
    undo(n = 1) {
      const keep = this.moves.slice(0, Math.max(0, this.moves.length - n));
      this.reset();
      for (const m of keep) { if (m.p < 0) this.pass(); else this.play(m.p); }
    }

    // Lãnh thổ sau khi bỏ quân chết. owner: 1/2 cho đất hoặc quân sống, 0 trung lập.
    territory(dead = new Set()) {
      const n = this.N, b = this.board.slice();
      const deadCount = { 1: 0, 2: 0 };
      for (const p of dead) if (b[p]) { deadCount[b[p]]++; b[p] = EMPTY; }
      const owner = new Int8Array(n), seen = new Uint8Array(n);
      const terr = { 1: 0, 2: 0 }, stones = { 1: 0, 2: 0 };
      let neutral = 0;
      for (let i = 0; i < n; i++) {
        if (b[i]) { owner[i] = b[i]; stones[b[i]]++; continue; }
        if (seen[i]) continue;
        const region = [i]; seen[i] = 1; let touch = 0;
        for (let k = 0; k < region.length; k++) {
          for (const q of this.adj[region[k]]) {
            if (b[q]) touch |= b[q];
            else if (!seen[q]) { seen[q] = 1; region.push(q); }
          }
        }
        const o = touch === 1 ? 1 : touch === 2 ? 2 : 0;
        for (const q of region) owner[q] = o;
        if (o) terr[o] += region.length; else neutral += region.length;
      }
      return { owner, terr, stones, deadCount, neutral };
    }

    score(dead = new Set()) {
      const t = this.territory(dead);
      let black, white, rows;
      if (this.rules === "japanese") {
        const pB = this.captures[1] + t.deadCount[2], pW = this.captures[2] + t.deadCount[1];
        black = t.terr[1] + pB; white = t.terr[2] + pW + this.komi;
        rows = [["Đất", t.terr[1], t.terr[2]], ["Tù binh bắt trong ván", this.captures[1], this.captures[2]],
                ["Quân chết nhấc ra", t.deadCount[2], t.deadCount[1]], ["Komi", 0, this.komi]];
      } else {
        black = t.stones[1] + t.terr[1]; white = t.stones[2] + t.terr[2] + this.komi;
        rows = [["Quân sống trên bàn", t.stones[1], t.stones[2]], ["Đất", t.terr[1], t.terr[2]], ["Komi", 0, this.komi]];
      }
      const winner = black > white ? 1 : white > black ? 2 : 0;
      return { black, white, winner, margin: Math.abs(black - white), rows, territory: t };
    }

    // ---------- Tọa độ ----------
    toGTP(p) { if (p < 0) return "pass"; const r = (p / this.size) | 0, c = p % this.size; return COLS[c] + (this.size - r); }
    fromGTP(v) {
      v = String(v).trim().toUpperCase();
      if (v === "PASS") return -1;
      if (v === "RESIGN") return -2;
      const c = COLS.indexOf(v[0]), r = this.size - parseInt(v.slice(1), 10);
      if (c < 0 || c >= this.size || !(r >= 0 && r < this.size)) return null;
      return r * this.size + c;
    }
    toSGFPoint(p) { const r = (p / this.size) | 0, c = p % this.size; return String.fromCharCode(97 + c) + String.fromCharCode(97 + r); }
    fromSGFPoint(s) {
      if (!s || s === "tt" && this.size <= 19) return -1;
      const c = s.charCodeAt(0) - 97, r = s.charCodeAt(1) - 97;
      if (c < 0 || r < 0 || c >= this.size || r >= this.size) return null;
      return r * this.size + c;
    }

    // ---------- SGF ----------
    toSGF(meta = {}) {
      const esc = s => String(s || "").replace(/\\/g, "\\\\").replace(/]/g, "\\]");
      let s = `(;GM[1]FF[4]CA[UTF-8]AP[BanVay:1.0]SZ[${this.size}]KM[${this.komi}]RU[${this.rules === "japanese" ? "Japanese" : "Chinese"}]`;
      if (meta.date) s += `DT[${esc(meta.date)}]`;
      if (meta.black) s += `PB[${esc(meta.black)}]`;
      if (meta.white) s += `PW[${esc(meta.white)}]`;
      if (meta.result) s += `RE[${esc(meta.result)}]`;
      if (this.setup.length) s += (this.setupWhite.length ? "" : `HA[${this.setup.length}]`) + "AB" + this.setup.map(p => `[${this.toSGFPoint(p)}]`).join("");
      if (this.setupWhite.length) s += "AW" + this.setupWhite.map(p => `[${this.toSGFPoint(p)}]`).join("");
      if (this.setupWhite.length && this.moves.length === 0 && this.turn === WHITE) s += "PL[W]";
      s += "\n";
      this.moves.forEach((m, i) => {
        s += `;${m.c === BLACK ? "B" : "W"}[${m.p < 0 ? "" : this.toSGFPoint(m.p)}]`;
        if ((i + 1) % 10 === 0) s += "\n";
      });
      return s + ")\n";
    }

    static parseSGF(text) {
      // Chỉ lấy nhánh chính; bỏ qua các biến thể
      let i = 0;
      const t = String(text);
      const nodes = [];
      function skipWs() { while (i < t.length && /\s/.test(t[i])) i++; }
      function readValue() {
        let v = ""; i++; // bỏ '['
        while (i < t.length && t[i] !== "]") { if (t[i] === "\\") i++; v += t[i++]; }
        i++; return v;
      }
      function readNode() {
        const props = {};
        while (i < t.length) {
          skipWs();
          const m = /^[A-Za-z]+/.exec(t.slice(i, i + 12));
          if (!m) break;
          const id = m[0].replace(/[a-z]/g, ""); i += m[0].length; skipWs();
          const vals = [];
          while (t[i] === "[") { vals.push(readValue()); skipWs(); }
          if (id) props[id] = vals;
        }
        return props;
      }
      function readTree(main) {
        i++; // '('
        while (i < t.length) {
          skipWs();
          if (t[i] === ";") { i++; const nd = readNode(); if (main) nodes.push(nd); }
          else if (t[i] === "(") { readTree(main); main = false; }
          else if (t[i] === ")") { i++; return; }
          else i++;
        }
      }
      skipWs();
      if (t[i] !== "(") throw new Error("Không phải tệp SGF hợp lệ");
      readTree(true);
      if (!nodes.length) throw new Error("Tệp SGF trống");
      return nodes;
    }

    static fromSGF(text) {
      const nodes = Game.parseSGF(text), root = nodes[0];
      const size = parseInt((root.SZ || ["19"])[0], 10);
      if (!(size >= 5 && size <= 25)) throw new Error("Kích thước bàn không hỗ trợ: " + size);
      const komi = root.KM ? parseFloat(root.KM[0]) || 0 : 6.5;
      const ru = (root.RU || [""])[0].toLowerCase();
      const rules = /jap|kor/.test(ru) ? "japanese" : "chinese";
      const probe = new Game({ size });
      const pts = list => (list || []).map(s => probe.fromSGFPoint(s)).filter(p => p !== null && p >= 0);
      const setup = pts(root.AB), setupWhite = pts(root.AW);
      const g = new Game({ size, komi, rules, setup, setupWhite });
      g.handicap = setupWhite.length ? 0 : setup.length;
      if (root.PL) { g.turn = /^w/i.test(root.PL[0]) ? WHITE : BLACK; g.states[0].turn = g.turn; }
      const meta = { black: (root.PB || [""])[0], white: (root.PW || [""])[0], result: (root.RE || [""])[0] };
      const all = [root].concat(nodes.slice(1));
      for (const nd of all) {
        for (const col of ["B", "W"]) {
          if (!nd[col]) continue;
          const color = col === "B" ? BLACK : WHITE;
          if (g.turn !== color) { g.turn = color; } // chấp nhận tệp có hai nước liền cùng màu
          const p = g.fromSGFPoint(nd[col][0]);
          if (p === null) throw new Error("Tọa độ SGF không hợp lệ: " + nd[col][0]);
          const r = p < 0 ? g.pass() : g.play(p);
          if (r.err) throw new Error(`Nước ${g.moves.length + 1} không hợp lệ (${r.err})`);
        }
      }
      return { game: g, meta };
    }
  }

  const api = { Game, starPoints, handicapPoints, maxHandicap, COLS, EMPTY, BLACK, WHITE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GoRules = api;
})(typeof self !== "undefined" ? self : this);

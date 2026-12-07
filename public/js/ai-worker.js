/*
 * Bàn Vây — máy chơi chạy trong trình duyệt
 * Monte Carlo Tree Search + RAVE (AMAF) theo cách của Michi (Petr Baudiš, MIT):
 *  - mô phỏng "nặng": xử lý atari quanh 2 nước gần nhất, mẫu 3×3 (hane, cắt, đi biên), tránh tự lấp mắt / tự atari
 *  - giá trị ban đầu cho cây: nước bắt quân, mẫu 3×3, gần nước vừa đi, phạt nước tự atari và nước đường 1–2 ở vùng trống
 * Giao tiếp qua postMessage: op "genmove" và "ownership".
 * Có thể require() trong Node để kiểm thử.
 */
"use strict";
const PASS = -1;
let N = 0, W, SZ, DIR, DIAG, ON, IDX, LINE, mark, stack, stamp = 0, lastLib = -1, lastSize = 0, STRIDES, firstColor;

// ---------- Mẫu 3×3 (theo Michi). X/O: hai màu, x: không phải X, o: không phải O, ?: bất kỳ, ' ': ngoài bàn ----------
const PAT3_SRC = [
  ["XOX", "...", "???"],  // hane bao
  ["XO.", "...", "?.?"],  // hane không cắt
  ["XO?", "X..", "x.?"],  // magari
  [".O.", "X..", "..."],  // tựa / chéo
  ["XO?", "O.o", "?o?"],  // cắt không được bảo vệ
  ["XO?", "O.X", "???"],  // cắt sau khi nhòm
  ["?X?", "O.O", "ooo"],  // cắt kiểu de
  ["OX?", "o.O", "???"],  // cắt keima
  ["X.?", "O.?", "   "],  // biên: đuổi
  ["OX?", "X.O", "   "],  // biên: chặn cắt
  ["?X?", "x.O", "   "],  // biên: chặn nối
  ["?XO", "x.x", "   "],  // biên: sagari
  ["?OX", "X.O", "   "]   // biên: cắt
];
const PAT3 = new Uint8Array(65536);
(function buildPat3() {
  const rot = p => [p[6], p[3], p[0], p[7], p[4], p[1], p[8], p[5], p[2]];
  const vflip = p => [p[6], p[7], p[8], p[3], p[4], p[5], p[0], p[1], p[2]];
  const hflip = p => [p[2], p[1], p[0], p[5], p[4], p[3], p[8], p[7], p[6]];
  const swap = p => p.map(ch => ({ X: "O", O: "X", x: "o", o: "x" }[ch] || ch));
  const OPT = { "?": ".XO ", x: ".O ", o: ".X " };
  const VAL = { ".": 0, X: 1, O: 2, " ": 3 };
  const ORDER = [0, 1, 2, 3, 5, 6, 7, 8];
  function emit(p, i) {
    while (i < 9 && !OPT[p[i]]) i++;
    if (i === 9) { let k = 0; ORDER.forEach((j, b) => { k |= VAL[p[j]] << (2 * b); }); PAT3[k] = 1; return; }
    for (const ch of OPT[p[i]]) { const q = p.slice(); q[i] = ch; emit(q, i + 1); }
  }
  for (const src of PAT3_SRC) {
    let base = src.join("").split("");
    for (const a of [base, rot(base)]) for (const b of [a, vflip(a)]) for (const c of [b, hflip(b)]) for (const d of [c, swap(c)]) emit(d, 0);
  }
})();
function pat3Key(c, p) {
  return c[p - W - 1] | (c[p - W] << 2) | (c[p - W + 1] << 4) | (c[p - 1] << 6) | (c[p + 1] << 8) | (c[p + W - 1] << 10) | (c[p + W] << 12) | (c[p + W + 1] << 14);
}

function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }
function init(n) {
  if (n === N) return;
  N = n; W = n + 2; SZ = W * W;
  DIR = [-W, 1, W, -1]; DIAG = [-W - 1, -W + 1, W - 1, W + 1];
  ON = new Int32Array(n * n); IDX = new Int32Array(SZ).fill(-1); LINE = new Uint8Array(SZ);
  let k = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const p = (r + 1) * W + c + 1; ON[k] = p; IDX[p] = k++;
    LINE[p] = Math.min(r, c, n - 1 - r, n - 1 - c) + 1;
  }
  mark = new Int32Array(SZ); stack = new Int32Array(SZ); firstColor = new Uint8Array(SZ);
  STRIDES = []; const M = n * n;
  for (let s = 1; s < M && STRIDES.length < 96; s++) if (gcd(s, M) === 1) STRIDES.push(s);
}

// Đếm khí của nhóm chứa p, dừng sớm khi đạt max. lastLib = khí tìm thấy cuối, lastSize = số quân (đúng khi không dừng sớm)
function libs(c, p, max) {
  const col = c[p]; stamp++; let sp = 0, n = 0; stack[sp++] = p; mark[p] = stamp; lastSize = 1;
  while (sp) {
    const x = stack[--sp];
    for (let d = 0; d < 4; d++) {
      const q = x + DIR[d]; if (mark[q] === stamp) continue; const v = c[q];
      if (v === 0) { mark[q] = stamp; n++; lastLib = q; if (n >= max) return n; }
      else if (v === col) { mark[q] = stamp; stack[sp++] = q; lastSize++; }
    }
  }
  return n;
}
function removeGroup(c, p) {
  const col = c[p]; let sp = 0, n = 1; stack[sp++] = p; c[p] = 0;
  while (sp) { const x = stack[--sp]; for (let d = 0; d < 4; d++) { const q = x + DIR[d]; if (c[q] === col) { c[q] = 0; n++; stack[sp++] = q; } } }
  return n;
}
function isEye(c, p, col) {
  for (let d = 0; d < 4; d++) { const v = c[p + DIR[d]]; if (v !== col && v !== 3) return false; }
  let bad = 0, edge = 0;
  for (let d = 0; d < 4; d++) { const v = c[p + DIAG[d]]; if (v === 3) edge = 1; else if (v === 3 - col) bad++; }
  return edge ? bad === 0 : bad <= 1;
}

function Pos() { this.c = new Uint8Array(SZ).fill(3); for (let i = 0; i < ON.length; i++) this.c[ON[i]] = 0; this.ko = -1; this.turn = 1; this.passes = 0; this.last = -1; this.last2 = -1; }
Pos.prototype.clone = function () { const o = Object.create(Pos.prototype); o.c = this.c.slice(); o.ko = this.ko; o.turn = this.turn; o.passes = this.passes; o.last = this.last; o.last2 = this.last2; return o; };
Pos.prototype.legal = function (p) {
  const c = this.c; if (c[p] !== 0 || p === this.ko) return false; const me = this.turn, op = 3 - me;
  for (let d = 0; d < 4; d++) if (c[p + DIR[d]] === 0) return true;
  for (let d = 0; d < 4; d++) {
    const q = p + DIR[d], v = c[q];
    if (v === op) { if (libs(c, q, 2) === 1) return true; }
    else if (v === me) { if (libs(c, q, 2) >= 2) return true; }
  }
  return false;
};
Pos.prototype.play = function (p) {
  this.last2 = this.last;
  if (p === PASS) { this.ko = -1; this.passes++; this.turn = 3 - this.turn; this.last = -1; return 0; }
  const c = this.c, me = this.turn, op = 3 - me; c[p] = me; let cap = 0, capAt = -1;
  for (let d = 0; d < 4; d++) { const q = p + DIR[d]; if (c[q] === op && libs(c, q, 1) === 0) { cap += removeGroup(c, q); capAt = q; } }
  this.ko = -1;
  if (cap === 1) { let alone = true; for (let d = 0; d < 4; d++) if (c[p + DIR[d]] === me) alone = false; if (alone && libs(c, p, 2) === 1) this.ko = capAt; }
  this.passes = 0; this.turn = op; this.last = p; return cap;
};

function capturesSomething(pos, p) {
  const c = pos.c, op = 3 - pos.turn;
  for (let d = 0; d < 4; d++) { const q = p + DIR[d]; if (c[q] === op && libs(c, q, 2) === 1) return true; }
  return false;
}
// Nước tự đưa nhóm từ 2 quân trở lên vào atari (không bắt được gì)
function selfAtari(pos, p) {
  if (capturesSomething(pos, p)) return false;
  const c = pos.c; c[p] = pos.turn; const l = libs(c, p, 2); const big = l === 1 && lastSize >= 2; c[p] = 0;
  return big;
}

// Danh sách quân của nhóm chứa p
const gstones = new Int32Array(1024);
function groupStones(c, p) {
  const col = c[p]; stamp++; let sp = 0, n = 0; stack[sp++] = p; mark[p] = stamp;
  while (sp) { const x = stack[--sp]; gstones[n++] = x; for (let d = 0; d < 4; d++) { const q = x + DIR[d]; if (mark[q] !== stamp && c[q] === col) { mark[q] = stamp; stack[sp++] = q; } } }
  return n;
}
// Nước xử lý một nhóm đang bị atari (bắt nếu là quân đối phương; cứu nếu là quân mình). Trả -1 nếu không có.
function fixAtari(pos, g) {
  const c = pos.c, me = pos.turn;
  if (libs(c, g, 2) !== 1) return -1;
  const lib = lastLib;
  if (c[g] !== me) return pos.legal(lib) ? lib : -1;
  // quân mình bị atari: thử bắt ngược một nhóm đối phương kề bên cũng đang bị atari
  const n = groupStones(c, g), stones = gstones.slice(0, n), op = 3 - me;
  for (let i = 0; i < n; i++) for (let d = 0; d < 4; d++) {
    const q = stones[i] + DIR[d];
    if (c[q] === op && libs(c, q, 2) === 1 && pos.legal(lastLib)) return lastLib;
  }
  // chạy ra nếu sau đó có ít nhất 2 khí
  if (pos.legal(lib)) { const t = pos.clone(); t.play(lib); if (libs(t.c, lib, 3) >= 2) return lib; }
  return -1;
}
const local = new Int32Array(24);
function localPoints(pos) {
  let n = 0;
  for (const m of [pos.last, pos.last2]) {
    if (m < 0) continue;
    local[n++] = m;
    for (let d = 0; d < 4; d++) { local[n++] = m + DIR[d]; local[n++] = m + DIAG[d]; }
  }
  for (let i = n - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = local[i]; local[i] = local[j]; local[j] = t; }
  return n;
}
function heuristic(pos) {
  const c = pos.c, me = pos.turn, n = localPoints(pos);
  if (!n) return -1;
  if (Math.random() < 0.9) {
    for (let i = 0; i < n; i++) {
      const q = local[i], v = c[q];
      if (v !== 1 && v !== 2) continue;
      const mv = fixAtari(pos, q);
      if (mv >= 0 && !(c[q] === me && selfAtari(pos, mv))) return mv;
    }
  }
  if (Math.random() < 0.95) {
    for (let i = 0; i < n; i++) {
      const q = local[i];
      if (c[q] !== 0 || !PAT3[pat3Key(c, q)] || isEye(c, q, me) || !pos.legal(q)) continue;
      if (selfAtari(pos, q)) continue;
      return q;
    }
  }
  return -1;
}
function randomMove(pos) {
  const c = pos.c, me = pos.turn, M = ON.length, start = (Math.random() * M) | 0, s = STRIDES[(Math.random() * STRIDES.length) | 0];
  for (let i = 0; i < M; i++) {
    const p = ON[(start + i * s) % M];
    if (c[p] !== 0 || isEye(c, p, me) || !pos.legal(p)) continue;
    if (Math.random() < 0.9 && selfAtari(pos, p)) continue;
    return p;
  }
  return PASS;
}
function areaScore(c) {
  let s = 0;
  for (let i = 0; i < ON.length; i++) {
    const p = ON[i], v = c[p];
    if (v === 1) s++; else if (v === 2) s--;
    else { let b = 0, w = 0; for (let d = 0; d < 4; d++) { const u = c[p + DIR[d]]; if (u === 1) b = 1; else if (u === 2) w = 1; } if (b && !w) s++; else if (w && !b) s--; }
  }
  return s;
}
function playout(pos, komi, maxMoves) {
  let moves = 0;
  while (pos.passes < 2 && moves < maxMoves) {
    moves++;
    let mv = heuristic(pos);
    if (mv < 0) mv = randomMove(pos);
    if (mv >= 0 && firstColor[mv] === 0) firstColor[mv] = pos.turn;
    pos.play(mv);
  }
  return areaScore(pos.c) - komi;
}

// ---------- Cây tìm kiếm ----------
function Node(par, m, pl) { this.par = par; this.m = m; this.pl = pl; this.n = 0; this.w = 0; this.pn = PRIOR_EVEN; this.pw = PRIOR_EVEN / 2; this.an = 0; this.aw = 0; this.kids = null; }
const PRIOR_EVEN = 10, PRIOR_SELFATARI = 10, PRIOR_CAPTURE_ONE = 15, PRIOR_CAPTURE_MANY = 30, PRIOR_PAT3 = 10,
  PRIOR_NEAR = [24, 22, 8], PRIOR_EMPTYAREA = 10, RAVE_EQUIV = 3500, EXPAND_VISITS = 4;

function emptyArea(c, p, r) {
  const pr = ((p / W) | 0), pc = p % W;
  for (let dr = -r; dr <= r; dr++) for (let dc = -r; dc <= r; dc++) {
    if (Math.abs(dr) + Math.abs(dc) > r) continue;
    const rr = pr + dr, cc = pc + dc; if (rr < 1 || cc < 1 || rr > N || cc > N) continue;
    const v = c[rr * W + cc]; if (v === 1 || v === 2) return false;
  }
  return true;
}
function capturedBy(pos, p) {
  const c = pos.c, op = 3 - pos.turn; let n = 0;
  for (let d = 0; d < 4; d++) { const q = p + DIR[d]; if (c[q] === op && libs(c, q, 2) === 1) n += groupStones(c, q); }
  return n;
}
function prior(k, pos, p) {
  const c = pos.c;
  const cap = capturedBy(pos, p);
  if (cap) { const v = cap > 1 ? PRIOR_CAPTURE_MANY : PRIOR_CAPTURE_ONE; k.pn += v; k.pw += v; }
  else {
    // cứu nhóm mình đang bị atari
    let saves = false;
    for (let d = 0; d < 4; d++) { const q = p + DIR[d]; if (c[q] === pos.turn && libs(c, q, 2) === 1) { saves = true; break; } }
    if (saves) { k.pn += PRIOR_CAPTURE_ONE; k.pw += PRIOR_CAPTURE_ONE; }
  }
  if (PAT3[pat3Key(c, p)]) { k.pn += PRIOR_PAT3; k.pw += PRIOR_PAT3; }
  if (pos.last >= 0) {
    const d = Math.abs(((p / W) | 0) - ((pos.last / W) | 0)) + Math.abs((p % W) - (pos.last % W));
    if (d >= 1 && d <= 3) { k.pn += PRIOR_NEAR[d - 1]; k.pw += PRIOR_NEAR[d - 1]; }
  }
  if (!cap && selfAtari(pos, p)) { k.pn += PRIOR_SELFATARI; }
  if (LINE[p] <= 2 && emptyArea(c, p, 3)) k.pn += PRIOR_EMPTYAREA;
  else if (LINE[p] === 3 && emptyArea(c, p, 3)) { k.pn += PRIOR_EMPTYAREA; k.pw += PRIOR_EMPTYAREA; }
}
function expand(node, pos, forbid) {
  const kids = [];
  for (let i = 0; i < ON.length; i++) {
    const p = ON[i];
    if (pos.c[p] !== 0 || (forbid && forbid.has(p)) || isEye(pos.c, p, pos.turn) || !pos.legal(p)) continue;
    const k = new Node(node, p, pos.turn); prior(k, pos, p); kids.push(k);
  }
  if (pos.passes > 0 || kids.length <= N + 3) kids.push(new Node(node, PASS, pos.turn));
  // trộn để các nước bằng điểm được chọn ngẫu nhiên
  for (let i = kids.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = kids[i]; kids[i] = kids[j]; kids[j] = t; }
  node.kids = kids;
}
function urgency(k) {
  const exp = (k.w + k.pw) / (k.n + k.pn);
  if (k.an === 0) return exp;
  const beta = k.an / (k.an + k.n + k.n * k.an / RAVE_EQUIV);
  return beta * (k.aw / k.an) + (1 - beta) * exp;
}
function select(node) {
  let best = null, bv = -Infinity;
  for (let i = 0; i < node.kids.length; i++) { const v = urgency(node.kids[i]); if (v > bv) { bv = v; best = node.kids[i]; } }
  return best;
}

function rootFrom(o) {
  init(o.size);
  const pos = new Pos();
  for (let i = 0; i < ON.length; i++) pos.c[ON[i]] = o.board[i];
  pos.turn = o.turn; pos.passes = o.passes || 0; pos.last = o.last >= 0 ? ON[o.last] : -1;
  return pos;
}

function genmove(o) {
  const root = rootFrom(o);
  const forbid = new Set((o.forbidden || []).map(i => ON[i]));
  const R = new Node(null, null, 3 - root.turn); expand(R, root, forbid);
  const t0 = Date.now(), end = t0 + (o.timeMs || 1000), maxIter = o.maxIter || 1e9, maxLen = N * N * 3;
  let it = 0, scoreSum = 0;
  if (R.kids.length === 1) return { kids: [{ m: R.kids[0].m < 0 ? -1 : IDX[R.kids[0].m], n: 1, w: 0.5 }], playouts: 0, scoreMean: 0 };
  while (it < maxIter) {
    if ((it & 15) === 0 && Date.now() > end) break;
    it++;
    let node = R; const pos = root.clone(); firstColor.fill(0);
    while (node.kids && node.kids.length && pos.passes < 2) {
      node = select(node);
      if (node.m >= 0 && !firstColor[node.m]) firstColor[node.m] = node.pl;
      pos.play(node.m);
    }
    if (!node.kids && pos.passes < 2 && node.n >= EXPAND_VISITS) {
      expand(node, pos, null);
      if (node.kids.length) {
        node = select(node);
        if (node.m >= 0 && !firstColor[node.m]) firstColor[node.m] = node.pl;
        pos.play(node.m);
      }
    }
    const diff = playout(pos, o.komi, maxLen);
    scoreSum += diff;
    const win = diff > 0 ? 1 : 2;
    for (let x = node; x; x = x.par) {
      x.n++; if (win === x.pl) x.w++;
      if (x.kids) for (let i = 0; i < x.kids.length; i++) {
        const k = x.kids[i];
        if (k.m >= 0 && firstColor[k.m] === k.pl) { k.an++; if (win === k.pl) k.aw++; }
      }
    }
  }
  return {
    kids: R.kids.filter(k => k.n > 0).map(k => ({ m: k.m === PASS ? -1 : IDX[k.m], n: k.n, w: k.w })),
    playouts: it, scoreMean: it ? scoreSum / it : 0, ms: Date.now() - t0
  };
}

// Ước lượng chủ sở hữu từng điểm (dùng để đoán quân chết khi đếm điểm). +1 = Đen, -1 = Trắng
function ownership(o) {
  const root = rootFrom(o);
  const own = new Float32Array(ON.length), t0 = Date.now(), end = t0 + (o.timeMs || 800), maxLen = N * N * 3;
  let it = 0;
  while (Date.now() < end || it < 50) {
    const pos = root.clone(); pos.passes = 0; firstColor.fill(0);
    playout(pos, 0, maxLen);
    const c = pos.c;
    for (let i = 0; i < ON.length; i++) {
      const p = ON[i], v = c[p];
      if (v === 1) own[i]++; else if (v === 2) own[i]--;
      else { let b = 0, w = 0; for (let d = 0; d < 4; d++) { const u = c[p + DIR[d]]; if (u === 1) b = 1; else if (u === 2) w = 1; } if (b && !w) own[i]++; else if (w && !b) own[i]--; }
    }
    it++;
    if (it > 20000) break;
  }
  for (let i = 0; i < own.length; i++) own[i] /= it;
  return { ownership: Array.from(own), playouts: it };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof module === "undefined") {
  self.onmessage = e => {
    const o = e.data;
    try {
      const res = o.op === "ownership" ? ownership(o) : genmove(o);
      self.postMessage({ id: o.id, ok: true, ...res });
    } catch (err) { self.postMessage({ id: o.id, ok: false, error: String(err && err.message || err) }); }
  };
}
if (typeof module !== "undefined" && module.exports) module.exports = { genmove, ownership, _internal: { init, Pos, get ON() { return ON; } } };

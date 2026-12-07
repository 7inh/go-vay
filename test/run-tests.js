// Kiểm thử luật cờ, tính điểm, SGF và máy chơi. Chạy: node test/run-tests.js
"use strict";
const assert = require("assert");
const { Game, handicapPoints } = require("../public/js/rules.js");
const AI = require("../public/js/ai-worker.js");

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ✓ " + name); }
  catch (e) { failed++; console.log("  ✗ " + name + "\n    " + e.message); }
}
// Đặt thế cờ từ chuỗi: X đen, O trắng, . trống (hàng đầu là hàng trên cùng)
function fromRows(rows, opt = {}) {
  const setup = [], setupWhite = [], n = rows.length;
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === "X" || ch === "x") setup.push(r * n + c);
    if (ch === "O" || ch === "o") setupWhite.push(r * n + c);
  }));
  return new Game({ size: n, setup, setupWhite, ...opt });
}
const at = (g, v) => g.fromGTP(v);

console.log("Luật cờ");
test("bắt một quân hết khí", () => {
  const g = fromRows([".....", "..X..", ".XO..", "..X..", "....."]);
  g.turn = 1; const r = g.play(at(g, "D3"));
  assert.strictEqual(r.captured.length, 1); assert.strictEqual(g.board[at(g, "C3")], 0); assert.strictEqual(g.captures[1], 1);
});
test("bắt cả nhóm hai quân", () => {
  const g = fromRows([".....", ".XX..", "XOOX.", ".X...", "....."]);
  g.turn = 1; const r = g.play(at(g, "C2"));
  assert.strictEqual(r.captured.length, 2);
});
test("cấm tự sát", () => {
  const g = fromRows([".....", "..X..", ".X.X.", "..X..", "....."]);
  g.turn = 2; assert.strictEqual(g.play(at(g, "C3")).err, "suicide");
});
test("nước tưởng tự sát nhưng bắt được quân thì hợp lệ", () => {
  const g = fromRows(["XO...", ".O...", "O....", ".....", "....."]);
  g.turn = 2; const r = g.play(at(g, "A4"));
  assert.ok(!r.err); assert.strictEqual(r.captured.length, 1);
});
test("cướp (kô): không được ăn lại ngay", () => {
  const g = fromRows(["......", "..XO..", ".XO.O.", "..XO..", "......", "......"]);
  g.turn = 1; assert.ok(!g.play(at(g, "D4")).err);          // Đen ăn quân C4
  assert.strictEqual(g.play(at(g, "C4")).err, "ko");        // Trắng ăn lại ngay: cấm
});
test("cướp (kô): ăn lại được sau khi hai bên đi chỗ khác", () => {
  const g = fromRows(["......", "..XO..", ".XO.O.", "..XO..", "......", "......"]);
  g.turn = 1; g.play(at(g, "D4"));
  g.play(at(g, "F1")); g.play(at(g, "A1"));                 // Trắng đi chỗ khác, Đen đáp lại
  assert.ok(!g.play(at(g, "C4")).err);
});
test("không đặt lên điểm đã có quân", () => {
  const g = new Game({ size: 9 }); g.play(at(g, "E5"));
  assert.strictEqual(g.play(at(g, "E5")).err, "occupied");
});
test("đi lại khôi phục đúng thế cờ và tù binh", () => {
  const g = fromRows([".....", "..X..", ".XO..", "..X..", "....."]);
  g.turn = 1; g.play(at(g, "D3")); g.play(at(g, "A1"));
  g.undo(2);
  assert.strictEqual(g.board[at(g, "C3")], 2); assert.strictEqual(g.captures[1], 0); assert.strictEqual(g.turn, 1);
});
test("chấp 2 quân trên bàn 19: Q16 và D4, Trắng đi trước", () => {
  const g = new Game({ size: 19, handicap: 2 });
  assert.deepStrictEqual(g.setup.map(p => g.toGTP(p)).sort(), ["D4", "Q16"]);
  assert.strictEqual(g.turn, 2);
});
test("chấp 9 quân trên bàn 19 phủ đủ 9 điểm sao", () => {
  assert.strictEqual(new Set(handicapPoints(19, 9).map(String)).size, 9);
});

console.log("Tính điểm");
// Thế cờ ví dụ trong trang Sổ tay; GNU Go 3.8 chấm W+4.5 (Trung Quốc) và W+7.5 (Nhật, không tính tù binh trong ván)
const EX = ["...XO....", "...XO....", ".o.XO..x.", "...XO....", "..XXOO...", "..X.XO...", "..X.XOO..", "...XXXO..", "...X.XO.."];
const deadOf = g => new Set(EX.flatMap((row, r) => [...row].map((ch, c) => /[xo]/.test(ch) ? r * 9 + c : -1)).filter(p => p >= 0));
test("Trung Quốc: Đen 42, Trắng 46,5 (khớp GNU Go W+4.5)", () => {
  const g = fromRows(EX, { komi: 7.5, rules: "chinese" }); const s = g.score(deadOf(g));
  assert.strictEqual(s.black, 42); assert.strictEqual(s.white, 46.5); assert.strictEqual(s.winner, 2);
});
test("Nhật – Hàn, không có tù binh trong ván: W+7.5 (khớp GNU Go)", () => {
  const g = fromRows(EX, { komi: 6.5, rules: "japanese" }); const s = g.score(deadOf(g));
  assert.strictEqual(s.white - s.black, 7.5);
});
test("Nhật – Hàn, có 2 và 3 tù binh: Đen 30, Trắng 38,5", () => {
  const g = fromRows(EX, { komi: 6.5, rules: "japanese" }); g.captures = { 1: 2, 2: 3 };
  const s = g.score(deadOf(g));
  assert.strictEqual(s.black, 30); assert.strictEqual(s.white, 38.5);
});
test("điểm trống giáp hai màu là trung lập", () => {
  const g = fromRows(["X.O", "X.O", "X.O"]); const t = g.territory();
  assert.strictEqual(t.neutral, 3); assert.strictEqual(t.terr[1] + t.terr[2], 0);
});

console.log("SGF");
test("lưu rồi mở lại cho đúng thế cờ, komi, luật, chấp", () => {
  const g = new Game({ size: 13, komi: 0.5, rules: "japanese", handicap: 3 });
  for (const v of ["G7", "C3", "D5", "pass", "F6"]) { const p = g.fromGTP(v); p < 0 ? g.pass() : g.play(p); }
  const { game } = Game.fromSGF(g.toSGF({ black: "A]b", white: "C\\d" }));
  assert.deepStrictEqual(Array.from(game.board), Array.from(g.board));
  assert.strictEqual(game.komi, 0.5); assert.strictEqual(game.rules, "japanese"); assert.strictEqual(game.setup.length, 3);
  assert.strictEqual(game.moves.length, 5); assert.strictEqual(game.turn, g.turn);
});
test("SGF có nhánh biến thể: chỉ lấy nhánh chính", () => {
  const { game } = Game.fromSGF("(;SZ[9]KM[7.5];B[ee](;W[cc];B[gg])(;W[gc]))");
  assert.deepStrictEqual(game.moves.map(m => game.toGTP(m.p)), ["E5", "C7", "G3"]);
});
test("SGF có quân trắng đặt sẵn (AW) và lượt đi (PL)", () => {
  const g = fromRows([".....", ".XO..", ".....", ".....", "....."]); g.turn = 2; g.states[0].turn = 2;
  const { game } = Game.fromSGF(g.toSGF());
  assert.deepStrictEqual(Array.from(game.board), Array.from(g.board)); assert.strictEqual(game.turn, 2);
  game.play(game.fromGTP("A1")); game.undo(1); assert.deepStrictEqual(Array.from(game.board), Array.from(g.board));
});
test("SGF hỏng báo lỗi rõ ràng", () => { assert.throws(() => Game.fromSGF("không phải sgf"), /SGF/); });

console.log("Máy chơi");
test("luôn trả về nước hợp lệ và tránh điểm bị cấm (60 thế ngẫu nhiên)", () => {
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let t = 0; t < 60; t++) {
    const size = [9, 13][t % 2], g = new Game({ size });
    const k = Math.floor(rnd() * size * size * 0.6);
    for (let i = 0; i < k; i++) { const p = Math.floor(rnd() * g.N); if (!g.check(p).err) g.play(p); }
    const forbidden = []; for (let p = 0; p < g.N; p++) if (!g.board[p] && g.check(p).err) forbidden.push(p);
    const r = AI.genmove({ size, board: Array.from(g.board), turn: g.turn, komi: 7.5, passes: 0, last: g.lastMove ?? -1, forbidden, timeMs: 30 });
    const best = r.kids.reduce((a, b) => b.n > a.n ? b : a);
    if (best.m >= 0) assert.ok(!g.check(best.m).err, `thế ${t}: máy chọn nước sai luật ${g.toGTP(best.m)}`);
  }
});
test("bắt ngay nhóm lớn đang bị atari", () => {
  const g = fromRows([".........", ".........", "..XXXX...", ".XOOOO...", "..XXXX...", ".........", ".........", ".........", "........."]);
  g.turn = 1;
  const r = AI.genmove({ size: 9, board: Array.from(g.board), turn: 1, komi: 7.5, passes: 0, last: -1, forbidden: [], timeMs: 400 });
  const best = r.kids.reduce((a, b) => b.n > a.n ? b : a);
  assert.strictEqual(g.toGTP(best.m), "G6");
});

console.log(`\n${passed} đạt, ${failed} lỗi`);
process.exit(failed ? 1 : 0);

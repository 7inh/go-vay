// Kiểm thử phòng chơi trực tuyến. Chạy: node test/rooms-test.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRooms } = require("../server/rooms.js");

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ✓ " + name); }
  catch (e) { failed++; console.log("  ✗ " + name + "\n    " + e.stack); }
}
const A = "tokenA_aaaaaaaaaaaaaaaa", B = "tokenB_bbbbbbbbbbbbbbbb", C = "tokenC_cccccccccccccccc";
const throwsStatus = (fn, status) => assert.throws(fn, e => e.status === status);
function room(R, extra = {}) {
  const { id } = R.create({ token: A, name: "An", size: 5, komi: 0.5, rules: "chinese", color: 1, ...extra });
  R.join(id, { token: B, name: "Bình" });
  return id;
}
const st = (R, id) => R.publicState(R.get(id));

console.log("Phòng trực tuyến");
test("tạo, vào phòng, giữ chỗ theo mã người chơi", () => {
  const R = createRooms();
  const { id, color } = R.create({ token: A, name: "An", size: 9, komi: 6.5, rules: "japanese", color: 2 });
  assert.strictEqual(color, 2);
  assert.strictEqual(R.lobby()[0].open, true);
  assert.strictEqual(R.join(id, { token: B, name: "Bình" }).color, 1);
  assert.strictEqual(R.join(id, { token: A, name: "An" }).color, 2);
  assert.strictEqual(R.join(id, { token: C, name: "Châu" }).color, 0);
  assert.strictEqual(R.lobby()[0].open, false);
});
test("kiểm tra dữ liệu tạo phòng", () => {
  const R = createRooms();
  throwsStatus(() => R.create({ token: A, size: 25, komi: 7.5 }), 400);
  throwsStatus(() => R.create({ token: A, size: 9, komi: 7.3 }), 400);
  throwsStatus(() => R.create({ token: "x", size: 9, komi: 7.5 }), 400);
});
test("đúng lượt, người xem không đi được, chặn nước sai", () => {
  const R = createRooms(), id = room(R);
  throwsStatus(() => R.action(id, { token: B, type: "move", p: 0 }), 409);
  throwsStatus(() => R.action(id, { token: C, type: "move", p: 0 }), 403);
  R.action(id, { token: A, type: "move", p: 12 });
  throwsStatus(() => R.action(id, { token: B, type: "move", p: 12 }), 409);
  assert.deepStrictEqual(st(R, id).moves, [12]);
  assert.strictEqual(st(R, id).turn, 2);
});
test("chờ đối thủ trước khi đi", () => {
  const R = createRooms();
  const { id } = R.create({ token: A, name: "An", size: 9, komi: 7.5, color: 1 });
  throwsStatus(() => R.action(id, { token: A, type: "move", p: 0 }), 409);
});
test("cấm tái lập kô", () => {
  const R2 = createRooms(), id2 = room(R2);
  const play = (t, p) => R2.action(id2, { token: t, type: "move", p });
  // Đen: 1, 5, 11 ; Trắng: 2, 8, 12 ; Đen đi 7, Trắng bắt bằng 6 -> Đen không được bắt lại ngay ở 7
  play(A, 1); play(B, 2); play(A, 5); play(B, 8); play(A, 11); play(B, 12); play(A, 7); play(B, 6);
  assert.strictEqual(R2.get(id2).game.board[7], 0, "Trắng phải bắt được quân 7");
  throwsStatus(() => play(A, 7), 409);
});
test("hai lần bỏ lượt → đếm điểm → hai bên xác nhận", () => {
  const R = createRooms(), id = room(R);
  R.action(id, { token: A, type: "move", p: 12 });
  R.action(id, { token: B, type: "move", p: 0 });
  R.action(id, { token: A, type: "pass" });
  R.action(id, { token: B, type: "pass" });
  assert.strictEqual(st(R, id).phase, "scoring");
  R.action(id, { token: A, type: "toggle-dead", p: 0 });
  assert.deepStrictEqual(st(R, id).dead, [0]);
  R.action(id, { token: A, type: "accept-score" });
  R.action(id, { token: B, type: "toggle-dead", p: 0 }); // sửa → bỏ xác nhận
  assert.strictEqual(st(R, id).accept[1], false);
  R.action(id, { token: B, type: "toggle-dead", p: 0 });
  R.action(id, { token: A, type: "accept-score" });
  R.action(id, { token: B, type: "accept-score" });
  const s = st(R, id);
  assert.strictEqual(s.phase, "over");
  assert.strictEqual(s.result.winner, 1);
  assert.strictEqual(s.result.black, 25);
});
test("tiếp tục đánh sau khi vào đếm điểm", () => {
  const R = createRooms(), id = room(R);
  R.action(id, { token: A, type: "pass" }); R.action(id, { token: B, type: "pass" });
  R.action(id, { token: B, type: "resume" });
  assert.strictEqual(st(R, id).phase, "play");
  R.action(id, { token: A, type: "move", p: 3 });
});
test("xin thua", () => {
  const R = createRooms(), id = room(R);
  R.action(id, { token: B, type: "resign" });
  assert.deepStrictEqual(st(R, id).result, { winner: 1, reason: "resign" });
  throwsStatus(() => R.action(id, { token: A, type: "move", p: 1 }), 409);
});
test("xin đi lại cần đối thủ đồng ý", () => {
  const R = createRooms(), id = room(R);
  R.action(id, { token: A, type: "move", p: 12 });
  R.action(id, { token: B, type: "move", p: 0 });
  R.action(id, { token: A, type: "undo-request" });
  throwsStatus(() => R.action(id, { token: A, type: "undo-answer", ok: true }), 409);
  R.action(id, { token: B, type: "undo-answer", ok: true });
  assert.deepStrictEqual(st(R, id).moves, []);
  assert.strictEqual(st(R, id).turn, 1);
  R.action(id, { token: A, type: "move", p: 6 });
  R.action(id, { token: A, type: "undo-request" });
  R.action(id, { token: B, type: "undo-answer", ok: false });
  assert.deepStrictEqual(st(R, id).moves, [6]);
});
test("lưu ra tệp và nạp lại", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bv-")), "rooms.json");
  const R = createRooms({ file }), id = room(R);
  R.action(id, { token: A, type: "move", p: 12 });
  R.flush();
  const R2 = createRooms({ file });
  assert.deepStrictEqual(st(R2, id).moves, [12]);
  assert.strictEqual(R2.join(id, { token: B, name: "Bình" }).color, 2);
  R2.action(id, { token: B, type: "move", p: 0 });
});
test("dọn phòng bỏ trống lâu", () => {
  let t = 1e12;
  const R = createRooms({ now: () => t });
  R.create({ token: C, name: "Châu", size: 9, komi: 7.5 });
  const id = room(R);
  t += 2 * 24 * 3600e3;
  assert.strictEqual(R.prune(), 1);
  assert.ok(R.rooms.has(id));
});
test("tạo phòng mới thay phòng trống cũ của cùng người", () => {
  const R = createRooms();
  R.create({ token: A, name: "An", size: 9, komi: 7.5 });
  R.create({ token: A, name: "An", size: 13, komi: 7.5 });
  assert.strictEqual(R.rooms.size, 1);
});

console.log(`\n${passed} đạt, ${failed} lỗi`);
process.exit(failed ? 1 : 0);

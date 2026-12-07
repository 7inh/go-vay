// Đấu máy trong trình duyệt (ai-worker.js) với GNU Go qua GTP để đo độ mạnh.
// Cách dùng: node test/match-gnugo.js [số ván=4] [ms mỗi nước=1500] [cấp GNU Go=1] [cỡ bàn=9]
const { spawn } = require("child_process");
const { Game } = require("../public/js/rules.js");
const AI = require("../public/js/ai-worker.js");
const [GAMES = 4, MS = 1500, LEVEL = 1, SIZE = 9] = process.argv.slice(2).map(Number);
const GNUGO = process.env.GNUGO_PATH || "/usr/games/gnugo";

function gtp() {
  const p = spawn(GNUGO, ["--mode", "gtp", "--chinese-rules", "--level", String(LEVEL)]);
  let buf = ""; const q = [];
  p.stdout.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n\n")) >= 0) { const r = buf.slice(0, i).trim(); buf = buf.slice(i + 2); q.shift()(r); } });
  return { send: c => new Promise(res => { q.push(res); p.stdin.write(c + "\n"); }), kill: () => p.kill() };
}
function show(g) {
  let s = "";
  for (let r = 0; r < g.size; r++) { for (let c = 0; c < g.size; c++) s += ".XO"[g.board[r * g.size + c]] + " "; s += "\n"; }
  return s;
}
async function play(aiColor) {
  const e = gtp(), g = new Game({ size: SIZE, komi: 7.5 });
  await e.send(`boardsize ${SIZE}`); await e.send("clear_board"); await e.send("komi 7.5");
  let illegal = 0, aiPasses = 0;
  while (g.passes < 2 && g.moves.length < SIZE * SIZE * 2) {
    if (g.turn === aiColor) {
      const forbidden = []; for (let p = 0; p < g.N; p++) if (!g.board[p] && g.check(p).err) forbidden.push(p);
      const r = AI.genmove({ size: SIZE, board: Array.from(g.board), turn: g.turn, komi: 7.5, passes: g.passes, last: g.lastMove >= 0 ? g.lastMove : -1, forbidden, timeMs: MS });
      const best = r.kids.reduce((a, b) => b.n > a.n ? b : a);
      const resp = await e.send(`play ${aiColor === 1 ? "B" : "W"} ${g.toGTP(best.m)}`);
      if (resp.startsWith("?")) illegal++;
      if (best.m < 0) { aiPasses++; g.pass(); } else if (g.play(best.m).err) { illegal++; g.pass(); }
    } else {
      const v = (await e.send(`genmove ${aiColor === 1 ? "W" : "B"}`)).replace(/^=\s*/, "");
      if (/resign/i.test(v)) { e.kill(); return { aiColor, result: aiColor === 1 ? "B+R" : "W+R", aiWon: true, moves: g.moves.length, illegal }; }
      const p = g.fromGTP(v); if (p < 0) g.pass(); else if (g.play(p).err) illegal++;
    }
  }
  const result = (await e.send("final_score")).replace(/^=\s*/, "");
  e.kill();
  return { aiColor, result, aiWon: result[0] === (aiColor === 1 ? "B" : "W"), moves: g.moves.length, illegal, aiPasses, board: show(g) };
}
(async () => {
  let won = 0;
  for (let i = 0; i < GAMES; i++) {
    const r = await play(i % 2 ? 2 : 1); if (r.aiWon) won++;
    console.log(`Ván ${i + 1}: máy cầm ${r.aiColor === 1 ? "Đen" : "Trắng"}, ${r.moves} nước, kết quả ${r.result}${r.aiWon ? " (máy thắng)" : ""}, nước sai luật: ${r.illegal}`);
    if (process.env.SHOW) console.log(r.board);
  }
  console.log(`Tổng: máy thắng ${won}/${GAMES} ván trước GNU Go cấp ${LEVEL} (bàn ${SIZE}×${SIZE}, ${MS} ms mỗi nước, 1 luồng)`);
})();

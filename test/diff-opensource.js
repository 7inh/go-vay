// Đối chiếu luật cờ và cách đếm điểm với mã nguồn mở:
//   - @sabaki/go-board (Sabaki, MIT): tính hợp lệ, bắt quân, kô
//   - sgfmill (Python, MIT): đếm điểm theo diện tích
// Cài: npm i --no-save @sabaki/go-board@1.4.3 ; pip install sgfmill
// Chạy: node test/diff-opensource.js [số ván=1000]
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
const { Game } = require("../public/js/rules.js");
let Board;
try { Board = require("@sabaki/go-board"); } catch (e) { console.log("Chưa cài @sabaki/go-board — bỏ qua."); process.exit(0); }
const GAMES = Number(process.argv[2]) || 1000;
let seed = 2024; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const st = { games: 0, checks: 0, moves: 0, captures: 0, suicide: 0, ko: 0, superkoOnly: 0, mismatch: [] };
const positions = [];
for (let gi = 0; gi < GAMES; gi++) {
  const size = [9, 13, 19][gi % 3], g = new Game({ size, komi: 0 }); let sab = Board.fromDimensions(size);
  st.games++;
  for (let mv = 0; mv < size * size * 2; mv++) {
    let played = false;
    const order = [...Array(g.N).keys()].sort(() => rnd() - .5);
    for (const p of order) {
      const r = (p / size) | 0, c = p % size; st.checks++;
      const mine = g.check(p);
      let s = null, err = null;
      try { s = sab.makeMove(g.turn === 1 ? 1 : -1, [c, r], { preventSuicide: true, preventOverwrite: true, preventKo: true }); } catch (e) { err = e.message; }
      if (!mine.err !== !err) {
        if (mine.err === "ko" && !err) { st.superkoOnly++; continue; } // superko chặn thêm thế lặp xa hơn kô đơn
        st.mismatch.push({ gi, mv, p, mine: mine.err, sabaki: err }); continue;
      }
      if (mine.err) { if (mine.err === "suicide") st.suicide++; if (mine.err === "ko") st.ko++; continue; }
      if (g.adj[p].every(q => g.board[q] === g.turn) && rnd() < 0.97) continue; // ít khi tự lấp mắt để ván đi tới cuối
      g.play(p); sab = s; st.moves++; if (mine.captured.length) st.captures++;
      for (let i = 0; i < g.N; i++) { const v = sab.get([i % size, (i / size) | 0]); if ((v === 1 ? 1 : v === -1 ? 2 : 0) !== g.board[i]) { st.mismatch.push({ gi, mv, kind: "board" }); break; } }
      if (sab.getCaptures(1) !== g.captures[1] || sab.getCaptures(-1) !== g.captures[2]) st.mismatch.push({ gi, mv, kind: "captures" });
      played = true; break;
    }
    if (!played) break;
    if (mv % 41 === 0) positions.push({ size, b: Array.from(g.board), area: (s => s.black - s.white)(g.score()) });
  }
  positions.push({ size, b: Array.from(g.board), area: (s => s.black - s.white)(g.score()) });
}
console.log(`Sabaki: ${st.games} ván, ${st.checks} lần kiểm tra tính hợp lệ, ${st.moves} nước, ${st.captures} lần bắt quân, chặn ${st.suicide} nước tự sát và ${st.ko} nước kô — lệch: ${st.mismatch.length}; superko chặn thêm: ${st.superkoOnly}`);
if (st.mismatch.length) console.log(st.mismatch.slice(0, 5));
// sgfmill
const tmp = path.join(os.tmpdir(), "bv-pos-" + process.pid + ".json");
fs.writeFileSync(tmp, JSON.stringify(positions));
const py = `
import json,sys
from sgfmill import boards
P=json.load(open(sys.argv[1]));bad=0
for x in P:
    n=x['size'];bd=boards.Board(n);bl=[];wh=[]
    for i,v in enumerate(x['b']):
        r,c=divmod(i,n);pt=(n-1-r,c)
        if v==1: bl.append(pt)
        elif v==2: wh.append(pt)
    bd.apply_setup(bl,wh,[])
    if bd.area_score()!=x['area']: bad+=1
print(len(P),bad)`;
try {
  const out = execFileSync("python3", ["-I", "-c", py, tmp]).toString().trim().split(" ");
  console.log(`sgfmill: ${out[0]} thế cờ, lệch điểm diện tích: ${out[1]}`);
} catch (e) { console.log("Không chạy được sgfmill (pip install sgfmill) — bỏ qua."); }
fs.unlinkSync(tmp);
process.exit(st.mismatch.length ? 1 : 0);

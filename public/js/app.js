/*
 * Bàn Vây — điều khiển ván cờ và giao diện
 */
(function () {
  "use strict";
  const { Game, maxHandicap } = GoRules;
  const $ = id => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* trình duyệt chặn lưu trữ */ } }
  };
  const fmt = x => (Math.round(x * 10) / 10).toString().replace(".", ",");
  const NAME = { 1: "Đen", 2: "Trắng" };

  const DEFAULT_CFG = { size: 19, komi: 7.5, rules: "chinese", handicap: 0, human: 1, engine: "local", level: 3 };
  let cfg = { ...DEFAULT_CFG, ...store.get("bv-cfg", {}) };
  const prefs = { sound: true, coords: true, numbers: false, theme: "auto", ...store.get("bv-prefs", {}) };

  const S = {
    game: null, phase: "play", dead: new Set(), deadSrc: "", view: null, thinking: false, token: 0,
    hint: null, evals: [], clocks: { 1: 0, 2: 0 }, tickAt: Date.now(), result: null, paused: false,
    serverEngines: [], online: null
  };
  const view = new BoardView($("board"), onBoardClick);

  // ---------- tiện ích ----------
  const isAI = c => !S.online && cfg.human !== 0 && c !== cfg.human;
  const ON = () => S.online && S.online.state;
  function engineLabel(c = cfg) {
    if (c.engine === "local") { const L = Engines.LOCAL_LEVELS.find(l => l.id === c.level); return `Máy trong trình duyệt · ${L ? L.name : ""}`; }
    const e = S.serverEngines.find(x => x.id === c.engine);
    return (e ? e.name : c.engine) + (c.engine === "gnugo" ? ` · cấp ${c.level}` : "");
  }
  function playerName(color) {
    if (S.online) {
      const st = ON(), pl = st && st.players[color];
      if (!pl) return "Đang chờ người chơi…";
      return S.online.you === color ? `Bạn (${pl.name})` : pl.name;
    }
    if (cfg.human === 0) return "Người chơi " + NAME[color];
    return color === cfg.human ? "Bạn" : engineLabel();
  }
  function status(text, kind) { const el = $("status"); el.textContent = text; el.className = "status" + (kind ? " " + kind : ""); }
  function clockText(ms) { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(ss).padStart(2, "0"); }

  // ---------- âm thanh ----------
  let actx = null;
  function sound(kind) {
    if (!prefs.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const t = actx.currentTime;
      const burst = (at, dur, freq, vol) => {
        const len = Math.floor(actx.sampleRate * dur), buf = actx.createBuffer(1, len, actx.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
        const src = actx.createBufferSource(); src.buffer = buf;
        const f = actx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 1.4;
        const g = actx.createGain(); g.gain.value = vol;
        src.connect(f); f.connect(g); g.connect(actx.destination); src.start(at);
      };
      if (kind === "stone") { burst(t, 0.06, 2400, 1.6); burst(t, 0.09, 700, 0.9); }
      else if (kind === "capture") { burst(t, 0.06, 2400, 1.6); burst(t + 0.09, 0.05, 3200, 0.7); burst(t + 0.15, 0.05, 2900, 0.6); }
      else if (kind === "bad") { burst(t, 0.12, 300, 1.2); }
      else if (kind === "pass") { burst(t, 0.05, 1200, 0.5); }
    } catch (e) { /* không có âm thanh */ }
  }

  // ---------- lưu và khôi phục ----------
  function save() {
    if (S.online) return;
    store.set("bv-cfg", cfg);
    store.set("bv-save", {
      cfg, sgf: S.game.toSGF(), clocks: S.clocks, evals: S.evals, phase: S.phase,
      dead: [...S.dead], result: S.result, resigned: S.game.resigned
    });
  }
  function restore() {
    const d = store.get("bv-save", null);
    if (!d || !d.sgf) return false;
    try {
      const { game } = Game.fromSGF(d.sgf);
      cfg = { ...DEFAULT_CFG, ...d.cfg };
      S.game = game; S.clocks = d.clocks || { 1: 0, 2: 0 }; S.evals = d.evals || [];
      S.phase = d.phase || "play"; S.dead = new Set(d.dead || []); S.result = d.result || null;
      if (d.resigned) game.resign(d.resigned);
      if (S.phase === "scoring") S.deadSrc = "đã lưu";
      S.tickAt = Date.now();
      return true;
    } catch (e) { return false; }
  }

  // ---------- ván mới ----------
  function newGame(c) {
    cancelThinking();
    cfg = { ...cfg, ...c };
    S.game = new Game({ size: cfg.size, komi: cfg.komi, rules: cfg.rules, handicap: cfg.handicap });
    Object.assign(S, { phase: "play", dead: new Set(), view: null, hint: null, evals: [], clocks: { 1: 0, 2: 0 }, tickAt: Date.now(), result: null, paused: false });
    save(); render();
    const first = S.game.turn;
    status(cfg.human === 0 ? `Ván mới. ${NAME[first]} đi trước.` :
      isAI(first) ? `Ván mới. Máy cầm ${NAME[first]} nên đi trước.` : `Ván mới. Bạn cầm ${NAME[cfg.human]}, mời bạn đi trước.`);
    maybeAI();
  }

  function cancelThinking() {
    if (S.thinking) Engines.cancel();
    S.token++; S.thinking = false;
  }

  // ---------- đi quân ----------
  function liveView() { return S.view === null || S.view >= S.game.moves.length; }
  function canHumanMove() {
    if (S.online) { const st = ON(); return !!st && S.phase === "play" && !S.game.resigned && liveView() && st.you === S.game.turn && !!st.players[1] && !!st.players[2]; }
    return S.phase === "play" && !S.game.resigned && liveView() && !S.thinking && !isAI(S.game.turn);
  }

  function onBoardClick(p) {
    const g = S.game;
    if (S.online) { onlineClick(p); return; }
    if (S.phase === "scoring") { toggleDead(p); return; }
    if (S.phase === "over") { status("Ván đã kết thúc. Bấm Ván mới để chơi tiếp, hoặc dùng thanh xem lại."); return; }
    if (!liveView()) { status("Bạn đang xem lại ván. Bấm ⏭ để về nước mới nhất, hoặc “Chơi tiếp từ đây”."); return; }
    if (S.thinking || isAI(g.turn)) { status("Máy đang nghĩ, chờ một chút nhé."); return; }
    const r = g.play(p);
    if (r.err) {
      sound("bad");
      status({ occupied: "Điểm này đã có quân.", suicide: "Nước tự sát bị cấm: nhóm quân sẽ không còn khí.",
        ko: "Luật cướp (kô): nước này lặp lại thế cờ cũ. Hãy đi chỗ khác trước.", over: "Ván đã kết thúc." }[r.err] || "Nước đi không hợp lệ.", "warn");
      return;
    }
    S.paused = false;
    afterMove(r, false);
  }

  function tickClock(movedColor) {
    const now = Date.now(); S.clocks[movedColor] += now - S.tickAt; S.tickAt = now;
  }

  function afterMove(r, byAI, ev) {
    const g = S.game, mover = 3 - g.turn;
    tickClock(mover);
    sound(r.captured && r.captured.length ? "capture" : "stone");
    S.hint = null; S.view = null;
    if (ev) S.evals[g.moves.length] = ev;
    const where = g.toGTP(g.lastMove);
    let msg = `${byAI ? "Máy" : (cfg.human === 0 ? NAME[mover] : "Bạn")} đi ${where}.`;
    if (r.captured && r.captured.length) msg += ` Bắt ${r.captured.length} quân.`;
    // cảnh báo atari cho người chơi
    const atari = [];
    const seen = new Set();
    for (const q of g.adj[g.lastMove]) {
      if (g.board[q] === g.turn && !seen.has(q)) {
        const ch = g.chain(g.board, q); ch.stones.forEach(s => seen.add(s));
        if (ch.libs.size === 1) atari.push(ch.stones.length);
      }
    }
    if (atari.length) msg += ` Nhóm ${atari.reduce((a, b) => a + b, 0)} quân ${NAME[g.turn]} đang bị atari (còn 1 khí).`;
    status(msg, byAI && atari.length && !isAI(g.turn) ? "warn" : "");
    save(); render();
    maybeAI();
  }

  function doPass(byAI) {
    const g = S.game;
    const who = byAI ? "Máy" : cfg.human === 0 ? NAME[g.turn] : "Bạn";
    tickClock(g.turn);
    g.pass(); sound("pass"); S.hint = null; S.view = null;
    if (g.passes >= 2) { status("Hai bên bỏ lượt liên tiếp. Ván dừng, chuyển sang đếm điểm."); save(); startScoring(); return; }
    status(`${who} bỏ lượt.${!isAI(g.turn) && byAI ? " Nếu bạn cũng bỏ lượt, ván dừng và chuyển sang đếm điểm." : ""}`);
    save(); render(); maybeAI();
  }

  async function maybeAI() {
    const g = S.game;
    if (S.phase !== "play" || g.resigned || !isAI(g.turn) || S.thinking || S.paused || !liveView()) { render(); return; }
    S.thinking = true; const tok = ++S.token; render();
    let res;
    try { res = await Engines.genmove(g, cfg.engine, cfg.level); }
    catch (e) {
      if (tok !== S.token) return;
      S.thinking = false; S.paused = true;
      status("Máy gặp lỗi: " + e.message + ". Bấm “Cho máy đi” để thử lại hoặc đổi máy chơi ở Ván mới.", "warn");
      render(); return;
    }
    if (tok !== S.token) return;
    S.thinking = false;
    const ev = res.winrateBlack !== undefined && res.winrateBlack !== null ? { wr: res.winrateBlack, lead: res.lead, src: cfg.engine } : null;
    const aiColor = g.turn, wrAI = ev ? (aiColor === 1 ? ev.wr : 1 - ev.wr) : 0.5;
    if (res.move === -2 || (cfg.engine === "local" && ev && g.moves.length > g.N / 3 && wrAI < 0.04)) {
      tickClock(aiColor); g.resign(aiColor);
      finish({ winner: 3 - aiColor, reason: "resign" });
      return;
    }
    if (res.move === -1) { if (ev) S.evals[g.moves.length + 1] = ev; doPass(true); return; }
    const r = g.play(res.move);
    if (r.err) { doPass(true); return; }
    afterMove(r, true, ev);
  }

  // ---------- gợi ý ----------
  async function hint() {
    if (!canHumanMove()) { status("Chỉ xin gợi ý được khi tới lượt bạn."); return; }
    const g = S.game; S.thinking = true; const tok = ++S.token; status("Đang tìm nước gợi ý…"); render();
    try {
      const eng = cfg.human === 0 ? "local" : cfg.engine;
      const res = await Engines.genmove(g, eng, eng === "local" ? Math.max(3, cfg.level) : cfg.level);
      if (tok !== S.token) return;
      S.thinking = false;
      if (res.move >= 0) {
        S.hint = res.move;
        const wr = res.winrateBlack !== undefined ? (g.turn === 1 ? res.winrateBlack : 1 - res.winrateBlack) : null;
        status(`Gợi ý: ${g.toGTP(res.move)}${wr !== null ? ` · khả năng thắng ước tính ${Math.round(wr * 100)}%` : ""}.`, "good");
      } else status("Máy gợi ý bỏ lượt: không còn nước nào có ích.");
    } catch (e) { if (tok === S.token) { S.thinking = false; status("Không lấy được gợi ý: " + e.message, "warn"); } }
    render();
  }

  // ---------- đi lại ----------
  function undo() {
    cancelThinking();
    const g = S.game;
    if (S.phase !== "play") { S.phase = "play"; S.dead.clear(); S.result = null; g.resigned = 0; }
    if (!g.moves.length) { status("Chưa có nước nào để đi lại."); render(); return; }
    let target = g.moves.length - 1;
    if (cfg.human !== 0) while (target > 0 && g.states[target].turn !== cfg.human) target--;
    if (cfg.human !== 0 && g.states[target].turn !== cfg.human) target = 0;
    g.undo(g.moves.length - target);
    S.evals.length = Math.min(S.evals.length, target + 1);
    S.view = null; S.hint = null; S.paused = false;
    status(cfg.human === 0 ? "Đã lùi một nước." : "Đã lùi về lượt của bạn.");
    save(); render(); maybeAI();
  }

  // ---------- đếm điểm ----------
  async function startScoring() {
    cancelThinking();
    S.phase = "scoring"; S.dead = new Set(); S.deadSrc = "đang ước lượng…"; render();
    const tok = ++S.token;
    try {
      const r = await Engines.deadStones(S.game, cfg.human === 0 ? "local" : cfg.engine);
      if (tok !== S.token || S.phase !== "scoring") return;
      S.dead = new Set(r.dead);
      S.deadSrc = r.source === "local" ? "ước lượng trong trình duyệt" : "ước lượng bởi " + (S.serverEngines.find(e => e.id === r.source) || { name: r.source }).name;
    } catch (e) { S.deadSrc = "không ước lượng được, hãy tự đánh dấu"; }
    save(); render();
    status("Kiểm tra các quân chết (mờ đi), bấm vào nhóm để sửa, rồi bấm Xác nhận kết quả.");
  }
  function toggleDead(p) {
    const g = S.game; if (!g.board[p]) return;
    const ch = g.chain(g.board, p).stones, isDead = S.dead.has(p);
    ch.forEach(q => isDead ? S.dead.delete(q) : S.dead.add(q));
    sound("pass"); save(); render();
  }
  function resumePlay() {
    S.phase = "play"; S.dead.clear(); S.game.passes = 0; S.view = null;
    status("Tiếp tục đánh. " + (isAI(S.game.turn) ? "Máy đi tiếp." : `Lượt ${NAME[S.game.turn]}.`));
    save(); render(); maybeAI();
  }
  function scoreRowsHTML(sc, rules) {
    const fmtCell = v => typeof v === "number" ? fmt(v) : v;
    return `<thead><tr><th>${rules === "japanese" ? "Nhật – Hàn" : "Trung Quốc"}</th><th>Đen</th><th>Trắng</th></tr></thead>
      <tbody>${sc.rows.map(r => `<tr><td>${r[0]}</td><td>${r[0] === "Komi" ? "–" : fmtCell(r[1])}</td><td>${fmtCell(r[2])}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td>Tổng</td><td>${fmt(sc.black)}</td><td>${fmt(sc.white)}</td></tr></tfoot>`;
  }
  function finish(res) {
    cancelThinking();
    const g = S.game;
    if (res.reason === "score") { const sc = g.score(S.dead); res.winner = sc.winner; res.margin = sc.margin; res.black = sc.black; res.white = sc.white; }
    S.result = res; S.phase = "over"; S.view = null;
    save(); render();
    const w = res.winner;
    let line;
    if (res.reason === "resign") line = `${w ? NAME[w] : ""} thắng do ${playerName(3 - w) === "Bạn" ? "bạn" : playerName(3 - w)} xin thua`;
    else line = w ? `${NAME[w]} thắng ${fmt(res.margin)} điểm` : "Hoà";
    if (cfg.human !== 0 && w) line += w === cfg.human ? " — bạn thắng!" : " — máy thắng.";
    $("res-line").textContent = line;
    $("res-table").innerHTML = res.reason === "score" ? scoreRowsHTML(g.score(S.dead), g.rules) : "";
    status(line + ".", w === cfg.human ? "good" : "");
    openDialog("dlg-result");
  }
  function resultCode() {
    const r = S.result; if (!r) return "";
    if (r.reason === "resign") return (r.winner === 1 ? "B" : "W") + "+R";
    return r.winner ? (r.winner === 1 ? "B+" : "W+") + r.margin : "0";
  }

  // ---------- xem lại ----------
  function setView(i) {
    const n = S.game.moves.length;
    i = Math.max(0, Math.min(n, i));
    S.view = i >= n ? null : i; S.hint = null; render();
  }
  function shownIndex() { return S.view === null ? S.game.moves.length : S.view; }

  // ---------- vẽ ----------
  function render() {
    const g = S.game, idx = shownIndex(), st = g.states[idx];
    const frame = $("board-frame");
    frame.classList.toggle("wait", S.thinking);
    frame.classList.toggle("play", canHumanMove() || (S.phase === "scoring" && (!S.online || !!(ON() && ON().you))));
    let numbers = null;
    if (prefs.numbers) {
      numbers = new Map();
      for (let i = 0; i < idx; i++) { const m = g.moves[i]; if (m.p >= 0) numbers.set(m.p, i + 1); }
      for (const [p] of numbers) if (!st.board[p]) numbers.delete(p);
    }
    const showOwner = (S.phase === "scoring" || (S.phase === "over" && S.result && S.result.reason === "score")) && S.view === null;
    view.render({
      size: g.size, board: st.board, last: st.last, coords: prefs.coords, numbers,
      dead: showOwner ? S.dead : null, owner: showOwner ? g.territory(S.dead).owner : null,
      hint: S.view === null ? S.hint : null, hintLabel: "?",
      ghostColor: canHumanMove() ? g.turn : 0
    });

    // người chơi
    for (const c of [1, 2]) {
      $("name-" + c).textContent = playerName(c);
      const sub = $("sub-" + c);
      const thinkingNow = S.thinking && g.turn === c && S.phase === "play";
      sub.textContent = thinkingNow ? (isAI(c) ? "Đang nghĩ" : "Đang tìm gợi ý") : (c === 2 && g.komi ? `Komi ${fmt(g.komi)}` : (c === 1 && g.setup.length ? `Chấp ${g.setup.length} quân` : ""));
      sub.classList.toggle("thinking", thinkingNow);
      const opl = ON() && ON().players[c];
      sub.classList.toggle("offline", !!(opl && !opl.online));
      if (opl && !opl.online) sub.textContent = "Mất kết nối";
      $("caps-" + c).textContent = "Tù binh " + st.captures[c];
      $("pl-" + c).classList.toggle("active", S.phase === "play" && !g.resigned && st.turn === c);
    }
    renderClocks();

    // chips
    const chips = [`${g.size} × ${g.size}`, g.rules === "japanese" ? "Luật Nhật – Hàn" : "Luật Trung Quốc", `Komi ${fmt(g.komi)}`];
    if (g.setup.length) chips.push(`Chấp ${g.setup.length}`);
    if (S.online) chips.push(`<span class="chip live">Trực tuyến · Phòng ${S.online.id}${ON() && !ON().you ? " · Đang xem" : ""}</span>`);
    else chips.push(cfg.human === 0 ? "Hai người" : engineLabel());
    $("chips").innerHTML = chips.map(c => c.startsWith("<span") ? c : `<span class="chip">${c}</span>`).join("");

    // xem lại
    const n = g.moves.length;
    $("nav-count").textContent = S.view === null ? `Nước ${n}` : `Nước ${idx} / ${n}`;
    $("nav-first").disabled = $("nav-prev").disabled = idx === 0;
    $("nav-next").disabled = $("nav-last").disabled = S.view === null;
    $("nav-branch").hidden = S.view === null || S.phase === "scoring" || !!S.online;

    // nút
    const playing = S.phase === "play" && !g.resigned;
    $("b-pass").disabled = !canHumanMove();
    $("b-hint").disabled = !canHumanMove();
    $("b-resign").disabled = !playing;
    $("b-undo").disabled = !n || S.phase === "scoring";
    $("b-aimove").hidden = !(playing && isAI(g.turn) && !S.thinking && liveView());
    $("actions").hidden = S.phase === "scoring";
    $("b-hint").hidden = !!S.online;
    $("b-share").hidden = $("b-leave").hidden = !S.online;
    $("b-undo").textContent = S.online ? "Xin đi lại" : "Đi lại";
    $("b-confirm").textContent = S.online ? "Đồng ý kết quả" : "Xác nhận kết quả";
    if (S.online) {
      const st = ON(), you = st ? st.you : 0;
      $("actions").hidden = S.phase === "scoring" || !you;
      $("b-resign").disabled = !you || S.phase === "over";
      $("b-undo").disabled = !you || S.phase === "over" || st.undoReq === you || !g.moves.some(m => m.c === you);
      $("b-confirm").hidden = $("b-resume").hidden = !you;
      $("b-confirm").disabled = !!(st && you && st.accept[you]);
    } else { $("b-confirm").hidden = $("b-resume").hidden = false; $("b-confirm").disabled = false; }

    // đếm điểm
    $("scoring").hidden = S.phase !== "scoring";
    if (S.phase === "scoring") { $("score-table").innerHTML = scoreRowsHTML(g.score(S.dead), g.rules); $("dead-src").textContent = S.deadSrc; }

    renderEval(idx);
  }

  function renderClocks() {
    const g = S.game;
    for (const c of [1, 2]) {
      let ms = S.clocks[c];
      if (S.phase === "play" && !g.resigned && g.turn === c && S.view === null && (!S.online || (ON() && ON().running))) ms += Date.now() - S.tickAt;
      $("clock-" + c).textContent = clockText(ms);
    }
  }

  function evalAt(idx) { for (let i = idx; i >= 0; i--) if (S.evals[i]) return S.evals[i]; return null; }
  function renderEval(idx) {
    const ev = evalAt(idx);
    if (ev) {
      $("wr-black").style.width = (ev.wr * 100).toFixed(1) + "%";
      $("wr-b").textContent = `Đen ${Math.round(ev.wr * 100)}%`;
      $("wr-w").textContent = `Trắng ${100 - Math.round(ev.wr * 100)}%`;
      $("wr-lead").textContent = ev.lead !== undefined && ev.lead !== null ? `${ev.lead >= 0 ? "Đen" : "Trắng"} dẫn khoảng ${fmt(Math.abs(ev.lead))} điểm` : "";
      $("eval-src").textContent = ev.src === "local" ? "theo máy trong trình duyệt" : "theo " + ev.src;
    } else {
      $("wr-black").style.width = "50%"; $("wr-b").textContent = "Đen –"; $("wr-w").textContent = "Trắng –"; $("wr-lead").textContent = "";
      $("eval-src").textContent = "chưa có đánh giá";
    }
    drawGraph(idx);
  }
  function drawGraph(idx) {
    const cv = $("graph"), ctx = cv.getContext("2d"), Wd = cv.width, H = cv.height, cs = getComputedStyle(document.documentElement);
    const n = Math.max(S.game.moves.length, 20);
    ctx.clearRect(0, 0, Wd, H);
    ctx.strokeStyle = cs.getPropertyValue("--line"); ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(Wd, H / 2); ctx.stroke(); ctx.setLineDash([]);
    const pts = [];
    S.evals.forEach((e, i) => { if (e) pts.push([i / n * Wd, (1 - e.wr) * (H - 8) + 4]); });
    if (pts.length) {
      ctx.fillStyle = cs.getPropertyValue("--accent-soft");
      ctx.beginPath(); ctx.moveTo(pts[0][0], H); pts.forEach(p => ctx.lineTo(p[0], p[1])); ctx.lineTo(pts[pts.length - 1][0], H); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = cs.getPropertyValue("--accent"); ctx.lineWidth = 3; ctx.beginPath();
      pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
    }
    const x = idx / n * Wd;
    ctx.strokeStyle = cs.getPropertyValue("--muted"); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }

  // ---------- hộp thoại ----------
  function openDialog(id) { const d = $(id); if (!d.open) { d.returnValue = ""; d.showModal(); } }
  function confirmBox(text, yesLabel = "Đồng ý") {
    return new Promise(res => {
      const d = $("dlg-confirm"); $("cf-text").textContent = text; $("cf-yes").textContent = yesLabel;
      d.returnValue = ""; d.onclose = () => res(d.returnValue === "yes"); d.showModal();
    });
  }

  function fillLevels(engine, keep) {
    const sel = $("f-level"); let opts;
    if (engine === "local") opts = Engines.LOCAL_LEVELS.map(l => [l.id, l.name]);
    else { const e = S.serverEngines.find(x => x.id === engine); opts = (e && e.levels ? e.levels : [1]).map(l => [l, engine === "gnugo" ? `Cấp ${l}` : String(l)]); }
    sel.innerHTML = opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    const want = keep !== undefined ? keep : (engine === "local" ? 3 : (S.serverEngines.find(x => x.id === engine) || {}).defaultLevel);
    if ([...sel.options].some(o => Number(o.value) === Number(want))) sel.value = String(want);
    $("lab-level").hidden = opts.length <= 1;
    const notes = {
      local: "Máy chạy ngay trong trình duyệt (Monte Carlo). Mạnh cỡ người mới tới trung bình trên bàn 9×9, yếu hơn trên bàn lớn.",
      gnugo: "GNU Go chạy trên máy chủ của bạn. Cấp 10 là mạnh nhất (khoảng 5–8 kyu).",
      katago: "KataGo chạy trên máy chủ của bạn: rất mạnh, độ mạnh do tệp cấu hình KataGo quyết định."
    };
    $("engine-note").textContent = notes[engine] || "";
  }
  function fillHandicap(size, keep) {
    const sel = $("f-handicap"), max = maxHandicap(size);
    sel.innerHTML = `<option value="0">Không chấp</option>` + Array.from({ length: max - 1 }, (_, i) => `<option value="${i + 2}">${i + 2} quân</option>`).join("");
    sel.value = String(Math.min(keep || 0, max));
  }
  function suggestKomi() {
    const f = $("form-new"), h = Number(f.handicap.value), rules = f.rules.value;
    $("f-komi").value = h > 0 ? 0.5 : rules === "japanese" ? 6.5 : 7.5;
  }
  function openNewGame(mode) {
    const f = $("form-new");
    f.opp.value = typeof mode === "string" ? mode : S.online ? "online" : cfg.human === 0 ? "human" : "ai";
    f.color.value = cfg.human === 2 ? "2" : "1";
    if ([9, 13, 19].includes(cfg.size)) f.size.value = String(cfg.size);
    else { f.size.value = "custom"; $("f-size-custom").value = cfg.size; }
    f.rules.value = cfg.rules;
    fillHandicap(cfg.size, cfg.handicap);
    $("f-komi").value = cfg.komi;
    $("f-engine").innerHTML = `<option value="local">Máy trong trình duyệt</option>` +
      ["gnugo", "katago"].map(id => {
        const e = S.serverEngines.find(x => x.id === id);
        return e ? `<option value="${id}">${e.name} (máy chủ)</option>` : `<option value="${id}" disabled>${id === "gnugo" ? "GNU Go" : "KataGo"} (cần chạy máy chủ)</option>`;
      }).join("");
    f.engine.value = S.serverEngines.some(e => e.id === cfg.engine) ? cfg.engine : "local";
    fillLevels(f.engine.value, f.engine.value === cfg.engine ? cfg.level : undefined);
    syncOpp();
    openDialog("dlg-new");
  }
  function syncOpp() {
    const opp = $("form-new").opp.value, ai = opp === "ai";
    $("fs-color").hidden = opp === "human"; $("lab-engine").hidden = !ai;
    $("b-start").textContent = opp === "online" ? "Tạo phòng" : "Bắt đầu";
    $("lab-level").hidden = !ai || $("f-level").options.length <= 1;
    $("engine-note").hidden = !ai;
  }

  // ---------- trực tuyến ----------
  const RULES_SHORT = { chinese: "Luật TQ", japanese: "Luật Nhật – Hàn" };
  const esc = t => String(t).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  function roomLink(id) { return location.origin + location.pathname + "#r=" + id; }
  async function onlineAct(type, extra) {
    try { await Online.action(S.online.id, type, extra); return true; }
    catch (e) { sound("bad"); status(e.message, "warn"); return false; }
  }
  function onlineClick(p) {
    const st = ON(), g = S.game;
    if (!st) return;
    if (!st.you) { status("Bạn đang xem ván này."); return; }
    if (S.phase === "scoring") { onlineAct("toggle-dead", { p }); return; }
    if (S.phase === "over") { status("Ván đã kết thúc. Bấm Rời phòng hoặc vào sảnh Trực tuyến để chơi ván khác."); return; }
    if (!liveView()) { status("Bạn đang xem lại ván. Bấm ⏭ để về nước mới nhất."); return; }
    if (!st.players[1] || !st.players[2]) { status("Đang chờ đối thủ vào phòng. Bấm “Mời bạn” để chép đường dẫn gửi đi."); return; }
    if (g.turn !== st.you) { status("Chưa tới lượt bạn, đối thủ đang nghĩ."); return; }
    const chk = g.check(p);
    if (chk.err) {
      sound("bad");
      status({ occupied: "Điểm này đã có quân.", suicide: "Nước tự sát bị cấm: nhóm quân sẽ không còn khí.",
        ko: "Luật cướp (kô): nước này lặp lại thế cờ cũ. Hãy đi chỗ khác trước." }[chk.err] || "Nước đi không hợp lệ.", "warn");
      return;
    }
    onlineAct("move", { p });
  }
  function onlineStatus() {
    const st = ON(), g = S.game, you = st.you, opp = 3 - you;
    if (S.phase === "over") return;
    if (!st.players[1] || !st.players[2]) { status(`Phòng ${st.id}: đang chờ đối thủ. Bấm “Mời bạn” để chép đường dẫn gửi đi, hoặc đợi người trong sảnh vào.`); return; }
    if (you && st.undoReq === you) { status("Đã gửi yêu cầu đi lại, chờ đối thủ trả lời."); return; }
    if (S.phase === "scoring") {
      const acc = c => st.accept[c] ? "đã đồng ý" : "chưa đồng ý";
      status(`Đếm điểm: bấm vào nhóm quân để đánh dấu chết/sống. Đen ${acc(1)}, Trắng ${acc(2)}.`);
      return;
    }
    const last = g.moves.length ? g.moves[g.moves.length - 1] : null;
    let msg = last ? `${playerName(last.c)} ${last.p < 0 ? "bỏ lượt" : "đi " + g.toGTP(last.p)}${last.cap && last.cap.length ? `, bắt ${last.cap.length} quân` : ""}. ` : "";
    if (!you) msg += `Lượt ${NAME[g.turn]}. Bạn đang xem.`;
    else if (g.turn === you) msg += "Tới lượt bạn." + (st.players[opp].online ? "" : " (Đối thủ đang mất kết nối.)");
    else msg += st.players[opp].online ? "Chờ đối thủ đi." : "Đối thủ đang mất kết nối, chờ họ quay lại.";
    status(msg, you && g.turn === you ? "good" : "");
  }
  function applyState(st) {
    const o = S.online; if (!o || st.id !== o.id) return;
    const prev = o.state, first = !prev;
    const g = new Game(st.cfg);
    for (const p of st.moves) { if (p < 0) g.pass(); else g.play(p); }
    if (st.resigned) g.resign(st.resigned);
    const grew = prev && st.moves.length > prev.moves.length;
    const live = S.view === null;
    o.state = st; o.you = st.you;
    S.game = g; S.phase = st.phase; S.dead = new Set(st.dead); S.result = st.result;
    S.clocks = { ...st.clocks }; S.tickAt = Date.now() - (st.elapsed || 0);
    S.deadSrc = "cả hai bên cùng đánh dấu"; S.hint = null;
    if (!live && S.view > g.moves.length) S.view = null;
    if (grew) { const m = g.moves[g.moves.length - 1]; sound(m.p < 0 ? "pass" : m.cap.length ? "capture" : "stone"); }
    else if (prev && prev.dead.length !== st.dead.length) sound("pass");
    render(); onlineStatus();
    if (st.phase === "over" && (first ? false : prev.phase !== "over")) showOnlineResult();
    else if (st.phase === "over" && first) status(onlineResultLine() + ". Ván đã kết thúc.");
    if (st.you && st.undoReq === 3 - st.you && !(prev && prev.undoReq === st.undoReq && prev.moves.length === st.moves.length)) askUndo();
  }
  async function askUndo() {
    const ok = await confirmBox("Đối thủ xin đi lại nước vừa rồi. Bạn có đồng ý không?", "Đồng ý");
    const st = ON(); if (!st || st.undoReq !== 3 - st.you) return;
    onlineAct("undo-answer", { ok });
  }
  function onlineResultLine() {
    const r = S.result, st = ON(); if (!r) return "";
    const w = r.winner;
    let line = r.reason === "resign" ? `${NAME[w]} thắng do ${NAME[3 - w]} xin thua` : w ? `${NAME[w]} thắng ${fmt(r.margin)} điểm` : "Hoà";
    if (st && st.you && w) line += w === st.you ? " — bạn thắng!" : " — bạn thua.";
    return line;
  }
  function showOnlineResult() {
    const line = onlineResultLine(), g = S.game, r = S.result;
    $("res-line").textContent = line;
    $("res-table").innerHTML = r.reason === "score" ? scoreRowsHTML(g.score(S.dead), g.rules) : "";
    status(line + ".", ON().you && r.winner === ON().you ? "good" : "");
    openDialog("dlg-result");
  }
  async function enterRoom(id, quiet) {
    id = String(id || "").toUpperCase();
    if (!Online.name) Online.name = prompt("Tên của bạn khi chơi trực tuyến (bỏ trống nếu chỉ xem):", "") || "";
    let r;
    try { r = await Online.join(id); }
    catch (e) { status("Không vào được phòng " + id + ": " + e.message, "warn"); if (!S.online) clearHash(); return; }
    if (S.online && S.online.es) S.online.es.close();
    cancelThinking();
    S.online = { id: r.id, you: r.color, state: null, es: null };
    S.view = null; S.evals = []; S.paused = false;
    history.replaceState(null, "", "#r=" + r.id);
    status(r.color ? `Đã vào phòng ${r.id}, bạn cầm ${NAME[r.color]}.` : `Phòng ${r.id} đã đủ người, bạn đang xem.`);
    S.online.es = Online.connect(r.id, applyState, state => {
      if (!S.online) return;
      if (state === "retry") status("Mất kết nối máy chủ, đang thử lại…", "warn");
      else if (state === "closed") status("Không kết nối được phòng này nữa. Bấm Rời phòng.", "warn");
    });
    if (!quiet) { const d = $("dlg-online"); if (d.open) d.close(); }
  }
  function clearHash() { if (location.hash) history.replaceState(null, "", location.pathname + location.search); }
  function leaveRoom() {
    if (!S.online) return;
    if (S.online.es) S.online.es.close();
    S.online = null; clearHash();
    S.view = null; S.hint = null; S.evals = [];
    if (!restore()) {
      S.game = new Game({ size: cfg.size, komi: cfg.komi, rules: cfg.rules, handicap: cfg.handicap });
      Object.assign(S, { phase: "play", dead: new Set(), result: null, clocks: { 1: 0, 2: 0 }, tickAt: Date.now() });
    }
    render();
    status("Đã rời phòng, quay về ván trên máy này.");
    maybeAI();
  }
  async function createRoom(opt) {
    if (!Online.name) Online.name = prompt("Tên của bạn khi chơi trực tuyến:", "") || "";
    try {
      const r = await Online.create(opt);
      await enterRoom(r.id);
      copyLink(true);
    } catch (e) { status("Không tạo được phòng: " + e.message, "warn"); }
  }
  async function copyLink(auto) {
    if (!S.online) return;
    const url = roomLink(S.online.id);
    try { await navigator.clipboard.writeText(url); status(`${auto ? "Đã tạo phòng. " : ""}Đã chép đường dẫn mời: ${url}`, "good"); }
    catch (e) { prompt("Gửi đường dẫn này cho đối thủ:", url); }
  }
  async function refreshLobby() {
    const ul = $("lobby-list");
    let rooms;
    try { rooms = await Online.list(); }
    catch (e) { ul.innerHTML = `<li class="muted small">${esc(e.message)}</li>`; return; }
    if (!rooms.length) { ul.innerHTML = `<li class="muted small">Chưa có phòng nào. Bấm “Tạo phòng mới” để mở phòng.</li>`; return; }
    ul.innerHTML = rooms.map(r => {
      const names = `${r.black ? esc(r.black) : "—"} <span class="muted">(Đen)</span> vs ${r.white ? esc(r.white) : "—"} <span class="muted">(Trắng)</span>`;
      const meta = [`${r.size}×${r.size}`, RULES_SHORT[r.rules], `Komi ${fmt(r.komi)}`, r.handicap ? `Chấp ${r.handicap}` : "",
        r.moves ? `${r.moves} nước` : "chưa đi", r.watchers ? `${r.watchers} đang xem` : ""].filter(Boolean).join(" · ");
      return `<li class="room"><div><div class="room-names">${names}</div><div class="room-meta">${meta}</div></div>
        <button class="btn small ${r.open ? "primary" : ""}" type="button" data-room="${esc(r.id)}">${r.open ? "Vào chơi" : "Xem"}</button></li>`;
    }).join("");
  }
  let lobbyTimer = null;
  function openLobby() {
    $("f-online-name").value = Online.name;
    refreshLobby(); clearInterval(lobbyTimer); lobbyTimer = setInterval(refreshLobby, 5000);
    openDialog("dlg-online");
  }

  // ---------- SGF ----------
  function downloadSGF() {
    const d = new Date(), pad = x => String(x).padStart(2, "0");
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const text = S.game.toSGF({ date, black: playerName(1), white: playerName(2), result: resultCode() });
    const url = URL.createObjectURL(new Blob([text], { type: "application/x-go-sgf" }));
    const a = document.createElement("a"); a.href = url;
    a.download = `banvay-${date}-${pad(d.getHours())}${pad(d.getMinutes())}.sgf`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    status("Đã tải ván cờ về dạng SGF.", "good");
  }
  function openSGF(file) {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const { game, meta } = Game.fromSGF(String(rd.result));
        cancelThinking();
        S.game = game;
        cfg = { ...cfg, size: game.size, komi: game.komi, rules: game.rules, handicap: game.setup.length };
        Object.assign(S, { phase: "play", dead: new Set(), view: null, hint: null, evals: [], clocks: { 1: 0, 2: 0 }, tickAt: Date.now(), result: null, paused: true });
        save(); render();
        status(`Đã mở “${file.name}”: ${game.moves.length} nước${meta.result ? ", kết quả gốc " + meta.result : ""}. ${isAI(game.turn) ? "Bấm “Cho máy đi” để máy đi tiếp." : "Mời bạn đi tiếp, hoặc dùng thanh xem lại."}`, "good");
      } catch (e) { status("Không mở được tệp SGF: " + e.message, "warn"); }
    };
    rd.readAsText(file);
  }

  // ---------- gắn sự kiện ----------
  $("b-new").onclick = () => openNewGame();
  $("b-save").onclick = downloadSGF;
  $("f-sgf").onchange = e => { const f = e.target.files[0]; if (f) openSGF(f); e.target.value = ""; };
  $("b-help").onclick = () => openDialog("dlg-help");
  $("b-theme").onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    prefs.theme = cur === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = prefs.theme; store.set("bv-prefs", prefs); render();
  };
  $("b-pass").onclick = () => { if (!canHumanMove()) return; if (S.online) onlineAct("pass"); else doPass(false); };
  $("b-undo").onclick = () => { if (S.online) { if (ON() && ON().you) onlineAct("undo-request"); } else undo(); };
  $("b-online").onclick = openLobby;
  $("b-share").onclick = () => copyLink(false);
  $("b-leave").onclick = async () => { if (!ON() || !ON().you || S.phase === "over" || await confirmBox("Rời phòng? Ván vẫn được giữ trên máy chủ, mở lại đường dẫn phòng để chơi tiếp.", "Rời phòng")) leaveRoom(); };
  $("b-lobby-refresh").onclick = refreshLobby;
  $("b-lobby-create").onclick = () => { Online.name = $("f-online-name").value; $("dlg-online").close(); openNewGame("online"); };
  $("f-online-name").onchange = e => { Online.name = e.target.value; };
  $("lobby-list").onclick = e => { const b = e.target.closest("button[data-room]"); if (b) { Online.name = $("f-online-name").value; enterRoom(b.dataset.room); } };
  $("dlg-online").addEventListener("close", () => clearInterval(lobbyTimer));
  $("b-hint").onclick = hint;
  $("b-resign").onclick = async () => {
    const g = S.game;
    if (S.online) {
      if (ON() && ON().you && S.phase !== "over" && await confirmBox("Bạn chắc chắn muốn xin thua ván này?", "Xin thua")) onlineAct("resign");
      return;
    }
    if (S.phase !== "play" || g.resigned) return;
    const loser = cfg.human === 0 ? g.turn : cfg.human;
    if (!(await confirmBox(`${cfg.human === 0 ? NAME[loser] : "Bạn"} chắc chắn muốn xin thua ván này?`, "Xin thua"))) return;
    cancelThinking(); g.resign(loser); tickClock(g.turn);
    finish({ winner: 3 - loser, reason: "resign" });
  };
  $("b-aimove").onclick = () => { S.paused = false; maybeAI(); };
  $("b-confirm").onclick = () => { if (S.online) onlineAct("accept-score"); else finish({ reason: "score" }); };
  $("b-resume").onclick = () => { if (S.online) onlineAct("resume"); else resumePlay(); };
  $("nav-first").onclick = () => setView(0);
  $("nav-prev").onclick = () => setView(shownIndex() - 1);
  $("nav-next").onclick = () => setView(shownIndex() + 1);
  $("nav-last").onclick = () => setView(S.game.moves.length);
  $("nav-branch").onclick = async () => {
    const g = S.game, k = S.view; if (k === null || S.online) return;
    if (!(await confirmBox(`Bỏ ${g.moves.length - k} nước sau nước ${k} và chơi tiếp từ đây?`, "Chơi tiếp"))) return;
    cancelThinking();
    g.resigned = 0; g.undo(g.moves.length - k);
    Object.assign(S, { phase: "play", dead: new Set(), result: null, view: null, hint: null, paused: isAI(g.turn) });
    S.evals.length = Math.min(S.evals.length, k + 1);
    status(isAI(g.turn) ? "Đã quay lại nước " + k + ". Bấm “Cho máy đi” khi sẵn sàng." : "Đã quay lại nước " + k + ". Mời bạn đi.");
    save(); render();
  };

  const form = $("form-new");
  function formSize() {
    if (form.size.value !== "custom") return Number(form.size.value);
    const n = Math.round(Number($("f-size-custom").value));
    return Math.max(5, Math.min(19, Number.isFinite(n) ? n : 19));
  }
  $("f-size-custom").addEventListener("input", () => { form.size.value = "custom"; fillHandicap(formSize(), Number(form.handicap.value)); });
  form.addEventListener("change", e => {
    if (e.target.name === "size") { fillHandicap(formSize(), Number(form.handicap.value)); suggestKomi(); }
    if (e.target.name === "handicap" || e.target.name === "rules") suggestKomi();
    if (e.target.name === "engine") { fillLevels(form.engine.value); syncOpp(); }
    if (e.target.name === "opp") syncOpp();
  });
  $("dlg-new").addEventListener("close", () => {
    if ($("dlg-new").returnValue !== "ok") return;
    const f = form, ai = f.opp.value === "ai";
    let human = 0;
    if (ai) human = f.color.value === "r" ? (Math.random() < 0.5 ? 1 : 2) : Number(f.color.value);
    const komi = Number(String(f.komi.value).replace(",", "."));
    if (f.opp.value === "online") {
      createRoom({ size: formSize(), rules: f.rules.value, handicap: Number(f.handicap.value), komi: Number.isFinite(komi) ? komi : 7.5, color: f.color.value });
      return;
    }
    if (S.online) leaveRoom();
    newGame({
      size: formSize(), rules: f.rules.value, handicap: Number(f.handicap.value),
      komi: Number.isFinite(komi) ? komi : 7.5, human, engine: ai ? f.engine.value : cfg.engine, level: Number(f.level.value) || cfg.level
    });
  });
  $("dlg-result").addEventListener("close", () => {
    const v = $("dlg-result").returnValue;
    if (v === "new") { if (S.online) openLobby(); else openNewGame(); }
    else if (v === "sgf") downloadSGF();
    else if (v === "review") setView(0);
  });

  for (const [id, key] of [["t-sound", "sound"], ["t-coords", "coords"], ["t-numbers", "numbers"]]) {
    const el = $(id); el.checked = !!prefs[key];
    el.onchange = () => { prefs[key] = el.checked; store.set("bv-prefs", prefs); render(); };
  }

  document.addEventListener("keydown", e => {
    if (e.target.closest("input, select, textarea, dialog") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "arrowleft") { setView(shownIndex() - 1); e.preventDefault(); }
    else if (k === "arrowright") { setView(shownIndex() + 1); e.preventDefault(); }
    else if (k === "home") setView(0);
    else if (k === "end") setView(S.game.moves.length);
    else if (k === "p") $("b-pass").click();
    else if (k === "u") $("b-undo").click();
    else if (k === "h") $("b-hint").click();
    else if (k === "n") openNewGame();
    else if (k === "o") openLobby();
  });

  setInterval(renderClocks, 1000);
  window.addEventListener("resize", () => drawGraph(shownIndex()));

  // ---------- khởi động ----------
  if (prefs.theme === "light" || prefs.theme === "dark") document.documentElement.dataset.theme = prefs.theme;
  if (!restore()) {
    S.game = new Game({ size: cfg.size, komi: cfg.komi, rules: cfg.rules, handicap: cfg.handicap });
  }
  render();
  if (S.phase === "play" && S.game.moves.length === 0 && !S.game.resigned) status(isAI(S.game.turn) ? "Máy đi trước." : `Mời bạn đi trước (${NAME[S.game.turn]}). Bấm Ván mới để đổi cỡ bàn, cấp độ hoặc chấp quân.`);
  else if (S.phase === "play") status(`Đã khôi phục ván đang chơi (${S.game.moves.length} nước).`);
  Engines.serverEngines().then(list => {
    S.serverEngines = list;
    if (cfg.engine !== "local" && !list.some(e => e.id === cfg.engine) && cfg.human !== 0) {
      cfg.engine = "local"; cfg.level = 3;
      status("Không kết nối được máy chủ engine, chuyển sang máy trong trình duyệt.", "warn");
    }
    render(); maybeAI();
  });
  const hashRoom = () => { const m = location.hash.match(/^#r=([A-Za-z0-9]{4,12})$/); return m ? m[1].toUpperCase() : null; };
  if (hashRoom()) enterRoom(hashRoom(), true);
  window.addEventListener("hashchange", () => { const id = hashRoom(); if (id && (!S.online || S.online.id !== id)) enterRoom(id, true); });
})();

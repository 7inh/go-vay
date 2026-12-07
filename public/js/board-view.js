/*
 * Bàn Vây — vẽ bàn cờ bằng SVG
 */
(function (root) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const CELL = 40;

  class BoardView {
    constructor(svg, onClick) {
      this.svg = svg;
      this.onClick = onClick;
      this.size = 19;
      this.coords = true;
      this.ghostColor = 0;
      this.hoverP = -1;
      svg.addEventListener("click", e => { const p = this.pointAt(e); if (p >= 0 && this.onClick) this.onClick(p); });
      svg.addEventListener("pointermove", e => { if (e.pointerType === "touch") return; this.hover(this.pointAt(e)); });
      svg.addEventListener("pointerleave", () => this.hover(-1));
    }

    get margin() { return this.coords ? 46 : 26; }
    xy(p) { const n = this.size, m = this.margin; return [m + (p % n) * CELL, m + ((p / n) | 0) * CELL]; }

    pointAt(e) {
      const ctm = this.svg.getScreenCTM(); if (!ctm) return -1;
      const pt = this.svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const q = pt.matrixTransform(ctm.inverse()), m = this.margin, n = this.size;
      const c = Math.round((q.x - m) / CELL), r = Math.round((q.y - m) / CELL);
      if (c < 0 || r < 0 || c >= n || r >= n) return -1;
      const [x, y] = [m + c * CELL, m + r * CELL];
      if (Math.hypot(q.x - x, q.y - y) > CELL * 0.62) return -1;
      return r * n + c;
    }

    hover(p) {
      this.hoverP = p;
      const g = this.svg.querySelector("#ghost"); if (!g) return;
      if (p < 0 || !this.ghostColor || (this.board && this.board[p])) { g.innerHTML = ""; return; }
      const [x, y] = this.xy(p);
      g.innerHTML = `<circle cx="${x}" cy="${y}" r="${CELL * 0.46}" fill="url(#st${this.ghostColor})" opacity=".45"/>`;
    }

    /*
     * s: { size, board, last, coords, numbers (Map p->n), dead (Set), owner (Int8Array) | null,
     *      hint (p) , hintLabel, ghostColor, marks: [{p, kind}] }
     */
    render(s) {
      this.size = s.size; this.coords = s.coords !== false; this.board = s.board; this.ghostColor = s.ghostColor || 0;
      const n = s.size, m = this.margin, full = (n - 1) * CELL + 2 * m, R = CELL * 0.47;
      const o = [];
      o.push(`<defs>
        <radialGradient id="st1" cx="36%" cy="32%" r="68%"><stop offset="0" stop-color="#6b6b6b"/><stop offset=".45" stop-color="#262626"/><stop offset="1" stop-color="#050505"/></radialGradient>
        <radialGradient id="st2" cx="36%" cy="30%" r="75%"><stop offset="0" stop-color="#ffffff"/><stop offset=".7" stop-color="#ecebe6"/><stop offset="1" stop-color="#bdbbb3"/></radialGradient>
        <linearGradient id="wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--wood-1)"/><stop offset="1" style="stop-color:var(--wood-2)"/></linearGradient>
        <pattern id="grain" width="240" height="18" patternUnits="userSpaceOnUse" patternTransform="rotate(4)">
          <path d="M0 6 Q60 2 120 7 T240 5" fill="none" stroke="var(--wood-grain)" stroke-width="1.4"/>
          <path d="M0 14 Q80 11 160 15 T240 13" fill="none" stroke="var(--wood-grain)" stroke-width=".8"/>
        </pattern>
      </defs>`);
      o.push(`<rect width="${full}" height="${full}" rx="10" fill="url(#wood)"/><rect width="${full}" height="${full}" rx="10" fill="url(#grain)"/>`);
      // lưới
      let d = "";
      for (let i = 0; i < n; i++) {
        const a = m + i * CELL;
        d += `M${m} ${a}H${m + (n - 1) * CELL}M${a} ${m}V${m + (n - 1) * CELL}`;
      }
      o.push(`<path d="${d}" stroke="var(--grid)" stroke-width="1.15" fill="none"/>`);
      o.push(`<rect x="${m}" y="${m}" width="${(n - 1) * CELL}" height="${(n - 1) * CELL}" fill="none" stroke="var(--grid)" stroke-width="2.2"/>`);
      for (const [r, c] of GoRules.starPoints(n)) o.push(`<circle cx="${m + c * CELL}" cy="${m + r * CELL}" r="4.4" fill="var(--grid)"/>`);
      if (this.coords) {
        const cols = GoRules.COLS;
        for (let i = 0; i < n; i++) {
          const a = m + i * CELL;
          o.push(`<text class="co" x="${a}" y="${m - 24}">${cols[i]}</text><text class="co" x="${a}" y="${full - m + 34}">${cols[i]}</text>`);
          o.push(`<text class="co" x="${m - 26}" y="${a + 5}">${n - i}</text><text class="co" x="${full - m + 26}" y="${a + 5}">${n - i}</text>`);
        }
      }
      // đất (vẽ dưới quân)
      const terr = [];
      if (s.owner) for (let p = 0; p < n * n; p++) {
        const ow = s.owner[p]; if (!ow) continue;
        const isDead = s.dead && s.dead.has(p);
        if (s.board[p] && !isDead) continue;
        const [x, y] = this.xy(p), k = CELL * 0.17;
        terr.push(`<rect x="${x - k}" y="${y - k}" width="${2 * k}" height="${2 * k}" rx="1.5" fill="${ow === 1 ? "#111" : "#f6f6f2"}" stroke="${ow === 1 ? "#000" : "#777"}" stroke-width=".8"/>`);
      }
      // quân cờ
      const st = [], marks = [];
      for (let p = 0; p < n * n; p++) {
        const v = s.board[p]; if (!v) continue;
        const [x, y] = this.xy(p);
        const dead = s.dead && s.dead.has(p);
        st.push(`<circle cx="${x + 1.6}" cy="${y + 2.4}" r="${R}" fill="#000" opacity="${dead ? .08 : .28}"/>`);
        st.push(`<circle cx="${x}" cy="${y}" r="${R}" fill="url(#st${v})" ${v === 2 ? 'stroke="#9a988f" stroke-width=".6"' : ""} opacity="${dead ? .42 : 1}"/>`);
        const num = s.numbers && s.numbers.get(p);
        if (num) marks.push(`<text class="num" x="${x}" y="${y + 5}" fill="${v === 1 ? "#f3f3f3" : "#1a1a1a"}" font-size="${num >= 100 ? 13 : 15}">${num}</text>`);
        else if (p === s.last) marks.push(`<circle cx="${x}" cy="${y}" r="${CELL * 0.16}" fill="none" stroke="${v === 1 ? "#fff" : "#111"}" stroke-width="2.4"/>`);
      }
      if (s.hint >= 0 && s.hint !== undefined && s.hint !== null) {
        const [x, y] = this.xy(s.hint);
        marks.push(`<g class="hint"><circle cx="${x}" cy="${y}" r="${CELL * 0.42}" fill="var(--accent)" opacity=".28"/><circle cx="${x}" cy="${y}" r="${CELL * 0.42}" fill="none" stroke="var(--accent)" stroke-width="3"/>
          <text class="num" x="${x}" y="${y + 5}" fill="var(--accent-ink)" font-size="15">${s.hintLabel || "?"}</text></g>`);
      }
      o.push(terr.join(""), st.join(""), marks.join(""), `<g id="ghost"></g>`);
      this.svg.setAttribute("viewBox", `0 0 ${full} ${full}`);
      this.svg.innerHTML = o.join("");
      this.hover(this.hoverP);
    }
  }
  root.BoardView = BoardView;
})(self);

/* Tiny SVG chess board renderer: boardSVG(fen, {flip, from, to}) */
(function () {
  const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  const FILES = "abcdefgh";

  window.boardSVG = function (fen, opts) {
    const { flip = false, from = null, to = null } = opts || {};
    const rows = fen.split(" ")[0].split("/");
    const grid = rows.map((row) => {
      const out = [];
      for (const ch of row) {
        if (/\d/.test(ch)) for (let k = 0; k < Number(ch); k++) out.push(null);
        else out.push(ch);
      }
      return out;
    });

    let svg = '<svg viewBox="0 0 320 320" role="img" aria-label="Chess position">';
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const x = (flip ? 7 - c : c) * 40;
        const y = (flip ? 7 - r : r) * 40;
        const name = FILES[c] + (8 - r);
        svg += `<rect x="${x}" y="${y}" width="40" height="40" class="${(r + c) % 2 ? "sq-d" : "sq-l"}"/>`;
        if (name === from || name === to) svg += `<rect x="${x}" y="${y}" width="40" height="40" class="hl"/>`;
      }
    }
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = grid[r][c];
        if (!p) continue;
        const x = (flip ? 7 - c : c) * 40 + 20;
        const y = (flip ? 7 - r : r) * 40 + 31;
        const white = p === p.toUpperCase();
        svg += `<text x="${x}" y="${y}" class="pc ${white ? "w" : "b"}">${GLYPH[p.toLowerCase()]}\uFE0E</text>`;
      }
    }
    return svg + "</svg>";
  };
})();

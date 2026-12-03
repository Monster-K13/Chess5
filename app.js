(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const form = $("#form"), userInput = $("#user"), depthSel = $("#depth"), typeSel = $("#type");
  const statusBar = $("#statusbar"), statusEl = $("#status"), progressEl = $("#progress");
  const recapEl = $("#recap"), summaryEl = $("#summary"), goBtn = $(".go");
  const cards = {
    rating: $("#card-rating"), accuracy: $("#card-accuracy"),
    brilliant: $("#card-brilliant"), mate: $("#card-mate"),
  };

  const CFG = { quick: { depth: 8, ms: 150 }, standard: { depth: 10, ms: 300 }, thorough: { depth: 12, ms: 700 } };
  const DRAWS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);

  let run = 0;
  let pool = [];
  let state = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // ---------- Data ----------
  async function fetchGames(user, type, limit) {
    const res = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(user)}/games/archives`);
    if (res.status === 404) throw new Error("not-found");
    if (!res.ok) throw new Error("network");
    const { archives } = await res.json();
    const out = [];
    for (let i = archives.length - 1; i >= 0 && out.length < limit; i--) {
      const r = await fetch(archives[i]);
      if (!r.ok) continue;
      const { games } = await r.json();
      for (let k = games.length - 1; k >= 0 && out.length < limit; k--) {
        const g = games[k];
        if (g.rules !== "chess" || !g.pgn) continue;
        if (type !== "all" && g.time_class !== type) continue;
        out.push(g);
      }
    }
    return out;
  }

  function parseGame(g, user) {
    const me = g.white.username.toLowerCase() === user ? "white" : "black";
    const opp = me === "white" ? "black" : "white";
    const chess = new Chess();
    if (!chess.load_pgn(g.pgn)) return null;
    const moves = chess.history({ verbose: true });
    if (!moves.length) return null;
    const replay = new Chess();
    const fens = [replay.fen()];
    for (const m of moves) {
      replay.move({ from: m.from, to: m.to, promotion: m.promotion });
      fens.push(replay.fen());
    }
    return {
      url: g.url, me, moves, fens,
      finalFen: fens[fens.length - 1],
      oppName: g[opp].username, oppRating: g[opp].rating, myRating: g[me].rating,
      result: g[me].result, mate: g[opp].result === "checkmated" && replay.in_checkmate(),
      myMoves: Math.ceil(moves.length / 2),
      timeClass: g.time_class, ended: g.end_time,
    };
  }

  const outcome = (g) => (g.result === "win" ? "win" : DRAWS.has(g.result) ? "draw" : "loss");

  // ---------- Cache ----------
  const cacheKey = (g) => `chessrecap:v1:${state.cfg.depth}:${g.url}`;
  const loadCache = (g) => { try { return JSON.parse(localStorage.getItem(cacheKey(g))); } catch (_) { return null; } };
  const saveCache = (g, r) => { try { localStorage.setItem(cacheKey(g), JSON.stringify(r)); } catch (_) {} };

  // ---------- Run ----------
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    start(userInput.value.trim().toLowerCase());
  });

  function setStatus(text, isError) {
    statusBar.hidden = !text;
    statusEl.textContent = text || "";
    statusEl.classList.toggle("error", !!isError);
  }

  async function shutdownPool() {
    pool.forEach((e) => e.terminate());
    pool = [];
  }

  async function start(user) {
    if (!user) return;
    const myRun = ++run;
    await shutdownPool();
    try { history.replaceState(null, "", "?user=" + encodeURIComponent(user)); } catch (_) {}
    state = { user, games: [], results: {}, done: 0, total: 0, engineFailed: false, running: true, sel: 0, cfg: CFG[depthSel.value] };
    goBtn.disabled = true;
    recapEl.hidden = true;
    progressEl.removeAttribute("value");
    setStatus("Fetching your last 25 games from chess.com…");

    let raw;
    try {
      raw = await fetchGames(user, typeSel.value, 25);
    } catch (err) {
      goBtn.disabled = false;
      setStatus(err.message === "not-found" ? `There is no chess.com player called "${user}".` : "Couldn't reach chess.com. Check your connection and try again.", true);
      return;
    }
    if (myRun !== run) return;

    state.games = raw.map((g) => parseGame(g, user)).filter(Boolean);
    if (!state.games.length) {
      goBtn.disabled = false;
      setStatus("No finished standard games found for that player and filter.", true);
      return;
    }
    state.total = state.games.length;
    for (const g of state.games) {
      const cached = loadCache(g);
      if (cached) { state.results[g.url] = cached; state.done++; }
    }
    recapEl.hidden = false;
    update();
    await analyzeAll(myRun);
    if (myRun === run) { state.running = false; goBtn.disabled = false; setStatus(""); update(); }
  }

  async function analyzeAll(myRun) {
    const pending = state.games.filter((g) => !state.results[g.url]);
    if (!pending.length) return;
    setStatus("Starting the chess engine…");

    let first;
    try { first = await createEngine(); }
    catch (_) {
      state.engineFailed = true;
      setStatus("The chess engine couldn't load. Accuracy and brilliant moves are unavailable. Biggest win and fastest checkmate still work.", true);
      update();
      return;
    }
    if (myRun !== run) { first.engine.terminate(); return; }
    pool = [first.engine];

    let idx = 0;
    const work = async (engine) => {
      while (myRun === run) {
        const g = pending[idx++];
        if (!g) break;
        try {
          const res = await analyzeGame(engine, g, state.cfg, () => myRun === run);
          if (myRun !== run) return;
          state.results[g.url] = res;
          saveCache(g, res);
        } catch (err) {
          if (myRun !== run) return;
          state.results[g.url] = { failed: true, brilliants: [], accuracy: null };
        }
        state.done++;
        update();
      }
    };

    const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    const helpers = [];
    for (let i = 1; i < Math.min(size, pending.length); i++) {
      helpers.push(createEngine(first.src).then(async (r) => {
        if (myRun !== run) { r.engine.terminate(); return; }
        pool.push(r.engine);
        await work(r.engine);
      }).catch(() => {}));
    }
    await Promise.all([work(first.engine), ...helpers]);
  }

  // ---------- Rendering ----------
  function derive() {
    const games = state.games;
    const wins = games.filter((g) => outcome(g) === "win");
    const bigWin = [...wins].sort((a, b) => b.oppRating - a.oppRating)[0] || null;
    const fastMate = wins.filter((g) => g.mate).sort((a, b) => a.myMoves - b.myMoves)[0] || null;
    let bestAcc = null;
    const accs = [];
    const brill = [];
    for (const g of games) {
      const r = state.results[g.url];
      if (!r || r.failed) continue;
      if (r.accuracy != null) {
        accs.push(r.accuracy);
        if (!bestAcc || r.accuracy > bestAcc.acc) bestAcc = { g, acc: r.accuracy };
      }
      for (const b of r.brilliants || []) brill.push({ g, b });
    }
    brill.sort((x, y) => (y.b.deficit - x.b.deficit) || (y.b.wa - x.b.wa));
    const avgAcc = accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : null;
    return { wins, bigWin, fastMate, bestAcc, brill, avgAcc };
  }

  const gameMeta = (g) => {
    const when = g.ended ? new Date(g.ended * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    return `${cap(g.timeClass)}${when ? ", " + when : ""}`;
  };
  const link = (g) => `<a href="${esc(g.url)}" target="_blank" rel="noopener">Open the game on chess.com</a>`;
  const board = (g, fen, extra) => `<div class="board">${boardSVG(fen, { flip: g.me === "black", ...(extra || {}) })}</div>`;

  function analysisNote() {
    if (state.engineFailed) return `<p class="empty">The engine didn't load, so this one is unavailable. See the README to host Stockfish yourself.</p>`;
    return "";
  }
  function progressNote() {
    return state.running ? `<p class="meta">Engine is still working: ${state.done} of ${state.total} games done.</p>` : "";
  }

  function update() {
    const d = derive();
    const w = d.wins.length;
    const l = state.games.filter((g) => outcome(g) === "loss").length;
    const dr = state.games.length - w - l;
    summaryEl.textContent = `@${state.user}: ${state.games.length} games, ${w} won, ${l} lost, ${dr} drawn.` +
      (d.avgAcc != null ? ` Average accuracy ${d.avgAcc.toFixed(1)}%.` : "");

    if (state.running) {
      progressEl.max = state.total; progressEl.value = state.done;
      setStatus(state.engineFailed ? statusEl.textContent : `Analysing games: ${state.done} of ${state.total} done.`, state.engineFailed);
    }

    // Biggest win
    if (d.bigWin) {
      const g = d.bigWin, diff = g.oppRating - g.myRating;
      cards.rating.innerHTML = `<h2>Highest-rated player you beat</h2>
        <p class="headline">${esc(g.oppName)}, rated ${g.oppRating}</p>
        <p class="meta">${gameMeta(g)}. You were ${g.myRating}, so ${diff > 0 ? `${diff} points below them` : diff < 0 ? `${-diff} points above them` : "evenly matched"}. ${link(g)}</p>
        ${board(g, g.finalFen)}`;
    } else {
      cards.rating.innerHTML = `<h2>Highest-rated player you beat</h2><p class="empty">No wins in these games.</p>`;
    }

    // Accuracy
    if (d.bestAcc) {
      const g = d.bestAcc.g;
      cards.accuracy.innerHTML = `<h2>Your most accurate game</h2>
        <p class="headline">${d.bestAcc.acc.toFixed(1)}% accuracy vs ${esc(g.oppName)}</p>
        <p class="meta">${gameMeta(g)}, ${g.myMoves} moves, ${outcome(g) === "win" ? "a win" : outcome(g) === "draw" ? "a draw" : "a loss"}. ${link(g)}</p>
        ${board(g, g.finalFen)}${progressNote()}`;
    } else {
      cards.accuracy.innerHTML = `<h2>Your most accurate game</h2>${analysisNote() || `<p class="empty">Waiting for the first game to finish analysing…</p>`}`;
    }

    // Brilliant moves
    cards.brilliant.classList.add("brilliant");
    if (d.brill.length) {
      const list = d.brill.slice(0, 6);
      if (state.sel >= list.length) state.sel = 0;
      const cur = list[state.sel];
      const items = list.map((x, i) =>
        `<li><button type="button" data-sel="${i}" aria-pressed="${i === state.sel}">${x.b.moveNo}. ${esc(x.b.san)} <span class="bang">!!</span></button></li>`).join("");
      cards.brilliant.innerHTML = `<h2>Brilliant moves</h2>
        <p class="headline">${d.brill.length} brilliant move${d.brill.length === 1 ? "" : "s"} found</p>
        <ul class="moves">${items}</ul>
        <p class="meta">Move ${cur.b.moveNo}, ${esc(cur.b.san)} against ${esc(cur.g.oppName)}: you gave up about ${cur.b.deficit} points of material and the engine still liked your position. ${link(cur.g)}</p>
        ${board(cur.g, cur.b.fenAfter, { from: cur.b.from, to: cur.b.to })}${progressNote()}`;
    } else if (state.running && !state.engineFailed) {
      cards.brilliant.innerHTML = `<h2>Brilliant moves</h2><p class="empty">Nothing yet. Still looking through your games…</p>${progressNote()}`;
    } else {
      cards.brilliant.innerHTML = `<h2>Brilliant moves</h2>${analysisNote() || `<p class="empty">No brilliant moves in these 25 games. They are rare: a real sacrifice that also holds up.</p>`}`;
    }

    // Fastest mate
    if (d.fastMate) {
      const g = d.fastMate;
      cards.mate.innerHTML = `<h2>Fastest checkmate</h2>
        <p class="headline">Mated ${esc(g.oppName)} in ${g.myMoves} moves</p>
        <p class="meta">${gameMeta(g)}, you played ${g.me}. ${link(g)}</p>
        ${board(g, g.finalFen)}`;
    } else {
      cards.mate.innerHTML = `<h2>Fastest checkmate</h2><p class="empty">You didn't win by checkmate in these games.</p>`;
    }
  }

  cards.brilliant.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-sel]");
    if (!b) return;
    state.sel = Number(b.dataset.sel);
    update();
  });

  $("#copy").addEventListener("click", async (e) => {
    if (!state) return;
    const d = derive();
    const lines = [`My chess.com recap (last ${state.games.length} games)`];
    if (d.bigWin) lines.push(`Highest-rated win: ${d.bigWin.oppName} (${d.bigWin.oppRating})`);
    if (d.bestAcc) lines.push(`Best accuracy: ${d.bestAcc.acc.toFixed(1)}% vs ${d.bestAcc.g.oppName}`);
    lines.push(`Brilliant moves: ${d.brill.length}`);
    if (d.fastMate) lines.push(`Fastest checkmate: ${d.fastMate.myMoves} moves vs ${d.fastMate.oppName}`);
    try { await navigator.clipboard.writeText(lines.join("\n")); e.target.textContent = "Copied"; }
    catch (_) { e.target.textContent = "Couldn't copy"; }
    setTimeout(() => (e.target.textContent = "Copy recap as text"), 1800);
  });

  // Auto-run from ?user=name
  const q = new URLSearchParams(location.search).get("user");
  if (q) { userInput.value = q; start(q.trim().toLowerCase()); }
})();

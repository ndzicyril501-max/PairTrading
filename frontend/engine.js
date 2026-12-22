/* Browser-side engine: fetches Binance public data and computes correlations, Bollinger Bands
 * and pair signals. A JavaScript port of backend/analytics.py so the site can run as a static
 * page (GitHub Pages) with no server. Also loadable in Node for testing (module.exports).
 */
const Engine = (() => {
  const CONFIG = {
    baseUrls: ["https://data-api.binance.vision", "https://api.binance.com"],
    quote: "USDT",
    interval: "1h",
    klineLimit: 750, // covers the 720h monthly window + Bollinger warm-up
    refreshSeconds: 300,
    windows: { daily: 24, weekly: 168, monthly: 720 },
    bbPeriod: 20,
    bbStd: 2,
    defaults: { minCorr: 0.7, upper: 0.95, lower: 0.05, midTol: 0.1 },
    defaultCoins: [
      "BTC", "ETH", "BNB", "SOL", "XRP", "DOGE", "ADA", "AVAX", "LINK", "DOT",
      "LTC", "BCH", "TRX", "ETC", "XLM", "ATOM", "NEAR", "UNI", "FIL", "APT",
    ],
    concurrency: 8,
  };
  const WATCHLIST_KEY = "pairtrading.watchlist";

  const state = { candles: {}, errors: {}, updatedAt: null, symbols: null, refreshing: null };

  /* ---------------- storage (localStorage in browser, memory elsewhere) ---------------- */
  const mem = {};
  const store = {
    get(k) { try { return globalThis.localStorage ? localStorage.getItem(k) : mem[k] ?? null; } catch { return mem[k] ?? null; } },
    set(k, v) { try { if (globalThis.localStorage) localStorage.setItem(k, v); else mem[k] = v; } catch { mem[k] = v; } },
  };

  function getWatchlist() {
    try {
      const v = JSON.parse(store.get(WATCHLIST_KEY));
      if (Array.isArray(v) && v.length >= 2) return v.map((c) => String(c).toUpperCase());
    } catch { /* fall through */ }
    return [...CONFIG.defaultCoins];
  }
  function setWatchlist(coins) {
    const seen = new Set(), clean = [];
    for (let c of coins) {
      c = String(c).trim().toUpperCase();
      if (c && !seen.has(c)) { seen.add(c); clean.push(c); }
    }
    if (clean.length < 2) throw new Error("pick at least two coins");
    store.set(WATCHLIST_KEY, JSON.stringify(clean));
    return clean;
  }

  /* ---------------- Binance ---------------- */
  class BadSymbol extends Error {}

  async function binanceGet(path, params) {
    const qs = new URLSearchParams(params).toString();
    let lastErr;
    for (let i = 0; i < CONFIG.baseUrls.length; i++) {
      const base = CONFIG.baseUrls[i];
      try {
        const r = await fetch(`${base}${path}?${qs}`);
        if (r.status === 400) throw new BadSymbol(`not a Binance ${CONFIG.quote} pair`);
        if (!r.ok) { lastErr = new Error(`HTTP ${r.status}`); continue; }
        if (i) CONFIG.baseUrls.unshift(CONFIG.baseUrls.splice(i, 1)[0]); // remember the host that worked
        return await r.json();
      } catch (e) {
        if (e instanceof BadSymbol) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error("Binance unavailable");
  }

  async function getSymbols() {
    if (state.symbols) return state.symbols;
    const data = await binanceGet("/api/v3/exchangeInfo", { permissions: "SPOT" });
    state.symbols = [...new Set(
      data.symbols.filter((s) => s.quoteAsset === CONFIG.quote && s.status === "TRADING").map((s) => s.baseAsset),
    )].sort();
    return state.symbols;
  }

  /** Closed 1h candles: [{time (unix s), open, high, low, close}] oldest → newest. */
  async function getKlines(coin) {
    const raw = await binanceGet("/api/v3/klines", {
      symbol: `${coin}${CONFIG.quote}`, interval: CONFIG.interval, limit: CONFIG.klineLimit + 1,
    });
    const now = Date.now();
    return raw
      .filter((r) => r[6] < now) // drop the still-forming candle
      .map((r) => ({ time: Math.floor(r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4] }))
      .slice(-CONFIG.klineLimit);
  }

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
    }));
    return out;
  }

  async function refresh() {
    if (state.refreshing) return state.refreshing; // coalesce concurrent refreshes
    state.refreshing = (async () => {
      const coins = getWatchlist();
      const results = await mapLimit(coins, CONFIG.concurrency, async (c) => {
        try { return [c, await getKlines(c), null]; }
        catch (e) { return [c, null, e instanceof BadSymbol ? e.message : (e.message || "network error")]; }
      });
      const candles = {}, errors = {};
      for (const [c, k, err] of results) {
        if (k && k.length) candles[c] = k; else errors[c] = err || "no data";
      }
      if (!Object.keys(candles).length && Object.keys(errors).length) {
        throw new Error("could not reach Binance (" + Object.values(errors)[0] + ")");
      }
      Object.assign(state, { candles, errors, updatedAt: new Date().toISOString() });
    })();
    try { await state.refreshing; } finally { state.refreshing = null; }
  }

  /* ---------------- maths (mirrors backend/analytics.py) ---------------- */

  /** Close prices of `coins` aligned on the union of timestamps (null where missing). */
  function alignedCloses(coins) {
    const times = new Set();
    for (const c of coins) for (const k of state.candles[c]) times.add(k.time);
    const index = [...times].sort((a, b) => a - b);
    const cols = {};
    for (const c of coins) {
      const m = new Map(state.candles[c].map((k) => [k.time, k.close]));
      cols[c] = index.map((t) => (m.has(t) ? m.get(t) : null));
    }
    return { index, cols };
  }

  /** Log returns; NaN when either neighbouring close is missing (like pandas diff). First row dropped. */
  function logReturns(closes) {
    const out = [];
    for (let i = 1; i < closes.length; i++) {
      const a = closes[i - 1], b = closes[i];
      out.push(a == null || b == null ? NaN : Math.log(b / a));
    }
    return out;
  }

  /** Pearson correlation over rows where both are finite; null if fewer than minPeriods rows. */
  function pearson(x, y, minPeriods) {
    let n = 0, sx = 0, sy = 0;
    for (let i = 0; i < x.length; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) { n++; sx += x[i]; sy += y[i]; }
    if (n < minPeriods) return null;
    const mx = sx / n, my = sy / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < x.length; i++) {
      if (!(Number.isFinite(x[i]) && Number.isFinite(y[i]))) continue;
      const dx = x[i] - mx, dy = y[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    if (sxx === 0 || syy === 0) return null;
    return sxy / Math.sqrt(sxx * syy);
  }

  function correlationMatrix(coins, window) {
    const { cols } = alignedCloses(coins);
    const rets = {};
    for (const c of coins) rets[c] = logReturns(cols[c]).slice(-window);
    const minPeriods = Math.max(3, Math.floor(window / 2));
    return coins.map((a, i) => coins.map((b, j) => (i === j && rets[a].some(Number.isFinite) ? 1 : pearson(rets[a], rets[b], minPeriods))));
  }

  /** Bollinger Bands (SMA ± k·population σ). Arrays aligned with `closes`; null during warm-up. */
  function bollinger(closes, n = CONFIG.bbPeriod, k = CONFIG.bbStd) {
    const mid = [], upper = [], lower = [], pctB = [];
    for (let i = 0; i < closes.length; i++) {
      if (i < n - 1) { mid.push(null); upper.push(null); lower.push(null); pctB.push(null); continue; }
      let s = 0;
      for (let j = i - n + 1; j <= i; j++) s += closes[j];
      const m = s / n;
      let v = 0;
      for (let j = i - n + 1; j <= i; j++) v += (closes[j] - m) ** 2;
      const sd = Math.sqrt(v / n);
      const u = m + k * sd, l = m - k * sd;
      mid.push(m); upper.push(u); lower.push(l);
      pctB.push(u === l ? null : (closes[i] - l) / (u - l));
    }
    return { mid, upper, lower, pctB };
  }

  function zone(pb, upper, lower, midTol) {
    if (pb >= upper) return "upper";
    if (pb <= lower) return "lower";
    if (Math.abs(pb - 0.5) <= midTol) return "middle";
    return null;
  }
  const SETUPS = { "upper|lower": "Upper ↔ Lower", "upper|middle": "Upper ↔ Middle", "middle|lower": "Middle ↔ Lower" };
  const SETUP_RANK = { "Upper ↔ Lower": 0, "Upper ↔ Middle": 1, "Middle ↔ Lower": 1 };

  function findSignals(coins, matrix, pctB, { minCorr, upper, lower, midTol, includeMiddle }) {
    const out = [];
    for (let i = 0; i < coins.length; i++) {
      for (let j = i + 1; j < coins.length; j++) {
        const a = coins[i], b = coins[j], c = matrix[i][j];
        if (c == null || c < minCorr || pctB[a] == null || pctB[b] == null) continue;
        const [short, long] = pctB[a] >= pctB[b] ? [a, b] : [b, a];
        const setup = SETUPS[`${zone(pctB[short], upper, lower, midTol)}|${zone(pctB[long], upper, lower, midTol)}`];
        if (!setup || (!includeMiddle && setup !== "Upper ↔ Lower")) continue;
        out.push({
          setup, pair: `${short}/${long}`, corr: c,
          short, short_pct_b: pctB[short], long, long_pct_b: pctB[long],
          divergence: pctB[short] - pctB[long],
        });
      }
    }
    out.sort((x, y) => SETUP_RANK[x.setup] - SETUP_RANK[y.setup] || y.divergence - x.divergence);
    return out;
  }

  /* ---------------- public API (same shapes as the Python /api routes) ---------------- */
  function meta() {
    return { updated_at: state.updatedAt, refresh_seconds: CONFIG.refreshSeconds, errors: state.errors };
  }
  function loadedCoins() { return getWatchlist().filter((c) => state.candles[c]); }
  function windowHours(name) {
    const n = CONFIG.windows[name];
    if (!n) throw new Error(`window must be one of ${Object.keys(CONFIG.windows)}`);
    return n;
  }
  async function ensureData() { if (!state.updatedAt) await refresh(); }

  async function correlations(window = "daily") {
    const n = windowHours(window);
    await ensureData();
    const coins = loadedCoins();
    return { window, hours: n, coins, matrix: coins.length ? correlationMatrix(coins, n) : [], ...meta() };
  }

  function latestPctB() {
    const out = {};
    for (const [c, k] of Object.entries(state.candles)) {
      const pb = bollinger(k.map((x) => x.close)).pctB;
      out[c] = pb[pb.length - 1];
    }
    return out;
  }

  async function signals({ window = "daily", ...opts } = {}) {
    const n = windowHours(window);
    await ensureData();
    const o = { ...CONFIG.defaults, includeMiddle: true, ...opts };
    const coins = loadedCoins();
    const pctB = latestPctB();
    const sigs = coins.length >= 2 ? findSignals(coins, correlationMatrix(coins, n), pctB, o) : [];
    return { window, signals: sigs, pct_b: pctB, ...meta() };
  }

  async function pair(a, b, bars = 200) {
    await ensureData();
    a = a.toUpperCase(); b = b.toUpperCase();
    const series = {};
    for (const c of [a, b]) {
      const k = state.candles[c];
      if (!k) throw new Error(`${c} is not in the watchlist or has no data`);
      const bb = bollinger(k.map((x) => x.close));
      const start = Math.max(0, k.length - bars);
      const line = (arr) => k.slice(start).map((x, i) => ({ time: x.time, value: arr[start + i] })).filter((p) => p.value != null);
      series[c] = {
        candles: k.slice(start),
        bands: { upper: line(bb.upper), mid: line(bb.mid), lower: line(bb.lower) },
        pct_b: bb.pctB[bb.pctB.length - 1],
      };
    }
    const corr = {};
    for (const [name, n] of Object.entries(CONFIG.windows)) corr[name] = correlationMatrix([a, b], n)[0][1];
    return { a, b, series, corr, ...meta() };
  }

  return {
    CONFIG, getWatchlist, setWatchlist, getSymbols, refresh, correlations, signals, pair,
    _internals: { logReturns, pearson, bollinger, zone, findSignals, correlationMatrix, state },
  };
})();

if (typeof module !== "undefined") module.exports = Engine;

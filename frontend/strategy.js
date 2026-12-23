/* Breakout strategy: signals, trailing stops, position sizes and portfolio simulation.
 * Pure calculations on daily candles; no network or DOM. The live page and the published
 * track record both use simulate(), so they cannot follow different rules.
 *
 * Decide on a finished daily candle (00:00 UTC), trade at the next candle's open:
 *   BUY    close is the highest of 20 days AND Bitcoin is above its 100-day average
 *   SHORT  close is the lowest of 20 days AND Bitcoin is below its 100-day average
 *   EXIT   close is beyond a trailing stop set 3 average daily ranges from the best close
 *   SIZE   account / 20, scaled down for coins that move more than 40% a year
 */
const Strategy = (() => {
  const RULES = {
    lookback: 20, stopRanges: 3, rangeDays: 20, trendDays: 100, universe: 20, minAge: 60, slots: 20, targetVol: 0.4,
    size: 1,           // risk level multiplier
    cost: 0.001,       // per order: 0.055% Bybit taker fee plus slippage
    funding: 0.0004,   // per day, charged to longs AND shorts (measured average on 2023-26 signals)
    maxGross: 1,       // never more invested than the account holds
  };
  // stablecoins, wrapped coins and tokenised metals do not trend like crypto
  const EXCLUDED = /^(USDC|BUSD|TUSD|USDP|PAX|DAI|FDUSD|USDS|USDSB|USTC|UST|SUSD|EUR|GBP|AUD|TRY|BRL|RUB|UAH|NGN|USD1|USDE|XUSD|BFUSD|AEUR|EURI|EURC|USDD|RLUSD|USDQ|USDR|PAXG|XAUT|WBTC|WBETH|BNSOL|BBSOL|U|KRW1|USDSOLD|FRAX|PYUSD|USDG|USYC|USDY)$/;
  const baseOf = (symbol) => symbol.replace(/USDT$/, "").replace(/^10+(?=[A-Z])/, "");
  const isEligible = (symbol) => !EXCLUDED.test(baseOf(symbol));

  function sma(a, n) {
    const out = new Float64Array(a.length).fill(NaN);
    let s = 0;
    for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }
  function extreme(a, n, sign) { // rolling max (sign 1) or min (sign -1), current value included
    const out = new Float64Array(a.length).fill(NaN);
    for (let i = n - 1; i < a.length; i++) { let v = a[i]; for (let j = i - n + 1; j < i; j++) if (sign * a[j] > sign * v) v = a[j]; out[i] = v; }
    return out;
  }

  /** Per-coin state at every close: position (1, 0, -1) and trailing stop. rows: [day, open, high, low, close, turnover]. */
  function track(rows, r = RULES) {
    const n = rows.length, close = Float64Array.from(rows, (k) => k[4]);
    const hi = extreme(close, r.lookback, 1), lo = extreme(close, r.lookback, -1);
    const tr = new Float64Array(n);
    for (let i = 1; i < n; i++) tr[i] = Math.max(rows[i][2], close[i - 1]) - Math.min(rows[i][3], close[i - 1]);
    const range = sma(tr, r.rangeDays), pos = new Int8Array(n), stop = new Float64Array(n).fill(NaN);
    let s = 0, st = NaN;
    for (let i = r.lookback; i < n; i++) {
      const gap = r.stopRanges * range[i], c = close[i];
      if (s > 0) { st = Math.max(st, c - gap); if (c < st) s = 0; }
      else if (s < 0) { st = Math.min(st, c + gap); if (c > st) s = 0; }
      if (s <= 0 && c >= hi[i]) { s = 1; st = c - gap; }
      else if (s >= 0 && c <= lo[i]) { s = -1; st = c + gap; }
      pos[i] = s; stop[i] = s ? st : NaN;
    }
    return { close, pos, stop };
  }

  /** coins: [{symbol, rows}]. Splits a coin where trading paused or the token was swapped (price jump over 6x). */
  function prepare(coins, r = RULES) {
    const parts = [];
    for (const { symbol, rows } of coins) {
      let from = 0;
      const push = (to) => { if (to - from > 40) parts.push({ symbol, rows: rows.slice(from, to) }); from = to; };
      for (let i = 1; i < rows.length; i++) {
        const jump = rows[i][1] / rows[i - 1][4];
        if (rows[i][0] - rows[i - 1][0] > 3 || jump > 6 || jump < 1 / 6) push(i);
      }
      push(rows.length);
    }
    if (!parts.length) throw new Error("no price history");
    const first = Math.min(...parts.map((c) => c.rows[0][0])), last = Math.max(...parts.map((c) => c.rows[c.rows.length - 1][0]));
    const days = last - first + 1;
    for (const c of parts) {
      const n = c.rows.length;
      Object.assign(c, track(c.rows, r));
      c.at = new Int32Array(days).fill(-1);
      c.rows.forEach((k, i) => (c.at[k[0] - first] = i));
      c.turnover = new Float64Array(n); c.vol = new Float64Array(n).fill(NaN);
      const sq = c.close.map((v, i) => (i ? Math.log(v / c.close[i - 1]) ** 2 : 0));
      for (let i = 0; i < n; i++) {
        let t = 0, q = 0;
        for (let j = Math.max(0, i - 29); j <= i; j++) { t += c.rows[j][5]; q += sq[j]; }
        c.turnover[i] = t / 30;
        if (i >= 30) c.vol[i] = Math.sqrt(q / 30 * 365);
      }
    }
    const btc = parts.filter((c) => c.symbol === "BTCUSDT").pop();
    if (!btc) throw new Error("Bitcoin prices are missing");
    btc.average = sma(btc.close, r.trendDays);
    return { coins: parts, btc, first, days };
  }

  /** 1 = Bitcoin above its average (buys only), -1 = below (shorts only), 0 = unknown. t counts days from D.first. */
  function market(D, t) {
    const i = D.btc.at[t];
    return i < 0 || !Number.isFinite(D.btc.average[i]) ? 0 : Math.sign(D.btc.close[i] - D.btc.average[i]);
  }
  /** The most traded coins on day t (30-day average), known at that time. */
  function universe(D, t, r = RULES) {
    return D.coins.filter((c) => c.at[t] >= r.minAge).sort((a, b) => b.turnover[b.at[t]] - a.turnover[a.at[t]]).slice(0, r.universe);
  }
  /** Fraction of the account for a new position. */
  const weight = (vol, r = RULES) => Math.min(1, r.targetVol / vol) / r.slots * r.size;

  /** Run the rules from day `from` to day `to` (inclusive; day numbers since 1970). */
  function simulate(D, from, to, options = {}) {
    const r = { ...RULES, ...options };
    const open = new Map(), trades = [], equity = [];
    let E = 1;
    const T = Math.min(D.days - 1, to - D.first);
    for (let t = Math.max(1, from - D.first); t < T; t++) {
      const E0 = E, next = t + 1, day = D.first + next;
      let pnl = 0, gross = 0;
      for (const p of open.values()) gross += Math.abs(p.qty * p.last);
      const finish = (p, price, reason, cost) => {
        pnl += p.qty * (price - p.last) - Math.abs(p.qty * price) * cost;
        gross -= Math.abs(p.qty * p.last);
        trades.push({ symbol: p.symbol, side: p.side, entryDay: p.entryDay, entry: p.entry, exitDay: day, exit: price, ret: p.side * (price / p.entry - 1) - 2 * r.cost, weight: p.weight, reason });
        open.delete(p.symbol);
      };
      // exits decided at close t
      for (const p of [...open.values()]) {
        const i = p.coin.at[t], j = p.coin.at[next];
        if (j < 0) { if (p.coin.rows[p.coin.rows.length - 1][0] < day) finish(p, p.last, "delisted", r.cost * 5); continue; }
        if (i >= 0 && p.coin.pos[i] !== p.side) finish(p, p.coin.rows[j][1], "stop", r.cost);
      }
      // entries: the signal must be new today
      const dir = market(D, t);
      if (dir) for (const c of universe(D, t, r)) {
        const i = c.at[t], j = c.at[next];
        if (j < 0 || i < 1 || open.has(c.symbol) || c.pos[i] !== dir || c.pos[i - 1] === dir || (r.side && r.side !== dir)) continue;
        const w = Math.min(weight(c.vol[i], r), r.maxGross - gross / E0);
        if (!(w > 0.001)) continue;
        const entry = c.rows[j][1], size = w * E0;
        gross += size; pnl -= size * r.cost;
        open.set(c.symbol, { coin: c, symbol: c.symbol, side: dir, qty: dir * size / entry, entry, last: entry, entryDay: day, weight: w });
      }
      // value everything at the next close
      for (const p of open.values()) {
        const j = p.coin.at[next];
        if (j < 0) continue;
        const c = p.coin.close[j];
        pnl += p.qty * (c - p.last) - Math.abs(p.qty * c) * r.funding;
        p.last = c;
      }
      E += pnl;
      equity.push([day, E]);
    }
    return { trades, open: [...open.values()], equity };
  }

  function summary({ trades, equity }) {
    let peak = 1, drop = 0, prev = 1;
    const ret = equity.map(([, v]) => { peak = Math.max(peak, v); drop = Math.max(drop, 1 - v / peak); const x = v / prev - 1; prev = v; return x; });
    const mean = ret.reduce((s, x) => s + x, 0) / ret.length, sd = Math.sqrt(ret.reduce((s, x) => s + (x - mean) ** 2, 0) / ret.length);
    const total = prev - 1, won = trades.filter((t) => t.ret > 0), lost = trades.filter((t) => t.ret <= 0), avg = (a) => (a.length ? a.reduce((s, t) => s + t.ret, 0) / a.length : null);
    return { total, perYear: (1 + total) ** (365 / ret.length) - 1, drop, sharpe: mean / sd * Math.sqrt(365), trades: trades.length, winRate: trades.length ? won.length / trades.length : null, avgWin: avg(won), avgLoss: avg(lost) };
  }

  /** Coins that would give a signal if today closed beyond `level`. t = last finished day. */
  function watchlist(D, t, r = RULES) {
    const dir = market(D, t);
    if (!dir) return [];
    return universe(D, t, r).filter((c) => c.pos[c.at[t]] !== dir).map((c) => {
      const i = c.at[t];
      let level = c.close[i];
      for (let j = i - r.lookback + 2; j <= i; j++) if (dir * c.close[j] > dir * level) level = c.close[j];
      return { symbol: c.symbol, side: dir, level, vol: c.vol[i] };
    });
  }

  return { RULES, isEligible, baseOf, track, prepare, market, universe, weight, simulate, summary, watchlist };
})();

if (typeof module !== "undefined") module.exports = Strategy;

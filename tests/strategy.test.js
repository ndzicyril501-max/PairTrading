// Run: node --test "tests/*.test.js"
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../frontend/strategy.js");
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);

const rowsOf = (closes, turnover = 1e6, start = 20000) => closes.map((c, i) => { const o = i ? closes[i - 1] : c; return [start + i, o, Math.max(o, c) * 1.01, Math.min(o, c) * 0.99, c, turnover]; });
function walk(n, seed, drift = 0) {
  let s = seed, p = 100;
  return Array.from({ length: n }, () => { s = (s * 16807) % 2147483647; p *= Math.exp(drift + (s / 2147483647 - 0.5) * 0.09); return p; });
}
const market = (n = 700) => [{ symbol: "BTCUSDT", rows: rowsOf(walk(n, 11), 9e9) }, ...Array.from({ length: 12 }, (_, i) => ({ symbol: `C${i}USDT`, rows: rowsOf(walk(n, 100 + i * 7), 1e6 * (i + 1)) }))];
const run = (coins, o) => { const D = S.prepare(coins); return S.simulate(D, D.first, D.first + D.days - 1, o); };

test("breakout opens at a 20-day closing high; the exit level only rises; a close below it exits", () => {
  const up = [...Array(25).fill(100), ...Array.from({ length: 20 }, (_, i) => 102 + i * 2)], t = S.track(rowsOf([...up, 60, 60]));
  const first = 25;
  assert.equal(t.pos[first], 1);
  for (let i = first + 1; i < up.length; i++) { assert.equal(t.pos[i], 1); assert.ok(t.stop[i] >= t.stop[i - 1]); assert.ok(t.stop[i] < t.close[i]); }
  assert.notEqual(t.pos[up.length], 1);
});

test("position size: capped at 1/20 of the account, smaller for wilder coins, doubled by risk", () => {
  near(S.weight(0.2), 0.05); near(S.weight(0.8), 0.025); near(S.weight(0.8, { ...S.RULES, size: 2 }), 0.05);
});

test("only trades in Bitcoin's direction, only on a new signal, and fills at the next open", () => {
  const coins = market(), D = S.prepare(coins), r = S.simulate(D, D.first, D.first + D.days - 1);
  assert.ok(r.trades.length > 20);
  for (const t of r.trades) {
    const c = D.coins.find((x) => x.symbol === t.symbol), i = c.rows.findIndex((k) => k[0] === t.entryDay);
    assert.equal(S.market(D, t.entryDay - 1 - D.first), t.side);
    assert.equal(c.pos[i - 1], t.side); assert.notEqual(c.pos[i - 2], t.side);
    assert.equal(t.entry, c.rows[i][1]);
    const j = c.rows.findIndex((k) => k[0] === t.exitDay);
    assert.equal(t.exit, c.rows[j][1]); assert.notEqual(c.pos[j - 1], t.side);
  }
});

test("no look-ahead: a different future leaves earlier trades unchanged", () => {
  const a = market(), cut = 20450, b = a.map((c) => ({ ...c, rows: c.rows.map((k) => (k[0] < cut ? k : [k[0], k[1] * 1.4, k[2] * 1.6, k[3] * 0.7, k[4] * 0.8, k[5] * 3])) }));
  const early = (r) => r.trades.filter((t) => t.exitDay < cut);
  assert.ok(early(run(a)).length > 5);
  assert.deepEqual(early(run(a)), early(run(b)));
});

test("costs and funding reduce the result; one trade adds up by hand", () => {
  const free = S.summary(run(market(), { cost: 0, funding: 0 })), paid = S.summary(run(market()));
  assert.ok(free.total > paid.total);
  const flat = Array.from({ length: 130 }, (_, i) => 130 - i * 0.23), btc = Array.from({ length: 150 }, (_, i) => 100 * 1.01 ** i);
  const jump = [...flat, 110, 112, 114, 80, ...Array(16).fill(80)];
  const D = S.prepare([{ symbol: "BTCUSDT", rows: rowsOf(btc, 1) }, { symbol: "AUSDT", rows: rowsOf(jump, 9) }]);
  const r = S.simulate(D, D.first + 128, D.first + 149, { cost: 0, funding: 0, universe: 1 });
  const t = r.trades.find((x) => x.symbol === "AUSDT");
  assert.equal(t.entry, 110); assert.equal(t.exit, 80); near(t.ret, 80 / 110 - 1);
  near(r.equity[r.equity.length - 1][1], 1 + t.weight * t.ret);
});

test("a delisted coin is closed at its last price with a penalty; token swaps split history", () => {
  const coins = market(), D0 = S.prepare(coins), any = S.simulate(D0, D0.first, D0.first + D0.days - 1).trades.find((t) => t.exitDay - t.entryDay > 4 && t.symbol !== "BTCUSDT");
  const cut = coins.map((c) => (c.symbol === any.symbol ? { ...c, rows: c.rows.filter((k) => k[0] < any.entryDay + 2) } : c));
  assert.equal(run(cut).trades.find((t) => t.symbol === any.symbol && t.entryDay === any.entryDay).reason, "delisted");
  const swap = rowsOf([...walk(80, 5), ...walk(80, 6).map((x) => x * 1000)]); swap[80][1] = swap[80][4];
  assert.equal(S.prepare([{ symbol: "BTCUSDT", rows: rowsOf(walk(160, 3)) }, { symbol: "XUSDT", rows: swap }]).coins.filter((c) => c.symbol === "XUSDT").length, 2);
});

test("watchlist: closing at the trigger price really gives the signal", () => {
  const coins = market(), D = S.prepare(coins), t = D.days - 1;
  const list = S.watchlist(D, t);
  assert.ok(list.length);
  for (const w of list) {
    const rows = coins.find((c) => c.symbol === w.symbol).rows, last = rows[rows.length - 1];
    const next = (c) => S.track([...rows, [last[0] + 1, last[4], Math.max(last[4], c), Math.min(last[4], c), c, 1]]).pos.at(-1);
    assert.equal(next(w.level), w.side);
    assert.notEqual(next(w.level * (1 - w.side * 0.001)), w.side);
  }
});

test("stablecoins and wrapped coins are left out", () => {
  assert.equal(S.isEligible("USDCUSDT"), false); assert.equal(S.isEligible("WBTCUSDT"), false);
  assert.equal(S.isEligible("BTCUSDT"), true); assert.equal(S.isEligible("1000PEPEUSDT"), true);
});

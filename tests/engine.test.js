// Unit tests for the browser engine (frontend/engine.js). Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const Engine = require("../frontend/engine.js");

const { pearson, bollinger, findSignals, correlationMatrix, state } = Engine._internals;
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function rng(seed) { // deterministic normal-ish noise
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s / 2147483647 - 0.5) * 0.02; };
}
function candlesFrom(returns, start = 100, t0 = 1_700_000_000) {
  let p = start;
  const out = [{ time: t0, open: p, high: p, low: p, close: p }];
  returns.forEach((r, i) => { p *= Math.exp(r); out.push({ time: t0 + 3600 * (i + 1), open: p, high: p, low: p, close: p }); });
  return out;
}

test("identical and inverted returns give +1 and -1", () => {
  const r = Array.from({ length: 200 }, rng(1));
  state.candles = { A: candlesFrom(r), B: candlesFrom(r, 50), C: candlesFrom(r.map((x) => -x)) };
  const m = correlationMatrix(["A", "B", "C"], 24);
  close(m[0][1], 1);
  close(m[0][2], -1);
  close(m[0][0], 1);
});

test("window uses only the most recent returns", () => {
  const r = Array.from({ length: 200 }, rng(2));
  const r2 = r.map((x, i) => (i < 176 ? -x : x)); // last 24 identical, earlier inverted
  state.candles = { A: candlesFrom(r), B: candlesFrom(r2) };
  close(correlationMatrix(["A", "B"], 24)[0][1], 1);
  assert.ok(correlationMatrix(["A", "B"], 168)[0][1] < 0);
});

test("short-history coin does not shrink other pairs", () => {
  const r = Array.from({ length: 200 }, rng(3));
  const fresh = candlesFrom(Array.from({ length: 200 }, rng(4))).slice(190); // listed 10h ago
  state.candles = { A: candlesFrom(r), B: candlesFrom(r), NEW: fresh };
  const m = correlationMatrix(["A", "B", "NEW"], 168);
  close(m[0][1], 1);
  assert.equal(m[0][2], null);
});

test("pearson ignores rows with missing values", () => {
  close(pearson([1, 2, NaN, 3], [2, 4, 100, 6], 3), 1);
  assert.equal(pearson([1, 2], [1, 2], 3), null);
});

test("bollinger matches known values (population std)", () => {
  const bb = bollinger([1, 2, 3, 4, 5], 5, 2);
  const sd = Math.sqrt(2); // population std of 1..5
  close(bb.mid[4], 3);
  close(bb.upper[4], 3 + 2 * sd);
  close(bb.lower[4], 3 - 2 * sd);
  close(bb.pctB[4], (5 - (3 - 2 * sd)) / (4 * sd));
  assert.equal(bb.mid[3], null);
});

const opts = { minCorr: 0.7, upper: 0.95, lower: 0.05, midTol: 0.1, includeMiddle: true };
const full = (n, v = 0.9) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : v)));

test("signal setups and direction", () => {
  let s = findSignals(["A", "B"], full(2), { A: 1.1, B: -0.1 }, opts);
  assert.deepEqual([s[0].short, s[0].long, s[0].setup], ["A", "B", "Upper ↔ Lower"]);
  s = findSignals(["A", "B"], full(2), { A: 0.5, B: 0.98 }, opts);
  assert.deepEqual([s[0].short, s[0].long, s[0].setup], ["B", "A", "Upper ↔ Middle"]);
  s = findSignals(["A", "B"], full(2), { A: 0.55, B: 0.02 }, opts);
  assert.deepEqual([s[0].short, s[0].long, s[0].setup], ["A", "B", "Middle ↔ Lower"]);
});

test("signal filters: min corr, middle toggle, tolerance, same line", () => {
  assert.deepEqual(findSignals(["A", "B"], full(2, 0.5), { A: 1, B: 0 }, opts), []);
  assert.deepEqual(findSignals(["A", "B"], full(2), { A: 0.5, B: 0.98 }, { ...opts, includeMiddle: false }), []);
  assert.deepEqual(findSignals(["A", "B"], full(2), { A: 0.72, B: 0 }, opts), []);
  assert.equal(findSignals(["A", "B"], full(2), { A: 0.72, B: 0 }, { ...opts, midTol: 0.25 }).length, 1);
  assert.deepEqual(findSignals(["A", "B"], full(2), { A: 0.5, B: 0.52 }, opts), []);
});

test("Upper ↔ Lower sorts before middle setups even with a smaller gap", () => {
  const m = full(4);
  m[0][2] = m[0][3] = m[1][2] = m[1][3] = m[2][0] = m[3][0] = m[2][1] = m[3][1] = 0;
  const s = findSignals(["A", "B", "C", "D"], m, { A: 1.5, B: 0.5, C: 0.96, D: 0.04 }, opts);
  assert.deepEqual(s.map((x) => x.setup), ["Upper ↔ Lower", "Upper ↔ Middle"]);
});

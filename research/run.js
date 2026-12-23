/* Rebuilds the published track record (frontend/track.json) from research/data/. Run download.js first. */
const fs = require("fs"), path = require("path");
const S = require("../frontend/strategy.js");
const day = (y, m = 0) => Date.UTC(y, m, 1) / 864e5;
const load = (name) => S.prepare(Object.entries(JSON.parse(fs.readFileSync(path.join(__dirname, "data", name + ".json"))))
  .filter(([symbol]) => S.isEligible(symbol)).map(([symbol, rows]) => ({ symbol, rows })));
const binance = load("binance"), bybit = load("bybit");
const end = bybit.first + bybit.days - 1, round = (x) => (x == null ? null : +x.toFixed(4));
const clean = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));
const hold = (D, a, b) => { const c = D.btc, at = (d) => c.close[c.at[Math.min(D.days - 1, Math.max(0, d - D.first))]]; return at(b) / at(a) - 1; };
const PARTS = [
  { name: "2018–2022", role: "chosen", D: binance, from: day(2018, 3), to: day(2023) },
  { name: "2023–2024", role: "check", D: bybit, from: day(2023), to: day(2025) },
  { name: "2025–today", role: "final", D: bybit, from: day(2025), to: end },
];
const unseen = [day(2023), end];
const out = {
  asOf: new Date(end * 864e5).toISOString().slice(0, 10), coins: { binance: binance.coins.length, bybit: bybit.coins.length },
  parts: PARTS.map((p) => ({ name: p.name, role: p.role, btc: round(hold(p.D, p.from, p.to)), ...clean(S.summary(S.simulate(p.D, p.from, p.to))) })),
  unseen: [1, 2].map((size) => {
    const r = S.simulate(bybit, ...unseen, { size });
    return { size, ...clean(S.summary(r)), equity: r.equity.filter((_, i) => i % 3 === 0 || i === r.equity.length - 1).map(([d, v]) => [d, round(v)]) };
  }),
  sides: [1, -1].map((side) => ({ side, ...clean(S.summary(S.simulate(bybit, ...unseen, { side }))) })),
  years: Array.from({ length: new Date(end * 864e5).getUTCFullYear() - 2017 }, (_, i) => {
    const y = 2018 + i, D = y < 2023 ? binance : bybit, a = day(y, y === 2018 ? 3 : 0), b = Math.min(day(y + 1), end);
    return { year: y, btc: round(hold(D, a, b)), ...clean(S.summary(S.simulate(D, a, b))) };
  }),
  nearby: [15, 20, 30, 40].flatMap((lookback) => [2, 3, 4].map((stopRanges) => ({ lookback, stopRanges }))),
};
const raw = bybit.coins.map(({ symbol, rows }) => ({ symbol, rows }));
out.nearby = out.nearby.map((v) => { const r = { ...S.RULES, ...v }; return { ...v, perYear: round(S.summary(S.simulate(S.prepare(raw.map((c) => ({ ...c })), r), ...unseen, v)).perYear) }; });
fs.writeFileSync(path.join(__dirname, "../frontend/track.json"), JSON.stringify(out));
const show = (n, s) => console.log(String(n).padEnd(16), `${(s.perYear * 100).toFixed(1)}%/yr  drop ${(s.drop * 100).toFixed(1)}%  sharpe ${s.sharpe?.toFixed(2)}  trades ${s.trades}  won ${(s.winRate * 100).toFixed(0)}%`, s.btc == null ? "" : `BTC ${(s.btc * 100).toFixed(0)}%`);
out.parts.forEach((p) => show(p.name, p)); out.unseen.forEach((u) => show("unseen x" + u.size, u)); out.sides.forEach((u) => show(u.side > 0 ? "buys" : "shorts", u)); out.years.forEach((y) => show(y.year, y));
console.log("nearby settings", out.nearby.map((n) => (n.perYear * 100).toFixed(1)).join(" "));

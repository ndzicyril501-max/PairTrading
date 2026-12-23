/* Downloads the daily price history used by research/run.js into research/data/ (about a minute).
 * bybit.json    every Bybit USDT perpetual, including delisted ones
 * binance.json  every Binance USDT spot coin, including delisted ones: used only for 2018-2022,
 *               because Bybit had about 10 coins in 2021
 */
const fs = require("fs"), path = require("path");
const DAY = 864e5, today = Math.floor(Date.now() / DAY) * DAY, dir = path.join(__dirname, "data");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 0) {
  try {
    const r = await fetch(url);
    if ([403, 418, 429].includes(r.status)) throw new Error(`HTTP ${r.status}`);
    const x = await r.json();
    if (x.retCode === 10006) throw new Error("rate limit");
    return x.retCode || x.code ? null : x.result ?? x;
  } catch (e) { if (tries > 5) throw e; await sleep(1500 * (tries + 1)); return get(url, tries + 1); }
}
async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) await fn(items[i++]); }));
}
async function bybit() {
  const base = "https://api.bybit.com/v5/market/", list = [], out = {};
  for (const status of ["Trading", "Closed"]) for (let cursor = ""; ;) {
    const r = await get(`${base}instruments-info?category=linear&status=${status}&limit=1000&cursor=${encodeURIComponent(cursor)}`);
    list.push(...r.list);
    if (!(cursor = r.nextPageCursor)) break;
  }
  // symbolType "" and "innovation" are crypto; the others are stocks, ETFs, metals and currencies
  await pool(list.filter((s) => s.quoteCoin === "USDT" && s.contractType === "LinearPerpetual" && ["", "innovation"].includes(s.symbolType)), 20, async (s) => {
    const rows = [];
    for (let end = today - 1; ;) {
      const r = await get(`${base}kline?category=linear&symbol=${s.symbol}&interval=D&limit=1000&start=${Date.UTC(2020, 0, 1)}&end=${end}`);
      if (!r) break;
      rows.push(...r.list);
      if (r.list.length < 1000) break;
      end = +r.list[r.list.length - 1][0] - 1;
    }
    if (rows.length) out[s.symbol] = rows.reverse().map((k) => [k[0] / DAY, +k[1], +k[2], +k[3], +k[4], +k[6]]);
  });
  fs.writeFileSync(path.join(dir, "bybit.json"), JSON.stringify(out));
  console.log("Bybit coins:", Object.keys(out).length);
}
async function binance() {
  const base = "https://data-api.binance.vision/api/v3/", out = {};
  const list = (await get(base + "exchangeInfo")).symbols.filter((s) => s.quoteAsset === "USDT");
  await pool(list, 16, async (s) => {
    if (/(UP|DOWN|BULL|BEAR)$/.test(s.baseAsset) && !["JUP", "SYRUP"].includes(s.baseAsset)) return; // leveraged tokens
    const rows = [];
    for (let t = Date.UTC(2017, 7, 1); ;) {
      const r = await get(`${base}klines?symbol=${s.symbol}&interval=1d&limit=1000&startTime=${t}&endTime=${Date.UTC(2023, 0, 3)}`);
      if (!r) break;
      rows.push(...r);
      if (r.length < 1000) break;
      t = r[r.length - 1][0] + DAY;
    }
    if (rows.length) out[s.symbol] = rows.map((k) => [k[0] / DAY, +k[1], +k[2], +k[3], +k[4], +k[7]]);
  });
  fs.writeFileSync(path.join(dir, "binance.json"), JSON.stringify(out));
  console.log("Binance coins:", Object.keys(out).length);
}
fs.mkdirSync(dir, { recursive: true });
Promise.all([bybit(), binance()]).catch((e) => { console.error(e); process.exit(1); });

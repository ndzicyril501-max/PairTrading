/* Bybit public market data (no account or API key). Loadable in Node for tests. */
const Bybit = (() => {
  const S = typeof Strategy !== "undefined" ? Strategy : require("./strategy.js");
  const DAY = 86400_000, HISTORY_DAYS = 400, COINS = 200;
  const hosts = ["https://api.bybit.com", "https://api.bytick.com"]; // bytick is Bybit's own second address

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function get(path, params, tries = 0) {
    let error;
    for (let i = 0; i < hosts.length; i++) {
      try {
        const r = await fetch(`${hosts[i]}/v5/market/${path}?${new URLSearchParams(params)}`);
        if (!r.ok) throw new Error(r.status === 403 ? "Bybit is blocking requests from your location or sending rate" : `Bybit answered with error ${r.status}`);
        const x = await r.json();
        if (x.retCode === 10006 && tries < 6) { await sleep(700 * (tries + 1) + Math.random() * 500); return get(path, params, tries + 1); } // too many requests
        if (x.retCode) throw new Error(`Bybit: ${x.retMsg}`);
        if (i) hosts.unshift(hosts.splice(i, 1)[0]);
        return x.result;
      } catch (e) { error = e; }
    }
    throw error;
  }

  /** {SYMBOL: {price, turnover, funding}} for all USDT perpetuals. */
  async function tickers() {
    const { list } = await get("tickers", { category: "linear" });
    return Object.fromEntries(list.filter((t) => t.symbol.endsWith("USDT") && +t.lastPrice > 0)
      .map((t) => [t.symbol, { price: +t.lastPrice, turnover: +t.turnover24h, funding: +t.fundingRate || 0 }]));
  }

  /** Crypto perpetuals only: Bybit also lists stocks, ETFs, metals and currencies. */
  async function cryptoSymbols() {
    const out = new Set();
    for (let cursor = ""; ;) {
      const r = await get("instruments-info", { category: "linear", status: "Trading", limit: 1000, cursor });
      for (const s of r.list) if (s.quoteCoin === "USDT" && s.contractType === "LinearPerpetual" && ["", "innovation"].includes(s.symbolType) && S.isEligible(s.symbol)) out.add(s.symbol);
      if (!(cursor = r.nextPageCursor)) return out;
    }
  }

  /** Daily candles, oldest first; the last one is today's unfinished candle. */
  async function daily(symbol) {
    const { list } = await get("kline", { category: "linear", symbol, interval: "D", limit: HISTORY_DAYS });
    return list.reverse().map((k) => [k[0] / DAY, +k[1], +k[2], +k[3], +k[4], +k[6]]);
  }

  /** Everything the signal page needs. `extra` symbols (your own trades) are always included. */
  async function load(extra = [], onProgress = () => {}) {
    const [prices, crypto] = await Promise.all([tickers(), cryptoSymbols()]);
    const top = Object.keys(prices).filter((s) => crypto.has(s)).sort((a, b) => prices[b].turnover - prices[a].turnover).slice(0, COINS);
    const symbols = [...new Set(["BTCUSDT", ...top, ...extra.filter((s) => prices[s])])];
    const coins = [], failed = [];
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (next < symbols.length) {
        const symbol = symbols[next++];
        try { coins.push({ symbol, rows: await daily(symbol).catch(() => daily(symbol)) }); } catch { failed.push(symbol); }
        onProgress(++done / symbols.length);
      }
    }));
    if (!coins.some((c) => c.symbol === "BTCUSDT")) throw new Error("Bitcoin prices could not be loaded from Bybit");
    if (failed.length > symbols.length / 10) throw new Error(`prices for ${failed.length} of ${symbols.length} coins could not be loaded from Bybit`);
    return { prices, coins, failed, today: Math.floor(Date.now() / DAY) };
  }
  return { DAY, tickers, load };
})();

if (typeof module !== "undefined") module.exports = Bybit;

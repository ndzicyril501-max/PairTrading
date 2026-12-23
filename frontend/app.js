/* Page logic. Signals come from Strategy (strategy.js), prices from Bybit (bybit.js). */
const $ = (s) => document.querySelector(s);
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("signals." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("signals." + k, JSON.stringify(v)); } catch { toast("Your browser is not letting this page save data."); } },
};
const minus = (x, text) => (x < 0 ? "−" : "") + text;
const pct = (x, d = 1) => (Number.isFinite(x) ? minus(x, `${Math.abs(x * 100).toFixed(d)}%`) : "–");
const usd = (x, d = 2) => (Number.isFinite(x) ? minus(x, "$" + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })) : "–");
const num = (x) => (Number.isFinite(x) ? Number(x.toPrecision(5)).toLocaleString("en-US", { maximumFractionDigits: 12 }) : "–");
const signed = (x, text) => `<span class="${x > 0 ? "gain" : x < 0 ? "loss" : ""}">${x > 0 ? "+" : ""}${text}</span>`;
const date = (day) => new Date(day * Bybit.DAY).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
const coin = (symbol) => esc(symbol.replace(/USDT$/, ""));
const tag = (side) => (side > 0 ? `<span class="tag buy">BUY</span>` : `<span class="tag short">SHORT</span>`);
const coinButton = (symbol) => `<button type="button" class="link" data-chart="${esc(symbol)}" title="Show chart">${coin(symbol)}</button>`;
const table = (head, rows) => `<div class="wrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i === r.length - 1 && String(c).startsWith("<button") ? ' class="act"' : ""}>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const FEE = Strategy.RULES.cost, MIN_ORDER = 5;

const app = { data: null, D: null, sim: null, prices: {}, chart: null, chartSymbol: null, recordChart: null, busy: false, retryAt: 0 };
const price = (symbol) => app.prices[symbol]?.price;
const mine = () => store.get("trades", []);
/** Latest part of a coin's history (a token swap can split it). */
const track = (symbol) => app.D?.coins.filter((c) => c.symbol === symbol).pop();
/** Signal state at the last finished daily close. */
function lastClose(symbol) {
  const c = track(symbol), i = c ? c.at[app.last] : -1;
  return i >= 0 ? { side: c.pos[i], stop: c.stop[i], vol: c.vol[i] } : null;
}

/* ---------- loading ---------- */
function status(kind, text) { $("#dot").className = "dot " + kind; $("#status").textContent = text; }
async function load() {
  if (app.busy) return;
  app.busy = true;
  status("busy", "Loading prices from Bybit…");
  try {
    const data = await Bybit.load(mine().filter((t) => !t.closedAt).map((t) => t.symbol), (p) => status("busy", `Loading prices from Bybit… ${Math.round(p * 100)}%`));
    const btc = data.coins.find((c) => c.symbol === "BTCUSDT").rows;
    if (btc[btc.length - 1][0] !== data.today) throw new Error("Bybit has not opened today's candle yet");
    const D = Strategy.prepare(data.coins), before = app.D && app.data.today !== data.today;
    Object.assign(app, { data, D, prices: data.prices, last: data.today - D.first - 1, sim: Strategy.simulate(D, data.today - 280, data.today), retryAt: 0 });
    render();
    if (before) announce();
  } catch (e) {
    app.retryAt = Date.now() + 60_000;
    status("bad", `${e.message}. Trying again in a minute.`);
    if (!app.D) $("#market").innerHTML = `<p>Signals could not be loaded. ${esc(e.message)}.</p>`;
  }
  app.busy = false;
}
async function tick() {
  const today = Math.floor(Date.now() / Bybit.DAY);
  if (app.retryAt ? Date.now() > app.retryAt : app.data && today !== app.data.today && Date.now() % Bybit.DAY > 20_000) return load();
  if (app.retryAt || !app.data) return;
  const left = (today + 1) * Bybit.DAY - Date.now(), h = Math.floor(left / 3600_000), m = Math.floor(left / 60_000) % 60;
  status("ok", `Next signals in ${h ? `${h} h ` : ""}${m} min`);
  if (!app.busy && Date.now() - (app.pricedAt || 0) > 60_000 && !document.hidden) {
    app.pricedAt = Date.now();
    try { app.prices = await Bybit.tickers(); render(); } catch { /* keep the last prices; the next minute tries again */ }
  }
}

/* ---------- signals ---------- */
function settings() {
  const s = store.get("settings", {});
  return { account: s.account > 0 ? s.account : 1000, risk: s.risk === 2 ? 2 : 1 };
}
function size(vol) {
  const s = settings();
  return s.account * Strategy.weight(vol, { ...Strategy.RULES, size: s.risk });
}
function render() {
  if (!app.D) return;
  const { D, sim, data, last } = app, today = data.today, btcIndex = D.btc.at[last];
  const dir = Strategy.market(D, last), btc = D.btc.close[btcIndex], avg = D.btc.average[btcIndex];
  $("#market").innerHTML = `<p><strong>${dir > 0 ? "Market is up: only buy signals" : "Market is down: only short signals"}</strong></p>
    <p class="muted">Bitcoin's last daily close, ${usd(btc, 0)}, is ${pct(Math.abs(btc / avg - 1))} ${dir > 0 ? "above" : "below"} its 100-day average of ${usd(avg, 0)}. The rules only trade in that direction.</p>${data.failed.length ? `<p><b>${data.failed.length} coins could not be loaded</b>, so a signal may be missing: ${data.failed.map(coin).join(", ")}. Reload the page to try again.</p>` : ""}`;

  const taken = new Set(mine().filter((t) => !t.closedAt).map((t) => t.symbol));
  const fresh = sim.open.filter((p) => p.entryDay === today);
  $("#new").innerHTML = !fresh.length ? `<p>No new signals today. That is normal: the rules average about 10 a month, often in bursts.</p>` :
    table(["Coin", "Signal", "Price now", "Since signal", "Exit level", "Amount", "Loss at exit level", ""], fresh.map((p) => {
      const c = lastClose(p.symbol), now = price(p.symbol), usdSize = size(c.vol), loss = usdSize * (p.side * (c.stop / now - 1) - 2 * FEE);
      return [coinButton(p.symbol), tag(p.side), num(now), signed(now / p.entry - 1, pct(now / p.entry - 1)), num(c.stop),
        `${usd(usdSize)} <small>${num(usdSize / now)} ${coin(p.symbol)}${usdSize < MIN_ORDER ? ", below Bybit's $5 minimum" : ""}</small>`, usd(Math.min(0, loss)),
        taken.has(p.symbol) ? "<small>In My trades</small>" : `<button type="button" class="primary" data-take="${esc(p.symbol)}">I took this trade</button>`];
    }));

  const exits = sim.trades.filter((t) => t.exitDay === today);
  $("#exits").innerHTML = exits.length ? table(["Coin", "Close your", "Entered", "Entry price", "Exit price", "Result"], exits.map((t) => [coinButton(t.symbol), tag(t.side), date(t.entryDay), num(t.entry), num(t.exit), signed(t.ret, pct(t.ret))])) : "<p>Nothing to exit today.</p>";

  const watch = Strategy.watchlist(D, last).filter((w) => price(w.symbol)).map((w) => ({ ...w, away: w.side * (w.level / price(w.symbol) - 1) })).sort((a, b) => a.away - b.away).slice(0, 8);
  $("#watch").innerHTML = watch.length ? table(["Coin", "Would be", "Trigger price", "Price now", "Distance", "Amount"], watch.map((w) => [coinButton(w.symbol), tag(w.side), num(w.level), num(price(w.symbol)), w.away <= 0 ? "<b>Beyond the trigger now</b>" : pct(w.away), usd(size(w.vol))])) : "<p>No coins are waiting for a trigger.</p>";

  const running = sim.open.filter((p) => p.entryDay !== today).sort((a, b) => b.entryDay - a.entryDay);
  $("#running").innerHTML = running.length ? table(["Coin", "Signal", "Entered", "Entry price", "Price now", "Exit level", "Result so far"], running.map((p) => {
    const now = price(p.symbol) ?? p.last, r = p.side * (now / p.entry - 1);
    return [coinButton(p.symbol), tag(p.side), date(p.entryDay), num(p.entry), num(now), num(lastClose(p.symbol)?.stop), signed(r, pct(r))];
  })) : "<p>No earlier signals are running.</p>";
  renderTrades();
}

/* ---------- chart ---------- */
function chartOptions(el) {
  return {
    width: el.clientWidth, height: el.clientHeight, layout: { background: { color: css("--surface") }, textColor: css("--ink-2"), fontSize: 11 },
    grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } }, rightPriceScale: { borderColor: css("--axis") }, timeScale: { borderColor: css("--axis") },
  };
}
function showChart(symbol) {
  const c = track(symbol);
  if (!c) return;
  location.hash = "signals";
  showView();
  $("#chart-card").hidden = false;
  $("#chart-title").textContent = `${symbol.replace(/USDT$/, "")} daily`;
  $("#bybit-link").href = `https://www.bybit.com/trade/usdt/${encodeURIComponent(symbol)}`;
  app.chart?.remove();
  const el = $("#chart"), chart = (app.chart = LightweightCharts.createChart(el, chartOptions(el)));
  const p = c.close[c.close.length - 1], precision = p >= 1000 ? 1 : p >= 1 ? 3 : Math.min(10, 3 - Math.floor(Math.log10(p)));
  const priceFormat = { type: "price", precision, minMove: 10 ** -precision }, time = (day) => day * 86400;
  const bars = chart.addCandlestickSeries({ upColor: css("--up"), downColor: css("--down"), wickUpColor: css("--up"), wickDownColor: css("--down"), borderVisible: false, priceFormat });
  bars.setData(c.rows.map((k) => ({ time: time(k[0]), open: k[1], high: k[2], low: k[3], close: k[4] })));
  const all = [...app.sim.trades, ...app.sim.open].filter((t) => t.symbol === symbol);
  for (const t of all) { // one line per trade, so nothing is drawn between trades
    chart.addLineSeries({ color: css("--series-2"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat })
      .setData(c.rows.slice(0, -1).map((k, i) => ({ day: k[0], i })).filter(({ day, i }) => day >= t.entryDay - 1 && day < (t.exitDay ?? Infinity) && c.pos[i] === t.side)
        .map(({ day, i }) => ({ time: time(day), value: c.stop[i] })));
  }
  bars.setMarkers(all.flatMap((t) => [
    { time: time(t.entryDay), position: t.side > 0 ? "belowBar" : "aboveBar", shape: t.side > 0 ? "arrowUp" : "arrowDown", color: css(t.side > 0 ? "--up" : "--down"), text: t.side > 0 ? "Buy" : "Short" },
    ...(t.exitDay ? [{ time: time(t.exitDay), position: t.side > 0 ? "aboveBar" : "belowBar", shape: "circle", color: css("--ink-2"), text: `Exit ${pct(t.ret, 0)}` }] : []),
  ]).sort((a, b) => a.time - b.time));
  chart.timeScale().setVisibleLogicalRange({ from: c.rows.length - 150, to: c.rows.length + 3 });
  $("#chart-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ---------- my trades ---------- */
/** Your exit rule: some daily close since your entry was beyond the exit level. Returns true, false or null (no data). */
function shouldExit(t) {
  const c = track(t.symbol);
  if (!c) return null;
  const entryDay = Math.floor(t.openedAt / Bybit.DAY), lastDay = app.data.today - 1;
  for (let i = 0; i < c.rows.length; i++) if (c.rows[i][0] >= entryDay && c.rows[i][0] <= lastDay && c.pos[i] !== t.side) return true;
  return false;
}
const profit = (t, now) => (now > 0 ? t.qty * (t.side * (now - t.entry) - FEE * (now + t.entry)) : NaN);
function take(symbol) {
  const p = app.sim.open.find((x) => x.symbol === symbol), now = price(symbol);
  if (!p || !now) return;
  const suggested = size(lastClose(symbol).vol);
  const at = parseFloat(prompt(`Your entry price for ${symbol}:`, Number(now.toPrecision(6))));
  if (!(at > 0)) return;
  const amount = parseFloat(prompt("Amount in $:", suggested.toFixed(2)));
  if (!(amount > 0)) return;
  store.set("trades", [...mine(), { id: `${Date.now()}${symbol}`, symbol, side: p.side, entry: at, qty: amount / at, openedAt: Date.now() }]);
  toast(`${symbol.replace(/USDT$/, "")} added to My trades.`);
  render();
}
function closeTrade(id) {
  const t = mine().find((x) => x.id === id), at = parseFloat(prompt(`Your exit price for ${t.symbol}:`, price(t.symbol) ? Number(price(t.symbol).toPrecision(6)) : ""));
  if (!(at > 0)) return;
  store.set("trades", mine().map((x) => (x.id === id ? { ...x, exit: at, closedAt: Date.now() } : x)));
  render();
}
function renderTrades() {
  const all = mine(), open = all.filter((t) => !t.closedAt), done = all.filter((t) => t.closedAt).reverse();
  $("#trade-count").hidden = !open.length;
  $("#trade-count").textContent = open.length;
  if (!all.length) { $("#mine").innerHTML = `<p>No trades yet. When you take a signal, press "I took this trade" next to it.</p>`; return; }
  const cell = (t, now) => { const p = profit(t, now); return `${signed(p, usd(p))} <small>${pct(p / (t.qty * t.entry))}</small>`; };
  const total = (list, f) => list.reduce((s, t) => s + (f(t) || 0), 0);
  const a = total(open, (t) => profit(t, price(t.symbol))), b = total(done, (t) => profit(t, t.exit));
  $("#mine").innerHTML = `<div class="stack"><div class="tiles"><div><span>Open profit</span><b>${signed(a, usd(a))}</b></div><div><span>Closed profit</span><b>${signed(b, usd(b))}</b></div></div>
    ${open.length ? table(["Coin", "Side", "Amount", "Entry price", "Price now", "Exit level", "Profit", "What to do", ""], open.map((t) => {
      const exit = shouldExit(t);
      return [coinButton(t.symbol), tag(t.side), usd(t.qty * t.entry), num(t.entry), num(price(t.symbol)), exit ? "–" : num(lastClose(t.symbol)?.stop), cell(t, price(t.symbol)),
        exit == null ? "No Bybit data for this coin" : exit ? `<b class="loss">Exit now</b>` : "Hold", `<button type="button" data-close="${esc(t.id)}">Close</button>`];
    })) : ""}
    ${done.length ? `<h2>Closed</h2>${table(["Coin", "Side", "Entry price", "Exit price", "Profit", ""], done.map((t) => [coin(t.symbol), tag(t.side), num(t.entry), num(t.exit), cell(t, t.exit), `<button type="button" data-delete="${esc(t.id)}">Delete</button>`]))}` : ""}</div>`;
}
function exportCsv() {
  const rows = [["symbol", "side", "opened", "entry", "quantity", "closed", "exit", "profit_usd"], ...mine().map((t) => [t.symbol, t.side > 0 ? "buy" : "short", new Date(t.openedAt).toISOString(), t.entry, t.qty, t.closedAt ? new Date(t.closedAt).toISOString() : "", t.exit ?? "", t.closedAt ? profit(t, t.exit).toFixed(2) : ""])];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(",")).join("\r\n")], { type: "text/csv" }));
  a.download = "my-trades.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- alerts ---------- */
let audio;
function toast(text) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = text;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), 10_000);
}
function beep() {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.connect(g); g.connect(audio.destination); o.frequency.value = 660; g.gain.value = 0.08; o.start(); o.stop(audio.currentTime + 0.25);
  } catch { /* sound is optional */ }
}
/** Called when a new day's signals arrive while the page is open. */
function announce() {
  if (!store.get("alerts", false)) return;
  const name = (x) => x.symbol.replace(/USDT$/, ""), parts = [];
  const exits = mine().filter((t) => !t.closedAt && shouldExit(t)), fresh = app.sim.open.filter((p) => p.entryDay === app.data.today);
  if (exits.length) parts.push(`Exit ${exits.map(name).join(", ")}`);
  for (const [side, word] of [[1, "Buy"], [-1, "Short"]]) { const f = fresh.filter((p) => p.side === side); if (f.length) parts.push(`${word} ${f.map(name).join(", ")}`); }
  if (!parts.length) return;
  toast(parts.join(". ")); beep();
  try { if (Notification.permission === "granted") new Notification("Today's signals", { body: parts.join(". ") }); } catch { /* not supported here */ }
}
function renderAlerts() { const on = store.get("alerts", false); $("#alerts").textContent = on ? "Alerts on" : "Alerts off"; $("#alerts").setAttribute("aria-pressed", on); }
$("#alerts").onclick = async () => {
  const on = !store.get("alerts", false);
  store.set("alerts", on); renderAlerts();
  if (!on) return;
  beep();
  let ok = false;
  try { ok = (await Notification.requestPermission()) === "granted"; } catch { /* unsupported */ }
  toast(ok ? "You will be alerted to new signals and exits after each daily close, while this page is open." : "Alerts will show inside this page only: your browser is not allowing desktop notifications.");
};

/* ---------- track record ---------- */
async function renderRecord() {
  const el = $("#record");
  if (app.record) return;
  let r;
  try { const x = await fetch("track.json"); if (!x.ok) throw 0; r = await x.json(); } catch { el.innerHTML = `<section class="card"><p>The track record could not be loaded. Reload the page to try again.</p></section>`; return; }
  app.record = r;
  const [one, two] = r.unseen, near = r.nearby.map((n) => n.perYear), role = { chosen: "Used to choose the rules", check: "First check", final: "Final check" };
  const result = (x) => signed(x, pct(x));
  el.innerHTML = `
    <section class="card"><p class="lead">On prices the rules had never seen (January 2023 to ${r.asOf}), they made ${pct(one.perYear)} a year after costs. The worst drop was ${pct(one.drop, 0)}.</p>
      <p class="muted">This is a simulation, not money anyone earned. The advantage is modest, and four years cannot rule out luck. Expect losing months and long flat periods.</p>
      <div class="tiles"><div><span>Total, standard risk</span><b>${result(one.total)}</b><small>${pct(one.perYear)} a year</small></div><div><span>Total, double risk</span><b>${result(two.total)}</b><small>${pct(two.perYear)} a year, worst drop ${pct(two.drop, 0)}</small></div>
        <div><span>Trades that won</span><b>${pct(one.winRate, 0)}</b><small>of ${one.trades}</small></div><div><span>Average win / loss</span><b>${pct(one.avgWin, 0)} / ${pct(one.avgLoss, 0)}</b><small>price move after fees</small></div></div>
      <div class="legend"><span><i style="background:${css("--series-1")}"></i>Standard risk</span><span><i style="background:${css("--series-2")}"></i>Double risk</span></div>
      <p class="muted">Value of $1,000</p><div id="record-chart" class="chart"></div></section>
    <section class="card"><h2>Year by year, standard risk</h2>${table(["Year", "Rules", "Worst drop", "Trades", "Holding Bitcoin"], r.years.map((y) => [y.year === 2018 ? "2018 from April" : y.year === +r.asOf.slice(0, 4) ? `${y.year} so far` : y.year, result(y.total), pct(y.drop), y.trades, result(y.btc)]))}
      <p class="muted">In strong bull markets, simply holding Bitcoin earned far more. The rules did better in the falling years. Each year here starts with no open trades.</p></section>
    <section class="card"><h2>How it was tested</h2>${table(["Period", "Purpose", "Per year", "Worst drop", "Trades"], r.parts.map((p) => [p.name, role[p.role], result(p.perYear), pct(p.drop), p.trades]))}
      <ul class="muted"><li>The rules were fixed using 2018–2022 only, then tested on the later years.</li>
      <li>2023 onward uses ${r.coins.bybit} Bybit futures. Bybit had about 10 coins in 2021, so 2018–2022 uses Binance prices.</li>
      <li>Coins that were later removed are included, so the results are not flattered by looking only at survivors. Bybit's list of removed coins is not fully complete.</li>
      <li>Costs: 0.1% per order for fees and slippage, plus 0.04% a day for funding. Trades happen at the open after each daily close.</li>
      <li>Since 2023, buys made ${pct(r.sides[0].perYear)} a year on their own and shorts ${pct(r.sides[1].perYear)}. Shorts helped in 2018, 2022 and 2025 but lost in the 2023–24 rally.</li>
      <li>${near.length} similar versions of the rules all made money since 2023: between ${pct(Math.min(...near))} and ${pct(Math.max(...near))} a year. This version is at the top of that range, so expecting a little less is sensible.</li></ul></section>`;
  const box = $("#record-chart"), chart = (app.recordChart = LightweightCharts.createChart(box, chartOptions(box)));
  r.unseen.forEach((u, i) => chart.addLineSeries({ color: css(i ? "--series-2" : "--series-1"), lineWidth: 2, priceLineVisible: false }).setData(u.equity.map(([d, v]) => ({ time: d * 86400, value: v * 1000 }))));
  chart.timeScale().fitContent();
}

/* ---------- navigation and start ---------- */
function showView() {
  const view = ["trades", "record"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "signals";
  document.querySelectorAll(".view").forEach((m) => (m.hidden = m.id !== "view-" + view));
  document.querySelectorAll(".views a").forEach((a) => (a.dataset.view === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (view === "record") renderRecord();
  resize();
}
function resize() { for (const c of [app.chart, app.recordChart]) { const w = c?.chartElement().parentElement?.clientWidth; if (w) c.applyOptions({ width: w }); } }
document.addEventListener("click", (e) => {
  const d = e.target.closest("button")?.dataset;
  if (!d) return;
  if (d.chart) showChart(d.chart);
  if (d.take) take(d.take);
  if (d.close) closeTrade(d.close);
  if (d.delete && confirm("Delete this closed trade?")) { store.set("trades", mine().filter((t) => t.id !== d.delete)); render(); }
});
$("#settings").onsubmit = (e) => e.preventDefault();
$("#settings").oninput = (e) => {
  const f = e.currentTarget.elements, account = parseFloat(f.account.value);
  if (account > 0) { store.set("settings", { account, risk: +f.risk.value }); render(); }
};
$("#export").onclick = exportCsv;
window.addEventListener("hashchange", showView);
window.addEventListener("resize", resize);
{
  const s = settings(), f = $("#settings").elements;
  f.account.value = s.account; f.risk.value = s.risk;
  $("#close-local").textContent = new Date(Math.ceil(Date.now() / Bybit.DAY) * Bybit.DAY).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
renderAlerts();
showView();
load();
setInterval(tick, 1000);

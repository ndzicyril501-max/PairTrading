/* Crypto Correlation & Pair Signals — frontend.
 * All data work happens in the browser via Engine (engine.js), so this page runs as a static
 * site (GitHub Pages) or served by the optional Python backend. */
const state = {
  window: "daily",
  coins: [],
  refreshSeconds: 300,
  nextPollAt: 0,
  updatedAt: null,
  pair: null, // {a, b}
  charts: [],
};
const WINDOW_LABEL = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
const $ = (sel) => document.querySelector(sel);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();


/* ---------- colour scale: red (−1) ← gray (0) → green (+1) ---------- */
function hexToRgb(h) {
  h = h.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
function corrColor(v) {
  const mid = hexToRgb(css("--div-mid"));
  const end = hexToRgb(v >= 0 ? css("--div-pos") : css("--div-neg"));
  const rgb = mix(mid, end, Math.min(1, Math.abs(v)));
  // pick readable text ink from luminance
  const [r, g, b] = rgb.map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return { bg: `rgb(${rgb.join(",")})`, fg: L > 0.22 ? "#191919" : "#ffffff" };
}

/* ---------- status / refresh indicator ---------- */
function setStatus(kind, text) {
  $("#status-dot").className = "dot " + kind;
  if (text) $("#updated").textContent = text;
}
function tickClock() {
  if (!state.updatedAt) return;
  const t = new Date(state.updatedAt);
  const left = Math.max(0, Math.round((state.nextPollAt - Date.now()) / 1000));
  const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, "0");
  $("#updated").textContent =
    `Updated ${t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · next in ${mm}:${ss}`;
  if (left === 0) loadAll({ fetch: true });
}

/* ---------- coin picker ---------- */
function renderChips(errors = {}) {
  $("#chips").innerHTML = "";
  for (const c of state.coins) {
    const el = document.createElement("span");
    el.className = "chip" + (errors[c] ? " err" : "");
    el.title = errors[c] ? `No data: ${errors[c]}` : "";
    el.innerHTML = `${c}<button type="button" aria-label="Remove ${c}">×</button>`;
    el.querySelector("button").onclick = () => saveCoins(state.coins.filter((x) => x !== c));
    $("#chips").appendChild(el);
  }
  const errList = Object.keys(errors);
  $("#errors").hidden = !errList.length;
  $("#errors").textContent = errList.length
    ? "No data for " + errList.map((c) => `${c} (${errors[c]})`).join(", ") + ". Check the symbol or remove it."
    : "";
}

async function saveCoins(coins) {
  if (coins.length < 2) { alert("Keep at least two coins."); return; }
  setStatus("busy", "Updating coins…");
  try {
    state.coins = Engine.setWatchlist(coins);
    await loadAll({ fetch: true });
  } catch (e) { setStatus("", "Error: " + e.message); }
}

async function loadSymbols() {
  try {
    const symbols = await Engine.getSymbols();
    $("#coin-options").innerHTML = symbols.map((s) => `<option value="${s}">`).join("");
  } catch { /* picker still works with free text */ }
}

function addFromInput() {
  const v = $("#coin-search").value.trim().toUpperCase();
  if (!v) return;
  $("#coin-search").value = "";
  if (!state.coins.includes(v)) saveCoins([...state.coins, v]);
}

/* ---------- heatmap ---------- */
function renderHeatmap(data) {
  const { coins, matrix } = data;
  const t = $("#heatmap");
  if (!coins.length) { t.innerHTML = `<tr><td class="na">No data yet…</td></tr>`; return; }
  let html = `<thead><tr><th class="corner">Coin</th>${coins.map((c, j) => `<th data-col="${j}">${c}</th>`).join("")}</tr></thead><tbody>`;
  coins.forEach((a, i) => {
    html += `<tr><th data-row="${i}">${a}</th>`;
    coins.forEach((b, j) => {
      const v = matrix[i][j];
      if (v === null) {
        html += `<td class="na" data-i="${i}" data-j="${j}">–</td>`;
      } else {
        const { bg, fg } = corrColor(v);
        html += `<td data-i="${i}" data-j="${j}" style="background:${bg};color:${fg}">${v.toFixed(2)}</td>`;
      }
    });
    html += "</tr>";
  });
  t.innerHTML = html + "</tbody>";

  const tip = $("#tooltip");
  t.onmouseover = (e) => {
    const td = e.target.closest("td[data-i]");
    t.querySelectorAll(".hl").forEach((x) => x.classList.remove("hl"));
    if (!td) { tip.hidden = true; return; }
    const i = +td.dataset.i, j = +td.dataset.j;
    t.querySelector(`th[data-row="${i}"]`).classList.add("hl");
    t.querySelector(`th[data-col="${j}"]`).classList.add("hl");
    const v = matrix[i][j];
    tip.innerHTML = `<b>${coins[i]} / ${coins[j]}</b><br>${WINDOW_LABEL[state.window]} corr: ${v === null ? "not enough data" : v.toFixed(3)}`;
    tip.hidden = false;
  };
  t.onmousemove = (e) => { tip.style.left = e.clientX + 14 + "px"; tip.style.top = e.clientY + 14 + "px"; };
  t.onmouseleave = () => { tip.hidden = true; t.querySelectorAll(".hl").forEach((x) => x.classList.remove("hl")); };
  t.onclick = (e) => {
    const td = e.target.closest("td[data-i]");
    if (!td || td.dataset.i === td.dataset.j) return;
    openPair(coins[+td.dataset.i], coins[+td.dataset.j]);
  };
}

/* ---------- signals ---------- */
function signalOptions() {
  const el = $("#thresholds").elements;
  const num = (name, dflt) => (Number.isFinite(parseFloat(el[name].value)) ? parseFloat(el[name].value) : dflt);
  const d = Engine.CONFIG.defaults;
  return {
    window: state.window,
    minCorr: num("min_corr", d.minCorr),
    upper: num("upper", d.upper),
    lower: num("lower", d.lower),
    midTol: num("mid_tol", d.midTol),
    includeMiddle: el.include_middle.checked,
  };
}
function renderSignals(data) {
  const body = $("#signals-body");
  if (!data.signals.length) {
    body.innerHTML = `<tr><td colspan="8" class="empty">No correlated pairs have moved apart right now with these thresholds.</td></tr>`;
    return;
  }
  body.innerHTML = data.signals.map((s) => `
    <tr>
      <td><span class="setup ${s.setup.startsWith("Upper ↔ Lower") ? "full" : "half"}">${s.setup}</span></td>
      <td><b>${s.pair}</b></td>
      <td>${s.corr.toFixed(2)}</td>
      <td><span class="tag short">SHORT ${s.short}</span></td>
      <td>${s.short_pct_b.toFixed(2)}</td>
      <td><span class="tag long">LONG ${s.long}</span></td>
      <td>${s.long_pct_b.toFixed(2)}</td>
      <td><button type="button" data-a="${s.short}" data-b="${s.long}">Chart</button></td>
    </tr>`).join("");
  body.querySelectorAll("button[data-a]").forEach((b) => (b.onclick = () => openPair(b.dataset.a, b.dataset.b)));
}

/* ---------- pair charts ---------- */
function chartOptions(el) {
  return {
    width: el.clientWidth, height: el.clientHeight,
    layout: { background: { color: css("--surface") }, textColor: css("--ink-2"), fontSize: 11 },
    grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } },
    rightPriceScale: { borderColor: css("--axis") },
    timeScale: { borderColor: css("--axis"), timeVisible: true, secondsVisible: false },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
  };
}
function destroyCharts() { state.charts.forEach((c) => c.remove()); state.charts = []; }

function priceChart(el, s) {
  const chart = LightweightCharts.createChart(el, chartOptions(el));
  // enough decimals for cheap coins (e.g. PEPE) as well as BTC
  const p = s.candles[s.candles.length - 1]?.close || 1;
  const precision = p >= 1000 ? 2 : p >= 1 ? 4 : Math.min(10, 4 - Math.floor(Math.log10(p)));
  const priceFormat = { type: "price", precision, minMove: 10 ** -precision };
  const candles = chart.addCandlestickSeries({
    upColor: css("--up"), downColor: css("--down"), borderVisible: false,
    wickUpColor: css("--up"), wickDownColor: css("--down"), priceFormat,
  });
  candles.setData(s.candles);
  const band = { color: css("--ink-2"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat };
  chart.addLineSeries(band).setData(s.bands.upper);
  chart.addLineSeries({ ...band, lineStyle: LightweightCharts.LineStyle.Dashed }).setData(s.bands.mid);
  chart.addLineSeries(band).setData(s.bands.lower);
  chart.timeScale().fitContent();
  return chart;
}

function pctBChart(el, a, b, sa, sb) {
  const chart = LightweightCharts.createChart(el, chartOptions(el));
  const toPb = (s) => {
    const byTime = new Map(s.bands.upper.map((u, i) => [u.time, [u.value, s.bands.lower[i].value]]));
    return s.candles.filter((c) => byTime.has(c.time)).map((c) => {
      const [u, l] = byTime.get(c.time);
      return { time: c.time, value: u === l ? 0.5 : (c.close - l) / (u - l) };
    });
  };
  const la = chart.addLineSeries({ color: css("--series-1"), lineWidth: 2, priceLineVisible: false, title: a });
  la.setData(toPb(sa));
  chart.addLineSeries({ color: css("--series-2"), lineWidth: 2, priceLineVisible: false, title: b }).setData(toPb(sb));
  for (const [price, style] of [[1, 0], [0.5, 2], [0, 0]]) {
    la.createPriceLine({ price, color: css("--axis"), lineWidth: 1, lineStyle: style, axisLabelVisible: true });
  }
  chart.timeScale().fitContent();
  return chart;
}

async function openPair(a, b) {
  state.pair = { a, b };
  const card = $("#pair-card");
  card.hidden = false;
  try {
    const d = await Engine.pair(a, b);
    $("#pair-title").textContent = `${a} / ${b} · 1h`;
    $("#pair-corr").innerHTML = Object.entries(d.corr)
      .map(([w, v]) => `<span>${WINDOW_LABEL[w]}: <b>${v === null ? "–" : v.toFixed(2)}</b></span>`).join("");
    $("#pb-legend").innerHTML =
      `<span><i style="background:${css("--series-1")}"></i>${a} %B ${d.series[a].pct_b?.toFixed(2) ?? "–"}</span>` +
      `<span><i style="background:${css("--series-2")}"></i>${b} %B ${d.series[b].pct_b?.toFixed(2) ?? "–"}</span>`;
    $("#chart-a-title").textContent = `${a}/${$("#quote").textContent} with Bollinger Bands`;
    $("#chart-b-title").textContent = `${b}/${$("#quote").textContent} with Bollinger Bands`;
    destroyCharts();
    const charts = [
      pctBChart($("#chart-pb"), a, b, d.series[a], d.series[b]),
      priceChart($("#chart-a"), d.series[a]),
      priceChart($("#chart-b"), d.series[b]),
    ];
    state.charts = charts;
    // keep all three charts scrolled/zoomed together
    charts.forEach((src) => src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (!r) return;
      charts.forEach((dst) => dst !== src && dst.timeScale().setVisibleLogicalRange(r));
    }));
    if (!openPair.scrolled) { card.scrollIntoView({ behavior: "smooth" }); }
  } catch (e) {
    $("#pair-title").textContent = `${a} / ${b}: ${e.message}`;
  }
}

/* ---------- loading ---------- */
// fetch: true pulls fresh candles from Binance; otherwise recompute from what is loaded.
async function loadAll({ fetch = false } = {}) {
  state.nextPollAt = Date.now() + state.refreshSeconds * 1000;
  setStatus("busy", fetch ? "Loading from Binance…" : undefined);
  try {
    if (fetch) await Engine.refresh();
    const [corr, sig] = await Promise.all([
      Engine.correlations(state.window),
      Engine.signals(signalOptions()),
    ]);
    state.updatedAt = corr.updated_at;
    state.refreshSeconds = corr.refresh_seconds || state.refreshSeconds;
    state.nextPollAt = Date.now() + state.refreshSeconds * 1000;
    renderChips(corr.errors || {});
    renderHeatmap(corr);
    renderSignals(sig);
    setStatus("ok");
    tickClock();
    if (state.pair && !$("#pair-card").hidden) {
      openPair.scrolled = true;
      await openPair(state.pair.a, state.pair.b);
      openPair.scrolled = false;
    }
  } catch (e) {
    setStatus("", "Error: " + e.message);
  }
}

/* ---------- wiring ---------- */
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b === btn));
    state.window = btn.dataset.window;
    $("#sig-window").textContent = WINDOW_LABEL[state.window];
    loadAll();
  };
});
$("#thresholds").addEventListener("change", async () => {
  try { renderSignals(await Engine.signals(signalOptions())); } catch (e) { setStatus("", "Error: " + e.message); }
});
$("#thresholds").addEventListener("submit", (e) => e.preventDefault());
$("#add-coin").onclick = addFromInput;
$("#coin-search").addEventListener("keydown", (e) => { if (e.key === "Enter") addFromInput(); });
$("#reset-coins").onclick = () => saveCoins(Engine.CONFIG.defaultCoins);
$("#refresh-btn").onclick = () => loadAll({ fetch: true });
window.addEventListener("resize", () => {
  for (const c of state.charts) {
    const el = c.chartElement().parentElement;
    c.applyOptions({ width: el.clientWidth });
  }
});

(async function init() {
  state.coins = Engine.getWatchlist();
  state.refreshSeconds = Engine.CONFIG.refreshSeconds;
  renderChips();
  loadSymbols();
  await loadAll({ fetch: true });
  // deep link: /#pair=BTC-ETH opens that pair's chart
  const m = location.hash.match(/pair=([A-Z0-9]+)-([A-Z0-9]+)/i);
  if (m) openPair(m[1].toUpperCase(), m[2].toUpperCase());
  setInterval(tickClock, 1000);
})();

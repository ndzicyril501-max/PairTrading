# Crypto Correlation & Pair Signals

A web dashboard for a crypto pair-trading strategy.

**Live site:** https://ndzicyril501-max.github.io/PairTrading/

It shows:

1. A **correlation table** (heatmap) of the coins you pick, with **Daily (24h)**, **Weekly (7d)** and **Monthly (30d)** tabs.
2. A **pair-signals panel**. It lists correlated pairs that have moved apart on their 1h Bollinger Bands: upper band vs lower band, upper band vs middle line, or middle line vs lower band. The suggested trade is to **short** the coin that is higher in its bands, **long** the lower one, and close both when they are back together at the middle line.
3. A **pair chart** with each coin's %B and 1h candles with Bollinger Bands. Click any heatmap cell or a signal's *Chart* button to open it.

Data comes from Binance's public market-data API, so no API key is needed. It refreshes every 5 minutes.

## How it is hosted

The page is a **static site**: your browser fetches the Binance data and does all the maths in `frontend/engine.js`, so it needs no server. Every push to `main` runs the tests and publishes `frontend/` to GitHub Pages (`.github/workflows/pages.yml`). Your coin list is saved in your browser's local storage.

To open a pair directly, use a link such as `…/PairTrading/#pair=BTC-ETH`.

## Run it locally

Any static file server works, for example `python -m http.server` in `frontend/`, then open http://localhost:8000.

### Optional: Python version

`backend/` has the same calculations in Python with a JSON API (`/api/correlations`, `/api/signals`, `/api/pair`, and others). It's useful for scripts, and it serves the same page.

```bash
python -m venv .venv
.venv\Scripts\activate            # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt
uvicorn backend.app:app --port 8000
```

Open http://localhost:8000.

### Tests

```bash
node --test tests/engine.test.js   # browser engine
pytest                             # Python analytics
```

## How the numbers are calculated

| Item | Definition |
|---|---|
| Correlation | Pearson correlation of **hourly log returns**: 24 for Daily, 168 for Weekly, 720 for Monthly. Returns are used instead of raw prices because two coins that are both trending would otherwise look correlated. A cell shows **–** when the two coins have less than half the window of history in common. |
| Bollinger Bands | 20-period SMA ± 2 standard deviations on 1h closes |
| %B | (close − lower) / (upper − lower). 1 = upper band, 0.5 = middle band, 0 = lower band. It can go above 1 or below 0. |
| Signal | corr ≥ *Min corr*, and the two coins sit at different Bollinger lines. **Short** the coin with the higher %B and **long** the one with the lower %B. Close both when they are back together at the middle line. |
| Setups | **Upper ↔ Lower**: one coin's %B ≥ *Upper* and the other's ≤ *Lower*. This is the strongest setup and is listed first. **Upper ↔ Middle** / **Middle ↔ Lower**: one coin is at an outer band and the other is at its middle line (%B within 0.5 ± *Middle*). Untick *Include middle-line setups* to show only Upper ↔ Lower. All thresholds can be changed in the page. |

## Settings

For the website, edit `CONFIG` at the top of `frontend/engine.js`. For the Python version, edit `backend/config.py` or set environment variables:

- `REFRESH_SECONDS`: how often data is refreshed (default `300`)
- `BINANCE_BASE_URLS`: Binance hosts to try, comma-separated. The default is `https://data-api.binance.vision,https://api.binance.com`. If your region is blocked (HTTP 451/403), point this at a host that works for you.
- `QUOTE_ASSET`: the quote currency (default `USDT`)

In the Python version, the coin list is saved in `data/watchlist.json`. If Binance is blocked in your region (HTTP 451/403), the website shows a "could not reach Binance" error.

## Layout

```
backend/   config.py, binance_client.py, analytics.py (pure maths), store.py (cache + refresh loop), app.py (API)
frontend/  index.html, styles.css, app.js (UI), engine.js (data + maths in the browser)
tests/     engine.test.js, test_analytics.py
```

*For research only. This is not financial advice. Correlation can break down, and diverged pairs can keep diverging.*

"""FastAPI app: JSON API + static frontend.

Run:  uvicorn backend.app:app --reload
"""
import asyncio
import logging
import math
from contextlib import asynccontextmanager

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles

from . import analytics, config
from .binance_client import BinanceClient
from .store import Store

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

store: Store


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global store
    client = BinanceClient()
    store = Store(client)
    task = asyncio.create_task(store.run_forever())
    yield
    task.cancel()
    await client.close()


app = FastAPI(title="Crypto Correlation & Pair Signals", lifespan=lifespan)


def _num(x):
    """JSON-safe float (NaN/inf -> None)."""
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, 4)


def _meta() -> dict:
    return {
        "updated_at": store.updated_at.isoformat() if store.updated_at else None,
        "refresh_seconds": config.REFRESH_SECONDS,
        "errors": store.errors,
    }


def _window(name: str) -> int:
    if name not in config.WINDOWS:
        raise HTTPException(400, f"window must be one of {list(config.WINDOWS)}")
    return config.WINDOWS[name]


async def _wait_for_data():
    # First request after startup may arrive before the first refresh completes.
    for _ in range(60):
        if store.updated_at is not None:
            return
        await asyncio.sleep(0.5)


# ---- API -------------------------------------------------------------------
@app.get("/api/symbols")
async def symbols():
    try:
        return {"symbols": await store.ensure_symbols()}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"Binance unavailable: {e}") from e


@app.get("/api/watchlist")
async def get_watchlist():
    return {"coins": store.watchlist}


@app.put("/api/watchlist")
async def put_watchlist(coins: list[str] = Body(..., embed=True)):
    if len(coins) < 2:
        raise HTTPException(400, "pick at least two coins")
    clean = store.set_watchlist(coins)
    await store.refresh()  # rebuild now so the UI sees the change immediately
    return {"coins": clean, **_meta()}


@app.post("/api/refresh")
async def refresh_now():
    await store.refresh()
    return _meta()


@app.get("/api/correlations")
async def correlations(window: str = "daily"):
    n = _window(window)
    await _wait_for_data()
    closes = store.closes()
    if closes.empty:
        return {"window": window, "coins": [], "matrix": [], **_meta()}
    corr = analytics.correlation_matrix(closes, n)
    coins = list(corr.columns)
    matrix = [[_num(corr.at[a, b]) for b in coins] for a in coins]
    return {"window": window, "hours": n, "coins": coins, "matrix": matrix, **_meta()}


def _latest_pct_b() -> dict[str, float]:
    out = {}
    for c, df in store.candles.items():
        bb = analytics.bollinger(df["close"])
        out[c] = float(bb["pct_b"].iloc[-1])
    return out


@app.get("/api/signals")
async def signals(
    window: str = "daily",
    min_corr: float = Query(config.DEFAULT_MIN_CORR, ge=-1, le=1),
    upper: float = Query(config.DEFAULT_UPPER_PB),
    lower: float = Query(config.DEFAULT_LOWER_PB),
    mid_tol: float = Query(config.DEFAULT_MID_TOL, ge=0, le=0.5),
    include_middle: bool = True,
):
    n = _window(window)
    await _wait_for_data()
    closes = store.closes()
    if closes.empty:
        return {"signals": [], "pct_b": {}, **_meta()}
    corr = analytics.correlation_matrix(closes, n)
    pct_b = _latest_pct_b()
    sigs = analytics.find_signals(corr, pct_b, min_corr, upper, lower, mid_tol, include_middle)
    return {
        "window": window,
        "signals": sigs,
        "pct_b": {c: _num(v) for c, v in pct_b.items()},
        **_meta(),
    }


@app.get("/api/pair")
async def pair(a: str, b: str, bars: int = Query(200, ge=30, le=700)):
    await _wait_for_data()
    a, b = a.upper(), b.upper()
    out = {}
    for c in (a, b):
        df = store.candles.get(c)
        if df is None:
            raise HTTPException(404, f"{c} is not in the watchlist or has no data")
        bb = analytics.bollinger(df["close"]).tail(bars)
        tail = df.tail(bars)
        out[c] = {
            "candles": [
                {"time": int(t.timestamp()), "open": r.open, "high": r.high, "low": r.low, "close": r.close}
                for t, r in tail.iterrows()
            ],
            "bands": {
                k: [{"time": int(t.timestamp()), "value": _num(v)} for t, v in bb[k].items() if _num(v) is not None]
                for k in ("upper", "mid", "lower")
            },
            "pct_b": _num(bb["pct_b"].iloc[-1]),
        }
    corrs = {}
    closes = store.closes()[[a, b]]
    for name, n in config.WINDOWS.items():
        corrs[name] = _num(analytics.correlation_matrix(closes, n).at[a, b])
    return {"a": a, "b": b, "series": out, "corr": corrs, **_meta()}


# ---- frontend --------------------------------------------------------------
# The page computes everything in the browser (frontend/engine.js); the /api routes above are kept
# for scripts and as the reference implementation. Mounted last so /api/* takes priority.
app.mount("/", StaticFiles(directory=config.FRONTEND_DIR, html=True), name="frontend")

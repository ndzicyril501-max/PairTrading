"""Thin async client for Binance public market data."""
import asyncio

import httpx
import pandas as pd

from . import config


class BinanceClient:
    def __init__(self) -> None:
        self._client = httpx.AsyncClient(timeout=20.0)
        self._base_urls = list(config.BINANCE_BASE_URLS)
        self._sem = asyncio.Semaphore(8)  # stay well under rate limits

    async def close(self) -> None:
        await self._client.aclose()

    async def _get(self, path: str, params: dict | None = None):
        last_err: Exception | None = None
        for i, base in enumerate(self._base_urls):
            try:
                async with self._sem:
                    r = await self._client.get(base + path, params=params)
                r.raise_for_status()
                if i:  # remember the base that worked
                    self._base_urls.insert(0, self._base_urls.pop(i))
                return r.json()
            except httpx.HTTPStatusError as e:
                # 400 = bad symbol: no point retrying on another host
                if e.response.status_code == 400:
                    raise
                last_err = e
            except httpx.HTTPError as e:
                last_err = e
        raise last_err or RuntimeError("no Binance base URL configured")

    async def get_usdt_symbols(self) -> list[str]:
        data = await self._get("/api/v3/exchangeInfo", {"permissions": "SPOT"})
        assets = {
            s["baseAsset"]
            for s in data["symbols"]
            if s["quoteAsset"] == config.QUOTE_ASSET and s["status"] == "TRADING"
        }
        return sorted(assets)

    async def get_klines(self, coin: str, interval: str = config.INTERVAL,
                         limit: int = config.KLINE_LIMIT) -> pd.DataFrame:
        """OHLC candles indexed by open time (UTC). Drops the still-forming last candle."""
        raw = await self._get(
            "/api/v3/klines",
            {"symbol": f"{coin}{config.QUOTE_ASSET}", "interval": interval, "limit": limit + 1},
        )
        df = pd.DataFrame(
            [(r[0], float(r[1]), float(r[2]), float(r[3]), float(r[4]), r[6]) for r in raw],
            columns=["open_time", "open", "high", "low", "close", "close_time"],
        )
        now_ms = pd.Timestamp.now(tz="UTC").value // 1_000_000
        df = df[df["close_time"] < now_ms]  # only closed candles
        df.index = pd.to_datetime(df["open_time"], unit="ms", utc=True)
        return df[["open", "high", "low", "close"]].tail(limit)

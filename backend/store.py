"""In-memory cache of candles, the persisted watchlist, and the background refresh loop."""
import asyncio
import json
import logging
from datetime import datetime, timezone

import httpx
import pandas as pd

from . import config
from .binance_client import BinanceClient

log = logging.getLogger("store")


class Store:
    def __init__(self, client: BinanceClient) -> None:
        self.client = client
        self.watchlist: list[str] = self._load_watchlist()
        self.candles: dict[str, pd.DataFrame] = {}
        self.errors: dict[str, str] = {}
        self.updated_at: datetime | None = None
        self.symbols: list[str] = []
        self._lock = asyncio.Lock()
        self._wake = asyncio.Event()

    # ---- watchlist -------------------------------------------------------
    def _load_watchlist(self) -> list[str]:
        try:
            coins = json.loads(config.WATCHLIST_FILE.read_text())
            if isinstance(coins, list) and coins:
                return [str(c).upper() for c in coins]
        except (FileNotFoundError, json.JSONDecodeError):
            pass
        return list(config.DEFAULT_COINS)

    def set_watchlist(self, coins: list[str]) -> list[str]:
        seen, clean = set(), []
        for c in coins:
            c = c.strip().upper()
            if c and c not in seen:
                seen.add(c)
                clean.append(c)
        self.watchlist = clean
        config.DATA_DIR.mkdir(exist_ok=True)
        config.WATCHLIST_FILE.write_text(json.dumps(clean, indent=2))
        return clean

    # ---- data ------------------------------------------------------------
    async def refresh(self) -> None:
        async with self._lock:
            coins = list(self.watchlist)

            async def fetch(c):
                try:
                    return c, await self.client.get_klines(c), None
                except httpx.HTTPStatusError as e:
                    if e.response.status_code == 400:
                        return c, None, f"not a Binance {config.QUOTE_ASSET} pair"
                    return c, None, f"HTTP {e.response.status_code}"
                except Exception as e:  # noqa: BLE001 - report per-coin failures to the UI
                    return c, None, type(e).__name__

            results = await asyncio.gather(*(fetch(c) for c in coins))
            candles, errors = {}, {}
            for c, df, err in results:
                if df is not None and len(df):
                    candles[c] = df
                else:
                    errors[c] = err or "no data"
            self.candles = candles
            self.errors = errors
            self.updated_at = datetime.now(timezone.utc)
            log.info("refreshed %d coins (%d errors)", len(candles), len(errors))

    async def ensure_symbols(self) -> list[str]:
        if not self.symbols:
            self.symbols = await self.client.get_usdt_symbols()
        return self.symbols

    def closes(self) -> pd.DataFrame:
        """Close prices of watchlist coins (in watchlist order), aligned on timestamp."""
        cols = {c: self.candles[c]["close"] for c in self.watchlist if c in self.candles}
        if not cols:
            return pd.DataFrame()
        return pd.DataFrame(cols).sort_index()

    def wake(self) -> None:
        self._wake.set()

    async def run_forever(self) -> None:
        while True:
            try:
                await self.refresh()
            except Exception:  # noqa: BLE001
                log.exception("refresh failed")
            self._wake.clear()
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=config.REFRESH_SECONDS)
            except asyncio.TimeoutError:
                pass

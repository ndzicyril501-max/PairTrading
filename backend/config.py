"""Central settings. Override any value with an environment variable of the same name."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
FRONTEND_DIR = ROOT / "frontend"
WATCHLIST_FILE = DATA_DIR / "watchlist.json"

# Public market-data mirror (no API key). Fallback is tried if the first fails (e.g. HTTP 451 region block).
BINANCE_BASE_URLS = [
    u.strip()
    for u in os.getenv(
        "BINANCE_BASE_URLS", "https://data-api.binance.vision,https://api.binance.com"
    ).split(",")
    if u.strip()
]
QUOTE_ASSET = os.getenv("QUOTE_ASSET", "USDT")
INTERVAL = "1h"
KLINE_LIMIT = 750  # covers the 720-hour monthly window + Bollinger warm-up

REFRESH_SECONDS = int(os.getenv("REFRESH_SECONDS", "300"))

# Windows measured in hourly returns
WINDOWS = {"daily": 24, "weekly": 168, "monthly": 720}

BB_PERIOD = 20
BB_STD = 2.0

DEFAULT_MIN_CORR = 0.7
DEFAULT_UPPER_PB = 0.95
DEFAULT_LOWER_PB = 0.05
DEFAULT_MID_TOL = 0.1  # %B within 0.5 ± this counts as "at the middle line"
MEAN_BAND = (0.4, 0.6)  # both legs' %B inside this range => back at mean (exit)

DEFAULT_COINS = [
    "BTC", "ETH", "BNB", "SOL", "XRP", "DOGE", "ADA", "AVAX", "LINK", "DOT",
    "LTC", "BCH", "TRX", "ETC", "XLM", "ATOM", "NEAR", "UNI", "FIL", "APT",
]

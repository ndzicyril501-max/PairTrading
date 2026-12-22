"""Pure calculations: correlations, Bollinger Bands, pair signals. No I/O."""
from itertools import combinations

import numpy as np
import pandas as pd

from . import config


def log_returns(closes: pd.DataFrame) -> pd.DataFrame:
    """Hourly log returns, aligned on timestamp (NaN where a coin has no candle)."""
    return np.log(closes).diff().iloc[1:]


def correlation_matrix(closes: pd.DataFrame, window: int) -> pd.DataFrame:
    """Pearson correlation of log returns over the last `window` hours.

    Pairwise alignment: each pair uses only the hours where both coins have data, so a
    newly listed coin does not shrink the window for every other pair. Pairs with fewer
    than half the window in common come back as NaN.
    """
    rets = log_returns(closes).tail(window)
    return rets.corr(method="pearson", min_periods=max(3, window // 2))


def bollinger(closes: pd.Series, n: int = config.BB_PERIOD, k: float = config.BB_STD) -> pd.DataFrame:
    mid = closes.rolling(n).mean()
    sd = closes.rolling(n).std(ddof=0)
    upper = mid + k * sd
    lower = mid - k * sd
    width = (upper - lower).replace(0, np.nan)
    pct_b = (closes - lower) / width
    return pd.DataFrame({"close": closes, "mid": mid, "upper": upper, "lower": lower, "pct_b": pct_b})


def pair_status(pb_a: float, pb_b: float, upper: float, lower: float) -> str:
    lo, hi = config.MEAN_BAND
    if lo <= pb_a <= hi and lo <= pb_b <= hi:
        return "At mean"
    if (pb_a >= upper and pb_b <= lower) or (pb_b >= upper and pb_a <= lower):
        return "Diverged"
    return "Converging"


def zone(pb: float, upper: float, lower: float, mid_tol: float) -> str | None:
    """Which Bollinger line the price is at: 'upper', 'middle', 'lower', or None (in between)."""
    if pb >= upper:
        return "upper"
    if pb <= lower:
        return "lower"
    if abs(pb - 0.5) <= mid_tol:
        return "middle"
    return None


# Valid (higher-leg zone, lower-leg zone) combinations -> setup label.
# The higher %B leg is always the SHORT, the lower %B leg the LONG.
SETUPS = {
    ("upper", "lower"): "Upper ↔ Lower",
    ("upper", "middle"): "Upper ↔ Middle",
    ("middle", "lower"): "Middle ↔ Lower",
}
SETUP_RANK = {"Upper ↔ Lower": 0, "Upper ↔ Middle": 1, "Middle ↔ Lower": 1}


def find_signals(
    corr: pd.DataFrame,
    pct_b: dict[str, float],
    min_corr: float = config.DEFAULT_MIN_CORR,
    upper: float = config.DEFAULT_UPPER_PB,
    lower: float = config.DEFAULT_LOWER_PB,
    mid_tol: float = config.DEFAULT_MID_TOL,
    include_middle: bool = True,
) -> list[dict]:
    """Correlated pairs that have moved apart on their Bollinger Bands.

    Valid setups:
      * one leg at/above its upper band, the other at/below its lower band (strongest);
      * one leg at an outer band, the other at its middle line (|%B - 0.5| <= mid_tol),
        only when include_middle is True.
    The leg with the higher %B is shorted, the lower one longed.
    Sorted with Upper↔Lower setups first, then by divergence (difference in %B).
    """
    out = []
    coins = [c for c in corr.columns if c in pct_b and pct_b[c] is not None and not np.isnan(pct_b[c])]
    for a, b in combinations(coins, 2):
        c = corr.at[a, b]
        if np.isnan(c) or c < min_corr:
            continue
        short, long_ = (a, b) if pct_b[a] >= pct_b[b] else (b, a)
        setup = SETUPS.get((zone(pct_b[short], upper, lower, mid_tol),
                            zone(pct_b[long_], upper, lower, mid_tol)))
        if setup is None or (not include_middle and setup != "Upper ↔ Lower"):
            continue
        out.append({
            "setup": setup,
            "pair": f"{short}/{long_}",
            "corr": round(float(c), 4),
            "short": short,
            "short_pct_b": round(float(pct_b[short]), 4),
            "long": long_,
            "long_pct_b": round(float(pct_b[long_]), 4),
            "divergence": round(float(pct_b[short] - pct_b[long_]), 4),
        })
    out.sort(key=lambda s: (SETUP_RANK[s["setup"]], -s["divergence"]))
    return out

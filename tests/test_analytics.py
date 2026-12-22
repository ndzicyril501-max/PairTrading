import numpy as np
import pandas as pd
import pytest

from backend import analytics


def _prices(returns, start=100.0):
    idx = pd.date_range("2026-01-01", periods=len(returns) + 1, freq="h", tz="UTC")
    return pd.Series(start * np.exp(np.concatenate([[0], np.cumsum(returns)])), index=idx)


def test_identical_and_inverted_returns():
    rng = np.random.default_rng(0)
    r = rng.normal(0, 0.01, 200)
    closes = pd.DataFrame({"A": _prices(r), "B": _prices(r, 50), "C": _prices(-r)})
    corr = analytics.correlation_matrix(closes, 24)
    assert corr.at["A", "B"] == pytest.approx(1.0)
    assert corr.at["A", "C"] == pytest.approx(-1.0)
    assert corr.at["A", "A"] == pytest.approx(1.0)


def test_window_uses_only_recent_returns():
    rng = np.random.default_rng(1)
    r = rng.normal(0, 0.01, 200)
    # last 24 returns identical, earlier returns opposite
    r2 = np.concatenate([-r[:-24], r[-24:]])
    closes = pd.DataFrame({"A": _prices(r), "B": _prices(r2)})
    assert analytics.correlation_matrix(closes, 24).at["A", "B"] == pytest.approx(1.0)
    assert analytics.correlation_matrix(closes, 168).at["A", "B"] < 0


def test_short_history_coin_does_not_shrink_other_pairs():
    rng = np.random.default_rng(2)
    r = rng.normal(0, 0.01, 200)
    a, b = _prices(r), _prices(r)
    new = _prices(rng.normal(0, 0.01, 200))
    new.iloc[:190] = np.nan  # listed 10 hours ago
    corr = analytics.correlation_matrix(pd.DataFrame({"A": a, "B": b, "NEW": new}), 168)
    assert corr.at["A", "B"] == pytest.approx(1.0)
    assert np.isnan(corr.at["A", "NEW"])  # not enough overlap


def test_bollinger_known_values():
    s = pd.Series([1, 2, 3, 4, 5], dtype=float)
    bb = analytics.bollinger(s, n=5, k=2)
    sd = np.std([1, 2, 3, 4, 5])  # population std, ddof=0
    assert bb["mid"].iloc[-1] == pytest.approx(3.0)
    assert bb["upper"].iloc[-1] == pytest.approx(3 + 2 * sd)
    assert bb["lower"].iloc[-1] == pytest.approx(3 - 2 * sd)
    assert bb["pct_b"].iloc[-1] == pytest.approx((5 - (3 - 2 * sd)) / (4 * sd))
    assert bb["mid"].iloc[:4].isna().all()


def test_find_signals_flags_diverged_pair():
    corr = pd.DataFrame([[1, 0.9, 0.9], [0.9, 1, 0.2], [0.9, 0.2, 1]],
                        index=list("ABC"), columns=list("ABC"))
    pct_b = {"A": 1.1, "B": -0.1, "C": 0.3}  # C is between bands: no setup with A
    sigs = analytics.find_signals(corr, pct_b, min_corr=0.7, upper=0.95, lower=0.05)
    assert len(sigs) == 1
    s = sigs[0]
    assert (s["short"], s["long"], s["setup"]) == ("A", "B", "Upper ↔ Lower")


def test_find_signals_respects_min_corr_and_direction():
    corr = pd.DataFrame([[1, 0.5], [0.5, 1]], index=list("AB"), columns=list("AB"))
    assert analytics.find_signals(corr, {"A": 0.01, "B": 0.99}, min_corr=0.7) == []
    sigs = analytics.find_signals(corr, {"A": 0.01, "B": 0.99}, min_corr=0.4)
    assert (sigs[0]["short"], sigs[0]["long"]) == ("B", "A")


def test_pair_status():
    assert analytics.pair_status(0.5, 0.45, 0.95, 0.05) == "At mean"
    assert analytics.pair_status(0.97, 0.02, 0.95, 0.05) == "Diverged"
    assert analytics.pair_status(0.8, 0.3, 0.95, 0.05) == "Converging"


def _corr(coins, value=0.9):
    m = pd.DataFrame(value, index=coins, columns=coins)
    for c in coins:
        m.at[c, c] = 1.0
    return m


def test_upper_vs_middle_is_a_signal():
    sigs = analytics.find_signals(_corr(list("AB")), {"A": 0.5, "B": 0.98})
    assert len(sigs) == 1
    assert (sigs[0]["short"], sigs[0]["long"], sigs[0]["setup"]) == ("B", "A", "Upper ↔ Middle")


def test_middle_vs_lower_is_a_signal():
    sigs = analytics.find_signals(_corr(list("AB")), {"A": 0.55, "B": 0.02})
    assert (sigs[0]["short"], sigs[0]["long"], sigs[0]["setup"]) == ("A", "B", "Middle ↔ Lower")


def test_middle_tolerance_and_toggle():
    corr = _corr(list("AB"))
    pct_b = {"A": 0.72, "B": 0.0}  # A is 0.22 from the middle line
    assert analytics.find_signals(corr, pct_b, mid_tol=0.1) == []
    assert len(analytics.find_signals(corr, pct_b, mid_tol=0.25)) == 1
    assert analytics.find_signals(_corr(list("AB")), {"A": 0.5, "B": 0.98}, include_middle=False) == []


def test_no_signal_when_both_at_same_line():
    corr = _corr(list("AB"))
    assert analytics.find_signals(corr, {"A": 0.5, "B": 0.52}) == []
    assert analytics.find_signals(corr, {"A": 0.97, "B": 1.02}) == []


def test_full_setups_sorted_before_middle_setups():
    corr = _corr(list("ABCD"))
    # A/B: upper vs middle with the LARGER gap (1.0); C/D: upper vs lower (0.92) must still come first
    pct_b = {"A": 1.5, "B": 0.5, "C": 0.96, "D": 0.04}
    # restrict pairs so only A/B and C/D qualify
    corr.loc[["A", "B"], ["C", "D"]] = 0.0
    corr.loc[["C", "D"], ["A", "B"]] = 0.0
    setups = [s["setup"] for s in analytics.find_signals(corr, pct_b)]
    assert setups == ["Upper ↔ Lower", "Upper ↔ Middle"]

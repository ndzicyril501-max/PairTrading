# Breakout Signals for Bybit

Daily buy and short signals for Bybit USDT coins, with an exit level and position size for each one.

**Live site:** https://ndzicyril501-max.github.io/PairTrading/

## The rules

Decisions use finished daily candles (00:00 UTC) and trade at the next open.

| | Rule |
|---|---|
| Direction | Bitcoin above its 100-day average: buys only. Below: shorts only. |
| Coins | The 20 most traded crypto coins (30-day average), at least 60 days old, no stablecoins |
| Buy | The close is the highest of the last 20 days, and the coin was not already in an upward breakout |
| Short | The close is the lowest of the last 20 days, and the coin was not already in a downward breakout |
| Exit | A daily close beyond a trailing level, 3 average daily ranges from the best close |
| Size | 1/20 of the account, reduced for coins that move more than 40% a year |

## Results

Simulated, after 0.1% per order and 0.04% a day for funding:

| Period | Purpose | Per year | Worst drop |
|---|---|---|---|
| 2018-2022 | Used to choose the rules | 27.2% | 16.0% |
| 2023-2024 | First check | 13.3% | 20.1% |
| 2025 to 22 December 2026 | Final check | 5.7% | 13.5% |

The edge is modest and four unseen years cannot rule out luck. Things to know:

- 12 nearby settings all made money since 2023, between 3.8% and 9.4% a year. These rules are at the top of that range.
- Since 2023, buys alone made 11.3% a year and shorts lost 1.8% a year.
- Stop orders at the exit level cut returns roughly in half compared with exiting at the daily close.
- Equal position sizes made about 2% a year instead of 11% (2023-2026, before the higher funding cost was applied).
- 2018-2022 uses Binance prices because Bybit had about 10 coins in 2021. Removed coins are included, but Bybit's list of them is not complete.

Also tested and rejected: Bollinger Band pairs (this project's first version), price-ratio reversion, dip buying and weekly momentum ranking.

## Files

```
frontend/   strategy.js (rules and simulation), bybit.js (prices), app.js (page), track.json (published results)
research/   download.js (price history), run.js (rebuilds track.json)
tests/      strategy.test.js
```

The page has no server. It loads Bybit's public prices in your browser and saves your settings and trades there. It never places orders. The live page loads the 200 busiest coins, so a signal can occasionally differ from the research, which uses every coin.

```bash
python -m http.server --directory frontend     # run locally: http://localhost:8000
node --test "tests/*.test.js"                  # tests
node research/download.js && node research/run.js   # rebuild the results (about a minute)
```

Every push to `main` runs the tests and publishes `frontend/` to GitHub Pages.

*Not financial advice. You can lose money, and a short can lose more than its amount.*

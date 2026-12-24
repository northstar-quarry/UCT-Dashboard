# Reads below the chart, closes only: our intraday bars against TradingView's (2026-12-22)

For whoever flips `VITE_PINE_LOWER_TF_ENABLED`. The rule of a lower-timeframe read is proved on TradingView's own bars
(`vendorHarness.c41LowerTfServe.test.js`). This page is about the other half: the bars a member's chart would read are ours.

## The answer

- No timeframe meets the repo's bar for the whole price (`storeIntradayAgreement.js::FLIP_CRITERION`: every price equal on 99% of
  complete sessions, last close equal on 99.5%). That bar is unchanged and nothing here claims it.
- The closes at 15, 60 and 240 minutes were accepted on a narrower bar, by a decision of 2026-12-22:
  **the day's last close within 1 cent on 97 to 99% of days, 10 cents apart at the worst.**
- So with the switch on, `close` and what is computed from it is served at 15, 60 and 240 on a daily or weekly chart
  (`engine/lowerTfProven.js` for the series, `engine/lowerTfServing.js::lowerTfCodeUnproven` for the timeframes). Everything else is refused by name.

## Method

- Ours: the rows of production's `bars.db`, read-only, for SPY and RDDT at 1, 5, 15 and 30 minutes. 60 and 240 are built from
  our 15-minute bars, as the product builds them (`lowerTf.js::intrabarSeries`).
- TradingView's: every committed capture under `tests/fixtures/vendor` holding those symbols at those timeframes, joined. The last
  bar of each capture is dropped (it may have been forming). Regular session only. Where two captures hold the same bar they
  disagreed with each other on 2 bars (SPY 5) and 1 bar (SPY 15).
- Compared with `storeIntradayAgreement.js::compareIntraday`, prices at 4 decimals. The stored rows were read directly, not through
  `/api/bars`. The rows are licensed vendor data and are not committed.

## The table

"Differs" counts bars. "Whole price" is the share of complete sessions where every open, high, low and close is equal
(opens of the day's first bar set aside, see below).

| | Sessions | Bars | High differs | Low differs | Close differs | Last close equal | Last close within 1c | Worst last close | Worst high or low | Volume, ours / TV (median) | Whole price |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SPY 1 | 24 (2026-08-31 to 10-02) | 9,299 | 5 | 3 | 4 | 100% | 100% | equal | 0.30% | 1.13x | 72.7% |
| SPY 5 | 121 (2026-06-22 to 12-10) | 9,401 | 331 | 304 | 511 | 97.5% | 99.2% | 3c | 0.63% | 1.14x | 59.2% |
| **SPY 15** | 343 (2025-08-01 to 2026-12-10) | 8,882 | 18 | 11 | 26 | 94.5% | **97.4%** | 6c | 1.92% | 1.18x | 85.7% |
| SPY 30 | 642 (2024-03-13 to 2026-10-02) | 8,299 | 53 | 41 | 29 | 96.4% | 98.6% | 6c | 2.24% | 1.27x | 83.1% |
| **SPY 60** | 630 (2024-06-07 to 2026-12-10) | 4,388 | 34 | 24 | 30 | 96.0% | **98.4%** | 6c | 2.25% | 1.28x | 87.3% |
| **SPY 240** | 582 (2024-06-07 to 2026-10-02) | 1,157 | 16 | 14 | 23 | 96.0% | **98.5%** | 6c | 1.55% | 1.30x | 90.9% |
| RDDT 5 | 146 (2026-04-27 to 11-20) | 11,388 | 200 | 188 | 28 | 97.3% | 99.3% | 3c | 1.81% | 1.47x | 46.6% |
| **RDDT 15** | 671 (2024-03-21 to 2026-11-20) | 17,359 | 107 | 105 | 60 | 97.0% | **99.1%** | 9.5c | 4.53% | 1.39x | 77.3% |
| **RDDT 60** | 667 (2024-03-21 to 2026-11-16) | 4,646 | 36 | 29 | 29 | 97.0% | **99.1%** | 9.5c | 4.28% | 1.38x | 88.3% |
| **RDDT 240** | 634 (2024-03-21 to 2026-09-30) | 1,260 | 13 | 9 | 20 | 97.0% | **99.2%** | 9.5c | 3.61% | 1.37x | 93.5% |

No bar of ours is missing, apart from one 60 and one 240 bar on RDDT's listing day (2024-03-21).

## Why each series is where it is

| Series | Served | Reason |
|---|---|---|
| close | yes, at 15, 60, 240 | The differences are 1 to 6 cents on SPY and up to 9.5 on RDDT, mostly on the day's last bar. |
| high, low | no | Our bars sometimes hold a print TradingView leaves out: up to 2.25% away on SPY, 4.53% on RDDT. |
| open | no | The day's first open is the official 09:30 price on our side and the first trade on TradingView's. It differs on 178 of 343 SPY sessions at 15 minutes (10c at most) and 30 of 671 for RDDT (86c at most). Other opens are equal, apart from half-cent rounding at 5 minutes and single bars. |
| volume | no | Another definition: ours includes odd lots. 1.13 to 1.47 times TradingView's. |

| Timeframe | Served | Reason |
|---|---|---|
| 5 | behind its own switch, `VITE_PINE_LOWER_TF_5_ENABLED` | Part of our history is rounded to a whole cent: SPY 2026-06-22 to 08-07, RDDT 2026-05-04 to 09-09. Read those days again from the vendor and compare again first. |
| 1, 30 | no | Compared on SPY only, and 1 over 24 sessions. |

## Four more symbols (2026-12-23)

TradingView's own closes of NVDA, AAPL, TSLA and IWM at 15 and 60 minutes, against ours. No bar is missing. A half day ends at 13:00.

| | Days | Bars | Last close within 1c | Worst last close |
|---|---|---|---|---|
| NVDA, AAPL, TSLA, IWM 15 (from 2026-09-25) | 62 each | 1,587 each | 100% | 1c |
| AAPL 60, TSLA 60 (from 2026-01-28) | 228 each | 1,587 each | 99.6%, 100% | 3c, 1c |
| NVDA 60, IWM 60 (same span) | 228 each | 1,587 each | 98.7%, 99.1% | **$1.28**, 46c |

⛔ **The two large ones are not rounding: some of our stored 15-minute bars were saved before they had finished.** NVDA 2026-05-15 15:45 holds 1.6 million
shares and 226.58, where our own 5-minute bars hold 225.30, as TradingView does. MU has 660 such bars of 4,576 this year and NFLX 946 of 5,096
(closes up to 11% off); most names have none, and there were none on 2026-12-09. **Do not flip the switch before the nightly vendor check has mended them**: a
script that reads below the chart would compute from them.

## What this does not prove

- Two symbols, both liquid and US-listed. A thin stock was not compared.
- The bar is about the day's last close. A long average over intraday closes also carries the small differences of earlier bars, and
  a comparison can flip where two closes are within a few cents of each other.
- A clock value (`time`, `hour`) read at a lower timeframe is refused too. It is not a price and was not part of the decision.

## Flipping it

1. It is a build variable on `web` and on `web-front`, then a rebuild of both.
2. The flip changes what saved scripts show, so it takes an engine version. **137** is kept for it.
3. `engine/lowerTfClosesOnly.test.js` holds the scope, with one mutant per refused series in `ci/mutants/lower-tf-closes-only.json`.

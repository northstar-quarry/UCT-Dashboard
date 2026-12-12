# Captures: a 5-minute chart's own history (START-TAINT part 6), and daily values read on an intraday chart, 2026-12-12

Owner of the queue: the TradingView rig. Builder: ENGINE.

## Q-START-TAINT-1: what a 5-minute chart settles from its own bars (probe `tools/visual_conformance/probes/vw-start-taint-intraday.pine`)

| capture | chart | state |
|---|---|---|
| `vw-start-taint-intraday-spy-5-2026-12-12` | AMEX:SPY 5, extended hours, 20,673 bars from 2026-07-13 | TAKEN, MATCH |

Our run, started from bars 0, 5,000 and 12,345 of the capture's own bars, against TradingView's: an opening range, a first-hour
high, the prior session's busiest price, a 5-session average range, a VWAP since the last swing low, a session VWAP, bars since the
open, the open before last. Every bar drawn is TradingView's: 0 differ. `bar_index` (counted from ITS first bar) is withheld on
every bar. The tail is committed as `tests/fixtures/pine/start_taint_spy5.json` (`runtime/__tests__/startTaintVendor.test.js`).

## Q-DAILY-INTRADAY-1: daily values on an intraday chart (probe `tools/visual_conformance/probes/vw-daily-on-intraday.pine`)

| capture | chart | state |
|---|---|---|
| `vw-daily-on-intraday-spy-5-2026-12-12` | AMEX:SPY 5, extended hours, finished bars | TAKEN, not graded yet |
| `vw-daily-on-intraday-spy-5-rth` | AMEX:SPY 5, regular hours | not taken |
| `vw-daily-on-intraday-spy-60` | AMEX:SPY 60 | not taken |
| `vw-daily-on-intraday-spy-5-forming` | AMEX:SPY 5, in market hours, the day still forming | not taken: today's unfinished daily bar must never show its final values early |

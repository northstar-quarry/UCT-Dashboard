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
| `vw-daily-on-intraday-spy-5-2026-12-12` | AMEX:SPY 5, extended hours, finished bars | TAKEN, graded |
| the same, 30 and 60 minutes | extended hours, finished bars | TAKEN, graded |
| the same, 5 minutes | regular hours, finished bars | TAKEN, graded |
| `vw-daily-on-intraday-spy-5-forming` | AMEX:SPY 5, extended hours, the day still forming | MONDAY 2026-12-14: one capture before 09:30 New York, one just after it, one in the afternoon |

What they show: a look-ahead read (`high[1]`) changes on the first bar that STARTS at 09:30 New York or later (a 60-minute chart: the
10:00 bar); a plain read changes on the day's last bar (19:55 on 5 minutes, 16:55 after a half day). No exception in any capture.
Monday's question: do the same bars change at the same moment live, and is the unfinished day's own value ever shown?

## Q-WEEK-MONTH-INTRADAY-1: a week's and a month's first morning (probe `tools/visual_conformance/probes/vw-week-month-on-intraday.pine`)

| capture | chart | state |
|---|---|---|
| `vw-week-month-on-intraday-spy-60` | AMEX:SPY 60, extended hours | MONDAY 2026-12-14 (finished bars; any time) |
| `vw-week-month-on-intraday-spy-30` | AMEX:SPY 30, extended hours | the same session |
| `vw-week-month-on-intraday-spy-5` | AMEX:SPY 5, extended hours | the same session, once before 09:30: Monday is a week's first morning |

Not a capture, checked the same day: WHEN A PINE ALERT'S SERVER RUN SWITCHES. Read from the code, such a run is never handed the chart's
daily rows (`services/pine_runtime/job.mjs`), so a script that needs them should be refused there by name; arm one and read its answer.

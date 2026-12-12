# `request.security` over chart-type tickers: heikin-ashi, renko, line break, kagi, point & figure (2026-12-11)

Captured 2026-12-11 ~15:16 CT, after the close (the newest bar is not forming). Evidence only: no engine code changed.
Probe: `tools/visual_conformance/probes/vw-chart-type-tickers.pine` (ours).

## Why, and which shapes

census10b, read for counts only: 43 not-clean rows mention `ticker.heikinashi`, 25 `ticker.renko`, and 1 each
`ticker.linebreak`, `ticker.kagi` and `ticker.pointfigure`. The call shapes in their walls are:
- `ticker.heikinashi(sym)`: 24 rows.
- `ticker.renko(sym, style, param)`: 5 rows. The style is usually an input; `"ATR"` is written once.
- `linebreak(sym, n)`, `kagi(sym, r)`, `pointfigure(sym, source, style, param, reversal)`: 1 row each.
- The requested timeframe is mostly the chart's own, sometimes a literal.

The probe asks those shapes on the chart timeframe and on a higher one (`"W"`).

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3`, `batch_capture.py run` (default throttle) under `heavy_lock.py`. 2/2 CAPTURED, and the fresh-load
  verify read AMEX:SPY 1D with `studies: []`.
- `vw-chart-type-tickers-rddt-1d-2026-12-11` (685 bars) and `-spy-1d-2026-12-11` (8,526 bars), both from the
  listing. Redacted, and `verify_capture.mjs` PASS 2/2.
- Our engine today refuses the whole script on both lanes (`pine:request`, "could not be resolved to one symbol and
  one servable timeframe").

## Answers

### Heikin-ashi: exact on every bar

On the chart timeframe (H01-H04), on **every bar of both symbols** (685/685 and 8,526/8,526, exact, not rounded to
the tick):
- haClose = (open + high + low + close) / 4
- haOpen = (previous haOpen + previous haClose) / 2, and on the first bar of the history, (open + close) / 2
- haHigh = max(high, haOpen, haClose)
- haLow = min(low, haOpen, haClose)
- `lookahead = barmerge.lookahead_on` on the chart's own timeframe (H05) equals H04 on every bar.

On `"W"` (H06-H09), the same formulas are applied to **weekly bars** (the week's first open, highest high, lowest low,
last close), seeded on the first week. Under the default `lookahead_off`, a daily bar shows:
- the last COMPLETED week's HA value;
- except on the bar that closes the week, which shows that week's own final value;
- `na` on bar 0.

That is exact on all 685 RDDT bars and on 8,512 of 8,526 SPY bars. The 14 SPY exceptions are holiday-shortened weeks
from 1993 to 2001: the Thursday before a Friday holiday, and 2001-09-10 before the market closure. On those days
TradingView still shows the previous week, so the week's value appears only after its scheduled close. This is the
higher-timeframe close-by-calendar question, not a heikin-ashi rule.

### Renko: values on the box grid, and ONE box per request for "ATR"

| row | RDDT | SPY |
|---|---|---|
| R01 `"Traditional"`, 5, chart tf: close | every step a multiple of **5** (5, 10, 15, 25) | the same (5, 10, 15, 20) |
| R03 `"ATR"`, 14, chart tf: close | every step a multiple of **10** | every step a multiple of **15** |
| R05 `"Traditional"`, 5, `"W"` | multiples of 5 | multiples of 5 |
| R06 `"ATR"`, 14, `"W"` | multiples of **30** | multiples of **20** |

- An `"ATR"` renko uses **one constant box per request**, a whole number. It is not a per-bar ATR, and it differs
  between the chart timeframe and `"W"`. The capture does not show which bar's ATR it is taken from, or how it is
  rounded.
- The early bars are `na` until the first brick forms: R01 3 bars on RDDT and 605 on SPY.
- R02 / R04 hold the renko OPEN, for the brick-direction rule.

### Line break, kagi, point & figure (1 census row each)

- All three are captured (L01, K01, P01) as TradingView's values on every bar.
- They are off the renko grid: line break (3) and kagi (3) values move by arbitrary amounts, and point & figure
  ("hl", "Traditional", 1, 3) steps by whole boxes of 1.
- No rule was derived here. The values are the reference a future implementation is graded against.

## Not covered

Renko `"PercentageLTP"` / `"Range"`; renko styles given by an input; a chart-type ticker on an intraday chart;
`request.security` with an expression evaluated on the chart-type series (for example `ta.ema(close, 9)`).

# Polylines, maps, enums and varip, on published scripts (engine 145, 2026-12-23)

Fifty-nine published scripts that use one of these four were read on TradingView (NYSE:RDDT 1D, 692 bars from the listing) and graded in the
run by the vendor harness at its own tolerance. **25 match in full**, 11 before this engine. The others stop by name on something else (a
request inside a lower timeframe, a random number, another vendor's symbol, and so on) or are listed below. Only captures of scripts that
carry an open licence are committed.

## Evidence for the admission rows

| Capture (`tests/fixtures/vendor/harness/`) | Licence | Uses | On the chart, all compared |
|---|---|---|---|
| anchored-vwap-suite-flux-charts-79c7f5 | MPL-2.0 | polyline | 7 polylines, 6 labels |
| double-tap-3d-indicator-neblok-633eef | MPL-2.0 | polyline | 10 polylines, 60 lines, 16 labels, 5 boxes, a table |
| high-probability-order-blocks-algoalpha-b0da81 | MPL-2.0 | polyline | 16 polylines, 8 lines, 16 labels, 8 boxes |
| volume-channel-flow-chartprime-9b7dab | MPL-2.0 | polyline | 31 polylines, 57 lines, 30 labels, 12 boxes |
| volume-profile-pivot-levels-chartprime-950d0b | MPL-2.0 | polyline | 1 polyline, 29 lines, 15 labels |
| opening-auction-ledger-joat-6fa75b | MPL-2.0 | map | 12 columns, a table of 18 cells |
| hist-check-39, vw-w6-forin-map | ours | map | every operation the run holds; `for [k, v] in m` |
| ict-equal-highs-lows-eqheql-liquidity-pools-a63732 | MPL-2.0 | enum | 3 lines, 3 labels |
| hist-check-216 | ours | enum | choices, titles as text, records and lists of them |
| absorbing-system-d4786a | MPL-2.0 | varip | 19 lines |
| inside-barscandles-codecraftedtrading-4ff943 | MPL-2.0 | varip | bar colours, 2 lines, 2 labels, a box |
| tick-renko-4o1dzo | MPL-2.0 | varip | 5 lines |

`varip` is admitted for finished bars only (`scope: closed-bar-history`): no capture grades a forming bar, so while the newest bar is forming
such a script is refused by name.

With these rows, 49 more published library versions meet the rule of `tools/pine_library/construct_rows.py`: 216 are open, 167 before.

## Which changes to a list are made

`hist-check-226` to `-228` and `-231` to `-236`: nine readings, 188 plots, most of them one change each. A change that is the last line of an `if` (or of an arm) and that
no line further down reads is never made on TradingView. The rule, each clause with the reading that shows it, is the header of
`app/src/components/chart/engine/ast/pineUnseenChange.js`; `runtime/__tests__/engine145.test.js` replays all nine on every bar.

## Known to differ still

`time-and-sales` and `geometrics-elliott-wave` (in the run); `advanced-donchian`, `cup-and-handle`, `ma-multi-timeframe` and
`volatility-adjusted-grid-gann` (where the fast engine draws them).

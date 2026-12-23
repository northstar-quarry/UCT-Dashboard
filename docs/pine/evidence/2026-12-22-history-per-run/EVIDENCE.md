# History and averages in code that skips bars (engine 133, 2026-12-22)

Eleven scripts of our own (`tools/visual_conformance/probes/hist-check-*.pine`) on NYSE:RDDT 1D, regular session, from the listing: the same
expressions on every bar and inside an `if`, an arm of `?:`, a per-bar `switch` and a function called in any of them, in Pine v4, v5
and v6. Every plotted value of every bar was compared; the rule below leaves 0 differences.

| Capture | What it asks |
|---|---|
| hist-check-1, -2 | `x[1]`, `x[2]` of names born at the root, in a block and in a function body (v5, v6) |
| hist-check-3, -4 | the same, read by drawings |
| hist-check-5, -6 | averages, sums, extremes, changes and crossings in a block (v5, v6) |
| hist-check-7 | the same in Pine v4 |
| hist-check-9 | `vw-cond-window-extremes` again: highest and lowest in a block, with a source and without |
| hist-check-8 | deviations, ranks, fits, pivots, trend lines, range and bands in a block |

`vw-wsc-h5-block-extremes-n` (2026-12-12, RDDT) adds `ta.highest` / `ta.lowest` with a length that changes.

## What TradingView does

1. **A name's past is counted in bars.** On a bar its code did not run, a name carries its last value, so `x[1]` is the bar before, not the
   run before. Pine v4, v5 and v6 agree.
2. **Whose bars:** a name of a function's body belongs to that call; a name born in a block belongs to the block; `close[1]` stays the
   chart's; `bar_index[1]` and a global's `[1]` inside a function are the call's.
3. **These take the last n runs:** sma, ema, rma, stdev, variance, median, sum, vwma, atr, cum, barssince, valuewhen, crossover and
   crossunder, rsi, rising and falling, mfi, highest and lowest (and their `bars`), percentiles, mode, range, bbw, bb, correlation, max, min.
4. **These read bars, a skipped one holding the last value:** change, mom, roc, wma, hma, swma, percentrank, alma.
5. **Mixed:** cci, dev and cog average over runs and measure over bars. `ta.linreg` keeps n + 1 cells addressed by bar number, and a cell never
   written is 0. A pivot answers where the bar `right` bars back ran and is the extreme of the last n runs. `ta.supertrend` is its published body
   with its own averages counted in runs.

`runtime/__tests__/perRunOracle.js` is this list written a second time, apart from the engine; `historyPerRun.test.js` holds both to the readings.

## One rule TradingView has changed

`ta.highest` / `ta.lowest` in a block: the reading of 2026-10-02 (`vw-cond-window-extremes`, now in `tests/fixtures/vendor/superseded`) fits a ring of n + 1 cells. The same script read
again on 2026-12-22 (`hist-check-9`) does not (229, 344, 228, 228, 123 and 104 of 692 bars differ) and fits the last n runs, as the 2026-12-12
reading does. The engine follows the newer ones. A call answers from bar n - 1 of the chart on, with the runs it has by then (seen on the one
or two bars per plot where fewer than n runs had happened).

`vw-call-site-history` (2026-10-01) holds the same old rule in four rows (C01, C02, H04, D01); its other 18 items match. The same script read again
on 2026-12-22 is `hist-check-18`, and all 22 items match, so the October pair is in `superseded` too. `hist-check-1` / `-2` were read twice that
evening: the newest day was not yet confirmed the first time (`CF`), and the second reading, the one kept here, matches in full.

`hist-check-3` showed a fault of ours instead: a v6 box that names no fill is solid `#2962FF` on TradingView and was a 20% tint here. Mended
(`objectDefaults.js`), and the capture reads MATCH.

## Still refused by name

`ta.vwap(source)`, `ta.sar`, `ta.*` in a loop, the history of an expression in a block (`(close + open)[1]`), a `?:` arm holding history inside a
block or as an argument, and `fixnan` in an arm.

## Which engine draws such a script

The formula lane computes a call over every bar, so it refuses a plot whose block skips bars (`pine:block`). Until now the member door kept a
script on that lane as long as any part of it could be drawn: `hist-check-9` showed 10 of its 17 plots. A script whose block depends on the
bars is now offered to the bar-by-bar lane and moved when that lane draws the same picture (`memberPaneDefinition.js::routeByCost`,
`blockRuns.js::blockRunsGateReadsBars`); `hist-check-9` then matches on all 18 items. A block that depends only on a setting or on the timeframe
never skips a bar and runs again, so the built-in VWAP stays where it was. A chart that does not start at the listing still draws the formula
form. Of 680 scripts (built-ins, reference and community), two more carry such a block and stay, each for a reason of its own
(`runtime:history-dynamic-offset`, and a `?:` arm still refused).

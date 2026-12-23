# History and averages in code that skips bars (engine 133, 2026-12-22)

Nine scripts of our own (`tools/visual_conformance/probes/hist-check-*.pine`) on NYSE:RDDT 1D, regular session, from the listing: the same
expressions on every bar and inside an `if`, an arm of `?:`, a per-bar `switch` and a function called in any of them, in Pine v4, v5
and v6. Every plotted value of every bar was compared; the rule below leaves 0 differences.

| Capture | What it asks |
|---|---|
| hist-check-1, -2 | `x[1]`, `x[2]` of names born at the root, in a block and in a function body (v5, v6) |
| hist-check-3, -4 | the same, read by drawings |
| hist-check-5, -6 | averages, sums, extremes, changes and crossings in a block (v5, v6) |
| hist-check-7 | the same in Pine v4 |
| hist-check-9 | `vw-cond-window-extremes` again: highest and lowest in a block, with a source and without |
| hist-check-10 | 44 rows: built-ins in loops, VWAP and SAR, choices (`?:`, v6 `and` / `or`) in a block and read elsewhere, the past of an expression |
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

6. **A built-in in a loop** keeps one value a bar: every pass works from that pass's input and the bars before, and the last pass's value is what
   later bars see. In a loop inside a block the bars are the block's runs. `ta.valuewhen` alone counts every pass. (`hist-check-10` `l_*`, `m_*`,
   `n_*`; `vw-wsc-h8-ta-in-loop`, `while` too.)
7. **A choice inside a block** gives each arm its own runs, nested or handed straight to another call; `fixnan` in an arm keeps the last value the arm saw.
   A name bound to a choice is one series, worked out where it is written: `t = up ? ta.sma(close, 5) : close` read in a block, by `ta.sma(t, 3)` or as
   `t[1]` is the same series everywhere.
8. **`(close + open)[1]`** belongs to the statement it is written in: the bar before, a skipped bar carrying the statement's last value. An arm does not
   make it the arm's (`a_armexp`), and at the root it is every bar's (`r_exp`). (`vw-wsc-h9-expr-history-block` agrees.)
9. **`ta.vwap(source, anchor)` in a block** sums over the block's runs and starts again when the anchor is true on a run; an anchor on a skipped bar is
   not remembered. `ta.vwap(source)` on daily bars and above is the bar's own source, whatever ran.
10. **The right side of v6 `and` / `or`** keeps the history of the bars it runs on, through a script's own function too.

`runtime/__tests__/perRunOracle.js` is this list written a second time, apart from the engine; `historyPerRun.test.js` holds both to the readings.

## One rule TradingView has changed

`ta.highest` / `ta.lowest` in a block: the reading of 2026-10-02 (`vw-cond-window-extremes`, now in `tests/fixtures/vendor/superseded`) fits a ring of n + 1 cells. The same script read
again on 2026-12-22 (`hist-check-9`) does not (229, 344, 228, 228, 123 and 104 of 692 bars differ) and fits the last n runs, as the 2026-12-12
reading does. The engine follows the newer ones. A call answers from bar n - 1 of the chart on, with the runs it has by then (seen on the one
or two bars per plot where fewer than n runs had happened).

## Still refused by name

`ta.sar` where the code skips bars: TradingView starts it on the chart's second bar and nowhere else, so it is blank for good (`b_sar`, `s_fn`), and a
blank line helps nobody. `ta.vwap(source)` in such code on an intraday chart, and in a loop the built-ins item 6 does not list (`ta.linreg`, `ta.cci`,
the ranks and fits): no reading shows them. Everything in items 6 to 10 was refused until engine 135; `runtime/__tests__/historyPerRunArms.test.js`
holds 42 rows of `hist-check-10` and both older readings in both builds.

## Which engine draws such a script

The formula lane computes a call over every bar, so it refuses a plot whose block skips bars (`pine:block`). Until now the member door kept a
script on that lane as long as any part of it could be drawn: `hist-check-9` showed 10 of its 17 plots. A script whose block depends on the
bars is now offered to the bar-by-bar lane and moved when that lane draws the same picture (`memberPaneDefinition.js::routeByCost`,
`blockRuns.js::blockRunsGateReadsBars`); `hist-check-9` then matches on all 18 items. A block that depends only on a setting or on the timeframe
never skips a bar and runs again, so the built-in VWAP stays where it was. A chart that does not start at the listing still draws the formula
form. Of 680 scripts (built-ins, reference and community), two more carry such a block and stay, each for a reason of its own
(`runtime:history-dynamic-offset`, and a `?:` arm still refused).

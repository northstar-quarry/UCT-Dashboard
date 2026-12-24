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

11. **A look-back only known while the script runs** (`hist-check-11`, `-12`, `-15`, `-16`, `-17`) reads the real past of a price or of the script's own value, at the
   root, in functions, loops and blocks. Before the first bar it is blank; a blank look-back is the current bar; a fraction is cut (`x[k / 2]`). Division of
   two written whole numbers is whole in v5 (`5 / 2` is 2) and keeps its fraction in v6. A block-born name counts bars, a skipped one holding the last value.
12. **A negative look-back stops the script** with RE10008 ("... a value between 0 and ..."): v3 (`hist-check-22`), v4 (`-19`, and `-20`, where `for i = 1 to -3`
    counts down through 0), v5 (`-13`) and v6 (`-14`), for a price and for the script's own value (`-23`). The engine stops there too and says why. TradingView's
    upper limit is 10,000 bars for a price and 5,000 for a value; ours is 5,000 for both, and past it the script stops by name.

## Texts and lists (`hist-check-24`, `-30`)

- `timeframe.from_seconds(s)`: up to 30 seconds the next of 1, 5, 10, 15, 30 (`S`); up to a day whole minutes, rounded up; from 365 days `12M`; an
  exact count of weeks `nW`; an exact count of 2,628,003 seconds `nM`; else days, rounded up. 99 readings, all matched.
- `timeframe.in_seconds(text)`: 31 spellings; `""` is the chart's own.
- `array.standardize`: distance from the mean in standard deviations of the whole list; `na` is left out and stays `na`; an all-equal list is all 1.
- `str.tostring` of a list of numbers is `[a, b, c]`, ten decimals. Of a bool: `true`, `false`, and `NaN` where a v5 bool is `na`. The engine printed
  `1` / `0` for a bool held in a name.
- A session ending `2400` ends at midnight.

## Lengths, a function's view of a global, missing texts, periods (`hist-check-41` to `-49`)

All NYSE:RDDT 1D, 692 bars from the listing, our own scripts, every plot held on every bar by `runtime/__tests__/fracLength.test.js` and
`missingTextAndPasts.test.js`.

- **A length that divides unevenly** (`-42` v4, `-43` v1, `-44` v3, `-45` v2, `-46` v5, `-47` v6): `p = len / 2; p * 2` with `len = 9` is 9, and the value is cut
  to a whole number only where it is used as a length or a look-back. Every built-in asked answers as its own 4-bar form. `ta.range` and `ta.mode`
  answer `na` one bar longer, so they are refused. `9 / 2` of two written numbers is 4 up to v5 and 4.5 in v6.
- **A length that changes from bar to bar** (`-41` a1 to a20): the plain window of that bar's length, blank until there are enough bars.
- **A global read at an offset inside a function** (`-41` b, c, d): its value at that function's call before, whether the global is `var`, reassigned or bound
  once. On a function called on up bars only, the engine drew the bar before for a global bound once: 174 of 692 bars wrong, with nothing said.
  A chart series (`close[1]`) keeps the bar before.
- **A missing text is the empty text** (`-48` v5, `-49` v6, the same on every row): `na("")` is true, `s == ""` is true of an `na` `s`, its length is 0,
  `str.contains(s, "")` is true, `str.split` gives one piece, and it prints nothing in `+`, `str.format`, `str.tostring` and a label.
- **`switch` that matches nothing** is `na` for a number, a v5 bool, a text and a colour (`-41` s1 to s5).
- **`timeframe.change`**: false on the first bar. 2, 3, 4, 6 and 12 months turn at the blocks of the calendar year. ⛔ Refused by name: days by twos,
  threes and fives (they count from no bar the chart shows), weeks by twos and threes (they start again with the year, at a week these readings do not
  settle), and `24M`, which turned in January 2025 and again in January 2026.

## Unmatched v6 blocks, the first bars, a chart's kind (`hist-check-50`, v6)

NYSE:RDDT 1D, 692 bars from the listing, our own script. 33 of its 34 plots are held on every bar by `runtime/__tests__/settledLengths.test.js`.

- **A v6 `bool` block that matches nothing is `false`**, never `na`: a `switch` without a default, an `if` without an `else`, at the end of a
  function too, and the `bool` in a tuple (`not b` is 1). A number or a colour in the same tuple is `na`.
- **A v6 `bool` before the first bar is `false`** (`b[1]` on bar 0).
- **A global worked out from state, bound once**, is read in a function as it was at that function's call before (`g[1]`, `ta.sma(g, 3)`).
- **`ta.obv` has no value on the first bar**, so `ta.obv - ta.obv[3]` has none on bar 3. We drew a number there.
- `chart.is_standard` is 1 and `chart.is_heikinashi` 0 on candles. `close[barstate.islast ? 1 : 0]` is the bar before on the last bar only.
- ⛔ Refused by name: `ticker.standard(…)` used as a text at the member's door (`x2`).

**A length the script settles before the first bar** (a preset, the chart's timeframe, a `var` nothing changes, arithmetic a `round` ends) is the
number it settles to. No reading is needed for that: the same test file holds each shape to its twin with the number written in it.
v1 to v4 `rsi(up, down)` of two series is `100 - 100 / (1 + up / down)` (`hist-check-42`, e1). A second argument that moves in whole numbers may
be a length, so it is refused.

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

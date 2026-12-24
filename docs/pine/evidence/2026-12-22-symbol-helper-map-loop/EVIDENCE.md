# Engine 130: a request's symbol through a function, a loop over a map, and the sentence a member reads (2026-12-22)

Ask: an ordinary script that compares several symbols and shows a table was refused at the member door. Find every wall,
make it draw what TradingView draws, refuse by name what cannot be exact, and make the refusal name the right wall.
Fixture: `app/src/components/chart/builder/memberPane/__fixtures__/correlation-board.pine`.

## 1. The walls, and what stands behind each

| wall on master (engine 125) | what changed | grade |
|---|---|---|
| `chg(sym) => request.security(sym, ...)` called with `input.symbol(...)`: `pine:request` / `runtime:request` | bar-by-bar lane: each call compiles its own copy, in which a parameter handed a value fixed for the whole run IS that value | no new rule: bar for bar the request written out in full (same timeframe, weekly, later listing, forming bar, missing session), and SPY's own change computed by hand. `runtime/__tests__/requestThroughParameter.test.js` |
| a request INSIDE a function drew another function's window (silent, found on the way) | the request's own windows and carried built-ins are planned as the main program's | hand-computed averages. `runtime/__tests__/requestRegionOwner.test.js` |
| `for [k, v] in <map>`: `runtime:loop` | walked in insertion order over the map's own keys and values | **captured**: `vw-w6-forin-map-rddt-1d-2026-11-16`, every row equal. `vendorHarness.forInMap.test.js` |
| `ta.correlation` over a value the run computes: `runtime:call-undeclared-builtin-state` (the hidden cause of the whole script's refusal) | the formula lane's own expansion, 0 where a series does not vary | **captured**: `vw-bi-correlation-{v4,v6}-spy-1d-2026-11-19`, five rows equal on all 8,511 bars. `vendorHarness.correlationRuntime.test.js` |
| `syminfo.ticker(symbol)` as a function | the text after the exchange prefix, for a plain symbol fixed before the first bar | documented, NOT measured (Q-SHM-2) |
| `array.mode` | the most frequent value, the smallest of a tie | documented, NOT measured (Q-SHM-1); `na` elements and an empty array stop by name |
| the member read the formula lane's reason although the bar-by-bar lane stopped somewhere else | `builder/memberPane/decisiveReason.js` | words only: guard, verdict and `runtimeDeclined` are unchanged |

The whole script's table and line are checked against correlations computed in the rail from the four symbols' bars:
`builder/memberPane/correlationBoard.test.js`.

## 2. What still keeps the map and matrix scripts off a member's chart

`api/data/pine_runtime_allowlist.json` admits a script to the bar-by-bar lane by the parts of Pine it uses. It has NO row
for `collections:map` or `collections:matrix`, so in production (capability admission on) a script that uses a map or a
matrix is held before it is tried, the correlation board included. A row needs two TradingView captures with the
runtime pane on, from two scripts, one of them a community script (`rollout_gate.pine_capability_admission`). This change
holds one probe capture for maps and none that qualifies for matrices, so it adds no row. Until then the member reads
which part waits ("it uses maps and matrices, which UCT has not yet compared with TradingView's own charts ...").
A request to another symbol is admitted on closed bars only (`closed-bar-history`), as before.

## 3. Refused by name, on purpose

A symbol that changes from bar to bar, on a loop's pass or through a `var`; a chart price handed in as the requested value;
a map changed while it is walked (in the body, through a second name, in a function); `for v in <map>`; a walk over a matrix.
A table with merged cells beside a plain formula line keeps the formula lane's table (`runHalfObjectRail.js`, unchanged).

## 4. Left as they were, and said

* The formula lane answers `na`, not 0, for `ta.correlation` of two series when one does not vary in its window.
  TradingView gives 0 (row C5). Changing it would change a value drawn today, so it is reported here and not changed.
* On the bar-by-bar lane a symbol setting stays at the author's default, and the member is told so (an existing rule).

## 5. Mutation proof

`ci/mutants/pine-symbol-helper-map-loop.json`, 21 mutants, each red on its rail:
`python tools/ci_mutant_runner.py --manifest ci/mutants/pine-symbol-helper-map-loop.json --out <file>`.

## 6. The committed corpus, before (master `1776efcb7`) and after, through the member door

266 scripts, both flags on, every script allowed: drawn 133 before, 134 after. No script stopped drawing; no column and no
drawing of a script that drew before changed.

* `camarilla-screener__UsBJPF3MkA`: refused before, drawn now. Its shared function's request site, which no call reaches,
  stopped the whole script. It now draws its ten name labels; its ten plots are coloured by BINANCE symbols our store does
  not hold, and each is named as not drawn.
* `liquidity-heatmap-nephew-sam`: drawn before and after, the same picture; only the recorded reason its run half declined.
* `banknifty-mcclellan-oscillator`, `multi-timeframe-trend-indicator`, `heat-map-seasons`, `mtf-watchlist-charts-anan`,
  `ad-line-of-sp-sectors`: refused before and after; the bar-by-bar lane now gets past the request inside a function and
  stops at the next wall.
* 68 scripts refused before and after, with the same guard, read a different sentence (`decisiveReason.js`).

The bar-by-bar lane's reason stands in for the formula lane's (53): `72s-strategy-adaptive-hull-moving-average-pt1__58ujcjLFIt`, `asianrange-and-killzones__ef41eb5ad6`, `atr-god-strategy-by-tradesmart__4369755a29`, `auto-harmonic-patterns-open-source__ca6022754b`, `blackflag-fts__GdkmXaTINI`, `boom-hunter-entry-point-screener-alerts__0fc5982548`, `breaks-and-retests-hg__ddba061af8`, `camarilla__jw9faob08r`, `candelacharts-equal-highslows-eqheql__4485a6c447`, `correlation-matrix__dzN3DMCFJL`, `delta-imbalance-map-joat__b80f337fb3`, `double-topbottom-ultimate-os__bd013ff4f5`, `elliot-wave-detector-pro__ce1cc9553e`, `footprint-iq-pro-tradingiq__3b96428a77`, `higher-time-frame-fair-value-gap-zeroherotrading__202f1347b8`, `ict-turtle-soup-flux-charts__053c3e6056`, `inside-bar-strategy-w-sl__b39f395d5d`, `ipda-standard-deviations-dexterlab-x-tfo-x-toodegrees__7366c2d2c0`, `liquidity-levels-sonarlab__bba13c46c4`, `machine-learning-logistic-regression-v3__TDlqz0q9TN`, `market-sessions-and-volume-profile-by-leviathan__c85c28c18a`, `market-structure-break-order-block__3a1fb6197f`, `market-structure-inducements-ict-tradinfinder-choch-bos-sweeps__7569f1043e`, `market-structure-trend-targets-chartprime__d3c06abad6`, `mgi-levels-suite__285168ddfb`, `moving-averages-as-support-resistance-mtf__gcBksfRvvy`, `mtf-watchlist-charts-anan__3453680ea1`, `neural-network-buy-and-sell-signals__fbbb11d0c7`, `one-indicator-multiple-max-40-checked-symbols-and-quotinfinitequot-num__015bb66e64`, `optimized-trend-tracker__ZhWiFvtpwE`, `power-of-3-ict-01-tradingfinder-amd-ict-smc-accumulations__c8dd500862`, `previous-day-high-and-low-separators-dailyweekly__0ef3e35a9d`, `relative-volume-at-time__gei8CBKbc5`, `renderingnature-smc-reversal-engine-v71__f8734584d9`, `smart-money-breakouts-chartprime__ea79c79a67`, `smart-money-volume-activity-algoalpha__699c36ad31`, `smc-structures-and-multi-timeframe-fvg-ma-py__fd50b245b6`, `smt-divergence-ict-killzones__c932d56665`, `supply-demand-mtf-flux-charts__7fb4bff229`, `support-and-resistance-logistic-regression-flux-charts__9d844269d6`, `support-and-resistance__c4792aabd0`, `support-resistance-mtf-flux-charts__dd04862677`, `tehthomas-aligned-timeframe-fair-value-gaps__f843e207ca`, `trend-levels-chartprime__90a5bf4ab1`, `trend-line-harrybot__vMv5yOQxcA`, `trendlinesample__61d59f90bc`, `volume-delta-hapharmonic__d5748870fd`, `volume-delta-oi-delta-kioseff-trading__9056fd6b37`, `volume-open-interest-footprint-by-leviathan__f84b8fc7c4`, `volume-profile-auto-line-v2__b0e947fd20`, `volume-profile-bar-magnified-order-blocks-jacobmagleby__3b3ebba156`, `volume-profile-v054beta__PNSKf75832`, `volumized-order-blocks-flux-charts__1675b2b8e3`.

Both reasons are given (15): `3-level-zigzag-semafor__3078`, `ad-line-of-sp-sectors__af306a4359`, `anchored-vwap-pinch-handoff-intervals-and-signals__2174489a80`, `heikin-ashi-true-strength-index-and-optimized-trend-tracker-erebor__f91c76bdec`, `ict-institutional-order-flow-fadi__25d4834579`, `linear-regression-channel-breakout-strategy__3a1cf28800`, `market-profile-with-tpo__b2b119d8ab`, `mtf-key-levels-support-and-resistance__29f470a089`, `multiple-mtf-moving-average-xdecow__aArjfk9ShG`, `open-interest-profile-fixed-range-by-leviathan__875691ab51`, `open-interest-suite-aggregated-by-leviathan__44b150b3df`, `smart-money-concepts-by-welotrades__0bff41a2e5`, `smarter-snr__ac98ab25d5`, `strong-start-rvol-dashboard__36140b1cbe`, `swing-points-and-liquidity-by-leviathan__919c1fd9c6`.

`corpus/reference` holds 538 metadata records and no script text, so there is nothing in it this tree can run.

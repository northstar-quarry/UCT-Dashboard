# `method-def` admission: graded at engine 115, and ADMITTED (2026-12-18)

Ask (owner, in session, 2026-12-17/18): the Create Indicator gating set's one ask that fails on every drive
(`lane_specific-D003`) is a Pine script that declares its own `method`. Find why it is refused and fix it.

Base: `origin/master` at engine 115 (PR #5353). Branch `feat/admit-method-def`.

## 1. The answer

- **The runtime lane already runs arrays, maps, matrices, user types and a script's own methods.** A member saw
  `pine:collection` / `pine:type` because the capability `method-def` was not in the registry
  (`api/data/pine_runtime_allowlist.json`), so the door fell back to the host lane and printed the host guard.
- **The rule is met at engine 115: 3 captures, 2 distinct scripts, one community, each drawn by the runtime lane and
  graded MATCH runtime-on.**

| capture | script | community | runtime-on | what it witnesses |
|---|---|---|---|---|
| `vw-method-def-runtime-rddt-1d-2026-12-17` | UCTPROBE_VW_METHOD_DEF_RUNTIME | no | MATCH, 5 of 5 items, 689 bars | two methods on a `var` user type whose state carries across bars: a running total of close, its mean, a count |
| `vw-method-def-runtime-spy-1d-2026-12-17` | the same | no | MATCH, 5 of 5 items, 8,530 bars | the same, on a second symbol |
| `volatility-trend-score-backquant-rddt-1d-2026-11-14` | Volatility Trend Score [BackQuant] | yes | MATCH, 9 of 9 items, 666 bars | a community script declaring a method, its candle series included |

- **The probe is a real witness.** A run that ignored the method bodies could not draw M01 (the running total), M02
  (its mean) or M03 (the count): each is the method's own arithmetic on state the type holds across bars.
- **The community capture was INCONCLUSIVE until engine 115**: four of its nine items are a `plotcandle` with
  `force_overlay = true` from a script that is not an overlay, which the door withheld by name. Engine 115 draws it
  on the price chart (PR #5353), and the capture grades MATCH on every item.

## 2. How the captures were taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3`. Signed in already; no sign-in was needed. 2026-12-17, after the close.
- `batch_capture.py --self-check` 17/17 PASS; `recon` read `studies: []` before the run.
- `evidence_engine.py manifest --only vw-method-def-runtime@NYSE:RDDT@D --only vw-method-def-runtime@AMEX:SPY@D`
  (queue rows Q-MD-2a, Q-MD-2b), then `batch_capture.py run --channel chrome`: 2/2 CAPTURED, each `cleanup.ok`.
- Each capture's compiled script redacted (`redact_capture.mjs`), then promoted with packet `8aa66ff78a8c`.

## 3. The snapshot regeneration (engine 98 -> 115) and what it named

`regenerate_snapshots.py --store <exact production store> --lane both`. No MATCH was lost on either lane.

| named by the rails | what was done |
|---|---|
| `poor-man039s-volume-profile` (admitted by `request-other`): both 2026-11-15 captures DIVERGE on both lanes, its lines one bar left of TradingView's (x 665 against 666, 42 of 44 positions) | killed on the runtime lane by source hash; listed on the host lane (`host_divergence.py --write`) |
| `vw-cf-const-fold-2` SPY: drawn by the runtime lane and DIVERGE (constant-folding residuals at 1e-18) | killed by source hash (REACH stop), as `vw-cf-const-fold` was at engine 92 |
| `rs-syminfo-industry`, `vw-fn-global-window-v5`: production DIVERGE with a drawn difference | listed on the host lane by the derivation (`host_divergence.py --write`: 41 -> 44) |
| `volatility-coil-edge-bullbyte` kill: its evidence capture (RDDT 11-17) now grades MATCH | NOT lifted: its `liftWhen` also names the SPY capture, which is withheld by name and INCONCLUSIVE. Evidence restated to that capture; an owner ruling may lift it on the two RDDT captures |
| `rs-rating-fred6724-m-nvda-1m-2026-11-18`: named as a served DIVERGE, now MATCH_SUBSTITUTED | removed from `SERVED_BY_OWN_SHA` |
| REACH | re-derived in the tool's three steps with `method-def` admitted and the kills above |

## 4. What it changes for members

A Pine script that declares a `method`, and uses nothing else outside the registry, is drawn by the runtime lane.
Of the committed corpus, ten scripts were blocked by `method-def` alone; each still has to pass the lane's own
build (several stop at another named runtime gap).

# The capture-gated walls with the most census rows: five captured (2026-12-11)

Captured 2026-12-11 11:16-11:26 CT, during the regular session, so the newest bar is forming in every capture.
Evidence only: no engine code changed and nothing is pinned. Lifting each refusal is the engine owner's step.

## How the items were chosen

census10b (`c10b/un`, 8 shards, 5,379 distinct rows, 3,900 not clean) was read for **counts only**: a not-clean row
counts once per wall family, at any peel step, when the wall's own sentence names a missing capture. Ranked:

| family (refusal) | rows | capture-gated? | here |
|---|---|---|---|
| `lower-tf:store-unmeasured` | ~80 | no: ruled a data question (Q-REQ-LTF, "the DATA is not ours to serve") | — |
| `runtime:function-global-state` (W13 / W14) | 37 | **yes**, Q-FGS-2a/2b, Q-FGS-3a/3b, never captured | **1** |
| `lower-tf:unwitnessed` (`1`: 17, `30`: 10, below a D chart) | 27 | **already captured** 2026-10-02 (`vw-lower-tf-1-30-spy-1d`, `vw-bar-counters-spy-30/-1`); `lowerTf.js` LOWER_TF_CODE_WITNESS[1/30] is still null, so this is engine wiring | told the engine agent |
| per-tick builtin (`barstate.isnew`) | 21 | no: RULING-0927 | — |
| `pine:bool-na-unwitnessed` | 20 | no: TradingView's answer is known, and the lane holds `na` as false | — |
| `runtime:udt-method` (W6-U1) | 20 | **yes**, the repaired split probes, never captured | **2** |
| `runtime:loop`, a v6 `for` bound moved by its body (Q-A1) | 16 | **yes**, `vw-v6-for-bound`, never captured | **3** |
| `runtime:enum` (`na` enum, W6-E1) | 12 | **already captured** (`vw-w6-enum-spy-1d-2026-11-16`); ENUM_NA still names W6-E1 | told the engine agent |
| per-bar shape colour | 12 | no: the lane does not carry it yet | — |
| v1-v4 candle colour rules, and a candle colour left to its default | 9 + 2 | **yes**, no probe existed; ours: `vw-candle-v4-colours.pine` | **4** |
| v1-v3 `highestbars` / `lowestbars` sign (Q-HS2) | 5 | v3 captured; the **v2 / v1** variants its header asks for were owed | **5** |

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3`, `batch_capture.py run` (default 30 s throttle) under `heavy_lock.py`. 12/12 CAPTURED.
- The fresh-load verify read **`studies: []`** but the symbol **AMEX:SPY 1D** where NYSE:RDDT was expected. The symbol
  change autosaves and the restore does not, as noted 2026-12-10. This was not repaired, because a repair is a save.
- Redacted (`redact_capture.mjs`: 12 redacted), `verify_capture.mjs` PASS 12/12, and `--check` finds 0 files carrying
  the compiled script.
- Probes: `vw-fn-global-window(.pine, -v5)`, `vw-w6-receivers-get-float / -get-int / -pick-int` and `vw-v6-for-bound`
  as committed (the v5 file's sha256 `7e7ce17a…` is the one its queue doc names). `vw-candle-v4-colours.pine` is new
  and ours. `vw-hs2-v2-highestbars` / `-v1-` are the committed v3 file with its version line changed or removed, as
  its header instructs, plus the title.

## Answers

### 1. U-FGS, a global read inside a function (Q-FGS-2a/2b, 3a/3b; RDDT 685 and SPY 8,526 bars)

Every row was checked against both candidate readings on every bar of both symbols:

| row | TradingView | the other reading |
|---|---|---|
| W02 `ta.sma(h, 3)`, even calls | **over CALLS** 341/341, 4261/4261 | over bars 0/342, 13/4262 |
| W04 `ta.lowest(h, 5)`, even calls | **over CALLS** 339/339, 4259/4259 | over bars 127/341 |
| W06 / V02 `ta.change(g)`, even calls | **2 (per call)** on every call | 1 per bar: 0 |
| W08 / V04 `g[1]` in an `if` of the body | **the previous CALL's g** 324/324, 4471/4471 | previous block run: 151/324 |
| W09a/b `g[1]` / `g[2]` in switch arms | g[1], g[2] on every bar | |
| W12b `ta.change(g)`, second call site every 3rd bar | **3: one ring per call site** | 1: 0 |
| **W13** `h[1]`, plain global, even calls | **the previous CALL's h** 342/342, 4262/4262 | previous bar 3/342, 32/4262 |
| **W14** `pv[1]`, pure global, even calls | **the previous CALL's pv**: on every bar where the two readings differ, 34/34 and 524/524 | 0 |
| V01 (v5) `g[1]`, even calls | the previous CALL's g, 342/342 and 4262/4262 | 0 |
| V03 (v5) `bar_index % 2 == 0 and ta.change(g) == 1` | 1 on every even bar: v5 runs `ta.change` right of `and` on **every** call | |

The rule: a global read inside a function is the value **at each call**, and its history and every window run over
that call site's own calls. This is the same rule `vw-udt-fn-global-history` read for G05, now also for plain and
pure globals (W13 / W14, the rows `runtime:function-global-state` refuses), for windows, and for block reads.

### 2. W6-U1, receiver types (AMEX:SPY 1D, all three compile)

- U03: a user `method get(array<float>, int)` beside the built-in, called on an `array<float>`: **99, the user method**.
- U04: the same method called on an **`array<int>`**: it compiles and answers **99**. The `array<int>` receiver is
  accepted for the user's `array<float>` method, and the user method still beats the built-in `get`.
- U08: overloads `pick(array<float>)` / `pick(array<string>)` called on an `array<int>`: it compiles and answers
  **1, the `array<float>` overload**.

### 3. Q-A1, a Pine v6 `for` whose body moves its own bound (AMEX:SPY 1D, the same on every bar)

| row | read once / re-read | TradingView |
|---|---|---|
| L02 the name bound grows | 4 / 6 | **6** |
| L03 the array bound grows | 2 / 6 | **6** |
| L04 the bound shrinks below the counter | 4 / 1 | **1** |
| L05 counting down | 6 / 3 | **3** |
| L06 the `by` step | 10 / 4 | **10: the step is NOT re-read** |

So v6 re-reads the `to` bound before every pass, in every direction, but reads the `by` step once.

### 4. v4 `plotcandle` / `plotbar` colours (`vw-candle-v4-colours`, RDDT and SPY identical)

From `study.ohlcPlotState`, the palettes, and the colorer column on every bar:

- No colour argument (K1): body **#2962FF**, wick **#737375**, border **#000000**. For `plotbar` (B1): **#2962FF**.
- Constants (K2) are carried as written: `color.orange` #FF9800, `color.purple` #9C27B0, `color.teal` #00897B.
- A per-bar body colour (K3) and a per-bar `plotbar` colour (B2) are a colorer column whose palette index equals
  (close >= open ? 0 : 1) on **every** bar of both symbols. The palette is the v4 constants `color.green` **#4CAF50** and
  `color.red` **#FF5252**; v5+'s red is #F23645. The unwritten wick and border keep #737375 / #000000.
- `color.new(color.blue, 60)` (K4) is **rgba(33,150,243,0.4)**: v4's `color.blue` is #2196F3 (v5+: #2962FF), and
  the colour carries its own alpha 0.4.

### 5. Q-HS2, the v1-v3 `highestbars` / `lowestbars` sign (AMEX:SPY 1D)

v2 and v1 (no version line) are **identical to the committed v3 capture on all 8,504 common bars**: 0 on the extreme
bar, then -1, -2, …, never positive. So v1-v3 use the same negative sign as the v4 reference states.

## Not covered

Per-bar shape colour; `ta.*` calls inside a function called from inside a loop; a candle's own `transp` argument in v4.

# BG-STATE: a `bgcolor` whose colour reads `var` / `:=` state (2026-12-11)

Captured 2026-12-11 09:37-09:39 CT, during the regular session. Evidence only: no engine code changed. The probe is
the engine agent's `vw-bgcolor-state.pine` (ours, from the MK-LOOK branch), copied byte-identical (sha256
`7164fbe2d4e32ff9cba1a4098db7cbbaa68a74984165b7ca229901826beecd61`).

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3` ("no studies"). It was already signed in. `batch_capture.py run`, default 30 s throttle, through
  `heavy_lock.py`. 2/2 CAPTURED. The fresh-load verify after the batch read NYSE:RDDT 1D, `studies: []`.
- `vw-bgcolor-state-rddt-1d-2026-12-11` covers NYSE:RDDT 1D from the 2024-03-21 listing, 685 bars.
  `vw-bgcolor-state-spy-1d-2026-12-11` covers AMEX:SPY 1D from the 1993 listing, 8526 bars. Both have
  `startsAtBar0`.
- ⚠️ Both were taken in session, so `newestBarIsForming: true`: the newest bar is a forming bar.
- Redacted (`redact_capture.mjs`: 2 redacted) and re-verified (`verify_capture.mjs` PASS 2/2; `--check`: 0 files carry
  the compiled script).

## How a bgcolor reads in the capture

A `bgcolor` is a plot of `plottype: "bg_colorer"`. Its value on a bar is the colour packed as an unsigned
**0xAABBGGRR** integer. For example `0x264536f2` is `#F23645` with alpha 0x26. `na` (paints nothing) is `null`.

## Answers (every bar of both captures, 0 mismatches against the reading below)

A model of the three rows was recomputed from the captured bars (SMA 20, `ta.highest(high, 20)`, crossover and
crossunder of close and the SMA). It equals TradingView's colour on **all 685 RDDT bars and all 8526 SPY bars**,
and so do the `S_up` / `S_since` plots.

- **B1, the `var` trend flag.** The colour follows the flag set by the bar's own close against the SMA, and holds when
  `close == sma`. Before the SMA exists (bars 0-18) the comparisons are false, so the flag keeps its `var` start
  `false`: B1 paints **red** from bar 0, never `na`. Green is `#4CAF50` and red is `#F23645`. Both are at
  transparency 85, which is **alpha 38**.
- **B2, the fade by computed transparency.** `color.new(color.blue, 60 + since * 8)` gives alpha 102, 82, 61, 41, 20
  for `since` 0 to 4. That is **alpha = round(255 x (1 - transparency / 100))**, rounded to nearest: 81.6 gives 82,
  40.8 gives 41, 20.4 gives 20. B3's transparency 70 gives 76.5, which becomes **77**, so a half rounds up.
  `color.blue` is `#2962FF`. On bar 0 `since` is already **1**, not 0: `ta.highest` is `na` for 19 bars, so
  `high >= na` is false and the `var` 0 is incremented. B2 therefore paints bars 0-3 (since 1-4) and then `na` until
  the first 20-bar high.
- **B3, the `:=` latch.** It is `na` (nothing painted) until the first crossover. From that bar it is `#FF9800` at
  alpha 77 on every bar until a crossunder sets it back to `na`. It holds across bars where neither event happens.
  The latch reads the persisted `var color`, not a per-bar expression.

## Not covered

A bgcolor with `offset`; a colour from `color.rgb` with a fractional transparency; `bgcolor` in a non-overlay pane.

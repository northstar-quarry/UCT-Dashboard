# Wired: the v1-v3 bars sign (Q-HS2), a versionless Pine source is v1, and v4 candles (2026-12-11)

This is the capture agent's share of the engine wiring, agreed with the engine agent. It edits `pine.js` and
`memberPaneDefinition.js` only. `scriptEngineVersion.js` is untouched: the engine agent folds the note into its
NUMBER PENDING entry. The captures are `docs/pine/evidence/2026-12-11-capture-gated-top5/EVIDENCE.md`, items 4 and 5.

## ⭐⭐ The rule: a versionless PINE source is Pine v1 (coordinator ruling, owner-delegated, 2026-12-11)

- A source that comes in through a **Pine path** (a paste, a Pine import, the Pine lane, the census) with **no
  `//@version` line** is **Pine v1**, as TradingView runs it. The engine already tells such a source apart:
  it declares itself Pine with `study(` or `strategy(` (`pine.js::pineV1Declared`, carried as `Resolver.pineV1`).
- **UCT's own formula box** (UCT's formula language: no `//@version`, no Pine declaration, `pineVersion` null) is
  **not Pine** and keeps UCT's semantics. v1 is never inferred there.
- Applied here to the bars sign: `pine.js::barsSignVersion(name, pineVersion, pineV1)` reads such a source as v1 for
  `highestbars` / `lowestbars` only. Other bare v1-v4 names keep their own rules: they are re-routed only by a stated
  version.

## Q-HS2: the v1-v3 bare `highestbars` / `lowestbars` sign

- TradingView: v1 (no version line), v2 and v3 read 0 on the extreme bar, then -1, -2, …, the v4 sign, on all
  8,504 common bars of AMEX:SPY 1D.
- `pine.js::LEGACY_BARS_SIGN_WITNESS` names the capture for each of v1, v2 and v3. `legacyBarsSignUnstated` now
  refuses only a version no capture names. Every witnessed version takes the v4 re-route (`-highestbars`).
- Graded by the vendor harness on both lanes, before the versionless ruling: v2 and v3 MATCH on every bar. Graded on
  the production lane after the ruling: v1, v2 and v3 MATCH on every bar (rail
  `__tests__/vendorHarness/hs2LegacyBarsSign.test.js`).
- ⏳ The runtime lane's `windowTarget` (`pineRuntimeFrontend.js`, the engine agent's file) asks
  `legacyBarsSignUnstated` / `pineNamespacedName` with `pineVersion`. For a versionless Pine source to take v1 there
  too, it should ask `barsSignVersion(name, pineVersion, pineV1)`. That hunk is handed to the engine agent's batch.

## v4 `plotcandle` / `plotbar`

- `memberPaneDefinition.js::candleRule` now serves v4 (it served v5+ only). A v4 candle or bar carries the colours
  it writes, through the v4 palette, opaque.
- Graded by the vendor harness on both lanes (`vw-candle-v4-colours-{rddt,spy}-1d`): every price and every WRITTEN
  colour MATCHes, including K2's constant body / wick / border and B2's per-bar `plotbar` colour.
- A colour the call does not write stays **withheld by name** ("TradingView's default for it is not captured"). The
  v4 defaults are captured (body / bar #2962FF, wick #737375, border #000000), but carrying a constant default
  needs a constant colour on both lanes. The engine agent takes that, after lower-tf and enum.

## Engine note (for the engine agent's NUMBER PENDING entry)

"Q-HS2: v1-v3 bare highestbars/lowestbars take the v4 (negative) sign, witnessed by
vw-hs2-v{1,2,3}-highestbars-spy-1d (MATCH every bar); a versionless Pine-path source (declares study(/strategy()) is
v1 for that sign, the formula box is not; v4 plotcandle/plotbar served when every colour is written
(vw-candle-v4-colours-{rddt,spy}-1d, written colours MATCH); a colour left to its default stays withheld."

Snapshot rows that move at the next regeneration: `vw-hs2-v3-highestbars-spy-1d-2026-11-16` goes from
INCONCLUSIVE (refused) to MATCH.

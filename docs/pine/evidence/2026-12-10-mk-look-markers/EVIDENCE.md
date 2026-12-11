# MK-LOOK (W9-MK1): how TradingView draws a strategy's trade markers

Date: 2026-12-10, ~17:20-17:35 CT. Base: origin/master `4a7358d711`. Evidence and tooling only: no engine code changed,
`brokerPins.json` untouched (pinning `MARKER_RULE` is the engine owner's step).

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3`. Signed in, no sign-in needed. `batch_capture.py run` (default 30 s throttle), 3/3 CAPTURED, every
  `cleanup.ok` true, fresh-load verify `studies: []` (AMEX:SPY 1D) after the run.
- `tv_capture.js` now records `provenance.markers` (`uct.strategy-markers-capture/v1`) on every strategy capture
  (`readStrategyMarkers`). Where it reads: the strategy source's `_strategyOrdersPaneView`. Its `_updateImpl()` turns
  `ordersData()` (= `_reportData.filledOrders`) into `_items.{entryBuy, entrySell, exit}`, one item per filled order:
  `{orderPoint, pricePoint, label, qty, pos, type}`. The live view keeps only orders on VISIBLE bars and writes
  pixels, so the tool runs TradingView's own `_updateImpl` on a stand-in receiver: every loaded bar visible
  (x = model bar index), price scale y = -k*price, run at k = 1 and k = 2. The arrow tip's price is y1 - y2, the
  stacking offset (pixels) is y1 + price. The palette is read off the renderer `_strategyOrdersRenderer()` builds
  (constructed, never drawn). The live view, the study and the chart are never written.
- Each fill is matched back to its `filledOrders` row (same bar, same fill price, next item of its bucket); any
  unmatched or left-over item refuses the whole read by name.
- Captures were redacted (`redact_capture.mjs`) and re-verified (`verify_capture.mjs`: PASS 3/3).

| capture | script | what it covers |
|---|---|---|
| `w9-mk1-markers-rddt-1d-2026-12-10.json` | `w9-mk1-markers.pine` (unchanged, gradeMethod a) | 41 markers: long entries `L` and `strategy.close("L")` exits only |
| `mk-look-markers-all-rddt-1d-2026-12-10.json` | `mk-look-markers-all.pine` (new, ours) | long entry qty 1500, exit with id, short entry, exit with comment, `strategy.close`, a one-bar reversal, `strategy.close_all`, two exits filling on one bar |
| `mk-look-markers-all-pooc-rddt-1d-2026-12-10.json` | `mk-look-markers-all-pooc.pine` | the same with `process_orders_on_close = true` |

`w9-mk1-markers.pine` covers only long entries and `strategy.close`, so `mk-look-markers-all.pine` was written to cover
the other order kinds.

## What TradingView draws (mk-look-markers-all, RDDT 1D; white chart background)

| order | bucket | arrow | fill colour | arrow tip | text (nearest the arrow first) |
|---|---|---|---|---|---|
| `strategy.entry("Long1", long, qty=1500)` | entryBuy | up, below the bar | `#2962FF` | bar LOW, 11 px below | `Long1` / `+1500` |
| `strategy.exit("XL", "Long1", limit)` (id, no comment) | exit | down, above the bar, + 2 px base bar | `#D500F9` | bar HIGH, 11 px above | `XL` / `-1500` |
| `strategy.entry("Short1", short)` | entrySell | down, above the bar | `#FF1744` | bar HIGH | `Short1` / `-1` |
| `strategy.exit("XS", "Short1", comment="cover-cmt")` | exit | up, below the bar, + base bar | `#D500F9` | bar LOW | `cover-cmt` / `+1` |
| `strategy.close("Long2")` | exit | down, above the bar, + base bar | `#D500F9` | bar HIGH | `Close entry(s) order Long2` / `-1` |
| `strategy.entry("Short2", short)` while long 1 (reversal) | entrySell | down, above the bar | `#FF1744` | bar HIGH | `Short2` / `-2` (ONE marker) |
| `strategy.close_all()` | exit | up, below the bar, + base bar | `#D500F9` | bar LOW | `Close position order` / `+1` |
| `strategy.exit("XA", qty=1)` and `strategy.exit("XB", comment="xb-cmt")`, same bar | exit, exit | two arrows, same side | `#D500F9` | bar HIGH; the second 61 px further out | `XA` / `-1`, `xb-cmt` / `-1` |

The rules, from the numbers and the view's own code:

- **One marker per filled order** (`filledOrders` row). A reversal is ONE order (`q` 2), so one marker, an entry
  marker labelled with the entry's id and the summed size. Two orders on one bar and side are two markers: the second
  is pushed away from the bar by the first marker's height (arrow vMargin 11 + height 15 + base bar 2 + text 33 = 61 px).
- **Shape**: by side: buy = up arrow below the bar, sell = down arrow above the bar. Arrow 10 px wide, 15 px tall
  (tail 2 x 10 px). An EXIT arrow carries a 2 px bar across its base. A second, small 5 px triangle marks the fill
  price beside the bar.
- **Colour**: entry buy `#2962FF`, entry sell `#FF1744`, every exit `#D500F9` (whatever its side). Outline: the chart
  background colour. Text: `#000000` on this (light) background; TradingView swaps to a dark-background label colour
  by the background's brightness (not read here).
- **Place**: the arrow tip sits at the bar's LOW (buy) or HIGH (sell), 11 px beyond it, never at the fill price.
- **Text**: line 1 the order's comment `c` (its comment, else its id; `strategy.close` = `Close entry(s) order <id>`,
  `close_all` = `Close position order`), line 2 the signed size (`+1500`, no thousands separator). 12 px font, line
  spacing 2, stroked with the background colour. Below the bar: label then qty, top to bottom; ABOVE the bar the
  qty is the top line and the label is nearest the arrow.
- **Hidden text**: Properties `strategy.orders.{visible, showLabels, showQty}`; and both lines are hidden when
  `barSpacing < 10` and `10 * markers * 2 > pane width`. w9-mk1 (41 markers, bar spacing 2.5) reads `liveLabelQty
  [false, false]`: on the default zoom TradingView shows arrows only.
- `process_orders_on_close = true`: same look, markers on the signal bar (the close fill), e.g. Long1 2024-05-03
  instead of 2024-05-06.

## Against `tradeMarkers.js::MARKER_LOOK_HYPOTHESES`

| hypothesis | TradingView | verdict |
|---|---|---|
| MK-H-FILL one marker per fill | one per filled ORDER; a reversal is one order, one marker of summed size | holds if the record keeps a reversal as one fill |
| MK-H-GROUP one label per bar and side | separate markers, stacked 61 px apart | **contradicted** |
| MK-H-SHAPE buy up, sell down | yes, plus a 2 px base bar on exits and a 5 px fill-price triangle | holds, incomplete |
| MK-H-COLOUR `#2962FF` / `#F23645` / `#9C27B0` | `#2962FF` / `#FF1744` / `#D500F9` | **contradicted** (sell and exit) |
| MK-H-TEXT `<comment, else id>\n<+-qty>` | yes below the bar; above the bar the qty line is on top | **contradicted** for markers above the bar |
| MK-H-QTY `String(qty)` | `+1500` (sign always shown, no separator; sizes up to 1500 seen) | holds |
| MK-H-PLACE at the fill price | the bar's low / high, 11 px out; the fill price is the small triangle | **contradicted** |
| MK-H-SIZE `small` | fixed pixels: 10 x 15 px arrow, 12 px text | **contradicted** (no label size) |

Not covered: the label colour on a dark background; limit and stop entries; sizes over 1500.

Today's grade: `w9-mk1-markers-rddt-1d-2026-12-10` MATCH step 8 (as the 2026-11-16 capture); the two `mk-look`
captures are fact captures (gradeMethod none: INCONCLUSIVE by design, they exist for `provenance.markers`).

# MK-LOOK-2 (Q-S1d): which of two same-side orders on one bar, at one price, fills first (2026-12-11)

Captured 2026-12-11 ~10:07 CT, during the regular session. Evidence only: no engine code changed and nothing is
pinned. Pinning is the engine owner's step.

## Why

`mk-look-markers-all` fills XA, then XB, in placement order. `w9-x2-partial` fills P2 before P1, although P1 was
placed first. Several rules could explain that: placement order, id order, entry vs exit, qty, exit type, or level.
The probe `mk2-fill-order.pine` (ours, hand-written) separates them in 14 scenarios.

Each scenario starts with a fresh long of 4 shares (2 in S12/S13). Two orders are placed on one bar, in the order the
source writes them. Every level is already through the market (a sell limit of 1 or 2, or a sell stop of 1e6), so
both orders fill at the next bar's open, at one price.

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3` ("no studies"). It was already signed in. `batch_capture.py run`, default throttle, through
  `heavy_lock.py`. 1/1 CAPTURED. The fresh-load verify read `studies: []`.
- NYSE:RDDT 1D from the listing. gradeMethod `none`: this is a fact capture, like the `mk-look` captures, and is
  INCONCLUSIVE by design. Its verdict exercises no broker rule, so it cannot move a pin. Report status `ok` and
  `provenance.markers` status `ok`, 41 fills.
- Redacted (`redact_capture.mjs`) and re-verified (`verify_capture.mjs` PASS 1/1).

## Answers (`filledOrders` order on the fill bar; each fill is at the bar's open)

| scenario | placed (in order) | TradingView fills | rule it separates |
|---|---|---|---|
| S0 | A limit 1 qty 2, B limit 1 qty 2 | A, B | placement = id order |
| S1 | B, then A (same) | **B, A** | placement, not id order |
| S2 | A qty 1, B qty 3 | A 1, B 3 | not smaller qty first |
| S3 | A qty 3, B qty 1 | A 3, B 1 | not larger qty first |
| S4 | A limit **1**, B limit **2** | **B, A** | the higher sell level first, against placement |
| S5 | A limit **2**, B limit **1** | A, B | the higher sell level first |
| S6 | A plain limit, B limit + stop 0.5 | A, B | a bracket does not move it |
| S7 | A limit + stop 0.5, B plain limit | A, B | " |
| S8 | A **stop** 1e6, B limit 1 | A (STOP), B | |
| S9 | A limit 1, B **stop** 1e6 | **B (STOP), A** | the stop first, against placement |
| S10 | A qty_percent 50, B qty_percent 100 | A 2, B 2 | placement |
| S11 | A qty_percent 100, B qty_percent 50 | **A 4, and B fills nothing** | placement; `qty_percent` is of the entry's qty |
| S12 | exit A (sell 2, limit 1), then a market `strategy.entry` short of 1 | **only the entry: one sell of 3** (a reversal); A fills nothing | the market entry first, against placement |
| S13 | the market short entry first, then exit A | the entry, a sell of 3; A fills nothing | " |

What the answers support:

- **Same side, same kind and level: placement order.** Id order, qty, `qty_percent` and a bracket's stop leg change
  nothing.
- **Different levels on one side: the higher SELL level fills first** (S4/S5), whatever the placement. This explains
  `w9-x2-partial`: P2 (profit 500) has a higher limit than P1 (profit 200), and both fill at a gap open, so P2 fills
  first. It matches a path that comes down from above through the levels to the open. Only sells were witnessed; for
  buys the mirror (lower level first) is a hypothesis.
- **A stop exit before a limit exit** (S8/S9) holds in both placements. In this probe the stop's level (1e6) is also
  the higher one, so "stops first" and "higher level first" are **not separated** here.
- **A market entry before a limit exit on the same side** (S12/S13): the entry reverses the position and the exit is
  left with nothing. This is consistent with "market orders before price orders" (and with Q-S1d's close, a market
  exit, filling before the entry in `s1q-q-s1d-close-and-enter`). Entry vs exit as such is **not separated** from
  market vs limit.

Markers: every pair is two markers on one bar and side. The first fill is nearest the bar, and the second is pushed
61 px further out (as MK-LOOK found). Labels are each order's id, with the signed qty.

## Not captured: the marker text colour on a dark background

The rig layout's theme can be read without changing anything: the markers palette reads `bgColor
rgba(255, 255, 255, 1)` and `labelColor #000000`, a light chart. A dark-background label colour would need the
chart theme changed, which the capture rules forbid on the scratch layout, so it was **skipped**.

## Not covered

Buy-side levels; a stop and a limit at the SAME level; a market exit vs a market entry placed in the other order.

# MK-LOOK-3 (Q-S1d): the fill-order cases MK-LOOK-2 left open (2026-12-11)

Captured 2026-12-11 ~10:15 CT, during the regular session. Evidence only: nothing is pinned. This follows
`2026-12-11-mk2-fill-order/EVIDENCE.md`, which left four things open: buy-side levels; a stop and a limit at the same
level; entry vs exit with both as limits; and a market exit vs a limit exit.

## How it was taken

- Probe `mk3-fill-order.pine` (ours, hand-written), with the same 14-scenario layout as mk2. Scenario n opens a fresh
  position at bar 30 + 12n. At bar 33 + 12n it places two orders, both through the market, so both fill at the open of
  bar 34 + 12n.
- In S6-S9 the shared level is that bar's own open on NYSE:RDDT 1D (56.5, 57.52, 69, 73.75), a literal read off the
  2026-12-11 `mk2-fill-order` capture of the same bars. A limit and a stop on one side can fill at one price only when
  the open is their common level.
- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, layout
  `B8PyGuX3`, `batch_capture.py` under `heavy_lock.py`, default throttle. 1/1 CAPTURED, and the fresh-load verify
  read `studies: []`. gradeMethod `none` (a fact capture, verdict INCONCLUSIVE, exercises no rule). Report `ok`,
  43 fills. Redacted, and `verify_capture.mjs` PASS.
- ⚠️ `provenance.markers` is **refused by name**: `mk-look:unmatched: order 31 matched 2 buckets`. In S10 a sell exit
  and a sell ENTRY fill at one bar and price, and the tool's matcher (bar + price) cannot tell the exit bucket from
  the entrySell bucket. The fill order below comes from `filledOrders`, which is not affected. Matching by order id is
  a tool fix for later.

## Answers (`filledOrders` order on the fill bar; every fill at the open)

| scenario | placed (in order) | TradingView fills |
|---|---|---|
| S0 | cover a short: A buy limit 1e6, B buy limit 2e6 | A, B |
| S1 | A buy limit 2e6, B buy limit 1e6 | **B, A**: the LOWER buy limit first |
| S2 | A buy stop 1, B buy stop 2 | **B, A**: the HIGHER buy stop first |
| S3 | A buy stop 2, B buy stop 1 | A, B |
| S4 | exit a long: A sell stop 1e6, B sell stop 2e6 | A, B |
| S5 | A sell stop 2e6, B sell stop 1e6 | **B, A**: the LOWER sell stop first |
| S6 | SAME level 56.5, sell: A limit, B stop | **B (stop), A** |
| S7 | SAME level 57.52, sell: A stop, B limit | A (stop), B |
| S8 | SAME level 69, buy: A limit, B stop | **B (stop), A** |
| S9 | SAME level 73.75, buy: A stop, B limit | A (stop), B |
| S10 | long 2: exit A (sell LIMIT 1), then entry S10 (short, sell LIMIT 1, qty 1) | A (2), then S10 (**3**) |
| S11 | entry S11 (sell limit 1) first, then exit A | S11 (3, a reversal); A fills nothing |
| S12 | `strategy.close(qty 2)` (market) first, then exit A (limit 1, qty 2) | close, A |
| S13 | exit A first, then `strategy.close` | **close (market), A** |

## The rule these support, together with MK-LOOK-2

For two orders on one side filling at one price (the bar's open):

1. **Market orders fill first**: S12/S13 here, and mk2's S12/S13 (a market entry before a limit exit).
2. **Then stops, then limits**: a stop fills before a limit at the SAME level, on both sides (S6-S9), and mk2's
   stop 1e6 also filled before its limit 1.
3. **Within one kind, the level NEAREST the fill price fills first.** Sell limits (all at or below the open): the
   higher first (mk2 S4/S5). Buy limits (above): the lower first (S0/S1). Buy stops (below): the higher first
   (S2/S3). Sell stops (above): the lower first (S4/S5).
4. **Otherwise, placement order.** Id order, qty, `qty_percent` and a bracket's stop leg change nothing (mk2), and an
   entry vs an exit, both limits, fill in placement order (S10/S11).

One more fact (S10): a limit short entry placed while long 2 is sized as a **reversal at placement** (1 + 2 = 3).
When it fills after the exit has already flattened the long, it still sells 3 and opens a short of **3**, not 1.

## Not covered

Market vs market (an entry and an exit both market, in both placements); fills inside a bar (not at the open);
fractional levels between ticks.

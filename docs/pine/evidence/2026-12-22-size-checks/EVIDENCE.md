# Sizes and partial exits under costs, and two orders filling together (2026-12-22)

Eight strategies of our own (`tools/visual_conformance/probes/size-check-*.pine`) on NYSE:RDDT 1D, regular session, captured after the
close: 691 bars with a strategy row, each capture assembled and checked by `verify_capture.mjs` (PASS), names redacted. Our broker
(engine 128) grades MATCH on every one: every trade, fill, stated report slot, value series and printed text.

| Capture | What it asks | Trades | Committed |
|---|---|---|---|
| size-check-1 | percent size under a commission and a slippage, long and short | 69 | yes |
| size-check-2 | parts of ten sizes, by `strategy.exit` and `strategy.close` | 110 | yes |
| size-check-3 | half at a target, the rest at a stop, both on one stop, both costs | 116 | yes |
| size-check-4 | the same under a commission alone | 116 | yes |
| size-check-5 | the same under a slippage alone | 116 | yes |
| size-check-6 | percent size under a slippage alone, long and short | 69 | yes |
| size-check-7 | percent size under a commission alone, long and short | 69 | no: nothing it shows is new (B-QTY-COMM) |
| size-check-8 | two orders on one tick, fourteen shapes | 167 | yes |

## What TradingView does, read off the captures

1. **The size of a market entry is taken at the price it will pay, fee included** (B-QTY-COST, B-QTY-SLIP): the signal close plus the
   slippage for a long, less it for a short, times one plus the commission, rounded down.
2. **A percentage of a trade is rounded down, never under one unit** (B-QTY-PART): 50% of 49 sells 24, 50% of 1 sells the 1.
3. **A part pays its own share** (B-PART-COST): the entry fee is split by units. A limit part does not slip; a stop or market part does.
   The same with either cost alone.
4. **Two exits of one trade on one level both fill there, the first placed first** (B-SAME-STOP): long and short, stops and limits,
   42 of 42 ticks in size-check-8, 41 of them inside a bar and one at an open. What two orders at a bar's open do was known from
   `2026-12-11-mk2-fill-order`.
5. **An opposite entry placed before a close is one order** (B-ENTER-CLOSE): 10 long, `S` 4 and then `strategy.close("L")` fill once, 14
   sold; the close finds nothing. Placed the other way round they are two fills, the close first (B-CLOSE-ENTER).
6. **`strategy.close` with `qty_percent` on one long trade** (B-CLOSE-PCT) closes that part at the next open. No capture had pinned a
   partial close before, so every script using one stopped by name.

## Still refused by name

A part of a short under a cost, or one that is not a whole number of units; a part stated in units under a cost; `strategy.close` with
`qty`, on a short, or over several trades (B-CLOSE-QTY); per-order and per-contract fees with parts; a cash size under costs; a stop and a
limit on one level; an entry before a close with a cost, a partial close or a second open trade; a trailing stop or an OCA group under costs;
a symbol whose smallest unit is not 1.

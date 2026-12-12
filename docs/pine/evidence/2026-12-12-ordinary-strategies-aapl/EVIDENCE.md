# Ordinary strategies on a stock that has split (2026-12-12)

Twelve hand-written strategies (`tools/visual_conformance/probes/s2-*.pine`, ours) on NASDAQ:AAPL 1D from its first bar
(1980-12-12, 11,587 bars). A stock that has split has older prices between ticks (0.128348 on a tick of 0.01), and our
run stopped every ordinary strategy there, mostly because the mark price's rounding was unwitnessed (B-ROUND-MARK).

Captured 2026-12-12 10:20-10:31 CT with the session-owned rig profile (`batch_capture.py run --channel chrome --clean-save`,
through `heavy_lock.py`), 12 of 12 CAPTURED. Five are committed (redacted, `verify_capture.mjs` PASS 5/5); the other seven
graded on the capturing machine only, to keep about 50 MB out of the repository.

| probe | trades | today's grade | committed |
|---|---|---|---|
| s2-breakout-stop | 267 | MATCH | yes |
| s2-exit-with-entry | 247 | MATCH | yes |
| s2-slippage | 85 | MATCH | yes |
| s2-on-close | 123 | MATCH | yes |
| s2-pyramid | 533 | MATCH | yes |
| s2-cross-pct | 123 | MATCH | no |
| s2-cross-pct-comm | 123 | MATCH | no |
| s2-reverse-pct | 245 | MATCH | no |
| s2-exit-from-avg | 118 | MATCH | no |
| s2-atr-stop | 121 | MATCH | no |
| s2-scale-out | 232 | our run refuses `strategy.position_size[1]` | no |
| s2-limit-dip | 843 | not graded: the report was cut at 50,000 nodes | no |

## What TradingView does, read off the captures

1. **The bar is walked on the tick grid** (B-TICK-PRICES). Open, high, low and close are each rounded to the nearest tick, a tie
   up, and an order is reached, or not, by those. Bar 4981 opens at 1.095981, under a long's stop of 1.0982, and the stop is not
   past at that open (1.10): it fills on the way down, at 1.09. A target of 0.165 fills at 0.17 on a bar whose high is 0.166853.
2. **An exit already past its level at the entry's own open fills there, at once** (B-PAST-AT-ENTRY): in and out at one open, long
   and short, stop and target.
3. **A percent size is taken at the close on the tick grid** (B-ROUND-QTY): 10,000 at a close of 0.124442 buys 83,333 = floor(10,000 /
   0.12). A stop entry is sized from its own level on the tick it fills at (B-QTY-LEVEL: 267 of 267), and a long market entry under a
   slippage from the close plus that slippage (B-QTY-SLIP: 85 of 85; the close alone gives 21).
4. **The equity behind the size, to the last digit** (B-QTY). When a size lands on a whole share, a float's last digit decides it:
   93,187.20 x 10% / 0.16 is 58,242 and TradingView buys 58,241, where 104,907 x 10% / 0.17 is 61,710 and it buys 61,710. Adding
   the trades' profits in order, each from its whole-tick price difference, then the capital, gives every such size in these
   captures with no tolerance on the floor. It was found by a search over orders of arithmetic on 8 sizes of 4 captures, so it is
   an inference; the captures it was not fitted to (pyramid, commission, slippage, on-close, breakout) then graded MATCH.
5. **An order placed beyond the market whose next open falls back waits at its level** (B-IMMEDIATE-MISS): breakout trade 121, and
   `s1q-b-immediate` for limits. One exception was seen: an order the chart's first bar placed filled at the second bar's
   open all the same (breakout trade 0, a bar with no range). Served exactly there and refused by name on any other first-bar shape.
6. **A level a float leaves a hair off a tick is that tick** (B-LEVEL-TICK): 0.10 x 1.10 = 0.11000000000000001 fills at 0.11.

From captures committed earlier and graded MATCH by the same change: a percent size beside an open trade reads
`strategy.equity`, the open profit included (B-QTY-OPEN), and leaves room for a percent commission (B-QTY-COMM); a
`strategy.close` then an opposite entry are two fills at one open (B-CLOSE-ENTER); a stop slips and a limit does not (B-SLIP-PRICE).

## The grader

`compare.mjs` compared strategy values with the floor for a symbol of unknown scale (1e-12) though the tick is known. It now uses the
indicator side's tolerance, a millionth of the tick: an open profit of nothing that TradingView's arithmetic leaves at -1.57e-12 read
as a difference. No verdict that was MATCH changed.

## Still refused by name

A limit entry between ticks (its size and its off-grid fills; the s2-limit-dip capture has to be retaken), a short market entry's
percent size under slippage, a trailing stop or a stop-limit trigger at an off-grid open, a cash size at an off-grid close.

# S1 queue remainders and the strategy options our run refuses (2026-12-10)

Captured 2026-12-10 19:50-20:04 CT (01:50-02:04 UTC 12-11), engine `0830ac7d2a`; graded here on origin/master
`82b0e817f8`. Evidence only: no engine code changed, nothing pinned. Pinning a rule below is the engine owner's step.

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout
  `B8PyGuX3` ("no studies"). It was already signed in. `batch_capture.py run`, default 30 s throttle, NYSE:RDDT 1D
  from the 2024-03-21 listing (`startsAtBar0`, 684 bars). 19/19 CAPTURED, every `cleanup.ok` true, and the
  fresh-load verify after the batch read `studies: []`. Taken through `heavy_lock.py`.
- Every script is OUR OWN: 18 hand-written probes `s1q-*` / `opt-*` (each states its row and question in its header
  comment) and the queued `w9-d2-currency.pine`. gradeMethod `a`, report read at `_reportData` (`status: ok` on all 19).
- Redacted (`redact_capture.mjs`: 19 redacted, 0 refused) and re-verified (`verify_capture.mjs`: PASS 19/19,
  `--check`: 0 files carry the compiled script).
- Read from each capture's own report (`provenance.report.tree`: `trades`, `filledOrders`, `performance`), its
  Properties read-back (`provenance.strategySettings.properties`) and its bars. Nothing was typed, changed or saved in a
  dialog.

## ⛔ Two captures HELD OUT of this PR (they would un-pin broker rules)

`s1q-w9-k1-comm-reverse` (W9-K1) and `opt-calc-on-order-fills` (W9-P2) grade DIVERGE at step 4. A step 4 DIVERGE
counts against every rule its run exercised, so committing their verdicts makes `evidence_engine.py pins` drop about
20 rules from `brokerPins.resolved.json` (B-MARKET, B-FILL, B-COMM-PCT, B-MARGIN, B-VAL, ...). Neither difference is
one of those rules: one is the grader's precision (finding 1) and the other is `math.round_to_mintick` (finding 2).
Their probes are committed, and so are the readings below. The fixtures stay uncommitted until the grader (float32
report profits) and the tick-tie rounding are settled, at which point they can land as MATCH. The same hold was used
for e73's supertrend captures.

## Today's grade (`strategyGrading.test.js` U14 (c), verdict files committed)

| capture (`-rddt-1d-2026-12-10`) | row | verdict | our run |
|---|---|---|---|
| `s1q-q-s1k-rel-and-abs` | Q-S1k | **MATCH step 8** | every trade, fill, slot (9), value (36) and text (21) |
| `s1q-q-s1a-pyr-pct-comm` | Q-S1a | DIVERGE step 1 | refused: percent size under a percent commission (W9-K1) |
| `s1q-q-s1a-reverse-pct50` | Q-S1a | DIVERGE step 1 | refused: percent size while trades are open |
| `s1q-q-s1i-long-call-m25`, `s1q-q-s1i-short-m50` | Q-S1i | DIVERGE step 1 | refused: percent size above 100 |
| `s1q-q-s1d-close-and-enter` | Q-S1d | DIVERGE step 1 | refused: two orders on one opening tick |
| `s1q-w9-x1-trail-price` | W9-X1 | DIVERGE step 1 | refused: an exit active past its level (Q-S1e) |
| `s1q-b-immediate` | Q-S1e | DIVERGE step 1 | refused: a take-profit filling at an off-grid open (Q-S1l) |
| `s1q-b-modify` | Q-S1-core | DIVERGE step 1 | refused: `runtime:call-undeclared-builtin-state` (`ta.lowest` called inside an `if`), not a broker rule |
| `opt-currency-eur-pct`, `opt-currency-usd`, `w9-d2-currency` | W9-D2 | DIVERGE step 1 | refused: `currency` |
| `opt-slippage-price-orders` | W9-K4 | DIVERGE step 1 | refused: slippage on a stop order |
| `opt-close-entries-any` | Q-S1h | DIVERGE step 1 | refused: `close_entries_rule` |
| `opt-fill-limits-3` | W9-T6 | DIVERGE step 1 | refused: `backtest_fill_limits_assumption` |
| `opt-v4-margin-long-only`, `opt-v4-margin-short-only` | Q-S1b | EXPECTED-REFUSAL step 1 | refused: the v4 margin default |

## Findings that contradict what the engine or grader holds today

1. **TradingView's report stores a trade's profit as a float32.** For `s1q-w9-k1-comm-reverse`, the trade entered
   2024-08-26 (3 shares, 59.29 to 170.09, percent commission 0.2) has a profit of 332.40 - 1.37628 = 331.02372.
   The report lists **331.0237**, which is `float32(331.02372)` printed shortest. Another trade reads 144.12907 where
   the true value is 145.34 - 1.21092 = 144.12908; that is `float32` again. Our run gives the exact double, and
   `compare.mjs::sameCurrency` (REL_TOL 1e-9) calls that a difference. Every earlier trade passes only because its
   value needs 7 significant digits or fewer. Our broker's arithmetic is right: commission = 0.2% x (entry value +
   exit value) on each leg of a reversal, and profit = gross - commission. **The step 4 DIVERGE comes from the
   comparator's precision, not from a broker rule.** A tolerance of float32 width on report profits (or comparing
   `Math.fround`) would make this capture MATCH on trades.
2. **`math.round_to_mintick` rounds a tie UP when the double lands just under it.** In `opt-calc-on-order-fills`
   (`calc_on_order_fills = true`), the entry on 2026-10-12 fills at the open, 160.90. The script then re-runs and
   places `stop = math.round_to_mintick(strategy.position_avg_price * 0.95)`. In doubles, 160.9 * 0.95 =
   152.85499999999999, and `x * (1 / mintick)` = 15285.499999999998. TradingView's stop fills at **152.86**. Ours
   (H5/RT5, `math.round(x * (1 / mintick)) * mintick`) gives **152.85**. The 19 trades before this one, including
   same-bar exits placed after a fill (B-FILLS), are exact. This contradicts the H5 / "SAR TICK TIE" pin for this
   input. TradingView's rounding absorbs a representation error of a few ulps; ours does not. One witness only.

## What TradingView does (the answers)

- **Q-S1a: percent-of-equity size with a percent commission** (`s1q-q-s1a-pyr-pct-comm`, 30%, commission 0.1%,
  pyramiding 2). On the first 8 entries, size = **floor(pct x equity / (signal close x (1 + commission%)))**. For
  example, 30000 / (46.28 x 1.001) = 647.58 gives 647, while 30000 / 46.28 = 648.2 does not. Equity is the
  `strategy.equity` of the signal bar, open profit included, and the second pyramid entry is sized the same way. **So the
  size allows for the commission.** This settles the question our run stops on (W9-K1).
- **Q-S1a: a reversal at percent 50** (`s1q-q-s1a-reverse-pct50`). The new side is sized at floor(0.5 x equity on
  the signal bar / signal close), for example 0.5 x 109752.40 / 54.50 = 1006.9 gives 1006. The reversal order sells the
  old 1080 plus 1006. The equity used includes the open trade's profit, and the funds held by the trade being closed
  are not excluded.
- **Q-S1i: margin calls on a LONG at margin 25 (5 events) and a SHORT at margin 50 (9 events).** On all 14 events,
  the size is the manual's formula: **TRUNCATE(shortfall / (price x margin ratio)) x 4**, where shortfall = required
  margin - equity at that price. Long examples: 507 x 4 = 2028, 1375 x 4 = 5500, 3148 x 4 = 12592. Short examples:
  366 x 4 = 1464, 45 x 4 = 180. The fill is at the bar's adverse extreme: the low for a long, the high for a short.
  When the open already triggers the call, the fill is at the open (long 104.89, short 161.06). A trade can be called
  twice on different bars (the short entered 2025-11-05: 84, then 24). Engine status: [B-MARGIN-CALL] serves one
  short at margin 100 only. These two captures widen what has been witnessed to longs, and to margins 25 and 50.
- **Q-S1d: `strategy.close` plus an opposite `strategy.entry` on one bar** (`s1q-q-s1d-close-and-enter`). These are
  two separate fills at the same open price. The close fills first (2 shares), then the entry (3 shares), so the
  position is -3, not a reversal-sized order. Both branches call the close first, so this cannot tell "close before
  entry" from "call order". The close order ids are numbered by source position (`strategy.close_0` / `_1`).
- **Q-S1e (B-IMMEDIATE): a buy limit ABOVE the market or a sell limit BELOW it** (`s1q-b-immediate`). It fills at
  the next bar's **open**. If the open is already through the level (the 2025-04-29 entry: open 151.59 above a buy
  limit of 148.33), it fills later at the limit level. **An off-grid open is rounded to the nearest tick, and a tie
  goes up**: 114.725 gives 114.73, 141.875 gives 141.88, 155.775 gives 155.78, 244.804 gives 244.80. This is for a
  LIMIT take-profit, the case our run stops on (Q-S1l). Market fills at an off-grid open round the same way:
  113.875 gives 113.88 in `s1q-b-modify`, and 114.725 gives 114.73 for the short entry in `s1q-q-s1i-short-m50`.
- **W9-X1: `trail_price` activation** (`s1q-w9-x1-trail-price`, `trail_price` = signal close x 1.03, `trail_offset`
  150 ticks, placed once). The trail becomes active when the bar reaches `trail_price`, on the entry bar or later. The
  stop is then the highest high since activation minus 150 ticks, and it can fill on the activation bar itself
  (14 of the 18 trailing exits fill on their activation bar). On the one off-grid high (62.6594), the stop was 61.15, not 61.16: **the
  trailing level is rounded DOWN (away from the market) for a long, not to the nearest tick.** One witness only.
- **B-MODIFY: an unfilled limit entry re-called each bar with the same id at a new price** (`s1q-b-modify`). All 21
  fills are at min(open, the LAST level called), so the newest call replaces the order. The exit stop is moved each bar
  and fills at the latest level, or at a gap open, on 16 of 20 exits. The 4 others follow Pine's own conditional-call
  window of `ta.lowest` (it is called only while a position is open). That is not a broker rule.
- **W9-K4: slippage of 3 ticks on PRICE orders** (`opt-slippage-price-orders`). A **stop** entry fills at its level
  **+ 3 ticks**, or at a gap open + 3 ticks (open 115.03 gives 115.06). A **stop** exit fills at its level **- 3 ticks**,
  or a gap open - 3 ticks (211.06 gives 211.03). **A limit order takes no slippage**: it fills at its level, or at an
  open that gaps through it, rounded (125.635 gives 125.64).
- **Q-S1h: `close_entries_rule = "ANY"`** (`opt-close-entries-any`). With A (5) then B (10) open, `strategy.close("B")`
  closes B, 10 shares, and A stays open until `close_all`.
- **W9-D2: `currency`** (`opt-currency-usd`, `opt-currency-eur-pct`, `w9-d2-currency`). `currency.USD` on a USD symbol
  reads back `USD` and the report is identical to no currency (the same 21 trades and profits). The refusal "an account
  currency other than the symbol's" is therefore wrong for this case: it is an over-refusal. With `currency.EUR`, each
  trade's whole profit is the USD profit x ONE rate with 4 decimals (for example 0.9191 for the trade closed
  2024-06-05, and 0.9698 for the trade closed 2025-01-15). The rate changes from trade to trade, around the exit day.
  Fill prices stay in USD. The percent-of-equity size (20% of EUR equity) agrees with the signal close converted at
  about that day's rate (bounds 0.9334 to 0.9354 for 2024-04-29). The FX series itself is not in the capture, so the
  exact rate source (exit bar or the day before) is not settled.
- **W9-T6: `backtest_fill_limits_assumption = 3`** (`opt-fill-limits-3`). Every limit fill is AT its level, on a bar
  that passed the level by 12 or more ticks. **No bar touched a pending level within 0-2 ticks**, so this capture
  cannot show a touch that does not fill. The rule is not witnessed, and this capture does not contradict it.
- **W9-P2: `calc_on_order_fills = true`** (`opt-calc-on-order-fills`). After a fill at the open, the script re-runs
  on the same bar. The exit it places (limit and stop from `position_avg_price`) can fill on that bar. Our B-FILLS run
  matches 19 trades exactly, until finding 2.
- **Q-S1b: a v4 `strategy()` stating ONE margin** (`opt-v4-margin-long-only` / `-short-only`). `margin_long=50` alone
  reads back Margin Long 50 and **Margin Short 0**. `margin_short=50` alone reads back Margin Short 50 and **Margin
  Long 0**. The unstated margin is 0, as in the 16 shapes of 2026-12-10 that state none. This closes the "not
  covered" line of `2026-12-10-q-s1b-v4-margin/EVIDENCE.md`. Our refusal message says such a script "states no
  margin_long / margin_short", which is not accurate for these.
- **Q-S1k: an exit stating relative AND absolute levels** (`s1q-q-s1k-rel-and-abs`). This is a MATCH, so TradingView
  agrees with our [B-EXIT-LEVELS] on every fill.

## Not covered

The exact FX rate source; a limit touched within fewer ticks than the fill-limits assumption; a margin call at
fractional sizes or with a commission; a long trailing stop on more than one off-grid high.

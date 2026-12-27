// app/src/components/chart/engine/runtime/brokerRules.js
//
// ─── W9-T1: THE BROKER'S RULE IDS, AND THE CAPTURE ROW THAT PINS EACH ───────────
//
// ONE TABLE. Every emulator rule `runtime/broker.js` can exercise is named here, with the
// capture row (W9 design 5.2) whose MATCHing verdict pins it. `broker.js` asks
// `pinned(ruleId)` (`brokerPins.js`, the committed ledger) at the moment a run REACHES the
// rule; an unpinned rule stops the run there with `runtime:strategy-unpinned`, naming the rule
// and its capture row. The ledger (`brokerPins.resolved.json`) lists only rules whose fixtures
// all MATCH, so this table is the vocabulary and the ledger is the truth.
//
// ⛔ A RULE ID THAT IS NOT IN THIS TABLE CANNOT BE EXERCISED (`ruleCapture` throws), so a new
// emulator branch cannot serve without first being named here and, through the ledger, pinned.
// ⛔ THE LEDGER NEVER LISTS A RULE THIS TABLE DOES NOT NAME (rail: `s1StrategyBroker.test.js`).
// ⛔ A rule with `capture: null` has no probe queued yet: it is refused until one is written.

export const UNPINNED_GUARD = 'runtime:strategy-unpinned'
/** A broker refusal for a behaviour no source settles (`broker.js` re-exports it under the same name).
 *  Declared HERE, beside UNPINNED_GUARD, so the strategy report (`brokerReport.js`) can name it without
 *  importing the broker itself: that import split `broker.js` into its own shared chunk and pushed
 *  bytes.notebook_first_open over budget (engine 40). One authority, two doors. */
export const BROKER_UNSETTLED_GUARD = 'runtime:strategy-unsettled'

export const BROKER_RULES = Object.freeze({
  // the run's execution model
  'B-EXEC': Object.freeze({ capture: 'Q-S1p', what: 'a strategy executes once per closed bar; the forming bar is not executed' }),
  'B-FILL': Object.freeze({ capture: 'Q-S1-core', what: 'orders placed on bar t fill from the next bar, before the script runs on it' }),
  'B-MARKET': Object.freeze({ capture: 'Q-S1-core', what: 'a market order fills at the next bar open' }),
  'B-PATH': Object.freeze({ capture: 'Q-S1-core', what: 'the intrabar path open -> near extreme -> far extreme -> close' }),
  'B-GAP': Object.freeze({ capture: 'Q-S1-core', what: 'a level crossed between bars fills at the next open' }),
  'B-IMMEDIATE': Object.freeze({ capture: 'Q-S1e', what: 'a price order placed beyond the market fills on the next tick' }),
  'B-PYR': Object.freeze({ capture: 'Q-S1-core', what: 'pyramiding limits same-direction entries' }),
  'B-REVERSE': Object.freeze({ capture: 'Q-S1-core', what: 'an entry against the position closes it and opens the new size on one fill' }),
  'B-MODIFY': Object.freeze({ capture: 'Q-S1-core', what: 'an unfilled order with the same id is modified' }),
  // capture row W9-X5 (`w9-x5-cancel.pine`) is queued by origin/fix/pine-capture-queue-hygiene d1a6cb9fb3, which
  // this branch does not carry: the id is set here, the row lands with that branch (W9-T5 r1)
  'B-CANCEL': Object.freeze({ capture: 'W9-X5', what: 'strategy.cancel / cancel_all remove unfilled orders; cancel_all a waiting strategy.close or close_all too' }),
  'B-CLOSE': Object.freeze({ capture: 'Q-S1-core', what: 'strategy.close / close_all' }),
  'B-EXIT-BIND': Object.freeze({ capture: 'Q-S1-core', what: 'strategy.exit binds a bracket to the trades of from_entry' }),
  'B-EXIT-LIFE': Object.freeze({ capture: 'Q-S1-core', what: 'how long an exit lives' }),
  'B-EXIT-NA': Object.freeze({ capture: 'Q-S1-core', what: 'an exit with every level na places nothing' }),
  'B-FIFO': Object.freeze({ capture: 'Q-S1-core', what: 'exits close the oldest trades first' }),
  'B-MARGIN': Object.freeze({ capture: 'Q-S1i', what: 'the margin check (a margin call is served only on the shape B-MARGIN-CALL names; any other refuses)' }),
  // the order arguments and the declaration
  'B-SIG': Object.freeze({ capture: 'Q-S1-core', what: 'positional order arguments follow the Pine version\'s signature' }),
  'B-WHEN': Object.freeze({ capture: 'Q-S1p', what: 'the `when` argument (v4, and v5)' }),
  'B-DIR': Object.freeze({ capture: 'Q-S1-core', what: 'strategy.long / strategy.short (v4 `long`) as directions' }),
  'B-QTY': Object.freeze({ capture: 'Q-S1a', what: 'qty = na takes the declared default size' }),
  'B-DEFAULTS': Object.freeze({ capture: 'Q-S1b', what: 'the per-version declaration defaults' }),
  // the values
  'B-VAL': Object.freeze({ capture: 'Q-S1-core', what: 'the strategy.* values and per-trade reads' }),
  // ── W9-T6: fill timing (`broker.js` tick routine and `endBar`, `vm.js` step order) ──
  // (The July-2026 defaults, W9-J1, are NOT a rule: every pin fixture's settings read-back must show what
  // its own source declares, defaults for the rest - a precondition in `evidence_engine.py::resolve_pins`. `backtest_fill_limits_assumption` other than 0 is
  // refused at build, `ast/strategyBroker.js`: no capture is queued for it.)
  'B-POC': Object.freeze({ capture: 'W9-P1', what: 'process_orders_on_close: a market order (entry, close, close_all) placed on bar t fills at t\'s close, after the script ran on t; the script reads that fill from bar t+1' }),
  'B-POC-PRICE': Object.freeze({ capture: 'W9-P1', what: 'process_orders_on_close: a price order placed on bar t gets one attempt at t\'s close and fills there only if the close meets its level; otherwise it is live from the next open' }),
  'B-POC-PYR': Object.freeze({ capture: 'W9-P1', what: 'process_orders_on_close with pyramiding: a close fill that adds to an open position in the same direction' }),
  'B-POC-FILLS': Object.freeze({ capture: 'W9-P1b', what: 'process_orders_on_close with calc_on_order_fills: a fill at the bar\'s own close does not run the script again on that bar' }),
  'B-FILLS': Object.freeze({ capture: 'W9-P2', what: 'calc_on_order_fills on history: one extra execution on each tick (the open, a level on the path, an extreme) where an order fills; OHLC hold the bar\'s final values; the extra execution is rolled back; orders it places fill from the next tick' }),
  'B-TICK-HIST': Object.freeze({ capture: 'W9-P3', what: 'calc_on_every_tick on history: a historical bar executes once, on its close, as the default does' }),
  // ── W9-T7: the exit family and the other order kinds (`broker.js`; design section 4 T7) ──
  // Each is a rule of its own because each is pinned by its own capture row: pinning Q-S1-core
  // (B-EXIT-BIND, B-CLOSE) must never also serve a trailing stop or a partial exit.
  'B-TRAIL': Object.freeze({ capture: 'W9-X1', what: 'strategy.exit trail_price / trail_points + trail_offset: a trailing stop that activates at a level more favorable than the entry and then follows the best price on the intrabar path trail_offset ticks behind' }),
  'B-EXIT-QTY': Object.freeze({ capture: 'W9-X2', what: 'strategy.exit qty / qty_percent and several exit commands on one trade: each call reserves part of the trade, in call order; a fill closes the reserved part and that exit is done with the trade' }),
  'B-CLOSE-PCT': Object.freeze({ capture: 'W9-X2', what: 'strategy.close qty_percent on one open long trade: a market order at the next open that closes that part of it' }),
  'B-CLOSE-QTY': Object.freeze({ capture: 'W9-X2', what: 'strategy.close qty / qty_percent: a market order that closes part of the trades with that entry id, oldest first' }),
  'B-OCA': Object.freeze({ capture: 'W9-X3', what: 'oca_name / oca_type on strategy.entry and strategy.order: a fill cancels (oca.cancel) or reduces by its size (oca.reduce) the other unfilled orders of its group' }),
  'B-ORDER': Object.freeze({ capture: 'W9-X4', what: 'strategy.order: ignores pyramiding, adds in its direction, and against the position closes its size oldest first without reversing' }),
  'B-ORDER-TURN': Object.freeze({ capture: 'W9-X4', what: 'a strategy.order larger than the position it meets closes that position and opens the rest the other way, in one fill at one price' }),
  'B-IMMEDIATELY': Object.freeze({ capture: 'W9-X4', what: 'strategy.close / close_all immediately = true: the close fills on the tick it is placed, the bar close' }),
  'B-STOP-LIMIT': Object.freeze({ capture: 'Q-S1j', what: 'an entry / order with both stop and limit: the stop level, once reached, places a limit order at the limit level' }),
  'B-EXIT-LEVELS': Object.freeze({ capture: 'Q-S1k', what: 'strategy.exit with both profit and limit (or loss and stop): v5 keeps the price level, v6 the level expected to fill first' }),
  // ── W9-T5: costs (`broker.js` `feeOf` / `slipped`; design section 4 T5, capture rows W9-K1..K4, W9-P1) ──
  // One rule per capture row: pinning W9-K1 (percent) must never also serve a per-order fee. Asked only
  // when a run REACHES a non-zero cost; a zero commission keeps resting on COMMISSION_RULE (B-DEFAULTS).
  'B-COMM-PCT': Object.freeze({ capture: 'W9-K1', what: 'commission_type = strategy.commission.percent: each fill pays commission_value percent of its cash volume (size x fill price x pointvalue); a trade profit is net of its entry and exit fees' }),
  'B-COMM-CONTRACT': Object.freeze({ capture: 'W9-K2', what: 'commission_type = strategy.commission.cash_per_contract: each fill pays commission_value per contract filled; a trade profit is net of its entry and exit fees' }),
  'B-COMM-ORDER': Object.freeze({ capture: 'W9-K3', what: 'commission_type = strategy.commission.cash_per_order: each filled order pays commission_value; a trade profit is net of its entry and exit fees' }),
  'B-LIMIT-TICKS': Object.freeze({ capture: 'Q-S1c', what: 'backtest_fill_limits_assumption: a limit order waits until the price is that many ticks past it, then fills at its own level' }),
  'B-EXIT-PLACED': Object.freeze({ capture: 'Q-S1d', what: 'one exit over several trades met at one level: the trades in order, one that lost units to a partial close since then last' }),
  'B-EXIT-OWN': Object.freeze({ capture: 'Q-S1d', what: 'several exits, each of its own trade, past at one open or met at one level: the nearest level first, then the order of their trades' }),
  'B-TRAIL-CHANGED': Object.freeze({ capture: 'W9-X1', what: 'a trailing stop called again with another distance or activation starts anew at that price' }),
  'B-CLOSE-ANY': Object.freeze({ capture: 'Q-S1h', what: 'close_entries_rule = "ANY": a close or an exit closes the trades of its own entry, whatever older trades are open' }),
  'B-SLIPPAGE': Object.freeze({ capture: 'W9-K4', what: 'slippage (ticks): a market order fills that many ticks less favorably than its price (higher for a buy, lower for a sell)' }),
  'B-POC-COST': Object.freeze({ capture: 'W9-P1', what: 'process_orders_on_close with costs: a fill at the bar close pays its commission and takes its slippage there, from the close price' }),
  // ── W9-T8: strategy.risk.* (`broker.js` `riskAllow` / `riskTick` / `riskFill`; design section 4 T8, capture rows
  // W9-R1 and W9-R1i). One rule per probe that witnesses it: `w9-r1-risk-allow.pine` (allow_entry_in),
  // `w9-r1-risk-ddown.pine` (max_drawdown). ⭐⭐ ENGINE 158: a limit REACHED is measured too, and so are the other three
  // commands (`hist-check-692` to `-708`, NYSE:RDDT 1D): one rule each, below.
  'B-RISK-ALLOW': Object.freeze({ capture: 'W9-R1', what: 'strategy.risk.allow_entry_in: a strategy.entry market order in the other direction closes the open position at its fill (and opens nothing); with no position it fills nothing; an entry in the allowed direction is unchanged. A stop or limit entry it forbids is, from its call on, an order for the position then open against it, filled whatever is held by then; called flat it is not placed' }),
  'B-RISK-DDOWN': Object.freeze({ capture: 'W9-R1', what: 'strategy.risk.max_drawdown below its limit: the run is exactly the run without the call (the limit reached is a refusal, not this rule)' }),
  'B-RISK-DDOWN-HALT': Object.freeze({ capture: 'W9-R1', what: 'strategy.risk.max_drawdown reached: the net profit of CLOSED trades has fallen by the limit from its highest (a percent is of the initial capital plus that highest). Asked at each point of the bar after its fills; the position closes at that point, every waiting order is dropped and no order is taken again' }),
  'B-RISK-DAY-LOSS': Object.freeze({ capture: 'W9-R1i', what: 'strategy.risk.max_intraday_loss: the equity, open trades included, has fallen by the limit from what it was at the day\'s opening price before any fill (a percent is of that equity). Asked at each point of the bar after its fills; the position closes at that point, every waiting order is dropped, and orders are taken again on the next day\'s bar' }),
  'B-RISK-LOSS-DAYS': Object.freeze({ capture: 'W9-R1i', what: 'strategy.risk.max_cons_loss_days: that many days in a row closed with less equity than the day before (an equal one starts the count again). The market orders placed on the last day\'s close still fill at the next open, then the position held at that close is sold (or bought back) at its whole size, whatever those orders left of it, and no order is taken again' }),
  'B-RISK-MAX-SIZE': Object.freeze({ capture: 'W9-R1', what: 'strategy.risk.max_position_size: a strategy.entry is cut to what still fits under the limit, a reversal to the limit itself; one with no room left does not fill; strategy.order is not limited' }),
  'B-RISK-DAY-ORDERS': Object.freeze({ capture: 'W9-R1i', what: 'strategy.risk.max_intraday_filled_orders reached: that many orders have filled on the day (a reversal is one). Asked at each point of the bar after its fills; the position closes at that point, every waiting order is dropped, and orders are taken again on the next day\'s bar' }),
  // ── value read-backs (2026-11-15): what the 33 committed strategy captures WITNESS and no text states ──
  // (`broker.js` `roundedOpenFill` / `markPx`, `strategyRecord.js` `witnessedExitIdOf`). Each is a rule of its
  // own so that each is pinned by its own witnesses: the evidence table, capture by capture, is
  // `docs/pine/evidence/2026-11-15-strategy-readbacks/EVIDENCE.md`, re-derived from the captures alone by
  // `__tests__/vendorHarness/strategyReadbackWitness.test.js`. Asked only when a run REACHES the case.
  'B-ROUND': Object.freeze({ capture: 'Q-S1l', what: 'a market order (an entry, strategy.order, strategy.close, strategy.close_all) or a stop order the open reached that fills on a bar open off the tick grid fills at that open rounded to the nearest tick, a tie up, the tie read on the float quotient open / mintick (a quotient a hair under the half rounds down: AAPL 145.265 fills at 145.26, Q-SU-8)' }),
  'B-TICK-PRICES': Object.freeze({ capture: 'Q-S1l', what: 'the emulator walks the bar\'s open, high, low and close on the tick grid, each rounded to the nearest tick, a tie up' }),
  'B-PAST-AT-ENTRY': Object.freeze({ capture: 'Q-S1e', what: 'a strategy.exit whose level the entry\'s opening tick is already past fills at once, at that open' }),
  'B-LEVEL-TICK': Object.freeze({ capture: 'Q-S1l', what: 'an order level within a rounding step of a tick is that tick' }),
  'B-QTY-LEVEL': Object.freeze({ capture: 'Q-S1a', what: 'a percent-of-equity stop entry is sized from its level, on the tick it fills at' }),
  'B-IMMEDIATE-MISS': Object.freeze({ capture: 'Q-S1e', what: 'an order placed beyond the market whose next open moved back past its price waits at its level' }),
  'B-QTY-SLIP': Object.freeze({ capture: 'W9-K4', what: 'a market entry\'s percent-of-equity size is taken at the signal close plus the slippage a long pays, or, with no trade open, less the slippage a short pays' }),
  'B-LIMIT-ENTRY': Object.freeze({ capture: 'Q-S1a', what: 'a limit entry off the tick grid: its percent-of-equity size, taken from its level on the tick' }),
  'B-ROUND-QTY': Object.freeze({ capture: 'Q-S1a', what: 'a percent-of-equity size is taken from the signal close rounded to the nearest tick, a tie up' }),
  'B-ROUND-LIMIT': Object.freeze({ capture: 'Q-S1e', what: 'a take-profit filled on a bar\'s open that is off the tick grid: that open rounded to the nearest tick, a tie up' }),
  'B-ROUND-LONG': Object.freeze({ capture: 'Q-S1l', what: 'a long\'s stop-loss or take-profit whose level is off the tick grid fills at the first tick at or past it in the direction the price reaches it' }),
  'B-ROUND-ENTRY': Object.freeze({ capture: 'Q-S1l', what: 'a stop entry whose level is off the tick grid fills at the first tick at or past it in the direction the price reaches it' }),
  'B-QTY-OPEN': Object.freeze({ capture: 'Q-S1a', what: 'a percent-of-equity size taken while trades are open reads strategy.equity at the signal close, the open trades\' profit included and what they hold not taken off' }),
  'B-QTY-COMM': Object.freeze({ capture: 'Q-S1a', what: 'a percent-of-equity size under a percent commission buys the shares and their entry fee: equity share / (close x (1 + commission))' }),
  'B-CLOSE-ENTER': Object.freeze({ capture: 'Q-S1d', what: 'a strategy.close placed before an opposite market strategy.entry on the same bar: two fills at the next open, the close first' }),
  'B-SLIP-PRICE': Object.freeze({ capture: 'W9-K4', what: 'slippage on price orders: a stop order slips from its level (or the open past it), a limit order does not' }),
  'B-ROUND-MARK': Object.freeze({ capture: 'W9-R1i', what: 'strategy.openprofit (and so strategy.equity) marks open trades at the bar close rounded to the nearest tick, a tie up, when that close is off the tick grid' }),
  'B-TXT-CLOSE-ID': Object.freeze({ capture: 'Q-S1p', what: 'strategy.closedtrades.exit_id of a trade strategy.close(id) closed reads "Close entry(s) order <id>"' }),
  'B-TXT-CLOSE-ALL-ID': Object.freeze({ capture: 'Q-S1-core', what: 'strategy.closedtrades.exit_id of a trade strategy.close_all() closed reads "Close position order"' }),
  'B-TXT-ENTRY-CLOSE-ID': Object.freeze({ capture: 'Q-S1b', what: 'strategy.closedtrades.exit_id of a trade a strategy.entry fill closed (a reversal, an allow_entry_in close) reads the id of that entry' }),
  'B-TXT-NO-COMMENT': Object.freeze({ capture: 'Q-S1k', what: 'strategy.closedtrades.exit_comment of a trade whose closing order carries no comment reads the exit id of the trade' }),
  // ── 2026-11-16, the strategy coverage unit: Q-S1g, witnessed by VALUES (vw-s1-q-s1g-blocked-stop-entry, the
  // report not requested), so pinned only by a re-take with the Strategy Tester report. APPENDED, never inserted:
  // rails read S1's 22 rules as the first 22 of this table.
  // ── 2026-11-16, Q-S1i answered by a committed report capture (w9-q-s1a-size-v6). APPENDED, never inserted.
  'B-FUNDS': Object.freeze({ capture: 'Q-S1i', what: 'with no position open, a long market strategy.entry sized by the percent-of-equity default at 100, at a long margin of 100%, that would need more than the equity at its fill price is rejected: no trade, no smaller size, not kept waiting' }),
  // ── 2026-11-17, Q-S1i's SHORT answered by a committed report capture (w9-q-s1i-short-v6). APPENDED, never inserted.
  'B-FUNDS-SHORT': Object.freeze({ capture: 'Q-S1i', what: 'with no position open, a short market strategy.entry sized by the percent-of-equity default at 100, at a short margin of 100%, that would need more than the equity at its fill price is rejected: no trade, no smaller size, not kept waiting' }),
  'B-MARGIN-CALL': Object.freeze({ capture: 'Q-S1i', what: 'one open short trade at a short margin of 100% whose Available Funds fall below zero on a tick of the bar (its open after the open\'s fills, then each path vertex) is margin-called there: the User Manual\'s size (TRUNCATE(Available Funds / Margin Ratio / price) x 4) is bought back at that tick rounded to the nearest tick, closing part of the trade; its exit id reads "Close position order" and its exit comment "Margin call"' }),
  // ── 2026-11-17, the reversal at the v6 default answered by a committed report capture (w9-q-s1b-defaults-v6). APPENDED.
  'B-QTY-REVERSE': Object.freeze({ capture: 'Q-S1a', what: 'a market strategy.entry against every open trade (a reversal) at the percent-of-equity default 100, margins 100: the new size is floor(strategy.equity at the signal close, the open trades\' profit included, / that close); the order fills the open size plus it' }),
  'B-FUNDS-REVERSE': Object.freeze({ capture: 'Q-S1i', what: 'such a reversal whose new size x fill price exceeds the equity it was sized from (the signal close\'s) is rejected whole: nothing closes, nothing opens, not kept waiting' }),
  'B-MARGIN-CALL-ALL': Object.freeze({ capture: 'Q-S1i', what: 'a margin call whose manual size exceeds the trade closes the whole trade' }),
  'B-ENTRY-ORDER': Object.freeze({ capture: 'Q-S1d', what: 'several market strategy.entry orders (and nothing else) on one opening tick are taken in the order the script placed them, each against the position the one before left; served while every one before the last fills nothing' }),
  // ── 2026-11-17, Pine v2 / v3 strategies from the two committed v2 / v3 report captures (w9-q-s1a-size-v2,
  // w9-g1-v3-properties). APPENDED, never inserted.
  'B-V3': Object.freeze({ capture: 'W9-G1', what: 'a Pine v2 / v3 strategy: the order commands with version 4\'s arguments (all but alert_message), and the Properties read back for those versions (fixed size 1, initial capital 100,000, pyramiding 1, no commission or slippage, no margin input: a position worth more than the equity runs on, one with an equity below zero refuses)' }),
  // ── 2026-11-17, ruling D12b: the v4 margin default, for the declaration shape both committed v4 report captures have.
  'B-V4-MARGIN0': Object.freeze({ capture: 'Q-S1b', what: 'a Pine v4 strategy whose strategy() states neither margin_long nor margin_short runs at margin_long = margin_short = 0, whatever else it states (ruling D12c, 2026-12-11: 16 of 16 v4 declaration shapes captured read back 0 / 0; the v4 reference reads 100). One margin stated alone stays refused (not captured)' }),
  // ── 2026-11-19, the strategy unit: three readings committed report captures already witness. APPENDED, never inserted.
  'B-ROUND-LEVEL': Object.freeze({ capture: 'Q-S1l', what: 'a short\'s strategy.exit level off the tick grid (its stop-loss, a buy stop; its take-profit, a buy limit) that the bar\'s path reaches fills at the first tick at or past it in the direction the price travels: the stop the tick above, the limit the tick below' }),
  'B-QTY-REVERSE-M0': Object.freeze({ capture: 'Q-S1a', what: 'a market strategy.entry against every open trade (a reversal) at the percent-of-equity default 100, margins 0: the new size is floor(strategy.equity at the signal close, the open trades\' profit included, / that close); the order fills the open size plus it, and at margin 0 no funds check rejects it' }),
  'B-MARGIN-ZERO': Object.freeze({ capture: 'Q-S1b', what: 'at a margin of 0 for the position\'s direction nothing is margin-called or refused: an equity below zero is carried as it is' }),
  // ── 2026-11-19, the strategy-only daily window (coordinator ruling D9). APPENDED, never inserted.
  'B-START-DEEP': Object.freeze({ capture: 'Q-S1n', what: 'a daily chart holding the whole history of a symbol from its listing, deeper than the window a run was served at before (bars_window.HISTORY_WINDOW_BARS): the TradingView backtest starts at the listing, so the run takes every bar from it (capture rows Q-SU-7, AMEX:SPY 1D, and Q-SU-8, NASDAQ:AAPL 1D, docs/pine/capture-queue-2026-11-19-strategy-unit.md)' }),
  // ── 2026-12-06, coverage C (audit item 6): the trailing stop's off-grid level, witnessed by W9-X1. APPENDED, never inserted.
  'B-ROUND-TRAIL': Object.freeze({ capture: 'W9-X1', what: 'the trailing stop of a long (strategy.exit trail_*) whose level is off the tick grid (its best price an off-grid high) and that the path of the bar reaches fills at the first tick at or past it in the direction the price travels, the tick below (w9-x1-trail: level 47.639 fills at 47.63, the nearest tick would be 47.64)' }),
  'B-TRAIL-PLACED': Object.freeze({ capture: 'W9-X1', what: 'a strategy.exit trailing stop placed on a bar whose close is already at or past its activation level starts there: its best price is that close, and the stop is live from the next tick (the next open)' }),
  'B-EXIT-GAP-ORDER': Object.freeze({ capture: 'W9-X2', what: 'the take-profits of several exit commands on one trade, each with its reserved part, that one opening tick gaps through fill the level nearest the open first; served only where that is also the last-placed command first' }),
  'B-EXIT-QTY-BASE': Object.freeze({ capture: 'W9-X2', what: 'strategy.exit qty_percent on a trade another exit command has already partly closed is a percentage of the trade size at its entry fill, capped at what is left' }),
  // ── 2026-12-22, a percent size and a partial exit under costs, and a part of a unit. APPENDED, never inserted.
  'B-QTY-COST': Object.freeze({ capture: 'W9-K1', what: 'with no trade open, a market entry\'s percent-of-equity size under a percent commission and a slippage together: equity share / ((signal close plus the slippage for a long, less it for a short) x (1 + commission)), rounded down' }),
  'B-QTY-PART': Object.freeze({ capture: 'W9-X2', what: 'qty_percent of one whole trade that is not a whole number of units is rounded down, never under one unit (strategy.exit and strategy.close, a symbol whose minimum contract is 1)' }),
  'B-SAME-STOP': Object.freeze({ capture: 'Q-S1d', what: 'several exit commands on one trade, each holding its reserved part, all stop-losses or all take-profits at one level, are all filled there (or at the open past it), each its own part, the first-placed command first' }),
  'B-ENTER-CLOSE': Object.freeze({ capture: 'Q-S1d', what: 'an opposite market strategy.entry placed before a whole strategy.close on the same bar, no costs: the entry reverses the position in one order at the next open, and the close finds nothing' }),
  'B-PART-COST': Object.freeze({ capture: 'W9-K4', what: 'a qty_percent part of a long closed under a percent commission, a slippage, or both: a limit part does not slip, a stop or market part does, and each closed part carries the entry fee of its units plus its own exit fee' }),
  // ── 2026-12-24, several market orders on one tick. APPENDED, never inserted.
  'B-PLACED-ORDER': Object.freeze({ capture: 'Q-S1d', what: 'several market strategy.entry orders and whole strategy.close / close_all orders on one opening tick (or one closing tick under process_orders_on_close) are taken one by one in the order the script called them, each against the position the one before it left' }),
  'B-CLOSE-FIFO': Object.freeze({ capture: 'Q-S1h', what: 'a whole strategy.close is one order for the units its trades held when it was called, taken from the oldest open trades first whatever their names' }),
  'B-FUNDS-TURN': Object.freeze({ capture: 'Q-S1i', what: 'a percent-of-equity market entry called after a close of the same side on one bar is dropped where the position still held plus the entry are worth more than the equity, at the close it was called on or, for a long (one tick\'s buys fill before its sells), at the open it would fill at (margin 100, no costs)' }),
  'B-MARGIN-CALL-ONE': Object.freeze({ capture: 'Q-S1i', what: 'a margin call on a short whose loss is worth less than one unit buys back one unit (the manual\'s truncated size is 0)' }),
  'B-MARGIN-CALL-LAST': Object.freeze({ capture: 'Q-S1i', what: 'an order that closes the whole short at an open where a margin call is also due fills first, and no margin call is made' }),
  'B-MARGIN-CALL-LONG': Object.freeze({ capture: 'Q-S1i', what: 'a reversal to long, sized as 100% of the equity at the signal close, that is worth less than one unit more than the equity once the short is closed at the open fills whole, and one unit is sold back at that open' }),
  // ── 2026-12-24, ENGINE 153: what a strategy reads of its own results. APPENDED, never inserted.
  'B-PAST-MID-BAR': Object.freeze({ capture: 'Q-S1e', what: 'an exit whose level an entry filled inside the bar is already past fills at once, at the entry price' }),
  'B-EXIT-FIFO': Object.freeze({ capture: 'Q-S1h', what: 'an exit bound to a trade that is not the oldest takes its units from the oldest trades first' }),
  'B-GAP-EXIT-ENTRY': Object.freeze({ capture: 'Q-S1d', what: 'an opening tick past an exit\'s level and past a waiting entry the other way: the level nearest the open first, each with the size it was called with; entry first, a stop exit still fills as an order of its own and a limit exit goes with its trade' }),
  'B-FUNDS-CALL': Object.freeze({ capture: 'Q-S1i', what: 'a stop or a limit entry whose size at the close of the bar that calls it is past the equity (times the margin) is not placed; against an open position it stays and only closes that position' }),
  'B-MARGIN-CALL-CLOSE': Object.freeze({ capture: 'Q-S1i', what: 'a margin call due at the close of a bar, and at no earlier point of its path, is made after the script has run on that bar' }),
  'B-EXIT-NA-CANCEL': Object.freeze({ capture: 'Q-S1k', what: 'a `strategy.exit` called again with every level na cancels the orders it left waiting' }),
  'B-STOP-TRAIL': Object.freeze({ capture: 'W9-X1', what: 'a `strategy.exit` with a stop-loss and a trailing stop places only the one the price meets first' }),
  'B-MARGIN-CALL-MANY': Object.freeze({ capture: 'Q-S1i', what: 'a margin call on a position of several trades: the size of the manual over the whole position, taken from the oldest' }),
  'B-QTY-FEE': Object.freeze({ capture: 'W9-K1', what: 'a percent-of-equity size leaves room for a fee per contract (added to the price) and per order (taken off the money); a cash size leaves room for none' }),
  'B-COMM-ORDER-SHARE': Object.freeze({ capture: 'W9-K3', what: 'a per-order commission is one fee an order, shared by units among the trades it closes and opens' }),
  'B-EXIT-REVERSAL': Object.freeze({ capture: 'Q-S1f', what: 'a `strategy.exit` with no `from_entry` ends with the position it was called on: a reversal is not covered by it until it is called again' }),
  'B-PYR-CALL': Object.freeze({ capture: 'Q-S1g', what: 'the pyramiding limit is asked of a stop or a limit entry when it is called, counting the market orders called before it, and not when it fills: orders called below the limit all fill, and a call at the limit places nothing and cancels the waiting order of that id' }),
  'B-CARRIED': Object.freeze({ capture: 'Q-S1a', what: 'a stop or limit entry carries the size it had when it was called: its own quantity plus the position then open against it, counting the market orders called before it. At its fill it closes the oldest trades with that size first and opens only what is left' }),
  'B-GAP-AFTER-MARKET': Object.freeze({ capture: 'Q-S1d', what: 'a waiting limit entry the open gaps through fills after the market orders and closes of that open, at the open' }),
  'B-GAP-BESIDE-ENTRY': Object.freeze({ capture: 'Q-S1d', what: 'an exit gapped through at the open that fills a market entry of another name: each fills its own size there' }),
  'B-LIQUIDATION': Object.freeze({ capture: 'W9-V1', what: 'the price a position would be liquidated at, by the manual’s formula, a short’s on the tick above, a long’s on the tick below; none for a long at a margin of 100' }),
  'B-NO-COMMENT': Object.freeze({ capture: 'W9-V1', what: 'the comment of an order placed without one is its id' }),
  'B-TXT-ENTRY-CLOSE-COMMENT': Object.freeze({ capture: 'W9-V1', what: 'a trade a reversing entry with a comment closed: its exit id is that entry id, its exit comment that comment' }),
  'B-NO-TRADE': Object.freeze({ capture: 'Q-S1m', what: 'a trade number with no trade behind it: what is counted in units or money reads 0, a price, a bar, a time, an id or a comment reads na' }),
  'B-EXTREMES': Object.freeze({ capture: 'W9-V1', what: 'the largest drawdown and run-up of the strategy and of each trade, read at every price the emulator walks a bar through and at every fill, from the highest and the lowest closed equity' }),
  'B-TRADE-OPEN': Object.freeze({ capture: 'W9-V1', what: 'the profit of one open trade has its entry fee and the fee of leaving at this close taken off; the percent of a trade is of its entry value and entry fee together' }),
  'B-AVERAGES': Object.freeze({ capture: 'W9-V1', what: 'the averages and percents of the results: the average trade is the net profit over the trades closed, and the percent fee an open trade has paid counts in the gross loss and so in the average losing trade' }),
  'B-LIMIT-LEVEL': Object.freeze({ capture: 'Q-S1e', what: 'a limit entry whose level falls between two ticks fills on the tick beyond it, a buy below and a sell above; one the open is past fills at that open on the nearest tick' }),
  // ── 2026-12-25, ENGINE 155
  'B-ENTRY-NAME': Object.freeze({ capture: 'W9-V1', what: 'the position\'s entry name: the id of the order that opened the oldest trade still open, the empty text when flat' }),
  // ── 2026-12-26, ENGINE 158 (`hist-check-771` to `-788`)
  'B-LEVEL-EXIT-ENTRY': Object.freeze({ capture: 'Q-S1d', what: 'a stop entry or order and the stop-losses of every trade it turns against, all on one level: all fill, the entry first with the size it was called with, then each exit, which opens a trade of its own name' }),
  'B-GAP-EXIT-TURN': Object.freeze({ capture: 'Q-S1d', what: 'a market entry the other way at an open that is also past an exit\'s level of the trade it closes: the entry fills, the exit goes with that trade' }),
  'B-CLOSE-GAP-EXIT': Object.freeze({ capture: 'Q-S1d', what: 'a strategy.close_all at an open that is also past an exit\'s level: the close fills, the exit goes with the position' }),
  'B-EXIT-SAME-ID': Object.freeze({ capture: 'Q-S1k', what: 'one strategy.exit id called for two entries is two exits, each with its own levels' }),
  'B-EXIT-PART-TICKS': Object.freeze({ capture: 'Q-S1k', what: 'a profit or loss that is not a whole number of ticks is kept as it is; the price it gives goes to the tick as any level between two does' }),
  'B-TRAIL-PART-TICKS': Object.freeze({ capture: 'W9-X1', what: 'a trail_offset that is not a whole number of ticks loses the part' }),
  'B-TRAIL-HALF': Object.freeze({ capture: 'W9-X1', what: 'a trailing stop with an activation and no offset (or one of 0) leaves at the activation price itself; an offset with no activation places nothing' }),
  'B-FILLS-SIZE': Object.freeze({ capture: 'W9-P2', what: 'a market entry an extra execution calls is sized at the path\'s next point, where it fills: the equity and the price are both of that point' }),
  'B-FILLS-REENTER': Object.freeze({ capture: 'W9-P2', what: 'a position closed at the open and a market entry the script calls on that fill: the entry fills at that same open' }),
  // ── 2026-12-26, ENGINE 158 (`hist-check-789` to `-822`)
  'B-QTY-NONE': Object.freeze({ capture: 'Q-S1a', what: 'a size of 0, or of less than one whole unit, opens nothing: called flat no order is placed, called against a position it only closes it' }),
  'B-FEE-ANY-ORDER': Object.freeze({ capture: 'W9-K1', what: 'a percent commission is charged on every order alike: strategy.order, a trailing stop, a fill inside the bar under calc_on_order_fills' }),
  'B-PART-EACH': Object.freeze({ capture: 'W9-X2', what: 'a strategy.exit percent over several trades is a percent of each trade by itself; the parts fill by the nearest level first' }),
  'B-TRAIL-AT-ENTRY': Object.freeze({ capture: 'W9-X1', what: 'a trailing stop whose activation the entry is already at or past follows the price from the entry on' }),
  'B-GAP-AGAIN': Object.freeze({ capture: 'Q-S1d', what: 'an entry called again on the side already held, at an open past the exits of what is held: the entry first (dropped at the pyramiding limit), then the exits; a short past its stop is bought back first, that stop is used up, and the entry then sells' }),
  'B-REVERSE-DROPS-EXITS': Object.freeze({ capture: 'Q-S1i', what: 'a market reversal the funds refuse puts the exits of the held trade to sleep until the script calls them again or a margin call wakes them, and cancels a strategy.close called after it' }),
  'B-SAME-LIMIT': Object.freeze({ capture: 'Q-S1d', what: 'limit entries of one side waiting at one price fill there in the order of their calls' }),
  'B-FILLS-LEVELS': Object.freeze({ capture: 'W9-P2', what: 'under calc_on_order_fills an exit already waiting on a trade and called again on a fill between two points of the path takes its new levels at the next point' }),
  'B-QTY-MARGIN0': Object.freeze({ capture: 'Q-S1a', what: 'a percent-of-equity default size above 100 where the side margin is 0 is 100' }),
  'B-FILLS-CALL': Object.freeze({ capture: 'W9-P2', what: 'under calc_on_order_fills a margin call is a fill: the script runs again on it' }),
  'B-FILLS-LAST': Object.freeze({ capture: 'W9-P2', what: 'under calc_on_order_fills an order called at the bar\'s last extreme fills at the next open, never at the close' }),
  'B-MARGIN-CALL-PARTS': Object.freeze({ capture: 'Q-S1i', what: 'a margin call takes its units out of the share of the exit called last' }),
  'B-ENTRIES-EXITS': Object.freeze({ capture: 'Q-S1d', what: 'two market entries of opposite sides on one open, with exits: each has the size of its call, the buy fills before the sell, then their exits whose level the open is past, stops before limits; a stop sells the whole size its trade opened with and opens a trade of its own name with the rest' }),
})

export const BROKER_RULE_IDS = Object.freeze(Object.keys(BROKER_RULES))

/** ⭐ W9-T13a r3 — ONE AUTHORITY over "this figure is net of commission". A trade's profit is net of
 *  its commission (R6 `strategy.closedtrades.profit`: "reduced by the trade's commissions"). A ZERO
 *  commission is the version's default (B-DEFAULTS, "M Commission: If not specified, the strategy
 *  applies no commission") or a declared 0, which the declaration the broker holds does not tell
 *  apart, so every figure that reads a profit (its sign included) rests on COMMISSION_RULE.
 *  ⭐⭐ W9-T5 — a NON-ZERO `commission_value` rests instead on its type's rule (COMMISSION_TYPE_RULES),
 *  and on B-DEFAULTS too when the type is not declared (R6 `commission_type`: "The default is
 *  strategy.commission.percent"). `commissionRulesOf` is the ONE place that decides which; `broker.js`
 *  (the strategy.* values, the margin check, equity) and `brokerReport.js` (the report) both ask it. */
export const COMMISSION_RULE = 'B-DEFAULTS'
/** W9-T5: the rule each `commission_type` rests on (R6 constants `strategy.commission.*`). */
export const COMMISSION_TYPE_RULES = Object.freeze({
  percent: 'B-COMM-PCT',
  cash_per_contract: 'B-COMM-CONTRACT',
  cash_per_order: 'B-COMM-ORDER',
})
/** The rules a figure that reads a commission rests on, for the run's declared-or-defaulted commission
 *  `{ type, value, typeDefaulted }` (`ast/strategyBroker.js`; the record's `settings.commission`).
 *  A missing or zero commission: exactly `[COMMISSION_RULE]`, as before W9-T5. */
export function commissionRulesOf(commission) {
  const c = commission || {}
  if (!(typeof c.value === 'number' && c.value > 0)) return [COMMISSION_RULE]
  const r = COMMISSION_TYPE_RULES[c.type]
  if (!r) throw new Error(`commission type \`${c.type}\` is not one brokerRules.js names`)
  return c.typeDefaulted === false ? [r] : [r, COMMISSION_RULE]
}
/** The broker's values that read a commission: a profit net of it, or (W9-T5) the fee itself. */
export const COMMISSION_NET_VALUES = Object.freeze([
  'strategy.wintrades', 'strategy.losstrades', 'strategy.eventrades',
  'strategy.netprofit', 'strategy.netprofit_percent', 'strategy.grossprofit', 'strategy.grossloss',
  'strategy.openprofit', 'strategy.equity', 'strategy.closedtrades.profit',
  'strategy.closedtrades.commission', 'strategy.opentrades.commission',
  'strategy.max_drawdown', 'strategy.max_drawdown_percent', 'strategy.max_runup', 'strategy.max_runup_percent',
  'strategy.avg_trade', 'strategy.avg_winning_trade', 'strategy.avg_losing_trade', 'strategy.openprofit_percent',
  'strategy.grossprofit_percent', 'strategy.grossloss_percent', 'strategy.margin_liquidation_price', 'strategy.opentrades.profit', 'strategy.opentrades.profit_percent',
  'strategy.opentrades.max_drawdown', 'strategy.opentrades.max_drawdown_percent', 'strategy.opentrades.max_runup', 'strategy.opentrades.max_runup_percent',
  'strategy.closedtrades.profit_percent', 'strategy.closedtrades.max_drawdown', 'strategy.closedtrades.max_drawdown_percent',
  'strategy.closedtrades.max_runup', 'strategy.closedtrades.max_runup_percent',
])

/** ⭐ W9-T8: the rule and capture row of each `strategy.risk.*` command the broker reads (the declaration's
 *  `risk` keys, `ast/strategyBroker.js` readRiskCall). ONE TABLE: the broker's refusals name these rows. */
export const RISK_RULES = Object.freeze({
  allow: 'B-RISK-ALLOW',
  maxDrawdown: 'B-RISK-DDOWN',
  drawdownHalt: 'B-RISK-DDOWN-HALT',
  intradayLoss: 'B-RISK-DAY-LOSS',
  lossDays: 'B-RISK-LOSS-DAYS',
  maxPosition: 'B-RISK-MAX-SIZE',
  intradayOrders: 'B-RISK-DAY-ORDERS',
})

/** The capture row that pins `ruleId`; throws for a rule this table does not name. */
export function ruleCapture(ruleId) {
  if (!Object.prototype.hasOwnProperty.call(BROKER_RULES, ruleId)) {
    throw new Error(`broker rule \`${ruleId}\` is not named in brokerRules.js`)
  }
  return BROKER_RULES[ruleId].capture
}

// ─── W9-T12: PRESENTATION RULES (not emulator rules) ─────────────────────────────
//
// A rule about how a backtest is SHOWN, not how it fills. It is pinned by the same ledger
// (`brokerPins.resolved.json`, `pinned(ruleId)`) and lands the same way (a ledger entry plus a
// `SCRIPT_ENGINE_VERSION` bump, design rule 7), but it is never an emulator rule: `ruleCapture`
// and every broker rail keep reading `BROKER_RULES` alone.
export const MARKER_RULE = 'MK-LOOK'
export const PRESENTATION_RULES = Object.freeze({
  [MARKER_RULE]: Object.freeze({ capture: 'W9-MK1', what: 'how TradingView draws a strategy\'s trade markers (shape, colour, text, placement)' }),
})
export const PRESENTATION_RULE_IDS = Object.freeze(Object.keys(PRESENTATION_RULES))

/** ⭐ The ledger's vocabulary: an emulator rule or a presentation rule, nothing else. */
export function isLedgerRuleId(id) {
  return typeof id === 'string' && (Object.prototype.hasOwnProperty.call(BROKER_RULES, id)
    || Object.prototype.hasOwnProperty.call(PRESENTATION_RULES, id))
}

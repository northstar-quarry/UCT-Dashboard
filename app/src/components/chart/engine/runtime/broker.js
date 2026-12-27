// app/src/components/chart/engine/runtime/broker.js
//
// ─── ⭐⭐ S1 — TRADINGVIEW'S BROKER EMULATOR, THE PART THE REFERENCE SETTLES ─────
//
// A `strategy()` script places orders; TradingView's "broker emulator" fills them
// against the chart's own bars and exposes the result as `strategy.*` values
// (`strategy.position_size`, `strategy.position_avg_price`, ...). Every rule in
// this file is one of the rules `docs/pine/strategy-broker-spec.md` derives from
// TradingView's own text — the Pine v4/v5/v6 Language Reference (extracted with
// `docs/pine/pine-reference-extraction.md`) and the User Manual's "Strategies"
// page. Each rule below carries its spec id (`[B-..]`).
//
// ⛔⛔ WHAT THE TEXT DOES NOT SETTLE STOPS THE RUN BY NAME (`BrokerRefusal`,
// guard `runtime:strategy-unsettled`), naming the probe that would settle it
// (`docs/pine/capture-queue-2026-10-05-s1.md`). A broker that guesses produces a
// position size TradingView does not have, on a chart a member trades from; a
// stopped run produces a sentence. So every branch that would need a guess is a
// throw, and the throw fires only when the run actually REACHES that case — a
// script that never meets it is served in full.
//
// ⭐ DETERMINISTIC AND PURE: no clock, no module state. The same orders over the
// same bars give the same fills forever (the VM's own purity contract).
//
// ⭐ HISTORICAL ONLY, BY CONSTRUCTION. TradingView's default strategy executes once
// per CLOSED bar ([B-EXEC]); the VM does not run a broker program on a forming
// bar at all (`vm.js`), so no realtime tick ever reaches this file.

import { pinned } from './brokerPins.js'
import { createExtremes } from './brokerExtremes.js'
import { ruleCapture, UNPINNED_GUARD, COMMISSION_NET_VALUES, commissionRulesOf, RISK_RULES, BROKER_UNSETTLED_GUARD } from './brokerRules.js'
import { exitIdOf, RISK_CLOSE_LABELS, witnessedExitIdOf } from './strategyRecord.js'

// declared in brokerRules.js (one authority); re-exported here under its old name for every importer
export { BROKER_UNSETTLED_GUARD }
export const BROKER_START_GUARD = 'runtime:strategy-start'
export { UNPINNED_GUARD }

/** A stop of the run at a rule the spec does not settle. `probe` names the queue
 *  item that would settle it. */
export class BrokerRefusal extends Error {
  /** `setting` (ruling D12): the refusal is about a SETTING the run would have to assume (its name), not about
   *  a fill or a value. A capture our run refuses this way is an expected refusal: it exercised nothing. */
  constructor(message, probe, setting) {
    // ⭐ W9-T7: a W9 capture row is queued in the W9 design (5.2), not in S1's queue
    const where = /^W9-[A-Z]{1,2}\d/.test(String(probe || '')) ? 'docs/pine/W9-STRATEGY-DESIGN.md 5.2' : 'docs/pine/capture-queue-2026-10-05-s1.md'
    super(`${message}${probe ? ` (unsettled: ${probe}, ${where})` : ''}`)
    this.name = 'BrokerRefusal'
    this.guard = BROKER_UNSETTLED_GUARD
    this.probe = probe || null
    this.setting = typeof setting === 'string' && setting ? setting : null
  }
}
/** Ruling D12 (2026-11-16): the setting a Pine v4 strategy leaves to its default and no source settles. */
export const V4_MARGIN_DEFAULT_SETTING = 'v4-margin-default'

/** ⭐⭐ W9-T1 — a run REACHED an emulator rule that no MATCHing capture pins. Names the rule and
 *  the capture row that would pin it (`brokerRules.js`). Never a silent value. */
export class BrokerUnpinned extends Error {
  constructor(rule) {
    const cap = ruleCapture(rule)
    super(`the broker rule ${rule} is not pinned by a matching TradingView capture`
      + `${cap ? ` (capture row ${cap}, docs/pine/W9-STRATEGY-DESIGN.md 5.2)` : ' (no capture row is queued for it yet)'}`)
    this.name = 'BrokerUnpinned'
    this.guard = UNPINNED_GUARD
    this.rule = rule
    this.capture = cap
  }
}

/** ⭐⭐ W9-T1 — the run's bars are not the window a backtest may start from (3.4). */
export class BrokerStart extends Error {
  constructor(message) {
    super(message)
    this.name = 'BrokerStart'
    this.guard = BROKER_START_GUARD
  }
}

/** The broker's operations: name -> its parameters (positional, the frontend
 *  places named arguments) and what it leaves on the stack. ⭐ ONE TABLE: the
 *  program validator (`program.js`) and the front end both read it. */
export const BROKER_OPS = Object.freeze({
  // the symbol's tick and point value, through the columnar lane's own authority
  // (`syminfo.mintick` / `syminfo.pointvalue`, settled per symbol at bind)
  '#symbol': { params: ['mintick', 'pointvalue'], returns: 'void' },
  // ⭐⭐ W9-T7 — `oca_*`, `strategy.order`, the exit's `qty` / `qty_percent` / `trail_*`, and the
  // close's `qty` / `qty_percent` / `immediately` are parameters now (each behind its own rule,
  // `brokerRules.js`); `when` stays LAST so `vm.js`'s positional spread needs no special case.
  // ⭐⭐ W9-T7-F1 — the `comment*` labels ride too, for the ORDER LOG only (`ORDER_COMMENT_PARAMS`): no fill,
  // size or price reads them. The front end passes a LITERAL comment and nothing else (`ast/strategyBroker.js`).
  'strategy.entry': { params: ['id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'when'], returns: 'void' },
  'strategy.order': { params: ['id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'when'], returns: 'void' },
  'strategy.close': { params: ['id', 'qty', 'qty_percent', 'immediately', 'comment', 'when'], returns: 'void' },
  'strategy.close_all': { params: ['immediately', 'comment', 'when'], returns: 'void' },
  'strategy.exit': { params: ['id', 'from_entry', 'qty', 'qty_percent', 'profit', 'limit', 'loss', 'stop',
    'trail_price', 'trail_points', 'trail_offset', 'comment', 'comment_profit', 'comment_loss', 'comment_trailing', 'when'], returns: 'void' },
  'strategy.cancel': { params: ['id', 'when'], returns: 'void' },
  'strategy.cancel_all': { params: ['when'], returns: 'void' },
  // ── values ──
  'strategy.position_size': { params: [], returns: 'number' },
  'strategy.position_avg_price': { params: [], returns: 'number' },
  // ⭐ ENGINE 155 — a TEXT: the id of the order that opened the oldest trade still open (`hist-check-664`)
  'strategy.position_entry_name': { params: [], returns: 'string' },
  'strategy.opentrades': { params: [], returns: 'number' },
  'strategy.closedtrades': { params: [], returns: 'number' },
  'strategy.wintrades': { params: [], returns: 'number' },
  'strategy.losstrades': { params: [], returns: 'number' },
  'strategy.eventrades': { params: [], returns: 'number' },
  'strategy.netprofit': { params: [], returns: 'number' },
  'strategy.netprofit_percent': { params: [], returns: 'number' },
  'strategy.grossprofit': { params: [], returns: 'number' },
  'strategy.grossloss': { params: [], returns: 'number' },
  'strategy.openprofit': { params: [], returns: 'number' },
  'strategy.equity': { params: [], returns: 'number' },
  'strategy.initial_capital': { params: [], returns: 'number' },
  // ⭐⭐ ENGINE 153 — the worst fall and best rise, the averages and what was held at most (`brokerExtremes.js`, `hist-check-531` to `-540`)
  'strategy.max_drawdown': { params: [], returns: 'number' },
  'strategy.max_drawdown_percent': { params: [], returns: 'number' },
  'strategy.max_runup': { params: [], returns: 'number' },
  'strategy.max_runup_percent': { params: [], returns: 'number' },
  'strategy.avg_trade': { params: [], returns: 'number' },
  'strategy.avg_winning_trade': { params: [], returns: 'number' },
  'strategy.avg_losing_trade': { params: [], returns: 'number' },
  'strategy.openprofit_percent': { params: [], returns: 'number' },
  'strategy.grossprofit_percent': { params: [], returns: 'number' },
  'strategy.grossloss_percent': { params: [], returns: 'number' },
  'strategy.margin_liquidation_price': { params: [], returns: 'number' },
  'strategy.max_contracts_held_all': { params: [], returns: 'number' },
  'strategy.max_contracts_held_long': { params: [], returns: 'number' },
  'strategy.max_contracts_held_short': { params: [], returns: 'number' },
  'strategy.opentrades.profit': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.profit_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.max_drawdown': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.max_drawdown_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.max_runup': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.max_runup_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.profit_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.max_drawdown': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.max_drawdown_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.max_runup': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.max_runup_percent': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.entry_price': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.entry_bar_index': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.size': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.entry_price': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.exit_price': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.entry_bar_index': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.exit_bar_index': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.size': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.profit': { params: ['trade_num'], returns: 'number' },
  // ⭐ W9-T5: the fees a trade paid (R6: "the sum of entry and exit fees paid in the ... trade")
  'strategy.closedtrades.commission': { params: ['trade_num'], returns: 'number' },
  'strategy.opentrades.commission': { params: ['trade_num'], returns: 'number' },
  // ⭐ value read-backs: the UNIX time, in milliseconds, of the bar a trade's entry / exit filled on
  // (R6 `strategy.closedtrades.entry_time`: "Returns the UNIX time of the closed trade's entry, expressed in
  // milliseconds"; that it is the fill BAR's `time` is what the std set's S10 / S11 plots witness)
  'strategy.opentrades.entry_time': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.entry_time': { params: ['trade_num'], returns: 'number' },
  'strategy.closedtrades.exit_time': { params: ['trade_num'], returns: 'number' },
  // ⭐⭐ W9-T7-F1 — a trade's order ids and comments, read off the ORDER LOG (the one authority the record's
  // `orders` and `trades.exitId` are built from). TEXT values (`returns: 'string'`, as a drawing op's text).
  'strategy.opentrades.entry_id': { params: ['trade_num'], returns: 'string' },
  'strategy.opentrades.entry_comment': { params: ['trade_num'], returns: 'string' },
  'strategy.closedtrades.entry_id': { params: ['trade_num'], returns: 'string' },
  'strategy.closedtrades.entry_comment': { params: ['trade_num'], returns: 'string' },
  'strategy.closedtrades.exit_id': { params: ['trade_num'], returns: 'string' },
  'strategy.closedtrades.exit_comment': { params: ['trade_num'], returns: 'string' },
})

/** ⭐ W9-T7-F1 — the order commands' label parameters (`BROKER_OPS`): logged, never read by a fill. */
export const ORDER_COMMENT_PARAMS = Object.freeze(['comment', 'comment_profit', 'comment_loss', 'comment_trailing'])

/** The values the broker serves (no arguments) — the front end's vocabulary. */
export const BROKER_VALUE_NAMES = Object.freeze(Object.keys(BROKER_OPS)
  .filter((k) => k.startsWith('strategy.') && BROKER_OPS[k].returns !== 'void' && BROKER_OPS[k].params.length === 0))
/** The per-trade functions it serves (one `trade_num` argument). */
export const BROKER_TRADE_FNS = Object.freeze(Object.keys(BROKER_OPS)
  .filter((k) => BROKER_OPS[k].params.length === 1 && BROKER_OPS[k].params[0] === 'trade_num'))
/** The order commands it serves. */
export const BROKER_ORDER_OPS = Object.freeze(Object.keys(BROKER_OPS)
  .filter((k) => k.startsWith('strategy.') && BROKER_OPS[k].returns === 'void'))

// ⭐ A Pine `bool` / series condition in this VM is 1 / 0, and `na` is NaN. An
// ABSENT `when` (`undefined`) is the documented default `true` ([B-WHEN]).
const truthy = (v) => v === undefined || v === true || (typeof v === 'number' && Number.isFinite(v) && v !== 0)
const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const idText = (v, what) => {
  if (typeof v === 'string') return v
  throw new BrokerRefusal(`${what} takes a text id, got ${v === undefined ? 'nothing' : typeof v}`)
}

/**
 * Make one run's broker.
 *
 * @param {object} cfg   `program.broker` — the declaration as the front end read it:
 *   `{ pyramiding, defaultQty, qtyType, qtyValue, initialCapital, marginLong, marginShort }`.
 *   `defaultQty` is the FIXED default size (`null` for a cash / percent default or none);
 *   `qtyType` / `qtyValue` are the declared-or-defaulted `default_qty_*`, which `defaultSize`
 *   turns into units for an order whose `qty` is na ([B-QTY], W9-T4).
 * @param {object} data  `{ series }` — the VM's price series (open, high, low, close).
 */
export function makeBroker(cfg, data) {
  const [O, H, L, C] = data.series
  const times = data.barTimes || null
  // ⭐⭐ W9-T1 — `pinned(rule)`, asked when the run REACHES a rule. One-argument calls only: the
  // test-only pin set arrives as `data.isPinned` (a predicate), never as `pinned`'s second argument.
  const isPinned = typeof data.isPinned === 'function' ? data.isPinned : (id) => pinned(id)
  // ⭐ W9-T4 r1 — the symbol's minimum contract (`syminfo.mincontract`), as the run context states it;
  // undefined when no witnessed source states it (W9-T4-F1: `runtimeColumns.js` derives it from
  // `symbolScope.json::min_contract`, which serves no row until a capture lands one)
  const minContract = data.minContract
  /** the bar the broker is working on (a command's bar, or the bar whose fills are being walked); -1 before the first */
  let nowBar = -1
  /** rule -> the bar the run FIRST asked it on (-1: before the first bar). Ruling D11 reads it: a capture that
   *  DIVERGEs at an event names as its culprit set the rules first exercised on that event's bar. */
  const okRules = new Map()
  const rule = (id) => {
    if (okRules.has(id)) return
    if (!isPinned(id)) throw new BrokerUnpinned(id)
    okRules.set(id, nowBar)
  }
  const defaulted = cfg.defaulted || {}
  // ⭐⭐ RULING D12 (coordinator, owner-delegated, 2026-11-16) — THE PINE v4 MARGIN DEFAULT IS NOT SETTLED. The v4
  // reference reads `margin_long` / `margin_short` 100 (`ast/strategyBroker.js` DECLARATION_DEFAULTS), and
  // TradingView read 0 back on both v4 captures of 2026-11-15 (w9-q-s1a-size-v4, w9-q-s1b-defaults-v4: one
  // declaration shape, `strategy(title, overlay)`, so witnessed for that shape only). A run that would have to
  // assume it is not the run TradingView made: it stops here, at bind, by name, before any rule is asked. The
  // default is NOT changed to 0 on that evidence. A v4 script that states both margins is unaffected.
  // ⭐⭐ RULING D12b (2026-11-17) — the capture wins where it witnesses the RUN: for EXACTLY the declaration shape both
  // v4 captures have, `strategy(title, overlay)`, the margins are the 0 TradingView read back (`ast/strategyBroker.js`
  // sets them, `v4MarginReadBack`), served behind B-V4-MARGIN0; both captures grade MATCH at it. Every other v4 shape
  // that states no margin still stops here, as D12 rules.
  // ⭐ (2026-11-19, D12b point 4) two more shapes settled by their own captures (`ast/strategyBroker.js` V4_MARGIN0_SHAPES)
  if (cfg.version === 4 && defaulted.margin === true) {
    if (cfg.v4MarginReadBack !== true) {
      // ⭐ D12c (2026-12-11): a v4 strategy stating NEITHER margin runs at 0 (`v4MarginReadBack`); only one stated
      // alone reaches here (not captured)
      throw new BrokerRefusal('this Pine v4 strategy states only one of `margin_long` / `margin_short`, and what '
        + 'TradingView uses for the other is not measured: with neither stated it runs both at 0 (16 captures), and the '
        + 'v4 reference reads 100; state both margins in strategy() to run it', 'Q-S1b',
      V4_MARGIN_DEFAULT_SETTING)
    }
    rule('B-V4-MARGIN0')
  }
  // ⭐⭐ (2026-11-17) [B-V3] a Pine v2 / v3 strategy runs on what the two committed v2 / v3 report captures witness:
  // their order calls (`ast/strategyBroker.js` V3_SIGNATURES) and the Properties TradingView read back for them (fixed 1,
  // capital 100,000, pyramiding 1, no cost, NO margin input). Asked once, before the first bar: it is the whole run's model.
  if ((Number(cfg.version) || 1) < 4) rule('B-V3')
  const maxEntries = Math.max(1, Math.floor(Number(cfg.pyramiding) || 0)) // [B-PYR]
  // ⭐⭐ W9-T6 — FILL TIMING, read from the declaration (`ast/strategyBroker.js`). Each setting off its
  // default asks its own rule when a run REACHES it, so a run that never does is unchanged.
  const poc = cfg.processOrdersOnClose === true // [B-POC] process_orders_on_close
  const coof = cfg.calcOnOrderFills === true // [B-FILLS] calc_on_order_fills
  // [B-TICK-HIST] R6 `calc_on_every_tick`: "a new execution ... on every available tick in each REALTIME
  // bar" - on history a bar executes once on its close. Asked once, before the first bar: it is the
  // whole run's execution model. (The forming bar is refused separately, Q-S1o, in `vm.js`.)
  if (cfg.calcOnEveryTick === true) rule('B-TICK-HIST')
  // ⭐⭐ W9-T5 — COSTS, read from the declaration (`ast/strategyBroker.js`). A zero commission and a zero
  // slippage change nothing and ask nothing new (`costOn` / `slipTicks` false: every figure below takes
  // its pre-W9-T5 expression exactly). A non-zero one asks its rule (`commissionRulesOf`, B-SLIPPAGE) at
  // the first fill that pays it, so a run that never fills is unchanged.
  const comm = cfg.commission && typeof cfg.commission === 'object' ? cfg.commission : { type: 'percent', value: 0 }
  const costOn = finite(comm.value) && comm.value > 0
  /** ⭐⭐ ENGINE 158 [B-CLOSE-ANY] `close_entries_rule = "ANY"`: a close or an exit takes its units from the trades of its own entry, whatever older ones are open
   *  (`opt-close-entries-any`, `s1b-v4-margin-g7`, `hist-check-691`, NYSE:RDDT 1D) */
  const closeAny = cfg.closeAny === true
  /** counts the levels given to waiting orders, exits among them: which of two was given its price first */
  let stamps = 0
  const slipTicks = Number.isInteger(cfg.slippage) && cfg.slippage > 0 ? cfg.slippage : 0
  /** a percent commission AND a slippage together ([B-QTY-COST]) */
  const bothCosts = costOn && comm.type === 'percent' && slipTicks > 0
  /** no per-contract and no per-order fee: the costs the 2026-12-22 captures ran, each alone, both, or none (size-check-3, -4, -5, -8) */
  // (engine 158: a fee per contract with a slippage too, on the close as well, `hist-check-855`)
  const costsSeen = !costOn || comm.type === 'percent' || comm.type === 'cash_per_contract'
  const commRules = commissionRulesOf(comm)
  /** every figure that reads a commission (a net profit, equity, the fee itself) asks this */
  const askCommission = () => { for (const r of commRules) rule(r) }
  const COMM_ROW = { percent: 'W9-K1', cash_per_contract: 'W9-K2', cash_per_order: 'W9-K3' }
  // ⭐⭐ W9-T8 — strategy.risk.*, read from the declaration (`ast/strategyBroker.js` readRiskCall). With no risk
  // command `riskOn` is false and every risk line below returns at once: the run is exactly the pre-T8 run.
  const risk = cfg.risk && typeof cfg.risk === 'object' ? cfg.risk : {}
  const allow = typeof risk.allow === 'string' ? risk.allow : null
  const maxDd = risk.maxDrawdown && typeof risk.maxDrawdown === 'object' ? risk.maxDrawdown : null
  const dayCap = Number.isInteger(risk.intradayOrders) ? risk.intradayOrders : null
  const dayLoss = risk.intradayLoss && typeof risk.intradayLoss === 'object' ? risk.intradayLoss : null
  const lossDays = Number.isInteger(risk.lossDays) ? risk.lossDays : null
  const maxPos = finite(risk.maxPosition) ? risk.maxPosition : null
  const haltOn = maxDd !== null || dayCap !== null || dayLoss !== null || lossDays !== null
  const riskOn = allow !== null || maxPos !== null || haltOn
  /** the capture row of the risk command(s) this run declares (W9 design 5.2) */
  const riskRow = allow !== null || maxDd !== null || maxPos !== null ? 'W9-R1' : 'W9-R1i'
  /** ⛔ every W9-R1 / W9-R1i probe runs at the default fill timing with no cost: a risk command combined with
   *  process_orders_on_close, calc_on_order_fills, a commission or a slippage stops the run by name. */
  const riskDefaultOnly = (what, percentToo = false) => {
    if (poc || coof) {
      throw new BrokerRefusal(`${what} under ${poc ? 'process_orders_on_close' : 'calc_on_order_fills'} is not served `
        + '(no capture combines the two)', riskRow)
    }
    // (engine 158: a percent commission beside `allow_entry_in`, `hist-check-698`, and beside the orders of a day, `-695`)
    if ((costOn && !(percentToo && comm.type === 'percent')) || slipTicks) {
      throw new BrokerRefusal(`${what} with ${costOn ? `a commission (${comm.type})` : `a slippage of ${slipTicks} ticks`} is not `
        + 'served (no capture combines the two)', riskRow)
    }
  }
  /** which tick the fill being made is on: 'open' | 'path' | 'poc' | 'vertex' (W9-T5) */
  let costTick = 'open'
  /** ⭐ W9-T5 [B-COMM-ORDER] fees charged by the order being filled: a per-order fee is ONE per order */
  let orderFees = 0
  /** the units of the order being filled, where it fills more than one trade ([B-COMM-ORDER-SHARE]) */
  let orderUnits = NaN
  /** the price of the tick an extra execution runs on ([B-FILLS]); `null` while the script runs on the close */
  let tickPx = null
  let mintick = NaN
  let pointvalue = NaN
  let seq = 0

  // ─── ⭐⭐ W9-T7-F1: THE ORDER LOG ───────────────────────────────────────────
  /**
   * One row per order this broker HELD, in the order it placed them: what the script asked, and what
   * became of it (placed, then filled, cancelled or rejected, and why).
   *
   * ⛔⛔ A RECORD OF THIS BROKER'S RUN, NOT A RULE. Every log line writes AFTER the broker decided, asks no
   * rule and cannot throw (no `rule`, no `needSymbol`): no fill, size, price, refusal or number value reads
   * the log, so a run with it is the run without it. The only readers are the record (`summary`) and the
   * TEXT values (`strategy.*trades.entry_id` / `exit_id` / `*_comment`), which read it because it is the one
   * authority over a trade's order ids and comments.
   *
   * Rows (`kind`):
   *  - `entry` / `order`: one per order object `placeOrder` holds; a modification ([B-MODIFY]) is the same row;
   *  - `close` / `close_all`: one per market close queued (a second call on one bar is no new order,
   *    [B-CLOSE]), or filled on its own tick (`immediately`, [B-IMMEDIATELY]). Its `id` is null: TradingView
   *    names such an exit itself (R6 `comment`: "instead of the automatically generated exit identifier") and
   *    no text states the name; `from` is the entry id it closes (null for close_all);
   *  - `exit`: one per exit command AND trade it is bound to ([B-EXIT-BIND]): the bracket (take-profit,
   *    stop-loss, trailing stop) that command places for that trade. An exit waiting on an unfilled entry
   *    has no row yet (R6 `strategy.exit`: "the strategy waits and does not create the exit orders until
   *    after the entry order executes"); nor has one that MAY cover the trade a reversal opened (Q-S1f).
   *
   * ⭐ ONE AUTHORITY PER LINK: which trades a row opened or closed is NOT kept on the row. Each trade carries
   * the row that opened it (`oid`) and each closed trade the row that closed it (`xid`); `summary` derives
   * the rows' `opened` / `closed` lists from them.
   */
  const log = []
  let fillsLogged = 0
  /** the row whose fill is closing trades right now (`closeTrade` / `closePart` stamp it as `xid`) */
  let closingRow = null
  /** A label as the log keeps it: `undefined` (not passed) and '' are no comment; a text is kept; anything
   *  else is a comment the front end did not hand over (an expression: `ast/strategyBroker.js` passes only a
   *  literal), which the log marks unrecorded rather than guess. */
  const labelOf = (v) => (v === undefined || v === '' ? { text: null, recorded: true }
    : typeof v === 'string' ? { text: v, recorded: true } : { text: null, recorded: false })
  const logRow = (fields) => {
    const r = { n: log.length + 1, ...fields, placedTime: timeOf(nowBar), modifiedTime: null, triggerTime: null,
      status: 'placed', why: null, endTime: null, fillTime: null, fillPrice: null, fillQty: null, rule: null, leg: null,
      fillSeq: null, fillTick: null }
    log.push(r)
    return r
  }
  const rowOf = (n) => (Number.isInteger(n) && n >= 1 && n <= log.length ? log[n - 1] : null)
  /** a row that ended without a fill: `cancelled` or `rejected`, and why */
  const endRow = (r, status, why) => {
    if (!r || r.status !== 'placed') return
    r.status = status
    r.why = why
    r.endTime = timeOf(nowBar)
  }
  const logFill = (r, bar, price, qty, leg) => {
    if (!r) return
    dayOrders += 1
    r.status = 'filled'
    r.fillTime = timeOf(bar)
    r.fillPrice = price
    r.fillQty = qty
    r.rule = fillRule
    // the place of this fill among all fills, and the tick it was made on (`open`, `path`, `poc`, `vertex`, or `now` for a close
    // the script asked for at once): the trade markers stack by the one and ask the other (`tradeMarkers.js`)
    r.fillSeq = (fillsLogged += 1)
    r.fillTick = fillRule === 'B-IMMEDIATELY' ? 'now' : costTick
    if (leg) {
      r.leg = leg
      // R6 `strategy.exit` `comment_profit` / `_loss` / `_trailing`: "the Strategy Tester and the chart show this text
      // for the order instead of the specified `id` or `comment`"; `comment`: "The command ignores this value if the
      // call includes an argument for a `comment_*` parameter that applies to the order."
      const own = r.legComments ? r.legComments[leg] : undefined
      if (own) { r.comment = own.text; r.commentRecorded = own.recorded }
    }
  }
  /** close-side bookkeeping around a fill that closes trades: `fn` runs with `closingRow` = row `r` */
  const closingWith = (r, fn) => {
    const keep = closingRow
    closingRow = r ? r.n : null
    try { return fn() } finally { closingRow = keep }
  }

  /** open trades, oldest first: `{ entryId, dir, qty, price, bar, exact }` */
  const open = []
  /** closed trades, in close order: `+ { exitPrice, exitBar, profit }` (profit in price units × qty) */
  const closed = []
  /** unfilled entry orders: `{ id, kind ('entry' | 'order'), dir, qty, type, level, limit, placedBar,
   *  immediate, oca }`. A stop-limit waits as `type: 'stoplimit'` (its `level` the stop) and becomes a
   *  `limit` at `limit` once the stop is reached ([B-STOP-LIMIT], W9-T7). */
  let entries = []
  /** unfilled market exits from `strategy.close` / `close_all`: `{ kind, id, spec }` (`spec` the
   *  partial size, [B-CLOSE-QTY]) */
  let closes = []
  let placed = 0                        // the order the script placed its market orders in ([B-CLOSE-ENTER])
  /** exit commands: `{ id, fromEntry, tp, sl, trail, qtySpec, all, trades:Set, orders:Set, maybe:Set,
   *  res:Map(trade -> reserved units), trailState:Map(trade -> { best }), done:Set }` */
  let exits = []
  /** ⭐ W9-T7 [B-EXIT-QTY] the trades each exit id has already exited from, kept past the command's
   *  own life: R4 `strategy.exit` "If the function strategy.exit is called once, it exits a position
   *  only once", so an exit re-called every bar does not exit the same trade a second time. */
  const exitDone = new Map()
  /** ⭐⭐ ENGINE 153 [B-EXTREMES] the worst fall and the best rise so far; `unmeasured` names what happened in this run that no reading
   *  of them covers, and a script that asks for one then stops by that name */
  const extremes = finite(cfg.initialCapital) ? createExtremes(cfg.initialCapital) : null
  let unmeasured = null
  const track = (fn) => {
    if (extremes === null) return
    if (!finite(pointvalue)) { unmeasured = unmeasured || 'a symbol whose point value is unknown to this run'; return }
    fn(extremes)
  }

  const needSymbol = () => {
    if (!finite(mintick) || !finite(pointvalue)) {
      throw new BrokerRefusal("the symbol's tick size or point value is unknown to this run")
    }
  }
  const onTick = (p) => {
    needSymbol()
    const k = p / mintick
    return Math.abs(k - Math.round(k)) < 1e-6
  }
  /** ⭐⭐ [B-ROUND] / [B-ROUND-MARK] the nearest tick, a tie UP (Pine's own `math.round_to_mintick`), written at
   *  the tick's own decimals. The tick is the run's `syminfo.mintick` (`#symbol`); a run that was not told it
   *  refuses by name (`needSymbol`, through `onTick`), it is never guessed.
   *  ⭐⭐ (2026-11-20, Q-SU-8) ON THE QUOTIENT AS THE FLOAT HOLDS IT, with no tolerance: a price whose `price / mintick`
   *  lands a hair UNDER a half tick rounds DOWN. Witnessed by supertrend-strategy-deep-aapl-1d-2026-11-19: AAPL's open of
   *  145.265 on 2022-07-08 (145.265 / 0.01 = 14526.499999999998) fills at 145.26, where every one of the 33 other ties in
   *  the committed report captures, each an exact x.5 quotient (62.875, 113.875, 394.475, ...), fills UP. ⚰️ This added
   *  `1e-6` (`onTick`'s tolerance) "so a price a float puts a hair under a half tick is the tie it was written as", and
   *  filled that open at 145.27: the one tie whose float sits under the half, and TradingView's answer is the float's. */
  const roundToTick = (p) => Number((Math.floor(p / mintick + 0.5) * mintick).toFixed(tickDecimals(mintick)))
  /**
   * ⭐⭐ [B-ROUND] THE PRICE A FILL ON A BAR'S OPEN TAKES when that open is off the tick grid.
   *
   * WITNESSED, never read from a text (the reference and the manual say nothing): across the 33 committed strategy
   * captures (`tests/fixtures/vendor/harness/*-2026-11-15.json`), 96 of TradingView's reported fills sit on a bar
   * whose OPEN is off the tick grid, on 18 distinct bars of 23 captures, and every one is that open rounded to the
   * nearest tick, a tie up (ties all up, below a half tick all down, above all up; buys and sells; no
   * counterexample, and no reported fill is off the grid). 93 are MARKET fills (entries, `strategy.order`,
   * `strategy.close`, `strategy.close_all`) and 3 are STOP fills of an exit the open reached. The table, by
   * capture: `docs/pine/evidence/2026-11-15-strategy-readbacks/EVIDENCE.md`; the rail that re-derives it from the
   * captures alone: `strategyReadbackWitness.test.js`.
   *
   * ⛔ ONLY THE WITNESSED KINDS. A LIMIT order (an entry, a take-profit) the open gapped through, a trailing stop,
   * a trailing activation, a stop-limit's trigger, and ANY fill on another tick of the bar (the close under
   * process_orders_on_close, a path vertex under calc_on_order_fills) at an off-grid price stop the run by name
   * (Q-S1l): no capture shows what TradingView does there, and it never reports an off-grid fill.
   */
  const roundedOpenFill = (px, mode, markets, gaps) => {
    if (onTick(px)) return px
    if (mode !== 'open') {
      throw new BrokerRefusal(`an order fills on ${mode === 'poc' ? "the bar's closing tick" : 'a tick inside the bar'} at `
        + `${px}, off the tick grid of ${mintick}, and TradingView's rounding of a fill is witnessed only on a bar's open`, 'Q-S1l')
    }
    const unwitnessed = (what) => {
      throw new BrokerRefusal(`${what} fills on a bar's open of ${px}, off the tick grid of ${mintick}, and TradingView's `
        + 'rounding there is witnessed only for a market order and for a stop order the open reached', 'Q-S1l')
    }
    // ⭐⭐ [B-ROUND-LIMIT] (2026-12-12) a TAKE-PROFIT the open reached takes the same rounding. Witnessed by
    // s1q-b-immediate-rddt-1d-2026-12-10: take-profits at opens of 114.725, 141.875, 155.775 and 244.804 fill at 114.73,
    // 141.88, 155.78 and 244.80
    const limit = () => rule('B-ROUND-LIMIT')
    const limitEntry = () => rule('B-LIMIT-LEVEL')
    for (const m of markets) if (m.immediate && m.type !== 'stop') { if (m.type === 'limit') limitEntry(); else unwitnessed(`the ${m.type} entry \`${m.id}\``) }
    for (const g of gaps) {
      if (g.kind === 'entry' && g.o.type === 'stop') continue
      if (g.kind === 'activate') continue // (nothing fills: `hist-check-846`, an open of 102.295)
      if (g.kind === 'trigger') continue // (engine 158: asked as a stop, `hist-check-834` and `-835`)
      if (g.kind === 'exit' && g.leg === 'sl') continue
      if (g.kind === 'entry' && g.o.type === 'limit') { limitEntry(); continue }
      if (g.kind === 'exit' && g.leg === 'tp') { limit(); continue }
      // (ENGINE 158: a trailing stop as a stop, `hist-check-807`, bar 691: 111.495 fills at 111.50)
      if (g.kind === 'exit' && g.leg === 'trail') continue
      unwitnessed(g.kind === 'entry' ? `the ${g.o.type} entry \`${g.o.id}\``
        : g.kind === 'exit' ? `the ${g.leg === 'tp' ? 'take-profit' : 'trailing stop'} of exit \`${g.x.id}\``
          : g.kind === 'trigger' ? `the stop-limit \`${g.o.id}\`'s trigger` : `the trailing activation of exit \`${g.x.id}\``)
    }
    rule('B-ROUND')
    return roundToTick(px)
  }

  // ─── W9-T5: costs ─────────────────────────────────────────────────────────
  /** The fee of filling `units` at `price`, in the account currency, with no rule asked.
   *  R6 `commission_type`: "strategy.commission.percent for a percentage of the cash volume of the order,
   *  strategy.commission.cash_per_contract for currency per contract, strategy.commission.cash_per_order
   *  for currency per order". Cash volume = units x price x pointvalue (B-VAL's currency rule).
   *  HYPOTHESIS (W9-K1..K3 grade it): the fee is not rounded (no text states a rounding). */
  const rawFee = (units, price) => {
    if (!costOn) return 0
    if (comm.type === 'percent') { needSymbol(); return units * price * pointvalue * comm.value / 100 }
    if (comm.type === 'cash_per_contract') return units * comm.value
    return comm.value
  }
  /** a cost paid on the tick of the fill being made: at the close under process_orders_on_close it is
   *  B-POC-COST's hypothesis (W9-P1); on an extra execution's tick ([B-FILLS]) it is not served. (An
   *  `immediately = true` close never gets here with a cost: it is a T7 kind, refused at its call.) */
  const costAtTick = (what) => {
    if (costTick === 'poc') rule('B-POC-COST')
    // (ENGINE 158: a percent commission is of the fill's own price there too, `hist-check-804`)
    else if (costTick === 'vertex' && what.startsWith('a commission') && comm.type === 'percent') rule('B-FEE-ANY-ORDER')
    else if (costTick === 'vertex') {
      throw new BrokerRefusal(`${what} on a fill under \`calc_on_order_fills\` is not served (no capture combines the two)`, 'W9-P2')
    }
  }
  /** The fee one fill pays, asking its rules. R6 `strategy.closedtrades.commission`: "the sum of entry and
   *  exit fees paid in the closed trade", so a trade pays a fee at its entry fill AND at its exit fill (M
   *  "Commission": "With this change, the broker emulator now applies a commission of 1% of the transaction size
   *  to each filled order by default."). Zero commission: 0, nothing asked. */
  const feeOf = (units, price) => {
    if (!costOn) return 0
    askCommission()
    costAtTick(`a commission of ${comm.value} (${comm.type})`)
    if (comm.type === 'cash_per_order') {
      // ⛔ one order closing or opening more than one trade (a reversal, a close of several trades) pays
      // ONE fee, and how TradingView divides it among the trades is not stated
      orderFees += 1
      // ⭐⭐ ENGINE 158 [B-COMM-ORDER-SHARE] one order pays ONE fee, shared by units among what it closes and opens (`hist-check-755`: 2,343 closed and 2,313
      // opened by one order of 500: 251.61 and 248.39; 59 of 59 orders)
      if (finite(orderUnits) && orderUnits > 0) { if (units < orderUnits) rule('B-COMM-ORDER-SHARE'); return comm.value * units / orderUnits }
      if (orderFees > 1) {
        throw new BrokerRefusal('one order filled more than one trade under a per-order commission, and how TradingView '
          + 'divides the fee among them is not stated', 'W9-K3')
      }
    }
    return rawFee(units, price)
  }
  /**
   * ⭐⭐ W9-T5 [B-SLIPPAGE] a MARKET fill's price after slippage. R6 `strategy()` `slippage`: "Slippage
   * expressed in ticks. This value is added to or subtracted from the fill price of market/stop orders to
   * make the fill price less favorable for the strategy. E.g., if syminfo.mintick is 0.01 and `slippage` is
   * set to 5, a long market order will enter at 5 * 0.01 = 0.05 points above the actual price."
   * `side` +1 buys (fills higher), -1 sells (fills lower). Counted in whole ticks, like `trailLevel`.
   * M "Slippage": "Because the strategy applies constant slippage to _all_ order fills, some orders can fill
   * _outside_ the candle range in the simulation."
   * ⛔ Served on MARKET orders only: the W9-K4 probe fills market orders and nothing else. A STOP order's
   * slippage (R6 names it; a stop entry, a stop-loss, on a gap or on the path) and a LIMIT order's (R6 names
   * "market/stop orders" only, the manual "_all_ order fills": the two disagree, so it is unsettled by the
   * spec's own rule) both refuse by name (`noPriceOrderSlippage`, W9-K4). A market fill at a price OFF the
   * tick grid also refuses (whether TradingView slips before or after rounding is not stated, W9-K4).
   * HYPOTHESES (W9-K4 grades them): slippage counts whole ticks from an on-grid price; a reversal's one order
   * closes and opens at the one slipped price; a slipped price may lie outside the bar (the manual above).
   */
  /** the decimals a tick is written with (0.01 -> 2, 0.3 -> 1, 5 -> 0, 1/64 -> 6, 1e-7 -> 7), at most 15 */
  const tickDecimals = (t) => {
    const [mant, exp] = String(t).split('e')
    const frac = (mant.split('.')[1] || '').length
    return Math.min(15, Math.max(0, frac - (exp ? Number(exp) : 0)))
  }
  const slipped = (price, side) => {
    if (!slipTicks) return price
    rule('B-SLIPPAGE')
    costAtTick(`a slippage of ${slipTicks} ticks`)
    needSymbol()
    // r2: the grid test is k = round(price / mintick) within a RELATIVE tolerance, so a tick that does not
    // divide 1 (5, 10, 0.3) is a grid like any other; the result steps k by the slippage, and is written at the
    // tick's own decimals (0.3 x 336 reads 100.8, not 100.80000000000001)
    const k = Math.round(price / mintick)
    if (!(Math.abs(price - k * mintick) <= 1e-9 * Math.max(1, Math.abs(price)))) {
      throw new BrokerRefusal(`a market order fills at ${price}, off the tick grid of ${mintick}, under a slippage of `
        + `${slipTicks} ticks, and whether TradingView slips that price before or after rounding it is not stated`, 'W9-K4')
    }
    return Number(((k + side * slipTicks) * mintick).toFixed(tickDecimals(mintick)))
  }
  /** ⛔ a STOP or LIMIT fill under a slippage: refused by name (see `slipped`) */
  const noPriceOrderSlippage = (what, kind) => {
    if (!slipTicks) return
    // ⭐⭐ [B-SLIP-PRICE] (2026-12-12) a STOP order slips as a market order does, from its level or from the open that gapped past
    // it; a LIMIT order does not slip (opt-slippage-price-orders, 3 ticks: an open of 115.03 fills a stop entry at 115.06,
    // 211.06 a stop exit at 211.03; every limit fills at its level or the open)
    rule('B-SLIP-PRICE')
  }

  // ─── fills ────────────────────────────────────────────────────────────────
  const closeTrade = (t, price, bar, exact) => {
    const i = open.indexOf(t)
    if (i < 0) return
    // ⭐ W9-T5: the exit fill's fee; `commission` is the trade's entry fee plus it (0 with no commission)
    const exitFee = feeOf(t.qty, price)
    track((x) => x.leaving(open, price, pointvalue))
    open.splice(i, 1)
    closed.push({ ...t, exitPrice: price, exitBar: bar, exitRule: fillRule, exact: t.exact && exact, profit: (price - t.price) * t.dir * t.qty,
      commission: t.fee + exitFee, xid: closingRow })
    track((x) => x.left(open, price, pointvalue, t, t.qty, (price - t.price) * t.dir * t.qty * pointvalue - exitFee))
    if (open.length === 0 && claims.size) dropClaims()
    // (an exit whose trade another exit used up keeps its own size: `claims`)
    if (claims.get(t) > 0) return
    for (const x of exits) {
      x.trades.delete(t); x.maybe.delete(t); x.res.delete(t)
      // W9-T7-F1: the bracket an exit placed for this trade goes with it (the row that filled is already `filled`)
      endRow(x.rows.get(t), 'cancelled', 'trade-closed')
    }
  }
  /** ⭐⭐ ENGINE 153 [B-EXIT-FIFO] the units each entry's OWN exits may still sell, once an exit has taken its size from trades of other names:
   *  an exit bound to `A` keeps A's size while the position is open, placed before or after, although `B`'s exit used A's trade up, and then
   *  takes it from whatever is oldest (`hist-check-534`, `-544`, `-545`, `-546`, NYSE:RDDT 1D). Empty until that happens. */
  const claims = new Map()
  /** ⭐⭐ ENGINE 158 [B-PYR] how many entries the position holds: one whose own units another entry's exit has not sold counts, though the oldest-first rule has
   *  used its trade up (`hist-check-824`, bar 28: two entries of 60, `T1` sold half of each, all of it from the first trade: a third is dropped at a limit of 2) */
  const entriesHeld = () => {
    let n = 0
    for (const left of claims.values()) if (left > 0) n += 1
    return Math.max(open.length, n)
  }
  /** why the exits now waiting are not the witnessed ones (one exit a trade, each with its own `from_entry`), or null */
  let exitCalls = 0
  const oddExits = () => {
    // (ENGINE 158: one alone, a number of units or a percent of each trade: `hist-check-877`, 5 and 5 of an `A` of 8 and a `B` of 12 are 5 and 3 of `A` and 2 of `B`)
    if (exits.some((x) => x.all) && !(exits.length === 1 && exits[0].qtySpec)) return 'one exit for every trade'
    if (exits.some((x) => x.trail)) return 'a trailing stop'
    // (ENGINE 158: two on one trade, each with units of its own set aside, take them from the oldest trades as one does: `hist-check-800`, bar 2: `T1` 5 and 10,
    // then `T2` 5 and 10, of trades of 10 and 20)
    if (open.some((t) => { const on = exits.filter((x) => x.trades.has(t)); return on.length > 1 && !on.every((x) => x.res.has(t)) })) return 'two exits on one trade'
    return null
  }
  /** an order takes its size from the oldest trades: from here every entry's own exits keep theirs, and `spent` have none left */
  const claimAll = (spent) => {
    for (const t of open) if (!claims.has(t)) claims.set(t, t.qty)
    for (const t of spent) claims.set(t, 0)
  }
  const dropClaims = () => {
    for (const [t] of claims) {
      for (const x of exits) {
        if (!x.trades.has(t)) continue
        x.trades.delete(t); x.res.delete(t)
        endRow(x.rows.get(t), 'cancelled', 'trade-closed')
      }
    }
    claims.clear()
  }
  /** ⭐ W9-T7 — close `units` of trade `t`: the whole trade, or a split (a closed trade of `units`,
   *  the open one keeps the rest, its entry price, bar and id). [B-EXIT-QTY] [B-CLOSE-QTY] [B-ORDER] */
  const closePart = (t, units, price, bar, exact) => {
    if (units >= t.qty) { closeTrade(t, price, bar, exact); return }
    if (closingNow) cutByClose.set(t, (cutCount += 1))
    // (engine 158: a short's part as a long's, `hist-check-747` and `-753`)
    // (W9-T8: no fill count here - a partial size is a T7 kind, refused beside a risk command, `t7DefaultTimingOnly`)
    // ⭐⭐ [B-PART-COST] (2026-12-22) the trade's entry fee is split by units: the part closed takes its share and its own exit
    // fee, the rest stays with what is open. 0 with no commission (`t.fee` is 0 and `feeOf` asks nothing)
    const share = t.fee * units / t.qty
    const exitFee = feeOf(units, price)
    track((x) => x.leaving(open, price, pointvalue))
    // (a trade's own worst and best are split by units too: `hist-check-538`)
    const part = units / t.qty
    closed.push({ ...t, qty: units, exitPrice: price, exitBar: bar, exitRule: fillRule, exact: t.exact && exact,
      profit: (price - t.price) * t.dir * units, commission: share + exitFee, xid: closingRow, fee: share, worst: t.worst * part, best: t.best * part })
    t.fee -= share
    t.qty -= units
    t.worst *= 1 - part
    t.best *= 1 - part
    track((x) => x.left(open, price, pointvalue, t, units, (price - t.price) * t.dir * units * pointvalue - exitFee))
  }
  /** ⭐ W9-T7 — close `units` of the position, OLDEST trade first ([B-FIFO]; R6 `strategy.close`
   *  remarks: "exits from the position starting with the first open trade"). `allowed`, when given, are
   *  the trades the command names: touching any other is the FIFO split this broker does not model. */
  const reduceFifo = (units, price, bar, exact, allowed) => {
    if (!closeAny) rule('B-FIFO')
    let left = units
    for (const t of open.slice()) {
      if (!(left > 0)) break
      if (closeAny && allowed && !allowed.includes(t)) continue
      if (allowed && !allowed.includes(t)) {
        throw new BrokerRefusal('an exit targets an open trade that is not the oldest, and TradingView closes the '
          + 'oldest trades first (FIFO) with a split this broker does not model', 'Q-S1h')
      }
      const take = Math.min(left, t.qty)
      closePart(t, take, price, bar, exact)
      left -= take
    }
  }
  /** [B-FIFO] an exit fills against the OLDEST open trades first; this broker
   *  serves only fills whose targets ARE the oldest open trades. */
  const requireOldest = (targets) => {
    if (closeAny) { rule('B-CLOSE-ANY'); return }
    rule('B-FIFO')
    for (let i = 0; i < targets.length; i += 1) {
      if (!targets.includes(open[i])) {
        throw new BrokerRefusal('an exit targets an open trade that is not the oldest, and TradingView closes the '
          + 'oldest trades first (FIFO) with a split this broker does not model', 'Q-S1h')
      }
    }
  }
  const afterPositionChange = () => {
    if (exits.length) rule('B-EXIT-LIFE')
    // [B-EXIT-LIFE] an exit with no `from_entry` lives until the position closes; one
    // with a `from_entry` lives while it still has a trade or an unfilled entry to exit.
    // (W9-T7-F1: an exit dropped here has no live bracket left: every trade it was bound to was closed, and
    // `closeTrade` ended that bracket's row, or it filled)
    // (`x.awaits`: an exit still waiting for the id of a cancelled `strategy.order`, [B-CANCEL] W9-X5 (b))
    if (open.length === 0) exits = exits.filter((x) => !x.all && (x.trades.size > 0 || x.orders.size > 0 || x.awaits === true))
    else exits = exits.filter((x) => x.all || x.trades.size > 0 || x.orders.size > 0 || x.awaits === true)
  }
  /** `why` (B-MARGIN-CALL): why this position is not the shape whose margin call is witnessed, named in the stop */
  const marginCheck = (price, why) => {
    if (open.length === 0) return
    // ⭐⭐ [B-V3] Pine v2 / v3 read back NO margin setting, and a position there is not limited by its funds: `hist-check-405` holds up to
    // 384,015 on an equity of 279,937 (61 bars above it) and nothing is called or refused. ⚰️ That stopped the run (W9-G1).
    // (ENGINE 158: nor below zero: `hist-check-801` holds 4,000 through an equity of -130,280 and fills every order it calls, 116 of them)
    if (cfg.marginUnread === true) {
      rule('B-MARGIN')
      askCommission()
      needSymbol()
      if (!finite(cfg.initialCapital)) throw new BrokerRefusal('the initial capital this strategy runs with is not settled')
      return
    }
    rule('B-MARGIN')
    if (defaulted.margin) rule('B-DEFAULTS')
    // ⭐ W9-T13a N7 — the check below reads EQUITY, which is net of every closed trade's commission, so
    // it rests on the commission (COMMISSION_RULE, or W9-T5's type rule) whether or not the margin was defaulted
    askCommission()
    const dir = open[0].dir
    const pct = dir > 0 ? cfg.marginLong : cfg.marginShort
    const ratio = finite(pct) ? pct / 100 : NaN
    if (!finite(ratio) || !finite(cfg.initialCapital)) {
      throw new BrokerRefusal('the margin or initial capital this strategy runs with is not settled')
    }
    needSymbol()
    let net = 0
    for (const t of closed) net += t.profit
    let openPl = 0
    let size = 0
    for (const t of open) { openPl += (price - t.price) * t.dir * t.qty; size += t.qty }
    // W9-T5: with a commission, equity is net of the fees paid (`moneyOfClosed` / `openFees`)
    const equity = costOn ? cfg.initialCapital + moneyOfClosed() + openPl * pointvalue - openFees()
      : cfg.initialCapital + (net + openPl) * pointvalue
    const mvs = size * price * pointvalue
    // ⭐⭐ [B-MARGIN-ZERO] (2026-11-19, the strategy unit) — AT A MARGIN OF 0 NOTHING IS CALLED: Available Funds is the
    // equity itself, and an equity below zero is carried as it is, no margin call, no refusal. Witnessed by
    // w9-q-s1b-v4-shape-b-rddt-1d-2026-11-17 (v4, margins read back 0, capital 1,000, 20,000 shares a trade): its equity
    // falls to -201,004.80, the report lists 0 margin calls, and all 40 trades run on (MATCH, every fill and value). The
    // manual's own algorithm divides by the margin ratio, which is 0 here, so no text states it: only the capture.
    if (ratio === 0 && equity < 0) {
      rule('B-MARGIN-ZERO')
      return
    }
    // [B-MARGIN] Available Funds = Equity - MVS * Margin Ratio; below zero the emulator liquidates (a margin call)
    // or refuses funds. Served only on the witnessed shapes ([B-MARGIN-CALL] `marginTick`, [B-FUNDS] /
    // [B-FUNDS-SHORT] `fundsShort`); here, every other shape stops by name.
    if (equity - mvs * ratio < 0) {
      throw new BrokerRefusal('the position would need more funds than the strategy holds (a margin call or a '
        + `rejected order in TradingView${why ? `; a margin call is witnessed only on one short trade at margin 100, not ${why}` : ''})`, 'Q-S1i')
    }
  }
  /** ⭐⭐ Q-S1i [B-FUNDS] / [B-FUNDS-SHORT] the shape the two report captures witness: a market `strategy.entry`
   *  sized by the percent-of-equity default at 100, at a margin of 100% for its direction, with no commission and
   *  no slippage (the caller adds: no position before it, and not a reversal). LONG: w9-q-s1a-size-v6 (B-FUNDS).
   *  SHORT: w9-q-s1i-short-v6 (B-FUNDS-SHORT, 2026-11-17): of its 20 crossunder entries TradingView lists exactly
   *  the 9 whose qty x fill open <= equity; the 11 others (sized on the signal close, filled at a higher open) are
   *  absent from its 23 trades and 32 fills, and none of them fills at the open and is margin-called there. */
  const fundsRejectShape = (o) => o.kind === 'entry' && o.type === 'market' && o.byDefault === true
    && defaultQtyType() === 'percent_of_equity' && cfg.qtyValue === 100
    && (o.dir > 0 ? cfg.marginLong === 100 : cfg.marginShort === 100)
    && !costOn && !slipTicks
  /** ⭐⭐ Q-S1i [B-FUNDS] / [B-FUNDS-SHORT] with no position open: does `o` at `price` need more than the equity?
   *  (Margin 100%: the position's whole value; `marginCheck`'s Available Funds with no open trade.) Stamps the
   *  rules only when it rejects; an entry within the funds is checked after its fill by `marginCheck`, as before. */
  /** what the strategy was worth before this open's fills, and what it held then ([B-FUNDS-REVERSE]) */
  let openWorth = { bar: -1, worth: NaN, held: 0 }
  const markOpen = (bar) => {
    const mark = bar > 0 ? C[bar - 1] : NaN
    if (!open.length || !finite(mark) || !finite(pointvalue)) { openWorth = { bar, worth: NaN, held: 0 }; return }
    const money = costOn ? moneyOfClosed() - openFees() : sum(closed, (t) => t.profit) * pointvalue
    openWorth = { bar, worth: cfg.initialCapital + money + sum(open, (t) => (mark - t.price) * t.dir * t.qty) * pointvalue, held: sum(open, (t) => t.dir * t.qty) }
  }
  const fundsShort = (o, price, qty = o.qty, worth = NaN) => {
    needSymbol()
    let net = 0
    for (const t of closed) net += t.profit
    const equity = cfg.initialCapital + net * pointvalue
    const ratio = (o.dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
    if (!(ratio > 0)) return false
    if (!(finite(equity) && (finite(worth) ? worth : costOn ? cfg.initialCapital + moneyOfClosed() : equity) - qty * price * pointvalue * ratio < -(fundsRejectShape(o) ? 0 : 1e-6))) return false
    rule(o.dir > 0 ? 'B-FUNDS' : 'B-FUNDS-SHORT')
    rule('B-MARGIN')
    if (defaulted.margin) rule('B-DEFAULTS')
    return true
  }

  // ─── ⭐⭐ Q-S1i [B-MARGIN-CALL]: TradingView's margin call, on the shape a capture witnesses ───────────────
  /**
   * The User Manual ("Strategies" page, section "Margin and leverage", fetched 2026-11-17) states the event and
   * its size VERBATIM: "the broker emulator generates margin call events if a strategy's available funds fall below
   * the required margin percentage. Each time that a margin call event occurs, the emulator immediately liquidates
   * four times the number of contracts/shares/lots/units required to cover the loss". The algorithm, its steps:
   *   Money Spent = Quantity * Entry Price;  MVS = Position Size * Current Price;
   *   Open Profit = MVS - Money Spent (x -1 for a short);  Equity = Initial Capital + Net Profit + Open Profit;
   *   Margin Ratio = Margin Percent / 100;  Margin = MVS * Margin Ratio;  Available Funds = Equity - Margin;
   *   Loss = Available Funds / Margin Ratio;  Cover Amount = TRUNCATE(Loss / Current Price), "truncated to the same
   *   decimal precision as the minimum position size";  Margin Call Size = Cover Amount * 4.
   * And: "short trades in a strategy that uses any nonzero margin are subject to forced liquidation from margin call
   * events, even if the margin_short argument is 100".
   *
   * What the manual does NOT state, and the capture w9-q-s1i-short-v6-rddt-1d-2026-11-16 (NYSE:RDDT 1D, report ok,
   * the v6 default of 100% of equity at margin 100, held SHORT) WITNESSES, all 13 of its margin calls bar for bar,
   * share for share and cent for cent (docs/pine/evidence/2026-11-17-strategy-margin-call/EVIDENCE.md):
   *   - "Current Price" is each TICK of the bar's simulated path, in order ([B-PATH]): the open after its fills,
   *     then the near extreme, the far extreme and the close; never a price between ticks (bar 84: liquidated at its
   *     high 71.41, not where Available Funds crossed zero near 67.98). One bar can hold two events (bar 297: 60
   *     units at its open 108.19, then 316 at its high 113.7999);
   *   - the event FILLS at that tick's price rounded to the nearest tick (113.7999 -> 113.80, 104.9111 -> 104.91,
   *     106.7068 -> 106.71, 233.7128 -> 233.71, 144.5499 -> 144.55), as a buy that closes part of the trade
   *     (oldest trade, the trade keeps its entry); TradingView lists it as an order with no entry / exit command
   *     (`e: null`), its trade's exit comment `Margin call` and exit id `Close position order` (the std set's
   *     labels: `S>Close position order:Margin call`).
   * ⛔ ONLY THAT SHAPE IS SERVED (`marginCallUnwitnessed`): one open SHORT trade at margin_short 100, no
   * commission, no slippage, the default fill timing, no risk command, no exit bound to the trade, a whole-unit
   * symbol at point value 1. Anything else past the funds still stops by name at the margin check (Q-S1i), as do:
   * a tick that is an exact half-tick, a size that differs between the tick's price and
   * its rounded fill, and an order filling on the same tick as a due margin call. A size ABOVE the trade closes the
   * whole trade ([B-MARGIN-CALL-ALL], w9-q-s1b-defaults-v6, 2026-11-17).
   */
  const MARGIN_CALL_COMMENT = 'Margin call'
  /** why the open position is NOT the shape w9-q-s1i-short-v6 witnesses; null when it is */
  const marginCallUnwitnessed = (dir = -1) => {
    if (!(open.length && open[0].dir === dir)) return 'a long position'
    if (open.length > 1 && !callsMany) return 'more than one open trade'
    // (engine 158: any percent above 0, the manual's own ratio: `hist-check-764` at 50, s1q-q-s1i-short-m50, s1q-q-s1i-long-call-m25)
    if (!((dir > 0 ? cfg.marginLong : cfg.marginShort) > 0)) {
      return dir > 0 ? `a margin_long of ${cfg.marginLong}` : `a margin_short of ${cfg.marginShort} `
    }
    // (ENGINE 158: under `calc_on_order_fills` as without it, `hist-check-805` and `-804`)
    // (and with orders filled at the close, `hist-check-442`: its calls on bars 3, 36 and 37)
    // (`strategy.risk.allow_entry_in` only picks the entries, `hist-check-858`; the limits still stop here)
    // (and a number of orders a day does not touch it: `hist-check-881`, bar 6)
    if (maxPos !== null || maxDd !== null || dayLoss !== null || lossDays !== null) return 'a strategy.risk.* command'
    // (ENGINE 158: a whole exit's stop or limit stays with what the call leaves of its trade, `hist-check-780`: the size held is TradingView's through its first seven calls, bars 134 to 198)
    // (a trailing stop too, `hist-check-857`)
    if (exits.some((x) => open.some((t) => x.maybe.has(t)))) return 'an exit that may cover the trade'
    if (minContract !== 1) return `a minimum contract of ${minContract === undefined ? 'unknown' : minContract} (witnessed at 1)`
    if (pointvalue !== 1) return `a point value of ${pointvalue} (witnessed at 1)`
    return null
  }
  /** The manual's algorithm for the one open short trade at `px`: `{ due, units, whole }`. `due`: Available Funds
   *  below zero; `units`: Cover Amount x 4 (a positive count); `whole`: Loss / Current Price sits on a whole number,
   *  where TRUNCATE depends on the last bit of a double. Pure: asks nothing, throws nothing. */
  const marginCallOf = (px) => {
    let net = 0
    for (const c of closed) net += c.profit
    let size = 0
    let openProfit = 0
    for (const t of open) { size += t.qty; openProfit += (px - t.price) * t.dir * t.qty }
    const mvs = size * px
    // (engine 158: net of every fee paid, `hist-check-749` and `-754`)
    const equity = costOn ? cfg.initialCapital + moneyOfClosed() + openProfit - openFees() : cfg.initialCapital + net + openProfit
    const ratio = (open[0].dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
    const avail = equity - mvs * ratio
    if (!(avail < 0)) return { due: false, units: 0, whole: false }
    const k = (avail / ratio) / px
    return { due: true, units: Math.abs(Math.trunc(k)) * 4, whole: Math.abs(k - Math.round(k)) < 1e-9 }
  }
  /** the open position is the witnessed shape, so its margin check is TradingView's margin call */
  const marginCallServes = () => open.length > 0 && marginCallUnwitnessed(open[0].dir) === null
  /** is a margin call due at `px` on the position as it stands (pure: nothing asked, nothing thrown)? */
  const marginCallDueAt = (px) => {
    if (!marginCallServes() || !finite(mintick) || !finite(px)) return false
    const k = px / mintick
    return marginCallOf(px).due || (Math.abs(k - Math.round(k)) >= 1e-6 && marginCallOf(roundToTick(px)).due)
  }
  /** an order filled on this tick and a margin call is due on it: which comes first is not witnessed */
  const marginCallBesideFill = (px) => {
    throw new BrokerRefusal(`a margin call is due at ${px} on the same tick as an order's fill, and which of the two `
      + 'TradingView makes first is not witnessed', 'Q-S1i')
  }
  /** ⭐⭐ [B-MARGIN] / [B-MARGIN-CALL] the margin check on ONE TICK of bar `bar` (its open after the open's fills,
   *  then each path vertex). `besideFill`: an order filled on this very tick. The witnessed shape takes TradingView's
   *  margin call; every other open position takes the check it always had (`marginCheck`: below zero, Q-S1i). */
  /** ⭐⭐ ENGINE 158 [B-MARGIN-CALL-MANY] the same algorithm over several open trades, the size bought or sold back from the oldest (`hist-check-743` and `-744`,
   *  NYSE:RDDT 1D: two entries of 60% called together both fill and the call follows at that open; two or three shorts called as one is) */
  const callsMany = true
  let lateCall = null
  const marginTick = (px, bar, besideFill) => {
    if (!open.length) return false
    const why = marginCallUnwitnessed(open[0].dir)
    if (why !== null) { marginCheck(px, why); return false }
    // what `marginCheck` asks, in the order it asks it (the rules a short that is never called rests on)
    rule('B-MARGIN')
    if (defaulted.margin) rule('B-DEFAULTS')
    askCommission()
    needSymbol()
    const fill = onTick(px) ? px : roundToTick(px)
    const atPx = marginCallOf(px)
    const atFill = fill === px ? atPx : marginCallOf(fill)
    if (!atPx.due && !atFill.due) return false
    if (atPx.due !== atFill.due || atPx.units !== atFill.units) {
      throw new BrokerRefusal(`a margin call at ${px} liquidates ${atPx.units} units at the bar's price and ${atFill.units} at `
        + `its fill's tick ${fill}, and which of the two TradingView computes with is not witnessed`, 'Q-S1i')
    }
    if (besideFill) marginCallBesideFill(px)
    const held = sum(open, (t) => t.qty)
    if (open.length > 1) rule('B-MARGIN-CALL-MANY')
    if (!onTick(px) && Math.abs(Math.abs(px / mintick - Math.trunc(px / mintick)) - 0.5) < 1e-6) {
      throw new BrokerRefusal(`a margin call is due at ${px}, exactly half a tick off the grid of ${mintick}, and which way `
        + 'TradingView rounds a margin call\'s fill there is not witnessed', 'Q-S1i')
    }
    if (atPx.whole) {
      throw new BrokerRefusal(`a margin call's Loss / Current Price at ${px} sits on a whole number, where its truncation turns on `
          + 'floating-point rounding', 'Q-S1i')
    }
    rule('B-MARGIN-CALL')
    // ⭐⭐ [B-MARGIN-CALL-ALL] (2026-11-17) a size above the trade closes the WHOLE trade. Witnessed by
    // w9-q-s1b-defaults-v6, bar 154: the manual's size at its open 104.90 is 1,540 of a short of 1,306, and TradingView
    // lists one margin call of 1,306 at 104.90 (the trade's remainder), nothing more.
    let units = atPx.units
    // ⭐⭐ [B-MARGIN-CALL-ONE] (2026-12-24) a loss worth less than one unit, whose size by the manual is 0, buys back ONE (hist-check-436,
    // NYSE:RDDT 1D, 56 of its 56 such calls, from 0.001 to 0.95 of a unit; its 17 larger ones are the manual's size)
    if (units === 0) { rule('B-MARGIN-CALL-ONE'); units = 1 }
    if (units > held) { rule('B-MARGIN-CALL-ALL'); units = held }
    // (a margin call is a market order: the declared slippage is taken from it as from any other, `hist-check-770`, bar 263)
    marginCallFill(open[0], units, slipTicks ? slipped(fill, -open[0].dir) : fill, bar)
    return true
  }
  const marginCallFill = (t, units, fill, bar) => {
    unmeasured = unmeasured || 'a margin call'
    const row = logRow({ kind: 'margin_call', id: null, side: t.dir > 0 ? 'sell' : 'buy', qty: units, qtyPercent: null, type: 'market',
      limit: null, stop: null, from: null, oca: null, comment: MARGIN_CALL_COMMENT, commentRecorded: true })
    const keep = fillRule
    fillRule = 'B-MARGIN-CALL'
    orderFees = 0; orderUnits = NaN
    logFill(row, bar, fill, units)
    closingWith(row, () => (units > t.qty ? reduceFifo(units, fill, bar, true, null) : closePart(t, units, fill, bar, true)))
    fillRule = keep
    afterPositionChange()
    // ⭐⭐ ENGINE 158 [B-MARGIN-CALL-PARTS] what a call takes from a trade comes out of what the LAST of its exits set aside, the first keep theirs (`hist-check-799`, bar 10: 3,945
    // bought, 316 called, `T1` sells its 1,578 and `T2` 2,051; bar 640: 270 bought, 28 called, `T1`, called again after it, still 108)
    for (const q of open) {
      const on = exits.filter((x) => x.res.has(q) && (x.trades.has(q) || x.maybe.has(q))).sort((a, b) => b.called - a.called)
      let over = sum(on, (x) => x.res.get(q)) - q.qty
      for (const x of on) {
        if (!(over > 0)) break
        rule('B-MARGIN-CALL-PARTS')
        const cut = Math.min(over, x.res.get(q))
        x.res.set(q, x.res.get(q) - cut); over -= cut
      }
    }
    const woken = exits.filter((x) => x.asleep)
    if (woken.length) {
      for (const x of woken) x.asleep = false
      const past = liveOrders().filter((lo) => woken.includes(lo.x) && reachedAt(lo, fill))
      if (past.length > 1) throw new BrokerRefusal('several exits a refused reversal had put to sleep are past their levels at a margin call, and their order is not witnessed', 'Q-S1i')
      for (const lo of past) { fillRule = 'B-GAP'; fire(lo, fill, bar, true); fillRule = keep }
    }
  }
  /** ⭐⭐ [B-MARGIN-CALL-LONG] (2026-12-24) a reversal that fits the equity it was sized from ([B-FUNDS-REVERSE]) but not what is left once the
   *  short is closed at the open: it fills whole, and ONE unit is sold back at that same open, a loss worth less than one unit
   *  (hist-check-437 and -438, NYSE:RDDT 1D: 5 of 5). A long at a margin of 100 can be short of funds at its own fill only (its equity and
   *  its worth move together after it). `false`: not that case, the check it always had follows */
  const longCall = (t, px, bar) => {
    if (marginCallUnwitnessed(1) !== null || !onTick(px)) return false
    needSymbol()
    const avail = cfg.initialCapital + sum(closed, (c) => c.profit) - t.qty * px
    if (!(avail < 0 && -avail / px < 1 - 1e-9 && t.qty > 1)) return false
    rule('B-MARGIN'); rule('B-MARGIN-CALL-LONG')
    if (defaulted.margin) rule('B-DEFAULTS')
    marginCallFill(t, 1, px, bar)
    return true
  }
  /** the rule the fill being made rests on - stamped on the trade (the record's `rule`) */
  let fillRule = 'B-FILL'
  /** ⭐ W9-T7 [B-OCA] after `o` filled `q` units: the other unfilled orders of its group are cancelled
   *  (`strategy.oca.cancel`) or reduced by `q`, cancelled at 0 (`strategy.oca.reduce`). R6
   *  `strategy.oca.reduce`: "reduces the unfilled order by that order's size. If the unfilled order's
   *  size reaches 0 after reduction, it is the same as canceling the order entirely." */
  const ocaAfterFill = (o, q) => {
    if (!o.oca) return
    for (const e of entries.slice()) {
      if (e === o || !e.oca || e.oca.name !== o.oca.name || e.oca.type !== o.oca.type) continue
      if (o.oca.type === 'cancel') dropEntry(e, 'oca-cancel')
      else {
        e.qty -= q
        if (e.row) e.row.qty = e.qty
        if (!(e.qty > 0)) dropEntry(e, 'oca-reduce')
      }
    }
  }
  const dropEntry = (e, why) => {
    entries = entries.filter((x) => x !== e)
    for (const x of exits) x.orders.delete(e)
    endRow(e.row, 'cancelled', why)
  }
  /** ⭐ W9-T7 — a new open trade from order `o`, bound to the exits waiting for it. */
  /** ⭐ [B-EXIT-QTY-BASE] each open trade's size at its entry fill (a partial exit shrinks `t.qty`, never this) */
  const entrySize = new WeakMap()
  const openTrade = (o, price, bar, exact, reversed) => {
    // W9-T5: `fee` is the entry fill's fee, paid now (0 with no commission)
    const t = { entryId: o.id, dir: o.dir, qty: o.qty, price, bar, exact, seq: (seq += 1), entryRule: fillRule, fee: feeOf(o.qty, price),
      oid: o.row ? o.row.n : null }
    open.push(t)
    track((x) => x.entered(open, t, pointvalue))
    entrySize.set(t, t.qty)
    // (ENGINE 158: in the order the script last called them, `hist-check-800`, bar 83: `T1` takes its half of the new trade before `T2`, which has waited longer)
    for (const x of exits.length > 1 ? exits.slice().sort((p, q) => p.called - q.called) : exits) {
      if (x.orders.has(o)) { x.orders.delete(o); bindExit(x, t) } else if (x.all) {
        // [B-EXIT-LIFE] "until the position closes": whether a reversal (close + open
        // on one fill) ends that life is not stated - such an exit MAY cover the new trade.
        // ⭐⭐ ENGINE 158 [B-EXIT-REVERSAL] it does end it: an exit with no `from_entry` left from the long never covers the short that turned it, until it is called
        // again (`hist-check-753`, NYSE:RDDT 1D: bar 269, in short at 94.52 under a take-profit of 96.79 and over a stop of 88.41 left from the long, and nothing fills)
        if (reversed) rule('B-EXIT-REVERSAL')
        else bindExit(x, t)
      }
    }
    return t
  }
  /** ⭐⭐ W9-T7 [B-ORDER] a `strategy.order` fill. R6 `strategy.order`: "not affected by the
   *  `pyramiding` parameter ... Strategies can open any number of trades in the same direction";
   *  "does not automatically reverse open positions ... if there is an open long position of five
   *  shares, an order from this command with a `qty` of 5 and a `direction` of strategy.short triggers
   *  the sale of five shares, which closes the position." Against the position it closes its size,
   *  oldest first ([B-FIFO]). An order LARGER than the position it meets turns it ([B-ORDER-TURN], measured). */
  const fillOrder = (o, price, bar, exact) => {
    entries = entries.filter((e) => e !== o)
    // B-ORDER was asked when this order was PLACED (`placeOrder`); every fill here is of a placed order,
    // so it is not asked twice (integration review N1: one ask, mutation-provable)
    if (!open.length || open[0].dir === o.dir) {
      const t = openTrade(o, price, bar, exact, false)
      logFill(o.row, bar, price, o.qty)
      ocaAfterFill(o, o.qty)
      marginCheck(price)
      return t
    }
    const total = sum(open, (t) => t.qty)
    // ⭐⭐ ENGINE 150 [B-ORDER-TURN] — larger than the position it meets: it closes that, and the REST opens the other way in the same fill, at
    // the same price (`hist-check-405`: 5 short meets 215 and stands 210 long, one trade more closed; six of six). ⚰️ Refused (W9-X4).
    if (o.qty > total) {
      rule('B-ORDER-TURN')
      closingWith(o.row, () => { for (const t of open.slice()) closeTrade(t, price, bar, exact) })
      const whole = o.qty
      o.qty = whole - total
      const t = openTrade(o, price, bar, exact, true)
      o.qty = whole
      logFill(o.row, bar, price, whole)
      afterPositionChange()
      ocaAfterFill(o, whole)
      marginCheck(price)
      return t
    }
    // it opened no trade, so an exit waiting for this id has nothing to bind
    for (const x of exits) x.orders.delete(o)
    logFill(o.row, bar, price, o.qty)
    closingWith(o.row, () => reduceFifo(o.qty, price, bar, exact, null))
    afterPositionChange()
    ocaAfterFill(o, o.qty)
    return null
  }
  /** ⭐ W9-T5 the price an entry fills at: a market order's slipped price ([B-SLIPPAGE]); under a slippage a stop or a
   *  limit entry refuses by name (W9-K4: no capture fills one; for a limit the texts disagree). */
  const entryFillPx = (o, price) => {
    if (!slipTicks) return price
    if (o.type === 'market') return slipped(price, o.dir)
    noPriceOrderSlippage(`the ${o.type} entry \`${o.id}\``, o.type)
    if (o.type === 'stop') return slipped(price, o.dir)
    return price
  }
  const fillEntry = (o, price0, bar, exact) => {
    orderFees = 0; orderUnits = NaN
    // a same-side default size taken only at a fill: the pyramiding limit rejects the order without one ([B-PYR]);
    // any other fill needs it, and which equity sizes it is not stated (Q-S1a)
    if (o.lazySize && !(o.kind === 'entry' && allow === null && entriesHeld() >= maxEntries && open[0].dir === o.dir)) {
      throw new BrokerRefusal(o.lazySize, 'Q-S1a')
    }
    // [B-QTY-REVERSE-M0] the same rule for a reversal sized at margin 0: the trades it was sized against still open
    if (finite(o.reverseEquity) && !(open.length && open.every((t) => t.dir !== o.dir))) {
      throw new BrokerRefusal(`the entry \`${o.id}\` was sized as a reversal of the open trades, which are not open against it `
        + 'at its fill, and what TradingView fills then is not witnessed', 'Q-S1a')
    }
    // a reversal's size taken against trades that are no longer open the other way at its fill: not witnessed
    if (finite(o.sizeEquity) && !(open.length && open.every((t) => t.dir !== o.dir))) {
      throw new BrokerRefusal(`the entry \`${o.id}\` was sized as a reversal of the open trades, which are not open against it `
        + 'at its fill, and what TradingView fills then is not witnessed', 'Q-S1a')
    }
    if (o.kind === 'order') return fillOrder(o, price0, bar, exact)
    // ⭐⭐ W9-T8 [B-RISK-ALLOW] an entry the declared direction may forbid
    if (allow !== null) {
      const r = riskAllow(o, price0, bar, exact)
      if (r !== undefined) return r
    }
    // ⭐⭐⭐ ENGINE 158 [B-CARRIED] A WAITING ENTRY'S SIZE IS FIXED WHEN IT IS CALLED: its own, and the position then open against it (after the market
    // orders called before it). ⚰️ This broker closed whatever stood against it at the fill, so a two-sided breakout (`L` on a stop above, `S` on a
    // stop below, both called flat) turned right round on a day that reached both, where TradingView has the second sell only its own size:
    // `hist-check-709` (15 short, then a buy of 10: 5 short), `-710` (15 against 22: 7 stay), `-711` (called 10 short, filled flat: 17 long), `-712`
    // (called again on every bar), `-713` and `-714` (beside market orders of the same bar), `-715` (percent of equity), `-716` (with exits)
    const ownQty = o.qty
    if (o.against !== undefined) {
      const facing = open.length && open[0].dir !== o.dir ? sum(open, (t) => t.qty) : 0
      if (o.qty === 0 || Math.abs(facing - o.against) > 1e-9 * Math.max(1, facing)) {
        const carried = o.qty + o.against
        if (facing === 0 || carried > facing + 1e-9 * facing) {
          rule('B-CARRIED')
          o.qty = carried - facing
        } else {
          rule('B-CARRIED')
          entries = entries.filter((e) => e !== o)
          for (const x of exits) x.orders.delete(o)
          const price = entryFillPx(o, price0)
          logFill(o.row, bar, price, carried)
          orderUnits = carried
          closingWith(o.row, () => reduceFifo(carried, price, bar, exact, null))
          afterPositionChange()
          ocaAfterFill(o, carried)
          return null
        }
      }
    }
    // ⭐⭐ ENGINE 158 [B-RISK-MAX-SIZE] an entry is cut to what still fits (`hist-check-702`: 10, 10, then 5 of 10 under 25; a reversal of 40 opens 25)
    if (maxPos !== null) {
      riskDefaultOnly('`strategy.risk.max_position_size`')
      const room = maxPos - (open.length && open[0].dir === o.dir ? sum(open, (t) => t.qty) : 0)
      if (!(o.qty <= room)) {
        rule(RISK_RULES.maxPosition)
        if (!(room > 0)) { entries = entries.filter((e) => e !== o); endRow(o.row, 'rejected', 'risk'); return null }
        o.qty = room
      }
    }
    entries = entries.filter((e) => e !== o)
    let reversed = false
    // (an entry called while its own side is held, the whole past the equity at the price it would fill at: dropped, `hist-check-743` bar 3)
    if (o.beside > 0 && open.length && open[0].dir === o.dir) {
      needSymbol()
      const ratio = (o.dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
      const held = sum(open, (t) => t.qty)
      // (what is held is marked at the last price before this one, the close before an open: 6 shorts whose open was past it filled, and were called there)
      const mark = costTick !== 'poc' && bar > 0 && finite(C[bar - 1]) ? C[bar - 1] : price0
      const worth = cfg.initialCapital + (costOn ? moneyOfClosed() - openFees() : sum(closed, (t) => t.profit) * pointvalue)
        + sum(open, (t) => (mark - t.price) * t.dir * t.qty) * pointvalue
      if ((held * mark + o.qty * price0) * ratio * pointvalue > worth + 1e-6) {
        rule('B-FUNDS-CALL'); rule('B-MARGIN')
        if (defaulted.margin) rule('B-DEFAULTS')
        endRow(o.row, 'rejected', 'funds')
        return null
      }
    }
    // ⭐⭐ ENGINE 158 [B-FUNDS-BESIDE] the same sum at the fill: the second of two market entries of opposite sides, their sizes together past the equity at that
    // open (`hist-check-738`: 11 of 11 dropped, 75 of 75 within it filled)
    if (o.facingNew > 0 && cfg.marginUnread !== true) {
      needSymbol()
      const ratio = (o.dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
      if ((o.qty + o.facingNew) * price0 * ratio * pointvalue > cfg.initialCapital + (costOn ? moneyOfClosed() : sum(closed, (t) => t.profit) * pointvalue) + 1e-6) {
        rule('B-FUNDS-CALL'); rule('B-MARGIN')
        if (defaulted.margin) rule('B-DEFAULTS')
        endRow(o.row, 'rejected', 'funds')
        return null
      }
    }
    // W9-T5: one order, one (slipped) price for a reversal's close and its new trade. Taken once the entry
    // is known to fill (not at the pyramiding limit), so a dropped entry asks no cost rule.
    let price = price0
    if (open.length && open[0].dir !== o.dir) {
      // ⭐⭐ Q-S1a [B-FUNDS-REVERSE] (2026-11-17) — a reversal sized as a percent of equity ([B-QTY-REVERSE]) whose NEW
      // size x fill price exceeds the equity it was sized from (the signal close's) is REJECTED whole: nothing closes,
      // nothing opens, not kept waiting. Witnessed by w9-q-s1b-defaults-v6: of its 25 reversals the 12 within that
      // equity are TradingView's, the 13 past it are absent, and 3 of those (bars 52, 65, 632) WOULD fit the equity
      // at the fill open (the open trade marked there): the check is against the sizing equity, not a re-mark.
      if (finite(o.sizeEquity) && !costOn && !slipTicks) {
        needSymbol()
        if (o.qty * price0 * pointvalue > o.sizeEquity) {
          rule('B-FUNDS-REVERSE')
          rule('B-MARGIN')
          if (defaulted.margin) rule('B-DEFAULTS')
          endRow(o.row, 'rejected', 'funds')
          // ⭐⭐⭐ ENGINE 158 [B-REVERSE-DROPS-EXITS] …and the exits of the trade it would have closed go with it: the trade runs past its own stop and target until an
          // exit is called again (`hist-check-798`: 5 of 5 levels reached between the refusal and the next call fill nothing, bars 170, 366, 377, 422, 601)
          // …or until a margin call takes part of that trade, which places them again: one already past its level then fills at once, at the call's own price (`hist-check-799`,
          // bar 208: a stop of 187.13 slept through, 168 called at the high of 191 and the other 1,020 bought there)
          for (const x of exits) if (x.trades.size) { rule('B-REVERSE-DROPS-EXITS'); x.asleep = true }
          return null
        }
      }
      // ⭐⭐ ENGINE 158: and a stop or a limit entry whose OWN size (not what it carries, `hist-check-736`, bar 633) no longer fits at the price it fills at is dropped whole, the position stays (`hist-check-749`, bar 645)
      if ((o.against !== undefined || (o.kind === 'entry' && o.qty > 0)) && cfg.marginUnread !== true) {
        needSymbol()
        const ratio = (o.dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
        // (an order filled at the bar's own close is held against that close: `hist-check-839`, bar 41; one called on a fill of this bar against the price it fills at:
        // `hist-check-853`, bar 644: 7,322 sold at the open of 146.42 and 7,432 bought there on the same tick, the close before it at 148.60)
        const mark = costTick !== 'poc' && costTick !== 'vertex' && bar > 0 && finite(C[bar - 1]) ? C[bar - 1] : price0
        const money = costOn ? moneyOfClosed() - openFees() : sum(closed, (t) => t.profit) * pointvalue
        const worth = cfg.initialCapital + money + sum(open, (t) => (mark - t.price) * t.dir * t.qty) * pointvalue
        if (ratio > 0 && ownQty * price0 * ratio * pointvalue > worth + 1e-6) {
          rule('B-FUNDS-REVERSE'); rule('B-MARGIN')
          if (defaulted.margin) rule('B-DEFAULTS')
          endRow(o.row, 'rejected', 'funds')
          if (o.type === 'market') for (const x of exits) if (x.trades.size) { rule('B-REVERSE-DROPS-EXITS'); x.asleep = true }
          return null
        }
      }
      // [B-REVERSE] an entry against the position closes it and opens the new size
      rule('B-REVERSE')
      price = entryFillPx(o, price0)
      orderUnits = sum(open, (t) => t.qty) + o.qty
      closingWith(o.row, () => { for (const t of open.slice()) closeTrade(t, price, bar, exact) })
      reversed = true
      // (a market entry whose own size was past the funds when it was called closes the position and opens nothing: `hist-check-764`, bar 256)
      if (o.qty === 0) {
        rule('B-FUNDS-CALL')
        logFill(o.row, bar, price, orderUnits)
        afterPositionChange()
        ocaAfterFill(o, orderUnits)
        return null
      }
    } else if (entriesHeld() >= maxEntries && o.against === undefined) {
      // [B-PYR] at the pyramiding limit a market entry does not execute
      rule('B-PYR')
      if (defaulted.pyramiding) rule('B-DEFAULTS')
      if (o.type === 'market') { endRow(o.row, 'rejected', 'pyramiding'); return null }
      // (a stop or a limit entry never comes here: [B-PYR-CALL])
      endRow(o.row, 'rejected', 'pyramiding')
      return null
    }
    if (o.qty === 0) { rule('B-FUNDS-CALL'); endRow(o.row, 'rejected', 'funds'); return null }
    if (!reversed) price = entryFillPx(o, price0)
    // ⭐⭐ Q-S1i [B-FUNDS] (2026-11-16) — an entry the strategy's funds cannot carry is REJECTED: no trade, no smaller
    // size, no margin call, and it is not kept waiting. Witnessed by w9-q-s1a-size-v6 (NYSE:RDDT 1D, report ok, the
    // v6 default of 100% of equity, margin 100%, capital 100,000): of its 20 crossover entries TradingView lists
    // exactly the 7 whose qty x fill open <= equity, bar for bar and share for share; the 13 others (sized on the
    // signal close and filled at a higher open, short of the equity by $6.59 to $6,907.05) are absent, and 10 of them
    // would have filled at a later open had the order been kept. ONLY that shape is served (`fundsRejectShape`): any
    // other entry past the funds still stops at the margin check below, by name (Q-S1i).
    // ⭐⭐ ENGINE 158: and a waiting stop or limit entry of any size, at the price it fills at (`hist-check-724`: 39 of 39 opens past the stop where the size no
    // longer fits, none filled; 78 of 78 at the level filled), and a market entry of a size the script gave (`-738`, an open past 95% of the equity)
    // (an exit filled first at this very open: the waiting entry is still held against what the strategy was worth before it, marked at the last close: `hist-check-831`,
    // bar 125: 1,544 at 64.99 is past 98,958 and never sold, though the target sold there made it 101,025)
    if (!reversed && !open.length && o.against > 0 && costTick === 'open' && openWorth.bar === bar && openWorth.held * o.dir < 0 && cfg.marginUnread !== true
      && ownQty * price * (o.dir > 0 ? cfg.marginLong : cfg.marginShort) / 100 * pointvalue > openWorth.worth + 1e-6) {
      rule('B-FUNDS-REVERSE'); rule('B-MARGIN')
      endRow(o.row, 'rejected', 'funds')
      return null
    }
    if (!reversed && !open.length && !o.turned && (fundsRejectShape(o) || (o.kind === 'entry' && cfg.marginUnread !== true)) 
      && fundsShort(o, price, o.against > 0 ? ownQty : o.qty, costTick === 'path' && o.type !== 'market' ? o.callWorth : NaN)) {
      // (one reached INSIDE a bar is held against what the strategy was worth when it was CALLED, whatever it lost since: `hist-check-831`, bar 134: 2,959 sold at 67.81,
      // 1,459 of them its own, 98,940 then and 97,950 left; bar 208: 517 bought at 183.15 with 91,593 left; `-767`, bar 211: 213 at 187.70 past the 39,572 of its call)
      endRow(o.row, 'rejected', 'funds')
      return null
    }
    if (open.length && maxEntries > 1) { rule('B-PYR'); if (defaulted.pyramiding) rule('B-DEFAULTS') }
    const t = openTrade(o, price, bar, exact, reversed)
    logFill(o.row, bar, price, o.qty)
    if (reversed) afterPositionChange()
    ocaAfterFill(o, o.qty)
    // (the call follows this tick's fills, `marginTick`)
    if (!(reversed && longCall(t, price, bar)) && !marginCallServes()) marginCheck(price)
    return t
  }

  // ─── W9-T7: exit binding, reservation and the trailing stop ──────────────────
  /** The activation level of exit `x`'s trailing stop for trade `t` (NaN = none). `quiet` (the order log
   *  only): an unknown tick is NaN, never a refusal. */
  const activationOf = (x, t, quiet) => {
    if (!x.trail) return NaN
    if (finite(x.trail.price)) return x.trail.price
    if (quiet && !finite(mintick)) return NaN
    needSymbol()
    return t.price + t.dir * x.trail.points * mintick
  }
  /** ⭐ W9-T7-F1 — the bracket row of exit `x` on trade `t`: its levels and size as they stand now. Writes
   *  the log only (quiet levels: nothing here can refuse). */
  const logBracket = (x, t) => {
    const lv = levelsFor(x, t, true)
    const num = (v) => (finite(v) ? v : null)
    const want = {
      qty: x.res.has(t) ? x.res.get(t) : null,
      qtyPercent: x.qtySpec && x.qtySpec.pct !== undefined ? x.qtySpec.pct : null,
      legs: {
        profit: num(lv.tp),
        loss: num(lv.sl),
        trailing: x.trail ? { activation: num(activationOf(x, t, true)), offset: x.trail.offset } : null,
      },
      comment: x.comment.text,
      commentRecorded: x.comment.recorded,
      legComments: x.legComments,
    }
    let r = x.rows.get(t)
    if (!r) {
      r = logRow({ kind: 'exit', id: x.id, side: t.dir > 0 ? 'sell' : 'buy', type: 'bracket', limit: null, stop: null,
        from: x.fromEntry === '' ? null : x.fromEntry, oca: null, ...want })
      x.rows.set(t, r)
      return
    }
    if (r.status !== 'placed') return
    const sig = (o) => JSON.stringify([o.qty, o.qtyPercent, o.legs, o.comment, o.commentRecorded, o.legComments])
    if (sig(r) !== sig(want)) { Object.assign(r, want); r.modifiedTime = timeOf(nowBar) }
  }
  /** ⭐⭐ W9-T7 bind exit `x` to trade `t`: check its trailing stop, then reserve its share. */
  const bindExit = (x, t, byScript = false) => {
    if (x.done.has(t)) return
    // (engine 158: units of its own, set aside before, stay its own when it is called again: `hist-check-800`, bar 13)
    if (claims.has(t) && !(x.res.has(t) && !x.trail && !x.all) && (claims.get(t) === 0 || x.all || (x.qtySpec && !x.res.has(t)) || x.trail || (!x.res.has(t) && exits.some((y) => y !== x && y.trades.has(t))))) {
      throw new BrokerRefusal(`exit \`${x.id}\` is placed on \`${t.entryId}\` after another exit took its units from trades of other names, and what is left to it `
        + 'then is not witnessed', 'Q-S1h')
    }
    x.trades.add(t)
    x.maybe.delete(t)
    if (x.trail) {
      // R6 `trail_price`: "If the value is more favorable than the entry price, the command creates a
      // trailing stop when the market price reaches that value. If less favorable than the entry price,
      // the command creates the trailing stop immediately ..." - the second case's starting point (the
      // activation level, or the entry fill?) is not stated, so only the first is served.
      const act = activationOf(x, t)
      if (!(t.dir > 0 ? act > t.price : act < t.price)) {
        // ⭐⭐ ENGINE 158 [B-TRAIL-AT-ENTRY] it starts at once, its best price the entry's own (`hist-check-807`: bought at 40.50 with 39.80 to activate, 2.00 behind
        // the high of 42.14 from there)
        rule('B-TRAIL-AT-ENTRY')
        if (!x.trailState.has(t)) x.trailState.set(t, { best: t.price })
      }
      // ⭐⭐ [B-TRAIL-PLACED] (2026-12-06, coverage C) an exit placed by the script on a bar whose CLOSE is already at or
      // past its activation level starts its trailing stop there, at that close: R6 `trail_offset` "when the market
      // price reaches the activation level", and the market price at the placement is the close. WITNESSED by
      // w9-x1-trail (entry 209.15 on 2025-11-28, activation 213.15, that bar closes 216.47: TradingView's stop is
      // live from the next open, which gaps under it to 211.72 and fills there; waiting for the path to reach the
      // level again filled at 224.25 a bar later).
      // ⚰️ ENGINE 158: asked of every binding, this read the close of the bar an ENTRY FILLS on, hours before that close: an exit called with its entry
      // trailed from it at once (`hist-check-746`, bar 601: in at 175.78, the bar's close 178.09, a stop of 177.09 already past). Only the script's own call
      const c = byScript && nowBar >= 0 ? C[nowBar] : NaN
      if (x.trail.offset > 0 && !x.trailState.has(t) && finite(c) && (t.dir > 0 ? c >= act : c <= act)) {
        rule('B-TRAIL-PLACED')
        x.trailState.set(t, { best: c })
      }
    }
    if (!claims.has(t)) reserve(x, t)
    logBracket(x, t)
  }
  /**
   * ⭐⭐ [B-QTY-PART] (2026-12-22) a percentage of ONE whole trade that is not a whole number of units is rounded DOWN, never under
   * one unit (size-check-2, NYSE:RDDT 1D, 34 of 34 turns: 50% of 1, 3, 5, 7, 9 and 49, 25% of 3, 5, 7 and 10; 50% of 1 sells the 1),
   * `strategy.exit` and `strategy.close` alike, a short's as a long's (engine 158, `hist-check-753`). ⛔ Not witnessed, refused by name: a symbol whose smallest unit is not 1, a trade
   * another order has already partly closed, a size over more than one trade.
   */
  const wholePart = (want, t, ofEntry = false) => {
    // (ENGINE 158: `ofEntry`, a percent of the size at its entry, whatever has been taken since: `hist-check-799`, bar 687: 40% of 439, 60 of them called, sells 175)
    if (!t || minContract !== 1 || (!ofEntry && entrySize.has(t) && entrySize.get(t) !== t.qty)) return null
    rule('B-QTY-PART')
    return Math.max(1, Math.floor(want))
  }
  /**
   * ⭐⭐ W9-T7 [B-EXIT-QTY] — how much of trade `t` exit `x` may close. R6 `strategy.exit`: "Each call to
   * this command reserves a portion of the position to close until the strategy fills or cancels its
   * orders. For example, if there is an open position of 50 contracts and a strategy.exit() call
   * specifies a `qty` of 20, that call's orders reserve 20 contracts out of the position. A second call
   * can close a maximum of 30 contracts, even if its `qty` is 50 and one of its orders executes first."
   * `qty_percent`: "The percentage calculation depends on the total size of the applicable open trades
   * without considering the reserved amount from other strategy.exit() calls."
   *
   * HYPOTHESIS (unpinned until W9-X2 MATCHes): a call with no `qty` reserves the whole trade; each call
   * reserves `min(wanted, trade size - what the OTHER exits on that trade reserve)`, recomputed on every
   * call of that id; a reservation of 0 places no order. ⭐ ONE full exit alone on a trade is S1's served
   * case and asks nothing new; a SECOND command on the same trade, or any partial size, asks B-EXIT-QTY.
   * ⛔ Refused by name (W9-X2): a percent that is not a whole number of units, a partial size spread
   * over more than one trade (per trade or in total is not stated).
   */
  const reserve = (x, t) => {
    const others = exits.filter((y) => y !== x && (y.trades.has(t) || y.maybe.has(t)))
    if (!x.qtySpec && !others.length) { x.res.delete(t); return }
    // ⭐⭐ Several FULL exit commands on one trade: S1 (master) lets each one fill if its level is reached
    // first. The reservation reading changes that (a second full exit gets nothing), so it is taken ONLY
    // when B-EXIT-QTY is pinned; unpinned, the run keeps S1's behaviour exactly and asks nothing new
    // (coordinator ruling 2026-11-08; rail: w9T7Exits "S1's behaviour while B-EXIT-QTY is unpinned").
    // A PARTIAL size has no S1 behaviour to keep: `exit` asks B-EXIT-QTY at the partial command's own call,
    // so with the rule unpinned no partial size ever reaches this line (one guard, not two).
    if (!isPinned('B-EXIT-QTY')) {
      x.res.delete(t)
      for (const y of others) y.res.delete(t)
      return
    }
    rule('B-EXIT-QTY')
    // (ENGINE 158: a percent is of each trade by itself, `hist-check-800`: half of 10 and half of 20 are 5 and 10)
    // (and so is a number of units: `hist-check-875`, 4 and 9 of trades of 10, 20 and 7 are 4, 4, 4 and 6, 9, 3)
    if (x.qtySpec && x.trades.size + x.maybe.size > 1) rule('B-PART-EACH')
    let want = t.qty
    if (x.qtySpec && x.qtySpec.qty !== undefined) want = x.qtySpec.qty
    else if (x.qtySpec) {
      // ⭐⭐ [B-EXIT-QTY-BASE] (2026-12-06, coverage C) the percentage is of the trade's size at its ENTRY, not of what
      // is left after another command's partial fill: WITNESSED by w9-x2-partial (qty 4; P1 50%, P2 100% with a stop:
      // where P2's stop fills its 2 first, P1 later closes 2, on 2024-06-07, 2024-08-28 and 2025-01-23; 50% of the 2
      // left closed 1 and left a third trade TradingView never shows).
      const base = entrySize.has(t) ? entrySize.get(t) : t.qty
      if (base !== t.qty) rule('B-EXIT-QTY-BASE')
      want = base * x.qtySpec.pct / 100
      const whole = Math.abs(want - Math.round(want)) > 1e-9 ? wholePart(want, t, true) : Math.round(want)
      if (whole === null) {
        throw new BrokerRefusal(`\`strategy.exit\` \`${x.id}\` closes ${x.qtySpec.pct}% of ${base}, which is not a whole `
          + 'number of units, and how TradingView rounds it is not stated', 'W9-X2')
      }
      want = whole
    }
    const taken = sum(others, (y) => (y.res.has(t) ? y.res.get(t) : t.qty))
    x.res.set(t, Math.max(0, Math.min(want, t.qty - taken)))
  }
  /** ⭐⭐ W9-T7 [B-TRAIL] the trailing stops' best price moves with the market: called with each
   *  price the intrabar path REACHES (the open, then each segment's end). Between those points the
   *  path is monotonic, so a segment's end is its extreme, and a trailing stop can only fill on the
   *  segment against it, where its best does not move. */
  const ratchetTrails = (px) => {
    for (const x of exits) {
      if (!x.trail) continue
      for (const [t, st] of x.trailState) {
        if (!x.trades.has(t)) continue
        if (t.dir > 0 ? px > st.best : px < st.best) st.best = px
      }
    }
  }
  /** The trailing stop's level for a trade whose stop is active: `trail_offset` ticks behind the best. */
  const trailLevel = (x, t, st) => {
    needSymbol()
    // the best is a price the path reached; on the tick grid the level is counted in whole ticks, and
    // divided (not multiplied) back so 10500 ticks of 0.01 read 105, not 105.00000000000001
    const inv = Math.round(1 / mintick)
    if (onTick(st.best) && Math.abs(inv * mintick - 1) < 1e-12) {
      return (Math.round(st.best / mintick) - t.dir * x.trail.offset) / inv
    }
    return st.best - t.dir * x.trail.offset * mintick
  }

  /** An exit command's two levels for one trade: `{ tp, sl }` (NaN = none). `quiet` (the order log only):
   *  a level that needs an unknown tick is NaN, never a refusal. */
  const levelsFor = (x, t, quiet) => {
    const lv = (spec, sign) => {
      if (!spec) return NaN
      const rel = () => {
        if (quiet && !finite(mintick)) return NaN
        needSymbol(); return t.price + sign * t.dir * spec.ticks * mintick
      }
      if (spec.both) {
        // ⭐⭐ W9-T7 [B-EXIT-LEVELS] both a price and a tick distance for one leg. HYPOTHESIS by
        // version (Q-S1k, `w9-q-s1k-exit-levels.pine` and `-v6`): R5 `strategy.exit` `profit`: "The
        // command ignores this parameter if the limit value is not na" - v5 keeps the PRICE; R6
        // `profit`: "If this parameter and `limit` are not na, the command places a take-profit order
        // only at the price level expected to trigger an exit first" - v6 keeps the level NEARER the
        // entry on that leg's side (a take-profit's lower level for a long, a stop's higher one).
        if (cfg.version === 5) return spec.abs
        const r = rel()
        // the level reached first: for a long's take-profit (sign +1) the lower; its stop (sign -1) the higher
        return sign * t.dir > 0 ? Math.min(spec.abs, r) : Math.max(spec.abs, r)
      }
      if (finite(spec.abs)) return spec.abs
      return rel()
    }
    return { tp: lv(x.tp, 1), sl: lv(x.sl, -1) }
  }
  /** Every live price order right now, each `{ kind, level, up, x?, t?, o? }`:
   *  `up` true when it triggers on a RISE to `level`. */
  /** ⭐⭐ [B-LEVEL-TICK] (2026-12-12) a level a float leaves a hair off a tick IS that tick: an average price of 0.10 x 1.10 is
   *  0.11000000000000001, and TradingView fills it at 0.11 on a bar whose high is 0.11 (s2-exit-from-avg-aapl-1d-2026-12-12). */
  const snapLevel = (lo) => {
    if (!finite(lo.level) || !(mintick > 0) || !onTick(lo.level)) return lo
    const at = roundToTick(lo.level)
    if (at !== lo.level) { rule('B-LEVEL-TICK'); lo.level = at }
    return lo
  }
  const liveOrders = () => {
    const out = ordersAsPlaced()
    for (const lo of out) snapLevel(lo)
    // ⭐⭐ ENGINE 158 [B-LIMIT-TICKS] `backtest_fill_limits_assumption`: a limit waits until the price is that many ticks past it, and then fills at its own level
    // (`hist-check-830`, 5 ticks: passed by 0 and by 2 at 141.30 and not filled, by 11 at 59.31 and filled at 59.31), an open past it by less included
    // (bar 607: the open of 150.01 past a limit of 150.03, filled at 150.03)
    if (cfg.limitTicks > 0) {
      for (const lo of out) {
        if (!(lo.kind === 'entry' ? lo.o.type === 'limit' : lo.leg === 'tp')) continue
        needSymbol()
        rule('B-LIMIT-TICKS')
        lo.pays = lo.level
        lo.level = roundToTick(lo.level + (lo.up ? 1 : -1) * cfg.limitTicks * mintick)
      }
    }
    return out
  }
  const ordersAsPlaced = () => {
    const out = []
    for (const o of entries) {
      if (o.type === 'market' || o.immediate) continue
      // [B-STOP-LIMIT] a stop-limit waits on its STOP, which triggers as a stop does
      if (o.type === 'stoplimit') { out.push({ kind: 'trigger', level: o.level, up: o.dir > 0, o }); continue }
      // long limit / short stop trigger on a fall; long stop / short limit on a rise
      const up = (o.type === 'stop') === (o.dir > 0)
      out.push({ kind: 'entry', level: o.level, up, o })
    }
    for (const x of exits) {
      if (x.asleep) continue // [B-REVERSE-DROPS-EXITS]
      for (const [set, maybe] of [[x.trades, false], [x.maybe, true]]) {
        for (const t of set) {
          // [B-EXIT-QTY] a command left nothing to close of this trade places no order
          if (x.res.get(t) === 0) continue
          const { tp, sl } = levelsFor(x, t)
          // a long's take-profit triggers on a rise, its stop-loss on a fall
          if (finite(tp)) out.push({ kind: 'exit', level: tp, up: t.dir > 0, x, t, maybe, leg: 'tp' })
          // ⭐⭐ ENGINE 158 [B-STOP-TRAIL] a stop-loss beside a trailing stop: the one the price meets first is the only one placed, so the stop-loss
          // until the trailing stop has passed it, the trailing stop from there (`hist-check-746`, NYSE:RDDT 1D: 116 of 116 exits)
          const trailed = x.trail && x.trailState.has(t) ? trailLevel(x, t, x.trailState.get(t)) : NaN
          const behind = finite(sl) && finite(trailed) && (t.dir > 0 ? trailed >= sl : trailed <= sl)
          if (finite(sl) && !behind) out.push({ kind: 'exit', level: sl, up: t.dir < 0, x, t, maybe, leg: 'sl' })
          if (x.trail && !(finite(trailed) && finite(sl) && !behind)) {
            // [B-TRAIL] before activation the stop does not exist; its activation level is reached
            // like a take-profit's. After it, a stop `trail_offset` ticks behind the best price.
            const st = x.trailState.get(t)
            if (x.trail.offset === 0) out.push({ kind: 'exit', level: activationOf(x, t), up: t.dir > 0, x, t, maybe, leg: 'trail', atOnce: true })
            else if (!st) out.push({ kind: 'activate', level: activationOf(x, t), up: t.dir > 0, x, t, maybe })
            else out.push({ kind: 'exit', level: trailLevel(x, t, st), up: t.dir < 0, x, t, maybe, leg: 'trail' })
          }
        }
      }
    }
    return out
  }
  /** Is this order's level already reached with the market at `p`? */
  const reachedAt = (lo, p) => (lo.up ? p >= lo.level : p <= lo.level)
  /**
   * ⭐⭐ [B-ROUND-LEVEL] (2026-11-19, the strategy unit) — THE PRICE A SHORT'S EXIT FILLS AT WHEN ITS LEVEL IS OFF THE TICK
   * GRID AND THE BAR'S PATH REACHES IT: the first tick at or past the level in the direction the price travels to it, its
   * stop-loss (a buy stop, reached on a rise) the tick above, its take-profit (a buy limit, reached on a fall) the tick
   * below. WITNESSED, never read from a text, by macd-shortlong-strategy-is-rddt-1d-2026-11-18 (community,
   * corpus/committed, MPL-2.0; MATCH on every trade, fill and value), the short's exits:
   *     stop 115.9543 -> 115.96, 175.7283 -> 175.73, 203.6309 -> 203.64 (the nearest tick would be 115.95, 203.63);
   *     limit 50.376 -> 50.37, 138.672 -> 138.67 (the nearest tick would be 50.38).
   * (w9-q-s1a-size-stop-v6's four off-grid LONG stop entries fill the same way, 116.3872 -> 116.39, 221.7642 -> 221.77,
   * 234.7128 -> 234.72, 183.645 -> 183.65, but that capture does not MATCH (a cent on one trade's profit), so a stop
   * ENTRY is not served by this rule.)
   * ⛔ ONLY THE WITNESSED KINDS: a short's stop-loss and take-profit (`strategy.exit`). A long's exits (sell levels), an
   * entry's level, a trailing stop and a stop-limit's trigger keep the fill they had at the raw level, off the grid, and
   * every read of that trade refuses by name (Q-S1l), as before. A tick the bar's path does not reach (`segEnd`: the
   * vertex the price travels to) is not witnessed either: refused by name.
   * @returns {{px: number, exact: boolean}}
   */
  const levelFill = (lo, level, segEnd) => {
    if (onTick(level)) return { px: level, exact: true }
    const shortExit = lo.kind === 'exit' && lo.t.dir < 0
    const longTrail = lo.kind === 'exit' && lo.t.dir > 0 && lo.leg === 'trail'
    const longExit = lo.kind === 'exit' && lo.t.dir > 0 && (lo.leg === 'sl' || lo.leg === 'tp')
    const entry = lo.kind === 'entry' || lo.kind === 'trigger'
    if (!shortExit && !longTrail && !longExit && !entry) return { px: level, exact: false }
    const dec = tickDecimals(mintick)
    const k = level / mintick
    const px = Number(((lo.up ? Math.ceil(k - 1e-6) : Math.floor(k + 1e-6)) * mintick).toFixed(dec))
    if (lo.up ? px > segEnd : px < segEnd) {
      throw new BrokerRefusal(`${entry ? `the entry \`${lo.o.id}\`` : `the ${lo.leg === 'tp' ? 'take-profit' : 'stop-loss'} of exit \`${lo.x.id}\``} has its level `
        + `${level} off the tick grid of ${mintick}, and the tick it would fill at, ${px}, is past the bar's `
        + `${lo.up ? 'high' : 'low'} ${segEnd}: what TradingView fills then is not witnessed`, 'Q-S1l')
    }
    rule(longTrail || lo.leg === 'trail' ? 'B-ROUND-TRAIL' : longExit ? 'B-ROUND-LONG' : entry ? (lo.o.type === 'limit' ? 'B-LIMIT-LEVEL' : 'B-ROUND-ENTRY') : 'B-ROUND-LEVEL')
    return { px, exact: true }
  }
  const fire = (lo, price, bar, exact) => {
    if (lo.maybe) {
      throw new BrokerRefusal(`exit \`${lo.x.id}\` (no \`from_entry\`) would fill on the trade a reversal opened, and `
        + 'whether a reversal ends that exit is not stated', 'Q-S1f')
    }
    if (lo.kind === 'entry') return fillEntry(lo.o, price, bar, exact)
    if (lo.kind === 'trigger') {
      // ⭐⭐ W9-T7 [B-STOP-LIMIT] R6 `strategy.entry`: a stop-limit "generates a limit order at the
      // `limit` price only after the market price reaches the `stop` value or a worse price". No fill.
      rule('B-STOP-LIMIT')
      lo.o.type = 'limit'
      lo.o.level = lo.o.limit
      if (lo.o.row) lo.o.row.triggerTime = timeOf(bar)
      // ⭐⭐ ENGINE 158 …and that limit fills at once where the price is not past it: at the stop's own level inside the bar, at the open of a bar that opens past the stop; an
      // open past the limit too waits for the price to come back to it (`w9-q-s1j-stop-limit`, NYSE:RDDT 1D: 20 of 20 entries, 16 at the stop, 1 at an open, 3 at the limit)
      if (lo.o.dir > 0 ? price <= lo.o.limit : price >= lo.o.limit) return fillEntry(lo.o, price, bar, exact)
      return null
    }
    if (lo.kind === 'activate') {
      // ⭐⭐ W9-T7 [B-TRAIL] R6 `trail_offset`: "When the market price reaches the activation level ...
      // the command creates a trailing stop with an initial value `trail_offset` ticks away from that
      // level". The best starts at the price the activation was reached at (the level on the path,
      // the open on a gap). No fill.
      rule('B-TRAIL')
      lo.x.trailState.set(lo.t, { best: price })
      return null
    }
    rule('B-EXIT-BIND')
    orderFees = 0; orderUnits = NaN
    // W9-T5: under a slippage a stop-loss (a stop order) and a take-profit (a limit order) refuse by name, W9-K4
    if (lo.leg === 'sl') { noPriceOrderSlippage(`the stop-loss of exit \`${lo.x.id}\``, 'stop'); price = slipped(price, -lo.t.dir) }
    else if (lo.leg === 'tp') noPriceOrderSlippage(`the take-profit of exit \`${lo.x.id}\``, 'limit')
    const keep = fillRule
    if (lo.leg === 'trail') fillRule = 'B-TRAIL'
    const byAge = !closeAny && (open[0] !== lo.t || claims.has(lo.t))
    if (!byAge) requireOldest([lo.t])
    const units = claims.has(lo.t) ? Math.min(lo.x.res.has(lo.t) ? lo.x.res.get(lo.t) : claims.get(lo.t), sum(open, (t) => t.qty)) : lo.x.res.has(lo.t) ? lo.x.res.get(lo.t) : lo.t.qty
    if (!byAge && units > lo.t.qty) {
      throw new BrokerRefusal(`exit \`${lo.x.id}\` reserved ${units} of a trade that now holds ${lo.t.qty}, and what `
        + 'TradingView fills then is not stated', 'W9-X2')
    }
    const xrow = lo.x.rows.get(lo.t)
    const leg = lo.leg === 'tp' ? 'profit' : lo.leg === 'sl' ? 'loss' : 'trailing'
    if (byAge) {
      // ⭐⭐ ENGINE 153 [B-EXIT-FIFO] an exit bound to a trade that is not the oldest sells ITS units, and takes them from the oldest trades
      // first, whatever their names: 25 of `B` closes the 10 of `A` and 15 of `B`, 10 of `B` stay open and that exit is done with them
      // (`hist-check-541` and `-542`, NYSE:RDDT 1D, longs and shorts, 29 times each)
      const odd = oddExits()
      if (odd !== null) {
        throw new BrokerRefusal(`exit \`${lo.x.id}\` takes its units from older trades of other names beside ${odd}, and what is left to each then is not witnessed`, 'Q-S1h')
      }
      // (ENGINE 158: a part takes its part of the entry's claim, what the other exits set aside stays theirs though the trade itself is gone:
      // `hist-check-800`, bar 14: `T1` sells the 5, 10 and 15 of three entries of which one is left)
      claimAll([])
      claims.set(lo.t, exits.some((y) => y !== lo.x && y.res.has(lo.t) && y.res.get(lo.t) > 0) ? Math.max(0, claims.get(lo.t) - units) : 0)
      rule('B-EXIT-FIFO'); fillRule = 'B-EXIT-FIFO'
      lo.x.done.add(lo.t)
      logFill(xrow, bar, price, units, leg)
      lo.x.trades.delete(lo.t); lo.x.res.delete(lo.t)
      closingWith(xrow, () => reduceFifo(units, price, bar, exact))
    } else if (units < lo.t.qty) {
      // [B-EXIT-QTY] a partial exit closes its reserved part; that command is done with the trade
      fillRule = lo.leg === 'trail' ? 'B-TRAIL' : 'B-EXIT-QTY'
      logFill(xrow, bar, price, units, leg)
      closingWith(xrow, () => closePart(lo.t, units, price, bar, exact))
      lo.x.trades.delete(lo.t); lo.x.res.delete(lo.t); lo.x.done.add(lo.t)
    } else {
      lo.x.done.add(lo.t)
      logFill(xrow, bar, price, units, leg)
      closingWith(xrow, () => closeTrade(lo.t, price, bar, exact))
    }
    fillRule = keep
    afterPositionChange()
    return null
  }
  /** After a fill at `p`, exits that just became live must not already be reached. */
  const checkActivation = (p, fresh, bar, mode) => {
    if (!fresh) return
    // ⭐⭐ [B-PAST-AT-ENTRY] (2026-12-12) an exit placed with its entry whose level the entry's own opening tick is already past fills
    // at once, at that open (s2-exit-with-entry-aapl-1d-2026-12-12: 20 trades in and out at one open, longs and shorts, stops and targets)
    if (mode === 'open' || mode === 'entry') {
      const past = liveOrders().filter((lo) => lo.kind === 'exit' && lo.t === fresh && reachedAt(lo, p))
      if (mode === 'open' && past.length === 1) { rule('B-PAST-AT-ENTRY'); fillRule = 'B-PAST-AT-ENTRY'; fire(past[0], p, bar, true); return }
      // (ENGINE 158: or the stops two exits hold at one level, each its own part, `hist-check-782`, bar 541)
      const both = sameStop(past)
      // …or the targets of two, the level nearest the open first (the same script, bar 601: `T2`, then `T1`), or their stops (`hist-check-810`, bar 37: `U2` of 1.03 the close,
      // then `U1` of the close; and of an entry that fills inside the bar, bar 6: `T1` 20, `T2` 15 and `T3` 15 at the limit it was bought at)
      const targets = !both && past.length > 1 && past.every((lo) => lo.leg !== 'trail' && lo.leg === past[0].leg && !lo.maybe && lo.x.res.has(fresh)) && new Set(past.map((lo) => lo.x)).size === past.length
        ? past.sort((a, b) => Math.abs(p - a.level) - Math.abs(p - b.level)) : null
      if (both || targets) { const by = mode === 'open' ? 'B-PAST-AT-ENTRY' : 'B-PAST-MID-BAR'; rule(by); fillRule = by; for (const lo of both || targets) fire(lo, p, nowBar, true); return }
    }
    // ⭐⭐ ENGINE 153 [B-PAST-MID-BAR] an entry that fills inside the bar at its own level, the one exit it has already past there: that exit
    // fills at once at the entry's price, and the trade makes nothing (`hist-check-534`: a buy stop at 57.76 with a target of 57.72, a buy
    // limit at 45.58 with a stop of 46.32; `-541` the same two of shorts)
    if (mode === 'entry') {
      const past = liveOrders().filter((lo) => lo.kind === 'exit' && lo.t === fresh && reachedAt(lo, p))
      if (past.length === 1 && past[0].leg !== 'trail') {
        rule('B-PAST-MID-BAR'); fillRule = 'B-PAST-MID-BAR'; fire(past[0], p, nowBar, true); return
      }
    }
    for (const lo of liveOrders()) {
      if (lo.kind === 'exit' && lo.t === fresh && reachedAt(lo, p)) {
        throw new BrokerRefusal(`exit \`${lo.x.id}\` became active at a price already past its level, and where `
          + 'TradingView fills it then is not stated', 'Q-S1e')
      }
    }
  }

  /**
   * ⭐⭐ [B-SAME-STOP] (2026-12-22) two or more exit commands on ONE trade, each holding its own reserved part, all stop-losses or all
   * take-profits, at one level: that level (or the open past it) closes them all, each its own part, the FIRST-PLACED first. Witnessed
   * long and short, stops and limits, either size placed first, at an open and inside a bar (size-check-8, NYSE:RDDT 1D: 42 of 42
   * ticks), and for a long's stops under a commission, a slippage and both (size-check-3, -4, -5: 14 turns each). A stop and a limit
   * at one level are another case and stay refused. Returns the orders in fill order, or null.
   */
  /** ⭐⭐ ENGINE 158 [B-EXIT-PLACED] one exit over several trades, met at one level: in the order of the trades, but a trade that lost units since goes last, its order
   *  having been placed again (`hist-check-826`: 41 before the 21 left of 27, 4 of 4; untouched trades in order, 20 of 20) */
  const cutByClose = new WeakMap()
  let cutCount = 0 // (an exit called again has placed its orders anew, in the order of the trades: `x.calledAt`; `hist-check-833`, bars 395 and 435 beside 124, 154, 374)
  let closingNow = false
  const cutLast = (list) => {
    if (list.length < 2 || !list.every((g) => g.kind === 'exit' && g.x === list[0].x)) return list
    // (units another EXIT took were never this one's: `-800`, bars 14 and 83, keep the order of the trades)
    const cut = (g) => !g.x.qtySpec && cutByClose.get(g.t) > g.x.calledAt
    if (!list.some(cut) || list.every(cut)) return list
    rule('B-EXIT-PLACED')
    return [...list.filter((g) => !cut(g)), ...list.filter(cut)]
  }
  /** ⭐⭐ ENGINE 158 [B-EXIT-OWN] several exits, each of its own trade, past at one open or met at one level: the level nearest the price first, exits at one level in the
   *  order of their trades (`hist-check-851`: `X2` to `X5` with one stop and four targets, 46 opens and bars) */
  const ownEach = (list, px) => {
    if (list.length < 2 || !list.every((g) => g.kind === 'exit' && (g.leg === 'sl' || g.leg === 'tp') && g.leg === list[0].leg && !g.maybe && !g.x.all && !g.x.qtySpec)) return null
    if (new Set(list.map((g) => g.t)).size !== list.length || new Set(list.map((g) => g.x)).size !== list.length) return null
    rule('B-EXIT-OWN')
    return list.slice().sort((a, b) => Math.abs(px - a.level) - Math.abs(px - b.level) || a.t.seq - b.t.seq)
  }
  /** ⭐ ENGINE 158 [B-SAME-LIMIT] limit entries of one side waiting at one price fill there in the order of their calls (`hist-check-883`, `L` then `L 2`, `S` then `S 2`) */
  const sameLimitsAt = (list) => (coof || list.length < 2 || !list.every((g) => g.kind === 'entry' && g.o.kind === 'entry' && g.o.type === 'limit' && g.o.dir === list[0].o.dir && g.level === list[0].level)
    ? null : list.slice().sort((a, b) => a.o.placed - b.o.placed))
  const sameLimits = (list) => {
    const inOrder = sameLimitsAt(list)
    if (inOrder) rule('B-SAME-LIMIT')
    return inOrder
  }
  /** …and beside the targets of the trades they turn against, at that one price: the targets first, each its own trade, then the entries, every one with the position it was
   *  called against still in its size (`hist-check-883`, bar 115: `LX` and `LX 2` sell 84 each at 59.43, then `S` and `S 2` sell 258 each there: 516 short) */
  const targetsThenLimits = (list, px) => {
    const out = list.filter((g) => g.kind === 'exit' && g.leg === 'tp')
    const into = sameLimitsAt(list.filter((g) => g.kind === 'entry'))
    if (!into || out.length !== open.length || out.length + into.length !== list.length || new Set(out.map((g) => g.t)).size !== open.length || out.some((g) => g.t.dir === into[0].o.dir)) return null
    const first = out.length > 1 ? ownEach(out, px) : !out[0].maybe && !out[0].x.qtySpec ? out : null
    if (!first) return null
    // (…or the entries, where they were called before those targets were given this price: bar 121, 253 and 253 bought over 84 and 84 short, 338 long; the targets go with their trades)
    const calls = into.map((g) => g.o.since)
    const since = out.map((g) => g.x.since)
    const before = Math.max(...calls) < Math.min(...since)
    if (!before && !(Math.min(...calls) > Math.max(...since))) return null
    rule('B-SAME-LIMIT')
    const held = sum(open, (t) => t.qty)
    for (const g of into) g.o.against = held
    return before ? into : [...first, ...into]
  }
  /** (at an open past that price the entries come first and the targets go with the trades they close: bar 686, 159 and 159 bought over 53 and 53 short, 212 long) */
  const limitsOverTargets = (list, px) => {
    const both = targetsThenLimits(list, px)
    return both && both.every((g) => g.kind === 'entry') ? both : null
  }
  const sameStop = (list) => {
    if (!(list.length > 1 && list.every((g) => g.kind === 'exit' && (g.leg === 'sl' || g.leg === 'tp') && g.leg === list[0].leg
      && !g.maybe && g.t === list[0].t && g.level === list[0].level && g.x.res.has(g.t)) && new Set(list.map((g) => g.x)).size === list.length)) return null
    rule('B-SAME-STOP')
    return list.slice().sort((a, b) => exits.indexOf(a.x) - exits.indexOf(b.x))
  }
  /** ⭐⭐ [B-FUNDS-TURN] (2026-12-24) an entry called on the bar a close of the same side was called: TradingView holds it against the position
   *  still open, at the close it was called on AND at the open it would fill at. Where that position and the entry together are worth more
   *  than the equity at either, the entry is dropped and the close stands (hist-check-433, NYSE:RDDT 1D, half the equity a trade: 34 of 34,
   *  two of them dropped by the open alone and two by the close alone). Witnessed for the percent default at a margin of 100, no costs
   *  ⭐⭐ ONE TICK'S BUYS FILL BEFORE ITS SELLS (hist-check-439 and -440, 69 bars; TradingView's own list of filled orders in every capture):
   *  a new long is bought while the old one is still held, so the open asks too; a new short is sold after the old one is bought back, so
   *  only the close it was called on asks (439, 2026-09-22: 0.99 of the equity at the close, 1.015 at the open, filled) */
  const fundsInTurn = (o, held, px) => {
    const margin = o.dir > 0 ? cfg.marginLong : cfg.marginShort
    if (cfg.marginUnread === true || !(margin > 0) || !(held.units > 0) || held.dir !== o.dir) return true
    needSymbol()
    const costs = costOn || slipTicks > 0
    const over = (at) => (held.units + o.qty) * at * pointvalue * (margin / 100) * (costs ? 1.02 : 1)
      > held.base + held.units * (at - held.avg) * held.dir * pointvalue
    if (!(o.dir > 0 && over(px)) && !over(C[o.placedBar])) return true
    if (costs || margin !== 100 || !(o.byDefault === true && defaultQtyType() === 'percent_of_equity')) {
      throw new BrokerRefusal(`the entry \`${o.id}\` and the position a close on its bar has not yet closed may be worth more than the equity, and `
        + 'whether TradingView drops it is witnessed only for a percent-of-equity size at a margin of 100 without costs', 'Q-S1i')
    }
    rule('B-FUNDS-TURN')
    return false
  }
  /** (engine 158) a stop-loss whose trade the entry of its own tick has just closed fills all the same, and opens a trade of the exit's name */
  const exitOpens = ({ x, t }, units, row, price, bar, exact, filled = units) => {
    const at = slipped(price, -t.dir)
    openTrade({ id: x.id, dir: -t.dir, qty: units, row }, at, bar, exact, false)
    if (row) { row.why = null; row.endTime = null }
    logFill(row, bar, at, filled, 'loss')
    if (!marginCallServes()) marginCheck(at)
  }
  /**
   * ⭐⭐⭐ ENGINE 158 [B-LEVEL-EXIT-ENTRY] a stop entry or order and the stop-loss of every trade it turns against, all on ONE level: ALL fill, the entry first with
   * the size it was called with (the trades and its own), then each exit, which has nothing left to close and opens a trade of its own name: 50 short, `L` of 50
   * and the exit at the same 42.14 leave 100 long (`hist-check-780`, bar 20; bar 43, two trades: 150 sold and 50 twice; `-781` with `strategy.order`)
   */
  const levelTurn = (hit) => {
    const turn = hit.length > 1 && !coof && !claims.size ? hit.find((x) => x.kind === 'entry' && x.o.type === 'stop') : null
    if (!turn) return null
    const left = hit.filter((x) => x.kind === 'exit' && x.leg === 'sl' && !x.maybe && !x.x.qtySpec && x.level === turn.level && x.t.dir !== turn.o.dir)
      .sort((a, b) => open.indexOf(a.t) - open.indexOf(b.t))
    return left.length === hit.length - 1 && left.length === open.length && new Set(left.map((x) => x.t)).size === open.length ? { turn, left } : null
  }
  const fireTurn = ({ turn, left }, px, bar, exact) => {
    rule('B-LEVEL-EXIT-ENTRY')
    const own = left.map((x) => ({ x, units: x.t.qty, row: x.x.rows.get(x.t) || null }))
    // ⛔ parts of different sizes, as a margin call leaves them: TradingView fires them neither by age nor by size (`hist-check-780`, bar 166)
    if (own.some((w) => w.units !== own[0].units)) {
      throw new BrokerRefusal(`the entry \`${turn.o.id}\` and the exits of ${own.length} trades of different sizes meet on one level, and the order TradingView fills those exits in `
        + 'is not witnessed', 'Q-S1d')
    }
    // (an exit for every trade is spent by this tick: it does not take up the trades the tick opens)
    exits = exits.filter((x) => !(x.all && own.some((w) => w.x.x === x)))
    const made = fire(turn, px, bar, exact) || null
    for (const { x, units, row } of own) exitOpens(x, units, row, px, bar, exact)
    return made
  }
  /**
   * ⭐⭐⭐ ENGINE 158 [B-ENTRIES-EXITS] TWO MARKET ENTRIES OF OPPOSITE SIDES ON ONE OPEN, WITH EXITS. The sizes are those of the calls (the later one closes the
   * earlier: 50, then 100), the fills are not in the order of the calls: THE BUY FIRST, then the sell, then the exits of the two whose level the open is past,
   * stops before limits, buys before sells. A stop sells the whole size its trade opened with, whatever is left of it, and opens a trade of its own name with the
   * rest; a limit closes what is left. An entry called on the side already held, at the pyramiding limit, is not there at all.
   * `hist-check-821` and `-822` (NYSE:RDDT 1D, 174 and 174 opens, 54 and 52 of them past a level), `-811`. ⚰️ It stopped by name past a level: read in the order of the
   * calls, TradingView's answer looked different from side to side
   */
  const twoSides = (markets, px, bar) => {
    rule('B-ENTRIES-EXITS'); rule('B-ENTRY-ORDER')
    const old = open.slice()
    let pos = sum(open, (t) => t.dir * t.qty)
    const live = []
    for (const o of markets.slice().sort((a, b) => a.placed - b.placed)) {
      if (pos * o.dir > 0 && open.length >= maxEntries) {
        rule('B-PYR')
        dropEntry(o, 'pyramiding')
        continue
      }
      o.against = Math.max(0, -o.dir * pos)
      pos = o.against > 0 ? o.dir * o.qty : pos + o.dir * o.qty
      live.push(o)
    }
    const bound = []
    for (const o of live.sort((a, b) => b.dir - a.dir)) {
      fillRule = 'B-MARKET'; rule(fillRule)
      const t = fillEntry(o, px, bar, true)
      if (!t) continue
      for (const x of exits) {
        if (!x.trades.has(t)) continue
        const { tp, sl } = levelsFor(x, t)
        const leg = finite(sl) && (t.dir > 0 ? px <= sl : px >= sl) ? 'sl' : finite(tp) && (t.dir > 0 ? px >= tp : px <= tp) ? 'tp' : null
        if (leg) bound.push({ kind: 'exit', x, t, leg, units: t.qty, row: x.rows.get(t) || null })
      }
    }
    if (old.some((t) => open.includes(t))) {
      throw new BrokerRefusal('two entries of opposite sides on one opening tick leave a trade held before it open, and how its exits then stand is not witnessed', 'Q-S1d')
    }
    fillRule = 'B-GAP'
    for (const w of bound.sort((a, b) => (a.leg === b.leg ? a.t.dir - b.t.dir : a.leg === 'sl' ? -1 : 1))) {
      const whole = open.includes(w.t) && w.t.qty === w.units
      if (w.leg === 'tp' ? !open.includes(w.t) : false) continue
      rule('B-GAP')
      if (w.leg === 'tp' || whole) { fire(w, px, bar, true); continue }
      const left = open.length && open[0].dir === w.t.dir ? Math.min(w.units, sum(open, (t) => t.qty)) : 0
      if (left > 0) closingWith(w.row, () => reduceFifo(left, slipped(px, -w.t.dir), bar, true))
      exitOpens(w, w.units - left, w.row, px, bar, true, w.units) // (one order, the part that closes and the part that opens: `-822`, bar 1, 100 sold)
      afterPositionChange()
    }
    return { filled: true, fresh: null }
  }
  /** ⭐⭐ [B-PLACED-ORDER] the market entries and whole closes of one tick, one by one in the order the script called them */
  const takeInTurn = (markets, cls, px, bar, atClose) => {
    const held = { units: sum(open, (t) => t.qty), dir: open.length ? open[0].dir : 0, avg: 0, base: cfg.initialCapital }
    if (held.units > 0) held.avg = sum(open, (t) => t.qty * t.price) / held.units
    held.base += costOn ? moneyOfClosed() - openFees() : sum(closed, (t) => t.profit) * pointvalue
    const made = []
    let any = false
    let left = markets.length + cls.length
    let closing = false
    if (!cls.length) rule('B-ENTRY-ORDER')
    for (const o of [...markets, ...cls].sort((a, b) => a.placed - b.placed)) {
      const before = open.length + closed.length
      left -= 1
      if (cls.length) rule('B-PLACED-ORDER')
      if (cls.includes(o) && !closes.includes(o)) continue
      if (cls.includes(o)) {
        closing = true
        closes = closes.filter((c) => c !== o)
        fillRule = atClose ? 'B-POC' : 'B-CLOSE'; rule('B-CLOSE'); rule(atClose ? 'B-POC' : 'B-MARKET')
        executeClose(o, px, bar, true)
        any = any || open.length + closed.length !== before
        continue
      }
      fillRule = atClose ? 'B-POC' : 'B-MARKET'; rule(fillRule)
      if (closing && !fundsInTurn(o, held, px)) {
        entries = entries.filter((e) => e !== o)
        endRow(o.row, 'rejected', 'funds')
        continue
      }
      // (ENGINE 158: where that tick is past no level of theirs the exits only wait, each on its own trade: `hist-check-811`. Past one, TradingView's own answer differs
      // from side to side there, and it stops by name)
      if (made.length && exits.length && exits.some((x) => x.trail || x.all || [...made, ...markets.filter((m) => x.orders.has(m)).map((m) => ({ price: px, dir: m.dir }))].some((t) => {
        if (made.includes(t) && !x.trades.has(t)) return false
        const { tp, sl } = levelsFor(x, t)
        return (finite(tp) && (t.dir > 0 ? px >= tp : px <= tp)) || (finite(sl) && (t.dir > 0 ? px <= sl : px >= sl))
      }))) {
        throw new BrokerRefusal('two entries fill on one tick beside a waiting `strategy.exit` whose level that tick is past, and which of its levels TradingView checks first '
          + 'there is not witnessed', 'Q-S1d')
      }
      if (made.length && exits.length) rule('B-ENTRIES-EXITS')
      // (engine 158: and for one that itself reversed a short, `hist-check-712`, bar 2: the short, then the long of that tick, both listed)
      if (made.length && open.length && open[0].dir !== o.dir && open[0].dir < 0) { // (a long added to longs and sold on the same tick is listed as any other: `w9-q-s1b-v4-shape-c`, bar 65)
        throw new BrokerRefusal(`the entry \`${o.id}\` reverses a trade opened on its own tick, and how TradingView lists that trade is `
          + 'served only for a long opened from flat', 'Q-S1d')
      }
      // a reversal's size, its close already done: the entry opens it alone, where the equity it was sized from carries it
      const alone = !(open.length && open.every((t) => t.dir !== o.dir))
      // (ENGINE 158: past it too: it fills whole and the margin call follows at that same open, `hist-check-774`; at a margin of 0 there is none, `-775`)
      if (closing && alone && (finite(o.sizeEquity) || finite(o.reverseEquity))) { o.sizeEquity = NaN; o.reverseEquity = NaN; o.turned = true }
      if (atClose && open.length && open[0].dir === o.dir) rule('B-POC-PYR')
      const against = o.kind === 'entry' && open.length > 0 && open[0].dir !== o.dir
      const t = fillEntry(o, px, bar, true)
      const did = !!t || open.length + closed.length !== before
      // ⭐⭐ ENGINE 158 [B-REVERSE-DROPS-EXITS] a reversal the funds refuse takes the close called after it with it (`hist-check-805`, bar 22: `S`, then the close of `L`: the long
      // stays, 4,384 held to the next call)
      if (!did && against && o.row && o.row.why === 'funds') {
        for (const c of cls) if (c.placed > o.placed && c.kind !== 'all' && closes.includes(c)) { rule('B-REVERSE-DROPS-EXITS'); closes = closes.filter((q) => q !== c); endRow(c.row, 'cancelled', 'funds') }
      }
      if (t) made.push(t)
      if (did && left > 0) rule('B-PLACED-ORDER')
      any = any || did
    }
    return { filled: any, fresh: made.find((t) => open.includes(t)) || null }
  }
  /** ⭐⭐ W9-T6 — ONE TICK'S FILLS, for the three ticks a market order can fill on:
   *  - `open`: the next bar's open ([B-FILL] / [B-MARKET], [B-GAP], [B-IMMEDIATE]);
   *  - `poc`: the bar's own close, for the orders its close execution placed ([B-POC], [B-POC-PRICE]);
   *  - `vertex`: the next path vertex, for a market order an extra execution placed ([B-FILLS]).
   *  More than one order on one tick (other than one exit command's legs) is refused (Q-S1d).
   *  Returns `{ filled, fresh }`: whether any order filled, and the trade an entry opened. */
  const tickFill = (px, bar, mode, rawOpen = px) => {
    if (extremes === null || !open.length) return fillTick(px, bar, mode, rawOpen)
    extremes.beginTick(open)
    const r = fillTick(px, bar, mode, rawOpen)
    extremes.endTick(pointvalue)
    return r
  }
  const fillTick = (px, bar, mode, rawOpen) => {
    const atClose = mode === 'poc'
    costTick = mode
    // [B-POC-PRICE] HYPOTHESIS, the R6 reading (W9-P1 / W9-P1b grade it): "an additional attempt to
    // execute orders after a bar closes" names no subset, so EVERY live order gets the close attempt,
    // whichever execution placed it. An order placed before the close execution (an older one, or one an
    // extra execution placed) that the close meets has already met its level on the path, which ends at
    // the close, so only the close execution's orders can fill here (railed: w9T6FillTiming, X4).
    // ⭐⭐ [B-IMMEDIATE-MISS] (2026-12-12) an order placed beyond the market whose next open has moved back past its price does not fill
    // there: it waits at its level as any other (s2-breakout-stop-aapl-1d-2026-12-12, trade 121: a buy stop at 0.32 placed at a close
    // of 0.32, the next open 0.31, filled at 0.32 on the way up; s1q-b-immediate-rddt-1d-2026-12-10 for limits)
    if (mode === 'open') {
      for (const e of entries) {
        if (!e.immediate || e.type === 'market') continue
        const ok = e.type === 'limit' ? (e.dir > 0 ? px <= e.level : px >= e.level) : (e.dir > 0 ? px >= e.level : px <= e.level)
        if (ok) continue
        // ⛔ ONE EXCEPTION: an order the chart's FIRST bar placed fills at the second bar's open all the same (the same capture's trade 0:
        // a buy stop at 0.13, the open 0.12, filled at 0.12). Witnessed where that bar has no range; with one, it stops by name
        if (bar === 1) {
          if (H[bar] === L[bar] && e.type === 'stop') { rule('B-IMMEDIATE-MISS'); continue }
          throw new BrokerRefusal(`order \`${e.id}\` was placed beyond the market on the chart's first bar, and the next open moved back past its price`, 'Q-S1e')
        }
        rule('B-IMMEDIATE-MISS'); e.immediate = false
      }
    }
    // ⭐⭐ ENGINE 158 [B-STOP-LIMIT] an open past the stop of a stop-limit makes it a limit there and then: past neither level it waits, else it fills at this open as any limit
    // the open reached (`hist-check-834`, bar 85: one bought at the open that another, a short's, is only woken by; `-835`)
    if (mode === 'open') {
      for (const lo of liveOrders()) if (lo.kind === 'trigger' && reachedAt(lo, px)) { rule('B-STOP-LIMIT'); lo.o.type = 'limit'; lo.o.level = lo.o.limit; if (lo.o.row) lo.o.row.triggerTime = timeOf(bar) }
    }
    const markets = entries.filter((e) => e.type === 'market' || e.immediate)
    const cls = closes.slice()
    const reached = mode === 'vertex' ? [] : liveOrders().filter((lo) => reachedAt(lo, px))
    // (a trailing stop that would only START at this open is no order: a market entry the other way closes its trade here and it is gone, `hist-check-882`, bar 601. ⛔ Only
    // where no margin can refuse that entry)
    const gaps = markets.length === 1 && cls.length === 0 && !coof && markets[0].kind === 'entry' && allow === null && open.length > 0 && open.every((t) => t.dir !== markets[0].dir)
      && ((cfg.marginLong === 0 && cfg.marginShort === 0) || cfg.marginUnread === true) && reached.every((g) => g.kind === 'activate' && open.includes(g.t)) ? [] : reached
    // (where the script runs again on fills, the close of the one trade held and an entry of ITS side called with it at the pyramiding limit: that entry is
    // not there at all, as any at that limit, and the close fills; the script then runs on that fill and calls it again: at an open it fills at that same open (`hist-check-879`, bar 26:
    // 2,711 sold and 2,709 bought at 46.05), inside the bar at the path's next point (bar 91: bought back at the high of 64.64, sold again at the low of 59.20).
    // ⛔ The entry called before the close, as there: the other way round is not witnessed)
    if (coof && !poc && (mode === 'open' || mode === 'vertex') && cls.length === 1 && markets.length === 1 && gaps.length === 0 && open.length === 1 && maxEntries === 1 && !cls[0].spec
      && markets[0].kind === 'entry' && markets[0].type === 'market' && !markets[0].immediate && markets[0].dir === open[0].dir && markets[0].qty > 0 && markets[0].placed < cls[0].placed && (cls[0].kind === 'all' || cls[0].id === open[0].entryId)) {
      rule('B-PYR'); dropEntry(markets[0], 'pyramiding'); markets.length = 0
    }
    const n = markets.length + cls.length + gaps.length
    if (n === 0) return { filled: false, fresh: null }
    const oneCommand = gaps.length > 0 && markets.length + cls.length === 0
      && gaps.every((g) => g.kind === 'exit' && g.x === gaps[0].x)
      && new Set(gaps.map((g) => g.t)).size === gaps.length
    // ⭐⭐ [B-EXIT-GAP-ORDER] (2026-12-06, coverage C) the take-profits of SEVERAL exit commands on ONE trade, each
    // holding its own reserved part ([B-EXIT-QTY]), that one opening tick gaps through, and nothing else on that tick:
    // TradingView fills the level NEAREST the open first, whatever the placement (`2026-12-11-mk2-fill-order`, S4 and S5).
    // WITNESSED by w9-x2-partial (2025-06-05, entry 110.87: P1 at 112.87 and P2 at 115.87, placed in that order, the open
    // 118.76 fills P2's 2 units, then P1's 2). Served only where the last-placed command is also the nearest, as pinned.
    // ⭐⭐ (engine 158) take-profits of several exits over several trades, each with units of its own set aside: the level nearest the open first, a command's trades oldest first
    // (`hist-check-800`: 15 of 15 opens)
    const partsByNear = (list) => {
      // (stop-losses the same: `-824`, bar 37: the stop of 4 % nearer the open, then the one of 2 %)
      if (list.length < 2 || !list.every((g) => g.kind === 'exit' && (g.leg === 'tp' || g.leg === 'sl') && g.leg === list[0].leg && !g.maybe && !g.x.all && g.x.res.has(g.t))) return null
      const at = new Map()
      for (const g of list) { if (at.has(g.x) && at.get(g.x) !== g.level) return null; at.set(g.x, g.level) }
      if (new Set(at.values()).size !== at.size) return null
      return list.slice().sort((a, b) => Math.abs(px - a.level) - Math.abs(px - b.level) || a.t.seq - b.t.seq)
    }
    const stopOrder = n > 1 && mode === 'open' && markets.length + cls.length === 0 ? sameStop(gaps) || ownEach(gaps, px) : null
    let gapOrder = null
    if (n > 1 && !oneCommand && mode === 'open' && markets.length + cls.length === 0
      && (gaps.every((g) => g.kind === 'exit' && g.leg === 'tp' && !g.maybe && g.t === gaps[0].t && g.x.res.has(g.t))
        // (ENGINE 153: or of exits each on its own trade, `hist-check-549`: XC, XB, XA, each its own size, 2024-05-08 and 2024-10-30)
        || (oddExits() === null && !gaps.some((g) => g.kind !== 'exit' || g.leg !== 'tp' || g.maybe || g.x.qtySpec) && new Set(gaps.map((g) => g.t)).size === gaps.length))
      && new Set(gaps.map((g) => g.x)).size === gaps.length) {
      const byCall = gaps.slice().sort((a, b) => exits.indexOf(b.x) - exits.indexOf(a.x))
      const byNear = gaps.slice().sort((a, b) => Math.abs(px - a.level) - Math.abs(px - b.level))
      if (byCall.every((g, i) => g === byNear[i])) gapOrder = byCall
    }
    if (n > 1 && !oneCommand && !gapOrder && mode === 'open' && markets.length + cls.length === 0) gapOrder = partsByNear(gaps)
    // ⭐⭐ [B-CLOSE-ENTER] (2026-12-12) a `strategy.close` and an opposite market `strategy.entry` on one opening tick are two fills at
    // that open, the close first: the entry opens its own size and reverses nothing (s1q-q-s1d-close-and-enter: 2 closed, 3
    // sold short, the position -3)
    const closeAndEntry = mode === 'open' && cls.length === 1 && markets.length === 1 && gaps.length === 0 && open.length > 0
      && markets[0].kind === 'entry' && markets[0].type === 'market' && !markets[0].immediate && markets[0].dir !== open[0].dir
    const closeEnter = closeAndEntry && cls[0].placed < markets[0].placed
    // ⭐⭐ [B-ENTER-CLOSE] (2026-12-22) the other way round, the entry placed first: it reverses the position in ONE order, and the close
    // of the trade it closed finds nothing (size-check-8 rows 1 and 8: 10 long, `S` 4 then the close, one fill of 14). A whole close
    const enterClose = closeAndEntry && markets[0].placed < cls[0].placed && !cls[0].spec && open.length === 1 && !costOn && !slipTicks
    // ⭐⭐ [B-PLACED-ORDER] (2026-12-24) any other market entries and whole closes on one opening or closing tick are taken one by one in the
    // order the script called them, each against the position the one before it left; a close sells the units its trades held WHEN IT WAS
    // CALLED, so an entry called before it stays open (hist-check-426 to -433, NYSE:RDDT 1D)
    // Entries alone, each before the last filling nothing, rest on [B-ENTRY-ORDER] (2026-11-17, w9-q-s1b-defaults-v6: bars 229 and 629, `L2`
    // called first is rejected at the pyramiding limit, then `S` reverses the long; had `S` gone first, `L2` would have reversed it back)
    // ⛔ Never where the script runs again after a fill (`calc_on_order_fills`): w9-p1b-on-close-fills-nv fills another set there
    // (ENGINE 158: but a close and the opposite entry an extra execution called together are taken so, on its next tick: `hist-check-784`)
    // (and the entry called before the close, which then finds nothing: `hist-check-847`, bar 338)
    const turnAfterFill = coof && !poc && gaps.length === 0 && cls.length === 1 && markets.length === 1 && open.length > 0
      && markets[0].dir !== open[0].dir
    // (ENGINE 158: `strategy.order` market orders among them, `hist-check-797`)
    // (engine 158: entries of one side fill in the order of their calls on an extra execution's tick too, the pyramiding limit asked of each: `w9-p2-order-fills-nv`, bar 287)
    const sameWay = cls.length === 0 && markets.length === n && markets.every((m) => m.dir === markets[0].dir)
    const inTurn = n > 1 && ((!coof && mode !== 'vertex') || turnAfterFill || sameWay) && gaps.length === 0 && markets.every((m) => (m.kind === 'entry' || !coof) && m.type === 'market' && !m.immediate)
      && (cls.every((c) => !c.spec) || (markets.length === 0 && exits.length === 0)) // (parts too, `hist-check-827`)
    // ⭐⭐ ENGINE 153 [B-GAP-BESIDE-ENTRY] the open that fills a market entry also gaps through the one level of an exit bound to another trade
    // of the same side: each fills its own size at that open (`hist-check-546`, 2025-07-31 and 2026-07-20: B is bought, XA sells its 10).
    // ⛔ Only where neither can change the other: the entry is within the pyramiding limit and the margin with the exit's units still held
    const gapBeside = n === 2 && mode === 'open' && !coof && gaps.length === 1 && markets.length === 1 && gaps[0].kind === 'exit' && !gaps[0].x.all && !gaps[0].maybe
      && gaps[0].leg !== 'trail' && markets[0].kind === 'entry' && markets[0].type === 'market' && !markets[0].immediate && open.length > 0
      && open[0].dir === markets[0].dir && gaps[0].x.fromEntry !== markets[0].id && entriesHeld() < maxEntries && !exits.some((x) => x.all)
      && !fundsShort({ ...markets[0], qty: markets[0].qty + sum(open, (t) => t.qty) }, px)
    // ⭐⭐⭐ ENGINE 158 [B-GAP-AGAIN] an entry called again on the side already held, at an open that is also past the exits of what is held: THE ENTRY FIRST, and at the
    // pyramiding limit it is dropped, then those exits, then its own (`hist-check-802`: 5 of 5 such opens, the exit alone; `-798`, bar 154; `-800`, bar 22, with room:
    // 20 bought, then `T1` of the 10 held and of the 20). ⛔ Past the funds beside what is held it stops by name, as before
    // ⭐⭐ A SHORT whose STOP the open is past is bought back first, and the entry then sells its own size (`-814`, `-815`, `-818`: 17 of 17 opens each, fixed
    // and percent sizes, with a fee and without; a short past its LIMIT, 22 of 22 each, and a long either way, `-816` and `-817`, 30 of 30 each: the entry first)
    // (at the pyramiding limit the entry is dropped, a short's as a long's: `-823`)
    const stopFirst = open.length > 0 && entriesHeld() < maxEntries && open[0].dir < 0 && gaps.every((g) => g.leg === 'sl')
    // (on the close, `process_orders_on_close`, the same: `-826`, bar 1: 27 bought, then the 20 and the 27 stopped out there; bar 4: 12 of 41 closed, 29 stopped out)
    const again = n > 1 && (mode === 'open' || atClose) && !coof && cls.length === 0 && markets.length === 1 && markets[0].kind === 'entry' && markets[0].type === 'market' && !markets[0].immediate
      && open.length > 0 && open.every((t) => t.dir === markets[0].dir) && gaps.every((g) => (g.kind === 'exit' || g.kind === 'activate') && !g.maybe) // (a trail that starts there: `hist-check-846`, bar 16)
      && (gaps.length === 1 || (gaps.every((g) => g.x === gaps[0].x) && new Set(gaps.map((g) => g.t)).size === gaps.length) || sameStop(gaps) !== null || partsByNear(gaps) !== null)
      && (entriesHeld() >= maxEntries || !finite(markets[0].qty) || !fundsShort({ ...markets[0], qty: markets[0].qty + sum(open, (t) => t.qty) }, px))
    // ⭐⭐ ENGINE 158 [B-GAP-AFTER-MARKET] the open that fills market orders and closes also reaches stop or limit entries, waiting or called beyond the
    // market: the market orders first, one by one in the order they were called, then those at that open (`hist-check-701`, bar 139: A buys, then the
    // short limit called two bars before sells it; `-703`, `-711` to `-714`; `-720`: a short limit called BEFORE the close still fills after it).
    const orders = markets.filter((m) => m.type === 'market')
    const priced = [...markets.filter((m) => m.type !== 'market').map((o) => ({ kind: 'entry', level: o.level, o })), ...gaps]
    // (under `calc_on_order_fills` as well, from flat: `-838`, bar 225)
    const gapAfter = n > 1 && mode === 'open' && (!coof || !open.length) && priced.length > 0 && priced.every((g) => g.kind === 'entry' && g.o.kind === 'entry') && exits.every((x) => !x.trades.size && !x.maybe.size)
      && cls.every((c) => !c.spec)
    // ⭐⭐⭐ ENGINE 158 [B-GAP-EXIT-ENTRY] one exit's level and one entry the other way, both past at the open: THE LEVEL NEAREST THE OPEN FIRST, each with the size
    // it was called with. Exit first: it closes the trade and the entry then sells all of its own (10 long, `S` of 7 called then: 17 short). Entry first:
    // a stop exit STILL fills and opens a trade of its own name (`S` 17, then `X` 10: 17 short), a limit exit goes with the trade the entry closed (7 short).
    // `hist-check-725` and `-726` (stops, 114 opens), `-728` (limits, 42), `-716`, `-727` (the entry called flat): NYSE:RDDT 1D, 2026-12-25
    const gE = gaps.find((g) => g.kind === 'entry')
    const gX = gaps.find((g) => g.kind === 'exit')
    const exitAndEntry = n === 2 && mode === 'open' && !coof && !!gE && !!gX && !gX.maybe && gX.leg !== 'trail' && gE.o.kind === 'entry' && gE.o.dir !== gX.t.dir
      // (a stop-loss beside a LIMIT entry: the stop first, limits come last at an open: `hist-check-836`, bar 277)
      && (gE.o.type === (gX.leg === 'sl' ? 'stop' : 'limit') || (gX.leg === 'sl' && gE.o.type === 'limit')) && gX.level !== gE.level && open.length === 1 && exits.filter((x) => x.trades.size || x.maybe.size).length === 1 && !gX.x.qtySpec && !claims.size
    // ⭐⭐ ENGINE 158 [B-CLOSE-GAP-EXIT] a `strategy.close_all()` at an open that is also past an exit's level: the close, and the exit goes with the position
    // (`hist-check-777`, bar 189; `-786`, bar 272)
    const closeOverExit = n > 1 && mode === 'open' && !coof && markets.length === 0 && cls.length === 1 && (cls[0].kind === 'all' || open.every((t) => t.entryId === cls[0].id)) && !cls[0].spec && gaps.every((g) => (g.kind === 'exit' || g.kind === 'activate') && !g.maybe)
    // (a close by name of all that is held, the same: `hist-check-845`, bar 92)
    if (closeOverExit) rule('B-CLOSE-GAP-EXIT')
    // (engine 158: closes by name, whole or in part, the same: they fill, and the exits past there take what is left of their trades: `hist-check-825`, bar 102: 236 of 590
    // closed, the trailing stop sells 354)
    const closesThenExits = n > 1 && !closeOverExit && (mode === 'open' || atClose) && !coof && markets.length === 0 && cls.length > 0 && (open.length === 1 || closeAny) && !claims.size
      && gaps.length > 0 && gaps.every((g) => (g.kind === 'exit' || g.kind === 'activate') && !g.maybe && !g.x.all && !g.x.qtySpec)
    // ⭐⭐ ENGINE 158 [B-GAP-EXIT-TURN] a market entry the other way at an open that is also past an exit's level of the trade it closes: the entry, and the exit goes
    // with that trade (`hist-check-782`, bar 601: 75 bought against 25 short, whose stop of 167.95 the open of 175.78 is past, and no buy of 25)
    // (under `calc_on_order_fills` too, `hist-check-862`, bar 33)
    const turnOverExit = n > 1 && mode === 'open' && cls.length === 0 && markets.length === 1 && markets[0].kind === 'entry' && markets[0].type === 'market'
      && !markets[0].immediate && open.length > 0 && gaps.every((g) => g.kind === 'exit' && !g.maybe && g.t.dir !== markets[0].dir) // (an exit of no entry's name too: `hist-check-846`, bar 272)
    const twoTurn = mode === 'open' && !coof && cls.length === 0 && markets.length === 2 && markets[0].dir !== markets[1].dir && allow === null && maxPos === null && !claims.size
      && markets.every((m) => m.kind === 'entry' && m.type === 'market' && !m.immediate && finite(m.qty) && !m.lazySize && !finite(m.sizeEquity) && !finite(m.reverseEquity) && !(m.oca))
      && exits.length > 0 && exits.every((x) => !x.all && !x.qtySpec && !x.trail && !x.maybe.size) && gaps.every((g) => g.kind === 'exit' && !g.maybe)
      && !fundsShort({ ...markets[0], qty: markets[0].qty + markets[1].qty + sum(open, (t) => t.qty) }, px)
    // (engine 158: with `close_entries_rule = "ANY"`, a `strategy.order` that takes part of the position and the exits this open is past: the order first, then each exit from its own
    // trade: `hist-check-837`, bar 290: 6 bought back, then 4 of `B`)
    // (one stop-loss over several trades is the same: the entry first where its level is the nearer, then the exit of each trade, whole, the oldest first: `hist-check-854`, bar 91:
    // 420 bought at 64.40 against 300 and 60 short, and `Shorts Exit` buys its 300 and 60 there as well: 420 long)
    const gXs = gaps.filter((g) => g !== gE)
    const exitsAndEntry = n > 2 && mode === 'open' && !coof && markets.length + cls.length === 0 && !!gE && gE.o.kind === 'entry' && gE.o.type === 'stop' && gXs.length === open.length && !claims.size
      && gXs.every((g) => g.kind === 'exit' && !g.maybe && g.leg === 'sl' && !g.x.qtySpec && g.x === gXs[0].x && g.level === gXs[0].level && g.t.dir !== gE.o.dir) && gXs[0].level !== gE.level
      && new Set(gXs.map((g) => g.t)).size === open.length && exits.filter((x) => x.trades.size || x.maybe.size).length === 1
    // (`strategy.order` orders with prices and entries on a stop, no exits at all: the stops first, buys before sells, the limits last, each against what the one before it left:
    // `hist-check-859`, bar 6: `Dn` sells 60 more at 48.95, then `TP` buys 60 there)
    const plainPriced = n > 1 && mode === 'open' && !coof && orders.length === 0 && cls.length === 0 && exits.length === 0 && priced.length === n && priced.some((g) => g.o.kind === 'order')
      && priced.every((g) => g.kind === 'entry' && (g.o.type === 'stop' || g.o.type === 'limit') && !g.o.lazySize) && priced.filter((g) => g.o.type === 'limit').length < 2
    // (a market `strategy.order` of exactly the units held the other way closes them at this open, and the exit past its level there has nothing left to close: `hist-check-863`, bar 560)
    // (and called where the price was already past them: bars 17 and 31)
    const limitsOwn = n > 1 && mode === 'open' && cls.length === 0 && open.length === 0
      ? sameLimitsAt([...gaps, ...markets.map((o) => ({ kind: o.kind === 'entry' && o.immediate ? 'entry' : 'other', o, level: gaps.length ? gaps[0].level : 0 }))])
      : n > 1 && mode === 'open' && !coof && cls.length + markets.length === 0 && new Set(gaps.map((g) => g.level)).size === 1 ? limitsOverTargets(gaps, px) : null
    const orderCloses = n > 1 && mode === 'open' && !coof && markets.length === 1 && markets[0].kind === 'order' && cls.length === 0 && open.length === 1 && markets[0].dir !== open[0].dir
      && markets[0].qty === open[0].qty && !claims.size && gaps.length === n - 1 && gaps.every((g) => g.kind === 'exit' && !g.maybe && g.t === open[0])
    const orderThenExits = closeAny && n > 1 && mode === 'open' && !coof && cls.length === 0 && markets.length === 1 && markets[0].kind === 'order' && markets[0].type === 'market' && open.length > 0
      && markets[0].dir !== open[0].dir && markets[0].qty < sum(open, (t) => t.qty) && gaps.every((g) => g.kind === 'exit' && !g.maybe)
    const levelled = mode === 'open' && markets.length + cls.length === 0 ? levelTurn(gaps) : null
    if (n > 1 && !limitsOwn && !orderCloses && !plainPriced && !exitsAndEntry && !orderThenExits && !closesThenExits && !twoTurn && !again && !levelled && !turnOverExit && !closeOverExit && !exitAndEntry && !oneCommand && !gapOrder && !stopOrder && !closeEnter && !enterClose && !inTurn && !gapBeside && !gapAfter) {
      const where = atClose ? 'closing tick' : mode === 'vertex' ? 'tick' : 'opening tick'
      throw new BrokerRefusal(`${n} orders fill on the same ${where}, and the order TradingView fills them in is not stated`, 'Q-S1d')
    }
    // ⭐⭐ [B-ROUND] `px` stays the bar's own price (what an order's level is reached against); `fpx` is the
    // price the fill takes. On the grid the two are one number and nothing is asked.
    // (the bar's own open, before the grid: what decides which rule the rounded fill rests on)
    const fpx = roundedOpenFill(rawOpen, mode, markets, gaps)
    let fresh = null
    if (twoTurn) return twoSides(markets, fpx, bar)
    if (closesThenExits) {
      rule('B-CLOSE-GAP-EXIT'); fillRule = 'B-CLOSE'; rule('B-CLOSE'); rule('B-MARKET')
      closes = closes.filter((c) => !cls.includes(c))
      for (const c of cls.slice().sort((a, b) => a.placed - b.placed)) if (open.length) executeClose(c, fpx, bar, true)
      fillRule = 'B-GAP'; rule(fillRule)
      for (const g of sameStop(gaps) || partsByNear(gaps) || gaps) if (open.includes(g.t)) fire(g, fpx, bar, true)
      return { filled: true, fresh: null }
    }
    if (again && !gapBeside) {
      rule('B-GAP-AGAIN')
      if (stopFirst) {
        fillRule = 'B-GAP'; rule(fillRule)
        for (const g of sameStop(gaps) || partsByNear(gaps) || gaps) if (open.includes(g.t) || claims.has(g.t)) fire(g, fpx, bar, true)
        // (flat by then, the exits went with the position and the new short has none until the script calls them again: `-814` bar 142, whose day went on past the old
        // level. A part still held keeps them, and they cover the new short too, at this open where it is past them: `-824` bar 22, `T1` 30, 60 sold, `T1` 30)
        const flat = open.length === 0
        if (flat) for (const x of exits) x.orders.delete(markets[0])
        fillRule = 'B-MARKET'; rule(fillRule)
        const after = fillEntry(markets[0], fpx, bar, true) || null
        if (!flat && after) {
          fillRule = 'B-GAP'; rule(fillRule)
          const own = liveOrders().filter((lo) => lo.kind === 'exit' && !lo.maybe && lo.leg !== 'trail' && lo.t === after && reachedAt(lo, px))
          for (const g of partsByNear(own) || own) if (open.includes(g.t) || claims.has(g.t)) fire(g, fpx, bar, true)
        }
        return { filled: true, fresh: after && open.includes(after) ? after : null }
      }
      fillRule = 'B-MARKET'; rule(fillRule)
      const entered = fillEntry(markets[0], fpx, bar, true) || null
      fillRule = 'B-GAP'; rule(fillRule)
      // (the new trade's own exits are past at this open too, and go with the others: `hist-check-800`, bar 193: `T2` 5, 10 and 15, then `T1` 15)
      const reached = liveOrders().filter((lo) => lo.kind === 'exit' && !lo.maybe && lo.leg !== 'trail' && reachedAt(lo, px))
      for (const g of sameStop(gaps) || partsByNear(reached) || gaps) if (open.includes(g.t) || claims.has(g.t)) fire(g, fpx, bar, true)
      return { filled: true, fresh: entered && open.includes(entered) ? entered : null }
    }
    if (levelled) {
      fillRule = 'B-GAP'; rule(fillRule)
      const made = fireTurn(levelled, fpx, bar, true)
      return { filled: true, fresh: made && open.includes(made) ? made : null }
    }
    if (turnOverExit) {
      rule('B-GAP-EXIT-TURN'); fillRule = 'B-MARKET'; rule(fillRule)
      const entered = fillEntry(markets[0], fpx, bar, true) || null
      if (gaps.some((g) => open.includes(g.t))) {
        throw new BrokerRefusal(`the entry \`${markets[0].id}\` left a trade open whose exit's level the same open is past, and which of the two TradingView fills is not witnessed`, 'Q-S1d')
      }
      return { filled: true, fresh: entered }
    }
    if (enterClose) {
      rule('B-ENTER-CLOSE'); fillRule = 'B-MARKET'; rule(fillRule)
      fresh = fillEntry(markets[0], fpx, bar, true) || null
      closes = closes.filter((c) => c !== cls[0])
      // (a reversal the funds refuse takes it along, [B-REVERSE-DROPS-EXITS]: `hist-check-805`, bar 22)
      if (!fresh && markets[0].row && markets[0].row.why === 'funds' && cls[0].kind !== 'all') {
        rule('B-REVERSE-DROPS-EXITS'); endRow(cls[0].row, 'cancelled', 'funds')
        return { filled: false, fresh: null }
      }
      fillRule = 'B-CLOSE'; rule(fillRule)
      executeClose(cls[0], fpx, bar, true)
      return { filled: true, fresh }
    }
    if (gapBeside) {
      // (the market order first, as at every open: TradingView's own list of filled orders, `hist-check-546` and `549`)
      rule('B-GAP-BESIDE-ENTRY'); fillRule = 'B-MARKET'; rule(fillRule)
      const entered = fillEntry(markets[0], fpx, bar, true) || null
      fillRule = 'B-GAP'; rule(fillRule)
      fire(gaps[0], fpx, bar, true)
      return { filled: true, fresh: entered }
    }
    if (exitAndEntry) {
      rule('B-GAP-EXIT-ENTRY'); fillRule = 'B-GAP'; rule(fillRule)
      if ((gX.leg === 'sl' && gE.o.type === 'limit') || Math.abs(px - gX.level) < Math.abs(px - gE.level)) {
        fire(gX, fpx, bar, true)
        return { filled: true, fresh: fire(gE, fpx, bar, true) || null }
      }
      const units = gX.t.qty
      const row = gX.x.rows.get(gX.t) || null
      if (gX.x.all && gX.leg === 'sl') exits = exits.filter((x) => x !== gX.x)
      const made = fire(gE, fpx, bar, true) || null
      if (gX.leg === 'sl') exitOpens(gX, units, row, fpx, bar, true)
      return { filled: true, fresh: made }
    }
    if (limitsOwn) {
      rule('B-SAME-LIMIT')
      let made = null
      for (const g of limitsOwn) {
        if (!entries.includes(g.o)) continue
        fillRule = g.o.immediate ? 'B-IMMEDIATE' : 'B-GAP'; rule(fillRule)
        made = (g.o.immediate ? fillEntry(g.o, fpx, bar, true) : fire(g, fpx, bar, true)) || null
        if (made) checkActivation(px, made, bar, 'open')
      }
      return { filled: true, fresh: made && open.includes(made) ? made : null }
    }
    if (orderCloses) {
      fillRule = 'B-MARKET'; rule(fillRule); rule('B-ORDER')
      return { filled: true, fresh: fillEntry(markets[0], fpx, bar, true) || null }
    }
    if (plainPriced) {
      let made = null
      const turn = (g) => (g.o.type === 'limit' ? 2 : g.o.dir > 0 ? 0 : 1)
      for (const g of priced.sort((a, b) => turn(a) - turn(b) || a.o.placed - b.o.placed)) {
        if (!entries.includes(g.o)) continue
        rule('B-GAP-AFTER-MARKET'); fillRule = g.o.immediate ? 'B-IMMEDIATE' : 'B-GAP'; rule(fillRule)
        made = fire(g, fpx, bar, true) || made
      }
      return { filled: true, fresh: made && open.includes(made) ? made : null }
    }
    if (exitsAndEntry) {
      rule('B-GAP-EXIT-ENTRY'); fillRule = 'B-GAP'; rule(fillRule)
      const byAge = gXs.slice().sort((a, b) => open.indexOf(a.t) - open.indexOf(b.t))
      if (Math.abs(px - gXs[0].level) < Math.abs(px - gE.level)) {
        for (const g of byAge) fire(g, fpx, bar, true)
        return { filled: true, fresh: fire(gE, fpx, bar, true) || null }
      }
      const own = byAge.map((g) => ({ g, units: g.t.qty, row: g.x.rows.get(g.t) || null }))
      if (gXs[0].x.all) exits = exits.filter((x) => x !== gXs[0].x)
      const made = fire(gE, fpx, bar, true) || null
      for (const { g, units, row } of own) exitOpens(g, units, row, fpx, bar, true)
      return { filled: true, fresh: made }
    }
    if (orderThenExits) {
      fillRule = 'B-MARKET'; rule(fillRule)
      fillEntry(markets[0], fpx, bar, true)
      fillRule = 'B-GAP'; rule(fillRule)
      for (const g of partsByNear(gaps) || gaps) if (open.includes(g.t)) fire(g, fpx, bar, true)
      return { filled: true, fresh: null }
    }
    if (gapAfter) {
      let made = orders.length + cls.length ? takeInTurn(orders, cls, fpx, bar, false).fresh : null
      rule('B-GAP-AFTER-MARKET')
      for (const g of priced.sort((a, b) => Math.abs(px - a.level) - Math.abs(px - b.level) || a.o.placed - b.o.placed)) {
        fillRule = g.o.immediate ? 'B-IMMEDIATE' : 'B-GAP'; rule(fillRule)
        // TradingView lists the buys of a tick before its sells, a limit's fill aside: a buy stop that closes a short sold at this same open is the entry of
        // that trade and the sell its exit (`hist-check-714`, bar 139)
        const before = closed.length
        made = fire(g, fpx, bar, true) || made
        if (g.o.dir > 0 && g.o.type === 'stop') {
          for (const c of closed.slice(before)) {
            if (c.dir > 0 || c.bar !== bar || c.price !== c.exitPrice) continue
            const sold = log[c.oid - 1]
            const bought = log[c.xid - 1]
            Object.assign(c, { dir: 1, entryId: g.o.id, oid: c.xid, xid: c.oid })
            // …and each order's log row says what the list then shows it filled: the buy opened these units too, the sell closed them
            if (bought) bought.fillQty += c.qty
            if (sold) {
              sold.fillQty = [...open, ...closed].some((t) => t.oid === sold.n) ? sold.fillQty - c.qty
                : sum(closed.filter((t) => t.xid === sold.n), (t) => t.qty)
            }
          }
        }
      }
      return { filled: true, fresh: made && open.includes(made) ? made : null }
    }
    if (inTurn && !(closeEnter && !finite(markets[0].sizeEquity) && !finite(markets[0].reverseEquity))) {
      return takeInTurn(markets, cls, fpx, bar, atClose)
    }
    if (cls.length) {
      const cl = cls[0]
      closes = closes.filter((c) => !cls.includes(c))
      // a vertex fill is LABELLED B-FILLS and asks nothing more: `beginBar` asked B-FILLS before the
      // extra execution that placed the order (and asks it again before the one this fill starts)
      if (atClose) { fillRule = 'B-POC'; rule('B-CLOSE'); rule('B-POC') } else if (mode === 'vertex') {
        fillRule = 'B-FILLS'
      } else { fillRule = 'B-CLOSE'; rule('B-CLOSE'); rule('B-MARKET') }
      executeClose(cl, fpx, bar, true)
      if (closeEnter) {
        rule('B-CLOSE-ENTER')
        fillRule = 'B-MARKET'
        fresh = fillEntry(markets[0], fpx, bar, true) || null
        return { filled: true, fresh }
      }
    } else if (markets.length) {
      const m = markets[0]
      if (atClose) fillRule = m.immediate ? 'B-POC-PRICE' : 'B-POC'
      else if (mode === 'vertex') { fillRule = 'B-FILLS'; if (m.immediate) rule('B-IMMEDIATE') } else fillRule = m.immediate ? 'B-IMMEDIATE' : 'B-MARKET'
      if (mode !== 'vertex') rule(fillRule)
      if (m.immediate && !atClose) {
        // [B-IMMEDIATE] placed at a worse price than the market: fills on the next tick - served only
        // while that tick still satisfies the order. (At the close, POC, it is the tick it was placed on.)
        const ok = m.type === 'limit' ? (m.dir > 0 ? px <= m.level : px >= m.level)
          : (m.dir > 0 ? px >= m.level : px <= m.level)
        if (!ok && !(mode === 'open' && bar === 1 && H[bar] === L[bar])) {
          throw new BrokerRefusal(`order \`${m.id}\` was placed beyond the market and the next ${mode === 'vertex' ? 'tick' : 'open'} `
            + 'moved back past its price', 'Q-S1e')
        }
      }
      // [B-POC-PYR] a close fill that adds to the open position
      if (atClose && open.length && open[0].dir === m.dir) rule('B-POC-PYR')
      const before = open.length + closed.length
      fresh = fillEntry(m, fpx, bar, true)
      if (!fresh && open.length + closed.length === before) return { filled: false, fresh: null }
    } else {
      fillRule = atClose ? 'B-POC-PRICE' : 'B-GAP'
      rule(fillRule)
      if (gapOrder) rule('B-EXIT-GAP-ORDER')
      for (const g of gapOrder || stopOrder || cutLast(gaps)) fresh = fire(g, fpx, bar, true) || fresh
    }
    return { filled: true, fresh }
  }

  /** ⭐ [B-FILL] fill everything bar `bar` fills, BEFORE the script runs on it.
   *  ⭐⭐ W9-T6 — a GENERATOR, so a run under calc_on_order_fills can stop at a fill tick, run the script
   *  there (`vm.js`), and resume the walk from that tick. Without it the walk never yields. */
  /** [B-PATH] a bar that opened exactly half-way: which extreme came first is not stated, and does not matter when ONE order is in reach
   *  and its fill brings no other into play (an exit waiting for that entry, a trailing stop, a margin call, an extra execution) */
  const oneOrderEitherWay = (l, h) => {
    const near = liveOrders().filter((lo) => lo.level >= l && lo.level <= h)
    return near.length === 1 && !coof && maxDd === null && !exits.some((x) => x.trail) && !marginCallServes()
      && (near[0].kind === 'exit' || (near[0].kind === 'entry' && exits.length === 0))
  }
  function* barTicks(bar) {
    nowBar = bar
    if (extremes !== null) extremes.beginBar()
    if (bar <= 0) return
    if (entries.length || closes.length || exits.length) rule('B-FILL')
    const raw = { o: O[bar], h: H[bar], l: L[bar], c: C[bar] }
    if (![raw.o, raw.h, raw.l, raw.c].every(finite)) {
      if (entries.length || closes.length || exits.length) {
        throw new BrokerRefusal('a bar without prices arrived while orders were waiting')
      }
      return
    }
    // ⭐⭐⭐ [B-TICK-PRICES] (2026-12-12) THE EMULATOR WALKS THE BAR'S PRICES ON THE TICK GRID: its open, high, low and close each rounded
    // to the nearest tick, a tie up, and every order is reached (or not) by those. Witnessed on NASDAQ:AAPL 1D from 1980, whose
    // split-adjusted prices are off the grid (s2-*-aapl-1d-2026-12-12): bar 4981 opens at 1.095981, under a long's stop of 1.0982,
    // and the stop is NOT past at that open (1.10): it fills on the way down, at 1.09; a target of 0.165 fills at 0.17 on a bar whose
    // high is 0.166853. A trailing stop keeps following the bar's own extremes ([B-ROUND-TRAIL])
    const grid = open.length || entries.length || closes.length || exits.length
      ? (p) => { if (onTick(p)) return p; rule('B-TICK-PRICES'); return roundToTick(p) } : (p) => p
    const o = grid(raw.o); const h = grid(raw.h); const l = grid(raw.l); const c = grid(raw.c)
    // ── the open tick ([B-MARKET], [B-GAP], [B-IMMEDIATE]) ──
    // [B-MARGIN-CALL] a margin call due at this open on the position BEFORE the open's fills, beside a fill there:
    // which TradingView makes first is not witnessed (the capture's open fills all meet no due call)
    const dueBeforeFills = marginCallDueAt(o)
    const heldBefore = dueBeforeFills ? open.slice() : null
    riskOpen(o)
    markOpen(bar)
    const opened = tickFill(o, bar, 'open', raw.o)
    riskDue(o, bar)
    // ⭐⭐ [B-MARGIN-CALL-LAST] (2026-12-24) an order that closes the whole short on that open goes first, and nothing is left to call
    // (hist-check-436, NYSE:RDDT 1D: 4 of 4 `close_all` opens with a call due), or only what is left is asked (`hist-check-732`, bar 318: a buy of 575 against
    // a short of 601 at an open where a call was due, and 26 stay)
    // (a trade opened at that open in place of the whole old one is asked by itself, `hist-check-774`)
    if (dueBeforeFills && opened.filled) { if (open.some((t) => heldBefore.includes(t)) && marginCallDueAt(o)) marginCallBesideFill(o); rule('B-MARGIN-CALL-LAST') }
    // the witnessed shape takes the margin check on each tick of the path, as TradingView does; every other
    // position keeps the check it always had, at the bar's worst price after the open's fills
    const calledAtOpen = marginCallServes() && marginTick(o, bar, false)
    if (!calledAtOpen && !marginCallServes()) marginCheckBar(bar)
    checkActivation(o, opened.fresh, bar, 'open')
    if (open.length) track((x) => x.reach(open, o, pointvalue))
    ratchetTrails(raw.o)
    riskAt(o, bar)
    const afterOpen = raw.h - raw.o < raw.o - raw.l ? h : raw.o - raw.l < raw.h - raw.o ? l : NaN
    if (coof && !opened.filled && calledAtOpen) rule('B-FILLS-CALL')
    if (coof && (opened.filled || calledAtOpen)) { nextPx = opened.filled ? o : open.length || poc ? afterOpen : o; tickPx = o; yield o; closesNowWait(); if (!opened.filled || waiting()) afterExtra(o) }
    // ⭐⭐ ENGINE 158 [B-FILLS-REENTER] THE OPEN IS TWO TICKS: what the script calls on the fill made there fills at that same open, whether that fill opened a position or
    // closed one; what it calls on the second waits for the path's next point (`w9-p2-order-fills`: 20 of 20 second entries at the open, and bars 287, 446 and 629, whose
    // open closes, buys, and buys again at the nearer extreme; `hist-check-785`, bars 133 and 497; under `process_orders_on_close` too, `-829`, bar 57)
    // (and an exit called there with its level already past: `hist-check-850`, 113 of them, stops and limits)
    const pastNow = coof && opened.filled && !waiting() ? liveOrders().filter((lo) => reachedAt(lo, o)) : []
    if (pastNow.length) {
      const due = pastNow.length === 1 ? pastNow : sameStop(pastNow) || ownEach(pastNow, o)
      if (due === null || !due.every((g) => g.kind === 'exit' && !g.maybe)) afterExtra(o)
      rule('B-FILLS-REENTER')
      fillRule = 'B-GAP'; rule(fillRule); costTick = 'open'
      for (const g of due) if (open.includes(g.t)) fire(g, o, bar, true)
      nextPx = afterOpen; tickPx = o; yield o; afterExtra(o)
    }
    if (coof && opened.filled && waiting()) {
      rule('B-FILLS-REENTER')
      const again = tickFill(o, bar, 'vertex')
      checkActivation(o, again.fresh, bar, 'open')
      if (again.filled) { nextPx = afterOpen; tickPx = o; yield o; afterExtra(o) }
    }
    // ── the path through the bar ([B-PATH]) ──
    if (!(h > l)) {
      if (coof && waiting()) {
        throw new BrokerRefusal('an extra execution placed an order on a bar with no range left to fill it on', 'W9-P2')
      }
      return
    }
    fillRule = 'B-PATH'
    if (liveOrders().some((lo) => lo.level >= l && lo.level <= h)) rule('B-PATH')
    const dh = raw.h - raw.o; const dl = raw.o - raw.l
    const own = new Map([[h, raw.h], [l, raw.l], [c, raw.c]])
    let path
    if (dh < dl) path = [h, l, c]
    else if (dl < dh) path = [l, h, c]
    else if (oneOrderEitherWay(l, h)) path = [h, l, c]
    else {
      if (liveOrders().some((lo) => lo.level >= l && lo.level <= h) || (coof && waiting())) {
        throw new BrokerRefusal('the bar opened exactly half-way between its high and low, so the order in which '
          + 'TradingView assumes it reached them is not stated', 'Q-S1c')
      }
      // [B-MARGIN-CALL] with no order to fill on the path, the order of the two extremes cannot move a short's margin
      // call: it can fall due only at the high (Available Funds falls as the price rises), so either order gives it
      // (nor which extreme sets a fall or a rise, unless a trade closed at this open: then either order gives its own)
      if (open.length && opened.filled) unmeasured = unmeasured || 'a fill at the open of a bar exactly half-way between its high and low'
      for (const v of [h, l, c]) {
        if (open.length) track((x) => x.reach(open, v, pointvalue))
        if (marginCallServes()) marginTick(v, bar, false)
        riskAt(v, bar)
      }
      return
    }
    // [B-FILLS] a fill on the CLOSING tick under calc_on_order_fills: whether that is one execution or two is
    // not stated, so it stops the run by name.
    const closingTick = () => {
      throw new BrokerRefusal('an order filled on the closing tick of a bar under `calc_on_order_fills`, and whether '
        + 'the bar then executes once or twice is not stated', 'W9-P2')
    }
    let p = o
    /** the levels an exit takes at the path's next point ([B-FILLS-LEVELS]) */
    const later = new Map()
    const levelsNow = () => exits.filter((x) => x.trades.size && !x.trail).map((x) => ({ x, tp: x.tp, sl: x.sl }))
    const holdLevels = (had) => {
      for (const w of had) {
        if (!exits.includes(w.x) || w.x.trail || !w.x.trades.size || JSON.stringify([w.tp, w.sl]) === JSON.stringify([w.x.tp, w.x.sl])) continue
        rule('B-FILLS-LEVELS')
        later.set(w.x, { tp: w.x.tp, sl: w.x.sl })
        w.x.tp = w.tp; w.x.sl = w.sl
      }
    }
    for (let si = 0; si < path.length; si += 1) {
      const target = path[si]
      const last = si === path.length - 1
      // [B-MARGIN-CALL] an order filled AT this vertex (its level is the vertex's price)
      let filledAtVertex = false
      for (let guard = 0; guard < 10000; guard += 1) {
        const up = target > p
        const lows = liveOrders().filter((lo) => lo.up === up && (up
          ? lo.level > p && lo.level <= target
          : lo.level < p && lo.level >= target))
        if (!lows.length) break
        const best = up ? Math.min(...lows.map((x) => x.level)) : Math.max(...lows.map((x) => x.level))
        const at = lows.filter((x) => x.level === best)
        const stops = sameStop(at) || ownEach(at, best) || sameLimits(at) || targetsThenLimits(at, best)
        const hit = stops || at
        const turned = stops || best === target ? null : levelTurn(hit)
        if (turned) {
          p = best
          costTick = 'path'
          const lf = levelFill(turned.turn, best, target)
          checkActivation(lf.px, fireTurn(turned, lf.px, bar, lf.exact), bar, 'entry')
          continue
        }
        if (hit.length > 1 && !stops && !(hit.every((x) => x.kind === 'exit' && x.x === hit[0].x)
          && new Set(hit.map((x) => x.t)).size === hit.length)) {
          throw new BrokerRefusal(`${hit.length} orders sit at the same price ${best}, and the order TradingView `
            + 'fills them in is not stated', 'Q-S1d')
        }
        if (coof && best === target && waiting()) {
          throw new BrokerRefusal(`a price order at ${best} and a market order from an extra execution meet on one tick, `
            + 'and the order TradingView fills them in is not stated', 'Q-S1d')
        }
        p = best
        if (best === target) {
          // [B-MARGIN-CALL] a call due at this vertex on the position before the fill: the order is not witnessed
          if (marginCallDueAt(target)) marginCallBesideFill(target)
          filledAtVertex = true
        }
        let made = null
        let madeAt = best // (the tick the entry took, its level put on the grid)
        costTick = 'path'
        // [B-ROUND-LEVEL] a witnessed buy level off the grid fills on the grid (`levelFill`); every other fill as before
        for (const x of cutLast(hit)) {
          const lf = levelFill(x, x.pays !== undefined ? x.pays : best, target)
          const now = fire(x, lf.px, bar, lf.exact)
          made = now || made
          if (made) madeAt = lf.px
          // (of several entries met at one price each has its own exit filled, where it is past it, before the next is taken: `hist-check-883`, bar 25: S, SX, S 2, SX 2)
          if (now && hit.length > 1 && x.kind === 'entry') checkActivation(lf.px, now, bar, 'entry')
        }
        checkActivation(madeAt, made, bar, 'entry')
        if (coof) {
          if (last && best === target) closingTick()
          // ⭐⭐ ENGINE 158 [B-FILLS-LEVELS] an exit already waiting on a trade, called again with other levels on a fill between two points of the path, keeps the levels it had until the
          // next point (`hist-check-862`, bar 25: `S1` buys at 44.38 and `S2` at its old 45.75, not the 46.05 the call on that fill gave it; 10 bars of 10. Where the first
          // fill is at the open the new levels are there at once, bars 272 and 422)
          const had = levelsNow()
          nextPx = best === target ? (last ? NaN : path[si + 1]) : target; tickPx = best; yield best
          holdLevels(had)
          afterExtra(best)
        }
      }
      p = target
      const moved = new Set()
      if (!filledAtVertex) {
        for (const [x, w] of later) { x.tp = w.tp; x.sl = w.sl; moved.add(x) }
        later.clear()
      }
      if (open.length) track((x) => x.reach(open, target, pointvalue))
      ratchetTrails(own.get(target))
      // [B-MARGIN-CALL] the margin check on this tick of the path (the witnessed shape only)
      // ⭐⭐ ENGINE 158 [B-MARGIN-CALL-CLOSE] a call due at the bar's CLOSE, and not before on its path, is made after the script has run on that bar: its plots still
      // show the whole position (`hist-check-732` bar 189, `-734` and `-736` bar 632; a bar that closes on its high is called there, before it: `-735`)
      if (coof && !last && !filledAtVertex && callBeforeClose(target, bar)) {
        nextPx = path[si + 1]; tickPx = target; yield target; afterExtra(target)
        riskAt(target, bar)
        continue
      }
      if (marginCallServes()) {
        if (last && target !== path[si - 1] && !coof && marginCallDueAt(target)) lateCall = { px: target, bar, beside: filledAtVertex }
        else if (marginTick(target, bar, filledAtVertex || (coof && (closes.length > 0 || entries.some((e) => (e.type === 'market' || e.immediate) && (e.dir !== open[0].dir || entriesHeld() < maxEntries))))) && coof) {
          // ⭐⭐ ENGINE 158 [B-FILLS-CALL] a margin call is a fill: the script runs again on it, and what it calls fills at the path's next point (`hist-check-804`, bar 207:
          // one share called at the high of 179.87, and the `close_all` of that execution buys the rest at the low of 172.15)
          if (last) closingTick()
          rule('B-FILLS-CALL')
          nextPx = path[si + 1]; tickPx = target; yield target; afterExtra(target)
          riskAt(target, bar)
          continue
        }
      }
      riskAt(target, bar) // [B-RISK-*] a limit, on this point of the path
      // [B-FILLS] a market order an extra execution placed fills on the next tick: this vertex
      // ⭐⭐ ENGINE 158 [B-FILLS-LAST] …but never the bar's close: what an execution on the last extreme calls fills at the next bar's open (`hist-check-804`, bar 151: one called at
      // the high of 81.72, its `close_all` buys at the next open of 82.21 and not at the close of 81.36)
      // (a level that only came to count here and is already past fills here: `hist-check-862`, bar 644: `S2` moved to 159.37 on the low buys twice at the high, 159.66)
      const past = moved.size ? liveOrders().filter((lo) => lo.kind === 'exit' && moved.has(lo.x) && reachedAt(lo, target)).sort((a, b) => Math.abs(target - b.level) - Math.abs(target - a.level)) : []
      if (past.length) {
        costTick = 'path'
        for (const lo of past) if (open.includes(lo.t)) fire(lo, target, bar, true)
        if (last) closingTick()
      }
      if (coof && last && waiting()) rule('B-FILLS-LAST')
      else if (coof && past.length && !waiting()) {
        const had = levelsNow()
        nextPx = path[si + 1]; tickPx = target; yield target; holdLevels(had); afterExtra(target)
      } else if (coof && waiting()) {
        const r = tickFill(target, bar, 'vertex')
        checkActivation(target, r.fresh, bar, 'entry') // (its exits already past there fill with it: `hist-check-862`, bar 68: 113 sold at the high of 65.82, `S2` 3 and `S1` 4 bought there)
        if (r.filled) {
          if (last) closingTick()
          const had = levelsNow()
          nextPx = last ? NaN : path[si + 1]; tickPx = target; yield target; holdLevels(had); afterExtra(target)
        }
      }
    }
  }
  /** ⭐⭐ ENGINE 158 [B-FILLS-CALL] A MARGIN CALL AND A CLOSE AN EXTRA EXECUTION CALLED, DUE AT ONE POINT: the call is made first, and the close then trades every unit it was
   *  called with all the same, so what the call had taken opens the other way (`hist-check-853`, bar 45: 2,986 short, 1,188 called at 56 and 2,986 bought there: 1,188
   *  long, held for weeks; `-804`, bar 519: 1 called and 23 bought at 168.70, 1 long). Served for one trade, whole, with nothing else waiting. */
  const callBeforeClose = (px, bar) => {
    if (closes.length !== 1 || closes[0].spec || open.length !== 1 || exits.length || slipTicks || (costOn && comm.type !== 'percent')) return false
    if (entries.some((e) => e.type === 'market' || e.immediate) || !marginCallDueAt(px)) return false
    const cl = closes[0]
    if (cl.units !== open[0].qty || cl.dir !== open[0].dir || (cl.kind !== 'all' && cl.id !== open[0].entryId)) return false
    marginTick(px, bar, false)
    if (!open.length) return false
    rule('B-FILLS-CALL')
    closes = []
    orderFees = 0; orderUnits = NaN
    costTick = 'vertex'
    fillOrder({ id: cl.kind === 'all' ? 'Close position order' : `Close entry(s) order ${cl.id}`, kind: 'order', dir: -cl.dir, qty: cl.units, type: 'market', row: cl.row }, px, bar, true)
    return true
  }
  /** [B-FILLS] after an extra execution at `px`: a price order it placed already past its level there would
   *  fill on the next tick at a price that is not stated - the run stops by name. */
  const closesNowWait = () => {
    for (const c of closesNow) if (!closes.some((o) => o.kind === c.kind && o.id === c.id)) closes.push(c)
    closesNow = []
  }
  const afterExtra = (px) => {
    // (called on a fill inside the bar, a close `immediately` has the path's next point, as any market order called there: `hist-check-838`, bar 188: a short
    // sold at 163.51 is bought back at the low, 157.75; at the open that next point is the open)
    closesNowWait()
    for (const lo of liveOrders()) {
      if (reachedAt(lo, px)) {
        throw new BrokerRefusal(`an order an extra execution placed is already past its level ${lo.level} at that tick, `
          + 'and where TradingView fills it then is not stated', 'Q-S1e')
      }
    }
  }
  /** a market order (or close) is waiting for a tick: only an extra execution leaves one mid-bar */
  const waiting = () => closes.length > 0 || entries.some((e) => e.type === 'market' || e.immediate)
  /** the path's point after the tick an extra execution runs at: where a market order it calls fills */
  let nextPx = NaN
  let ticking = null
  let tickingBar = -1
  /** Walk bar `bar`'s fills up to the next tick that re-runs the script. `true`: the walk stopped at a fill
   *  under calc_on_order_fills and the script runs there (an extra execution); call again to resume.
   *  `false`: the bar's fills are done and the script runs on the close. */
  const beginBar = (bar) => {
    if (tickingBar !== bar) { tickingBar = bar; ticking = barTicks(bar) }
    tickPx = null
    if (!ticking) return false
    const step = ticking.next()
    if (step.done) { ticking = null; tickPx = null; return false }
    // [B-FILLS] ONE ask, for every extra execution, before the script runs there
    rule('B-FILLS')
    return true
  }
  /** ⭐⭐ W9-T6 [B-POC] — after the script ran on bar `bar`'s close: under process_orders_on_close the orders
   *  that close execution placed get their attempt AT the close. `true`: an order filled there and
   *  calc_on_order_fills re-runs the script on this bar ([B-POC-FILLS]). */
  const endBar = (bar) => {
    nowBar = bar
    if (lateCall !== null) {
      const { px, beside } = lateCall
      lateCall = null
      rule('B-MARGIN-CALL-CLOSE')
      marginTick(px, bar, beside)
    }
    if (closesNow.length) fillClosesNow(C[bar], bar)
    riskDayEnd(bar)
    if (!poc) return false
    let c = C[bar]
    if (!finite(c)) return false
    if ((entries.length || closes.length || exits.length) && !onTick(c)) { rule('B-TICK-PRICES'); c = roundToTick(c) }
    const r = tickFill(c, bar, 'poc')
    if (!r.filled) return false
    checkActivation(c, r.fresh, bar, 'open') // (an exit already past there sells it at that close, `hist-check-826` bar 1)
    // ⭐⭐ ENGINE 158 [B-POC-FILLS] with `calc_on_order_fills` too, a fill at the bar's own close does not run the script again on that bar: 228 of 228 closes of
    // `hist-check-829` report the position from before the fill
    if (coof) rule('B-POC-FILLS')
    return false
  }
  /** Names in the order a Java `HashMap` lists its keys: by the slot of their hash in a table of 16 (twice that past 12 names), the first one put there first. */
  const inHashOrder = (names) => {
    // (every name the strategy has opened a trade under, the oldest first: the table keeps them for good, `hist-check-884`: six names at a time, eighteen in all, are in the order
    // of a table of 32 from the third closing on)
    const ever = [...new Set([...closed, ...open].sort((x, y) => x.oid - y.oid).map((t) => t.entryId))]
    let size = 16
    while (ever.length > size * 0.75) size *= 2
    // ⭐ names of one slot come out newest first (`hist-check-872`: `x` before `Long`, `Pullback` before `Long 2`, `Breakout` before `SL`)
    const slot = (name) => {
      let h = 0
      for (let i = 0; i < name.length; i += 1) h = (Math.imul(31, h) + name.charCodeAt(i)) | 0
      return (h ^ (h >>> 16)) & (size - 1)
    }
    return names.slice().sort((x, y) => slot(x) - slot(y) || ever.indexOf(y) - ever.indexOf(x))
  }
  /** [B-CLOSE] a market close's fill: the trades of its id (or all), whole, or ([B-CLOSE-QTY], W9-T7)
   *  its size of them, oldest first. */
  const executeClose = (cl, price0, bar, exact) => {
    // (with `close_entries_rule = "ANY"` a `close_all` closes the trades name by name, in the order a hash table keeps the names, whichever came first: `hist-check-848`,
    // 49 of 49: A, Z, M; `-837`: A, B, C)
    const names = cl.kind === 'all' && closeAny ? inHashOrder([...new Set(open.map((t) => t.entryId))]) : null
    const targets = names ? names.flatMap((id) => open.filter((t) => t.entryId === id)) : cl.kind === 'all' ? open.slice() : open.filter((t) => t.entryId === cl.id)
    orderFees = 0; orderUnits = NaN
    // ⭐ W9-T5 [B-SLIPPAGE] a close is a market order that sells a long (fills lower) or buys back a short
    const side = targets.length ? targets[0].dir : cl.units > 0 && open.length && open[0].dir === cl.dir ? cl.dir : 0
    const price = side && slipTicks ? slipped(price0, -side) : price0
    // W9-T7-F1: the log reads what this close closed AFTER it closed it (the size the trades lost)
    const held = sum(open, (t) => t.qty)
    orderUnits = cl.spec ? NaN : cl.kind === 'all' ? held : Math.min(cl.units, held)
    const before = closed.length
    closingNow = true
    try { closingWith(cl.row, () => executeCloseOn(cl, targets, price, bar, exact)) } finally { closingNow = false }
    const units = held - sum(open, (t) => t.qty)
    const made = closed.slice(before)
    if (closeAny && made.length > 1 && cl.row) {
      // (with `close_entries_rule = "ANY"` a close is one order for each trade it closes: `hist-check-691`: 7 and 3 of `B`, 35 times; `opt-close-entries-any`)
      made.forEach((t, i) => {
        const r = i === 0 ? cl.row : Object.assign(logRow({ ...cl.row }), { n: log.length, placedTime: cl.row.placedTime })
        t.xid = r.n
        logFill(r, bar, price, t.qty)
      })
    } else if (units > 0) logFill(cl.row, bar, price, units)
    else endRow(cl.row, 'cancelled', 'nothing-to-close')
    afterPositionChange()
  }
  const executeCloseOn = (cl, targets, price, bar, exact) => {
    // ⭐⭐ ENGINE 158 [B-CLOSE-QTY] A PART OF AN ENTRY, or the whole of one after it, WHERE OLDER TRADES ARE OPEN: its units are counted on what its own name still has (27 of
    // `L1`: half is 13; then 8 of `L0`; then all 41 of `L3`), rounded down, and taken from the oldest trades (`hist-check-827`, 70 closes; `-826`, three trades of one name)
    const mine = [...new Set([...open, ...claims.keys()])].filter((t) => t.entryId === cl.id && (claims.has(t) ? claims.get(t) > 0 : true))
    if (!closeAny && cl.kind !== 'all' && !exits.some((x) => x.trades.size || x.maybe.size) && mine.length > 0 && open.length > 0 && open[0].dir === cl.dir
      && (claims.size > 0 || (cl.spec && (mine.length > 1 || mine[0] !== open[0])))) {
      const left = (t) => (claims.has(t) ? claims.get(t) : t.qty)
      const total = sum(mine, left)
      const want = !cl.spec ? total : cl.spec.qty !== undefined ? Math.min(cl.spec.qty, total) : total * cl.spec.pct / 100
      const units = Math.abs(want - Math.round(want)) <= 1e-9 ? Math.round(want) : wholePart(want, mine[0], true)
      if (units === null) {
        throw new BrokerRefusal(`\`strategy.close\` \`${cl.id}\` closes ${want} units, which is not a whole number, and how TradingView rounds it on this symbol is not stated`, 'W9-X2')
      }
      rule(cl.spec ? 'B-CLOSE-QTY' : 'B-CLOSE-FIFO')
      claimAll([])
      let take = units
      for (const t of mine) { const n = Math.min(take, claims.get(t)); claims.set(t, claims.get(t) - n); take -= n }
      reduceFifo(Math.min(units, sum(open, (t) => t.qty)), price, bar, exact)
      return
    }
    if (claims.size && cl.kind !== 'all') {
      throw new BrokerRefusal(`\`strategy.close\` \`${cl.id}\` after an exit took its units from trades of other names, and what it closes then is not witnessed`, 'Q-S1h')
    }
    // ⭐⭐ [B-CLOSE-FIFO] (2026-12-24) a whole `strategy.close` is one order for the units its trades held when it was called, and takes them
    // from the OLDEST open trades, whatever their names (hist-check-428: `C` of 4 closed takes A's 1, B's 2 and one of C's own, and 3 of C
    // stay; two closes on one bar empty the position between them). Asked where that is not simply its own trades, whole
    const own = !closeAny && !cl.spec && cl.units > 0 && open.length > 0 && open[0].dir === cl.dir
    if (closeAny) rule('B-CLOSE-ANY')
    if (own && (sum(targets, (t) => t.qty) !== cl.units || targets.some((t, i) => t !== open[i]))) {
      if (exits.length) {
        // ⭐⭐ ENGINE 153 — beside waiting exits: B's own ends, A's keeps its size and sells it from what is left (`hist-check-549`, 2024-08-22:
        // the close of B takes A's 10 and 15 of B, then XA sells the 10 of B still open at its own target)
        const odd = oddExits()
        if (odd !== null || !targets.length) {
          throw new BrokerRefusal(`\`strategy.close\` \`${cl.id}\` closes trades that are not its own beside ${odd || 'a waiting `strategy.exit`'}, and what `
            + 'the exit covers then is not witnessed', 'Q-S1h')
        }
        rule('B-EXIT-FIFO')
        // (a `close_all` closes the units held when it was called, the oldest first: a trade bought at that very open is not among them and keeps its exits,
        // `s1-broker-core`, bar 281: 3 bought, the 3 of bar 274 sold, the new ones stopped out the day after)
        let due = cl.units
        const spent = cl.kind !== 'all' ? targets : []
        if (cl.kind === 'all') for (const t of targets) { if (due < t.qty) break; spent.push(t); due -= t.qty }
        if (cl.kind !== 'all' || due > 0) claimAll(spent)
        for (const x of exits) {
          for (const t of spent) if (x.trades.delete(t)) { x.res.delete(t); endRow(x.rows.get(t), 'cancelled', 'trade-closed') }
        }
      }
      rule('B-CLOSE-FIFO')
      reduceFifo(Math.min(cl.units, sum(open, (t) => t.qty)), price, bar, exact)
    } else if (!cl.spec) {
      requireOldest(targets)
      for (const t of targets) closeTrade(t, price, bar, exact)
    } else {
      // R6 `strategy.close` `qty_percent`: "The percentage calculation depends on the total size of the
      // open trades with the `id` entry identifier"; remarks: "the maximum exit order size still
      // depends on the trades opened by orders with the `id` identifier" - a larger `qty` closes them all.
      const total = sum(targets, (t) => t.qty)
      // ⭐⭐ [B-CLOSE-PCT] (2026-12-22) a percentage of ONE long trade (size-check-2 to -5, NYSE:RDDT 1D: 50% and 25% of ten sizes)
      if (total > 0) rule(cl.spec.pct !== undefined && targets.length === 1 && targets[0].dir > 0 ? 'B-CLOSE-PCT' : 'B-CLOSE-QTY')
      let units = cl.spec.qty !== undefined ? Math.min(cl.spec.qty, total) : total * cl.spec.pct / 100
      const whole = Math.abs(units - Math.round(units)) > 1e-9
        ? (cl.spec.pct !== undefined ? wholePart(units, targets[0], targets.length > 1) : null) : Math.round(units)
      if (whole === null) {
        throw new BrokerRefusal(`\`strategy.close\` \`${cl.id}\` closes ${cl.spec.pct}% of ${total}, which is not a whole `
          + 'number of units, and how TradingView rounds it is not stated', 'W9-X2')
      }
      units = whole
      if (units > 0) reduceFifo(units, price, bar, exact, targets)
    }
  }
  /** [B-MARGIN] the bar's worst price for the position, after its fills. */
  const marginCheckBar = (bar) => {
    if (!open.length) return
    // a short that is not the witnessed shape names why its margin call is not served ([B-MARGIN-CALL])
    marginCheck(open[0].dir > 0 ? L[bar] : H[bar], open[0].dir < 0 ? marginCallUnwitnessed() : undefined)
  }

  // ─── the order commands (called while the script runs on `bar`) ───────────
  /** ⭐⭐ W9-T7 x W9-T6 — the T7 order kinds were built and railed on the DEFAULT timing only. Under
   *  `process_orders_on_close` (an attempt at the close, W9-P1) or `calc_on_order_fills` (extra executions
   *  on fill ticks, W9-P2) no capture combines them with a trailing stop, a partial size, an OCA group,
   *  strategy.order, a stop-limit or an immediate close, so the run stops by name. */
  /** `part`: the order is a percentage of a trade (`qty_percent`), the one T7 kind a capture fills under costs */
  const t7DefaultTimingOnly = (what, part = false, fees = false) => {
    // (engine 158: but a part of a trade where the script runs again after a fill, `hist-check-785`)
    // (and one under `process_orders_on_close`, `-794`)
    if ((poc || coof) && !part) {
      throw new BrokerRefusal(`${what} under ${poc ? 'process_orders_on_close' : 'calc_on_order_fills'} is not served `
        + '(no capture combines the two)', poc ? 'W9-P1' : 'W9-P2')
    }
    // ⭐ W9-T5 — nor with costs: the W9-K rows fill whole market entries and closes only, so a T7 kind under a
    // commission (a partial fill's fee split, a per-order fee) or a slippage stops by name
    // ⭐⭐ [B-PART-COST] (2026-12-22) EXCEPT a percentage of a trade under a percent commission, a slippage, or both (size-check-4, -5
    // and -3, NYSE:RDDT 1D, 116 trades each): a limit part fills unslipped, a stop or market part slips, and the entry fee is
    // split by units (`closePart`). An absolute `qty` stays refused
    const partCost = part && costsSeen && (costOn || slipTicks > 0)
    if (partCost) rule('B-PART-COST')
    if (slipTicks && !partCost) {
      throw new BrokerRefusal(`${what} with a slippage of ${slipTicks} ticks is not served (no capture combines the two)`, 'W9-K4')
    }
    // (ENGINE 158: `strategy.order` and a trailing stop pay a percent commission as any order does, `hist-check-795` and `-793`)
    if (costOn && fees && comm.type === 'percent') rule('B-FEE-ANY-ORDER')
    else if (costOn && !partCost) {
      throw new BrokerRefusal(`${what} with a commission (${comm.type}) is not served (no capture combines the two)`, COMM_ROW[comm.type])
    }
    // ⭐ W9-T8 — nor with a risk command: every W9-R1 / W9-R1i probe places whole market entries and closes only.
    // (This is also what refuses `strategy.order` beside allow_entry_in, which R6 and the manual do not cover:
    // both name strategy.entry only.)
    // (engine 158: `strategy.order` beside `max_position_size`, which does not limit it: `hist-check-702`)
    // (`hist-check-796`: `strategy.order` and an OCA group beside allow_entry_in; `-797`: `strategy.order` beside max_intraday_filled_orders)
    // (an OCA group of plain orders beside a number of orders a day, `hist-check-859`)
    const dayOnly = dayCap !== null && allow === null && maxPos === null && maxDd === null && dayLoss === null && lossDays === null
    if (riskOn && !(dayOnly && what === '`strategy.order` with an OCA group') && (allow === null || haltOn || !(what === '`strategy.order`' || what === '`strategy.entry` with an OCA group')) && what !== '`strategy.order`') throw new BrokerRefusal(`${what} with a strategy.risk.* command is not served (no capture combines the two)`, riskRow)
  }
  /** ⭐ W9-T7 [B-OCA] an order's One-Cancels-All group: `null`, or `{ name, type }`. R6 `oca_name`:
   *  "The default is an empty string, which means the order does not belong to an OCA group";
   *  `strategy.oca.none`: "the order executes independently of all other orders, including those with
   *  the same `oca_name`". The front end reads `strategy.oca.*` as the texts 'none' / 'cancel' / 'reduce'. */
  const ocaOf = (nameV, typeV, fn) => {
    const name = nameV === undefined ? '' : idText(nameV, `${fn} oca_name`)
    const type = typeV === undefined ? 'none' : typeV
    if (type !== 'none' && type !== 'cancel' && type !== 'reduce') {
      throw new BrokerRefusal(`${fn} oca_type ${String(typeV)} is not strategy.oca.none / cancel / reduce`)
    }
    if (name === '') return null
    rule('B-OCA')
    t7DefaultTimingOnly(`${fn} with an OCA group`)
    return type === 'none' ? null : { name, type }
  }
  /** `strategy.entry` (kind 'entry') and ⭐ W9-T7 `strategy.order` (kind 'order', [B-ORDER]). */
  /** The trades once the market orders already called have filled, order `id` aside: what a stop or a limit entry called now is measured against.
   *  → `{ units, count }`, the position signed and its number of trades. */
  const positionAhead = (id) => {
    const spent = entriesHeld() - open.length
    let held = open.map((t) => ({ dir: t.dir, qty: t.qty }))
    const take = (units) => {
      let left = units
      held = held.filter((t) => { const n = Math.min(left, t.qty); t.qty -= n; left -= n; return t.qty > 0 })
      return left
    }
    for (const o of [...entries.filter((e) => e.type === 'market' && e.id !== id), ...closes].sort((a, b) => a.placed - b.placed)) {
      if (closes.includes(o)) {
        if (held.length && held[0].dir === o.dir) take(!o.spec ? o.units : o.spec.qty !== undefined ? Math.min(o.spec.qty, o.units) : o.units * o.spec.pct / 100)
      } else if (held.length && held[0].dir !== o.dir) {
        const left = o.kind === 'order' ? take(o.qty) : o.qty
        if (o.kind !== 'order') held = []
        if (left > 0) held.push({ dir: o.dir, qty: left })
      } else if (o.kind === 'order' || held.length < maxEntries) held.push({ dir: o.dir, qty: o.qty })
    }
    return { units: sum(held, (t) => t.dir * t.qty), count: held.length + (held.length ? spent : 0) }
  }
  const placeOrder = (a, bar, kind) => {
    const [id0, dirV, qtyV, limV, stpV, ocaN, ocaT, cmt, when] = a
    const fn = kind === 'order' ? '`strategy.order`' : '`strategy.entry`'
    rule('B-SIG')
    if (when !== undefined) rule('B-WHEN')
    if (!truthy(when)) return
    if (kind === 'order') { rule('B-ORDER'); t7DefaultTimingOnly('`strategy.order`', false, true) }
    const id = idText(id0, fn)
    rule('B-DIR')
    let dir
    if (dirV === 1 || dirV === true) dir = 1
    else if (dirV === 0 || dirV === -1 || dirV === false) dir = -1
    else throw new BrokerRefusal(`${fn} direction ${String(dirV)} is neither long nor short`)
    const lim = finite(limV); const stp = finite(stpV)
    const type = lim && stp ? 'stoplimit' : (lim ? 'limit' : (stp ? 'stop' : 'market'))
    const level = stp ? stpV : (lim ? limV : NaN)
    // ⭐⭐ W9-T6 — an extra execution ([B-FILLS]) runs at its fill tick's price, not the close
    const cl = tickPx === null ? C[bar] : tickPx
    if (type === 'stoplimit') {
      // ⭐⭐ W9-T7 [B-STOP-LIMIT] a stop the close is already past is asked from the next open on, as any (`hist-check-835`: 44.9 called at 45, an open of 44, filled at 44.9 the day after)
      rule('B-STOP-LIMIT')
      t7DefaultTimingOnly(`the stop-limit ${fn}`, false, true) // (a percent commission as any order's, `hist-check-836`)
    }
    // ⭐⭐⭐ ENGINE 158 [B-PYR-CALL] THE PYRAMIDING LIMIT IS ASKED OF A STOP OR A LIMIT ENTRY WHEN IT IS CALLED, never when it fills: two stops called flat
    // both fill under a limit of one (`hist-check-717`, 14 long; `-718`, three limits under a limit of two), one called at the limit is never placed,
    // even once the position has closed (`-717`; `vw-s1-q-s1g-blocked-stop-entry`), and takes the waiting order of its name with it (`-721`, `-722`).
    const ahead = kind === 'entry' && type !== 'market' ? positionAhead(id) : null
    if (ahead && ahead.units * dir > 0 && ahead.count >= maxEntries) {
      rule('B-PYR'); rule('B-PYR-CALL')
      if (defaulted.pyramiding) rule('B-DEFAULTS')
      const waits = entries.find((e) => e.id === id && e.kind === kind)
      if (waits) {
        entries = entries.filter((e) => e !== waits)
        for (const x of exits) x.orders.delete(waits)
        endRow(waits.row, 'cancelled', 'pyramiding')
      }
      return
    }
    let qty = qtyV
    // [B-QTY] na -> the declaration's default order size (W9-T4: fixed, cash or percent of equity)
    const sized = {}
    // (a stop the price is already past fills as a market order and is sized as one, from the close it was called at: `hist-check-840`, bar 45: 3,638 at 54.16. One AT the close is
    // sized from its own level, on the tick grid: `s2-breakout-stop-aapl`, a stop and a close of 0.133928, filled at 0.14)
    // (a stop-limit is sized from its stop: `hist-check-836`, bars 6, 13 and 22)
    // (a limit the price is already past too: `hist-check-856`, bar 0: 40% at a buy limit 3% over the close of 50.44 is 793, not the 769 its level gives)
    const past = type === 'stop' ? (dir > 0 ? level < cl : level > cl) : type === 'limit' && (dir > 0 ? level > cl : level < cl)
    // (a waiting entry the declared direction forbids only closes, below: its own size is never asked, `hist-check-858`)
    const forbidden = kind === 'entry' && type !== 'market' && allow !== null && allow !== 'all' && allow !== (dir > 0 ? 'long' : 'short')
    if (forbidden) qty = 0
    if (!finite(qty)) qty = defaultSize(type === 'stoplimit' ? 'stop' : past ? 'market' : type, id, bar, dir, kind, sized, level)
    if (sized.none) {
      const waits = entries.find((e) => e.id === id && e.kind === kind)
      if (waits) dropEntry(waits, 'funds')
      return
    }
    // ⭐⭐ ENGINE 158 [B-QTY-NONE] a size of 0, or of less than one unit, buys nothing: called flat it places no order, against an open position it only closes it
    // (`hist-check-790`, bar 5: a short of 0 closes the 10 held; `-813`: 0.4 places nothing, 2.7 buys 2). ⛔ Below 0 TradingView stops the script
    if (!sized.lazy && qty < 0) {
      throw new BrokerRefusal(`${fn} with a quantity of ${qty}: TradingView stops the script there too, with "Invalid \`qty\` value"`, 'Q-S1a')
    }
    if (!sized.lazy && finite(qty) && kind === 'entry' && minContract === 1 && Math.trunc(qty) !== qty) { rule('B-QTY-NONE'); qty = Math.trunc(qty) }
    if (!forbidden && !sized.lazy && qty === 0 && kind === 'entry') {
      rule('B-QTY-NONE')
      if (!(open.length && open[0].dir !== dir && (type === 'market' || type === 'stop' || type === 'limit'))) {
        const waits = entries.find((e) => e.id === id && e.kind === kind)
        if (waits) dropEntry(waits, 'funds')
        return
      }
    } else if (!forbidden && !sized.lazy && !(qty > 0)) throw new BrokerRefusal(`${fn} with a quantity of ${qty}`, 'Q-S1a')
    // ⭐⭐⭐ ENGINE 158 [B-FUNDS-CALL] A WAITING ENTRY'S COST IS CHECKED WHEN IT IS CALLED, AT THAT BAR'S CLOSE: size x close past the equity, and it is never
    // placed. So a strategy of 100% of equity with a buy stop above and a sell stop below the bar never sells short (`hist-check-724`, `-731`: 100 shorts
    // whose stop was reached, none sold; `-735`, limits: no buy but the four called on a bar that closed on its low), where at 60% both fill (`-729`). Against
    // an open position the order stays and only closes it (`-734`: 100% long, then a sell stop: it sells exactly what is held)
    let funded = true
    // ⭐⭐⭐ ENGINE 158 [B-RISK-ALLOW] A WAITING ENTRY THE DECLARED DIRECTION FORBIDS is, from its call on, an order for the position then open against it, and
    // no more: called flat it is not placed. It fills like any waiting order, whatever is held by then, so of two called under 50 long the second to be
    // reached opens 50 short (`hist-check-819`, bar 151: 50 sold at 79.02, 50 more at 81.36; `-820`, the other way round; `-796`: 30 of 30 at a stop)
    if (forbidden) {
      rule(RISK_RULES.allow)
      riskDefaultOnly('`strategy.risk.allow_entry_in`', true)
      if (!(ahead && ahead.units * dir < 0)) {
        const waits = entries.find((e) => e.id === id && e.kind === kind)
        if (waits) dropEntry(waits, 'risk')
        return
      }
      qty = 0
      sized.lazy = null
      funded = false
    }
    // What counts beside it: the units HELD on its own side (`hist-check-741`: 60% and a stop for 60% more, never placed; `-743`), and of the market entries
    // called before it on this bar those of the OTHER side (`-737`, `-738`: 116 of 116 pairs over the equity, the second never fills; `-744`), where two of
    // one side both fill and are margin-called at once (`-744`)
    const facingNew = kind === 'entry' && !sized.lazy ? sum(entries.filter((e) => e.type === 'market' && e.kind === 'entry' && e.dir !== dir && e.id !== id && !open.length), (e) => e.qty) : 0
    const beside = kind === 'entry' && open.length && open[0].dir === dir ? sum(open, (t) => t.qty) : 0
    // (a MARKET entry called flat too: `hist-check-765`, 100,000 of cash on an equity of 82,427 at a close of 129.60, never placed though the next bar
    // opened at 100.25, where it would have fitted; the margin counted, `-764` at 50%. Against a position it stays, to close it and open nothing: `-764`, bar 256)
    const flatMarket = type === 'market' && !open.length
    if (kind === 'entry' && !sized.lazy && cfg.marginUnread !== true && (ahead || flatMarket || (type === 'market' && open[0].dir !== dir) || facingNew > 0 || beside > 0)) {
      const ratio = (dir > 0 ? cfg.marginLong : cfg.marginShort) / 100
      // (a market entry called flat on a fill is asked at the path's next point, where it fills and is sized: `hist-check-853`, bar 34: 2,669 called at the high of 51.25 and
      // bought at the low of 48.25, on an equity that pays 2,512 at the high)
      const askPx = flatMarket && tickPx !== null && finite(nextPx) ? nextPx : tickPx
      if (ratio > 0 && (qty + facingNew + beside) * (askPx === tickPx ? cl : askPx) * ratio * pointvalue > equityAt(bar, fn, askPx) + 1e-6) {
        needSymbol()
        rule('B-FUNDS-CALL'); rule('B-MARGIN')
        if (defaulted.margin) rule('B-DEFAULTS')
        funded = false
        if (flatMarket) {
          const row = logRow({ kind, id, ...entryRowOf({ dir, qty, type, level, limit: NaN, oca: null }, limV, stpV, cmt) })
          endRow(row, 'rejected', 'funds')
        }
        if (!(((ahead && ahead.units * dir < 0) || (type === 'market' && open.length > 0 && open[0].dir !== dir)) && !facingNew)) {
          const waits = entries.find((e) => e.id === id && e.kind === kind)
          if (waits) {
            entries = entries.filter((e) => e !== waits)
            for (const x of exits) x.orders.delete(waits)
            endRow(waits.row, 'cancelled', 'funds')
          }
          return
        }
      }
    }
    // [B-IMMEDIATE] a limit at a worse price than the market (or a stop at a better
    // one) fills on the next tick rather than waiting
    const beyond = type === 'limit' && cfg.limitTicks > 0 ? (needSymbol(), cfg.limitTicks * mintick - 1e-9) : 0 // [B-LIMIT-TICKS]
    const immediate = type === 'limit' ? (dir > 0 ? level - beyond >= cl : level + beyond <= cl)
      : type === 'stop' ? (dir > 0 ? level <= cl : level >= cl) : false
    const oca = ocaOf(ocaN, ocaT, fn)
    // a same-side size taken only at a fill (`defaultSize`) is never reduced by an OCA group: stopped now, as before
    if (sized.lazy && oca) throw new BrokerRefusal(sized.lazy, 'Q-S1a')
    // `byDefault`: the size is the declaration's default order size ([B-QTY], `defaultSize`), read by [B-FUNDS]
    // `lazySize`: the stop a same-side default size takes if the order fills; `sizeEquity`: the equity a reversal's
    // size was taken from ([B-QTY-REVERSE], read by [B-FUNDS-REVERSE]), NaN otherwise
    const o = { id, kind, dir, qty, type, level, limit: type === 'stoplimit' ? limV : NaN, placedBar: bar, immediate, oca,
      byDefault: !finite(qtyV), lazySize: sized.lazy || null, sizeEquity: finite(sized.sizeEquity) ? sized.sizeEquity : NaN,
      // [B-QTY-REVERSE-M0] the equity a reversal at margin 0 was sized from (no funds check reads it)
      reverseEquity: finite(sized.reverseEquity) ? sized.reverseEquity : NaN,
      // (stated even when they do not apply: a called-again order takes nothing from the one it replaces, `hist-check-828`, bar 31: a market `S` in place of a waiting stop `S`)
      against: undefined, facingNew: 0, beside: 0 }
    // [B-CARRIED] what a waiting entry closes is counted here, when it is called
    if (ahead) o.against = Math.max(0, -dir * ahead.units)
    if (facingNew > 0) o.facingNew = facingNew
    if (cfg.marginUnread !== true) o.beside = beside
    o.callWorth = NaN
    if (type !== 'market' && kind === 'entry' && cfg.marginUnread !== true) o.callWorth = equityAt(bar, fn, tickPx)
    if (!funded) { o.qty = 0; o.sizeEquity = NaN; o.reverseEquity = NaN }
    // [B-MODIFY] an unfilled order with the same id is modified, not duplicated
    const prev = entries.find((e) => e.id === id)
    if (prev) {
      if (prev.kind !== kind) {
        throw new BrokerRefusal(`the id \`${id}\` names an unfilled order of both strategy.entry and strategy.order, and `
          + 'whether one modifies the other is not stated', 'W9-X4')
      }
      rule('B-MODIFY')
      const moved = prev.level !== o.level || prev.type !== o.type
      Object.assign(prev, o)
      if (moved) prev.since = (stamps += 1)
      // W9-T7-F1: a modification is the same order (its row), as the script now states it
      if (prev.row) {
        Object.assign(prev.row, entryRowOf(o, limV, stpV, cmt))
        prev.row.modifiedTime = timeOf(bar)
        prev.row.triggerTime = null // a modified stop-limit waits on its stop again (`Object.assign` above)
      }
      return
    }
    o.row = logRow({ kind, id, ...entryRowOf(o, limV, stpV, cmt) })
    o.placed = (placed += 1)
    o.since = (stamps += 1)
    entries.push(o)
    // ⭐⭐ [B-CANCEL] W9-X5 (b), WITNESSED (w9-x5-cancel-rddt-1d-2026-11-15): an exit command that was waiting on a
    // `strategy.order` the script cancelled keeps waiting for that id, and binds the `strategy.order` placed again
    // under it, though the exit is not called again. The capture's first trade: `O` cancelled on bar 21, placed
    // again on bar 25 (market), filled on bar 26's open at 46.05, and closed on that same bar at 46.55 by `XO`'s
    // take-profit (label `O>XO:xo`). ⚰️ This broker released the exit at the cancel (a hypothesis the queue row
    // named as its question (b)); the capture shows it is kept. ⛔ Only the witnessed kind: a cancelled
    // `strategy.entry` keeps the old behaviour (its exit is released), which no capture contradicts.
    for (const x of exits) {
      if (kind === 'order' && x.awaits === true && x.fromEntry === id) { x.orders.add(o); x.awaits = false }
    }
  }
  /** W9-T7-F1 — what an entry / order row states of order `o` */
  const entryRowOf = (o, limV, stpV, cmt) => {
    const c = labelOf(cmt)
    return {
      side: o.dir > 0 ? 'buy' : 'sell', qty: o.qty, qtyPercent: null, type: o.type,
      limit: o.type === 'limit' || o.type === 'stoplimit' ? limV : null,
      stop: o.type === 'stop' || o.type === 'stoplimit' ? stpV : null,
      from: null, oca: o.oca ? { name: o.oca.name, type: o.oca.type } : null,
      comment: c.text, commentRecorded: c.recorded,
    }
  }
  /** `strategy.close` / `close_all` size: `null` (all of it), or ⭐ W9-T7 [B-CLOSE-QTY] `{ qty }` /
   *  `{ pct }`. R6 `qty`: "If specified, the command uses this value instead of `qty_percent`". */
  const closeSpec = (qtyV, pctV, fn) => {
    if (finite(qtyV)) {
      if (!(qtyV > 0)) throw new BrokerRefusal(`${fn} with a quantity of ${qtyV}`, 'W9-X2')
      return { qty: qtyV }
    }
    if (finite(pctV) && pctV !== 100) {
      if (!(pctV > 0 && pctV < 100)) throw new BrokerRefusal(`${fn} with qty_percent ${pctV}`, 'W9-X2')
      return { pct: pctV }
    }
    return null
  }
  /** ⭐⭐ W9-T7 [B-IMMEDIATELY] R6 `strategy.close` `immediately`: "If true, the closing order executes on the same tick when the strategy places it". ENGINE 158: it fills
   *  once the script has run, at that bar's close (at the fill's own tick on an extra execution): everything the script reads of the strategy on that bar is still from
   *  before it (`hist-check-832`, 262 closes; `-833`, parts under a fee; `-838`, bar 13, at the open the short was sold at) */
  let closesNow = []
  const closeNow = (cl) => {
    rule('B-IMMEDIATELY')
    unmeasured = unmeasured || 'a close filled `immediately`'
    if (closesNow.some((c) => c.kind === cl.kind && c.id === cl.id && !c.spec && !cl.spec)) return
    cl.row = closeRow(cl)
    cl.placed = (placed += 1)
    closesNow.push(cl)
  }
  const fillClosesNow = (px, bar) => {
    const due = closesNow
    closesNow = []
    for (const cl of due) {
      if (!open.length) { endRow(cl.row, 'cancelled', 'nothing-to-close'); continue }
      if (!onTick(px)) rule('B-TICK-PRICES')
      const [tick, keep] = [costTick, fillRule]
      costTick = 'open'
      fillRule = 'B-IMMEDIATELY'
      executeClose(cl, roundToTick(px), bar, true)
      costTick = tick
      fillRule = keep
    }
  }
  /** W9-T7-F1 — the row of a market close `cl` (`{ kind, id, spec, comment }`), placed now */
  const closeRow = (cl) => {
    const targets = cl.kind === 'all' ? open : open.filter((t) => t.entryId === cl.id)
    const c = labelOf(cl.comment)
    return logRow({
      kind: cl.kind === 'all' ? 'close_all' : 'close', id: null,
      side: targets.length ? (targets[0].dir > 0 ? 'sell' : 'buy') : finite(cl.dir) ? (cl.dir > 0 ? 'sell' : 'buy') : null,
      qty: cl.spec && cl.spec.qty !== undefined ? cl.spec.qty : null,
      qtyPercent: cl.spec && cl.spec.pct !== undefined ? cl.spec.pct : null,
      type: 'market', limit: null, stop: null, from: cl.kind === 'all' ? null : cl.id, oca: null,
      comment: c.text, commentRecorded: c.recorded,
    })
  }
  const close = (a, bar) => {
    const [id0, qtyV, pctV, now, cmt, when] = a
    rule('B-SIG'); rule('B-CLOSE')
    if (when !== undefined) rule('B-WHEN')
    if (!truthy(when)) return
    const id = idText(id0, '`strategy.close`')
    const spec = closeSpec(qtyV, pctV, '`strategy.close`')
    // (which of B-CLOSE-PCT / B-CLOSE-QTY it rests on is asked at the fill, where the trades it closes are known)
    if (spec) { if (spec.pct === undefined) rule('B-CLOSE-QTY'); t7DefaultTimingOnly('a partial `strategy.close`', true) } // (a number of units the same: `hist-check-826` on the close, `-827` under a fee)
    // [B-CLOSE] no open trade with this id when the command is called: no effect
    // (units of its own an older order's exit closed first are still its: `hist-check-877`, bar 6: the last 3 of `A` went to an exit's part of `B`, and `close("A", qty = 3)` sells 3 of `B`)
    const kept = !open.some((t) => t.entryId === id) && spec ? [...claims.keys()].filter((t) => t.entryId === id && claims.get(t) > 0) : []
    if (!kept.length && !open.some((t) => t.entryId === id)) return
    if (now !== undefined && truthy(now) && !kept.length) { const own = open.filter((t) => t.entryId === id); closeNow({ kind: 'id', id, spec, comment: cmt, units: sum(own, (t) => t.qty), dir: own[0].dir }); return }
    const prev = closes.find((c) => c.kind === 'id' && c.id === id)
    if (prev && (spec || prev.spec)) {
      throw new BrokerRefusal(`\`strategy.close\` \`${id}\` was called twice on one bar with a partial size, and whether `
        + 'that is one order or two is not stated', 'W9-X2')
    }
    if (!prev) {
      const mine = kept.length ? kept : open.filter((t) => t.entryId === id)
      const cl = { kind: 'id', id, spec, comment: cmt, units: sum(mine, (t) => t.qty), dir: mine[0].dir }
      cl.row = closeRow(cl)
      cl.placed = (placed += 1)
      closes.push(cl)
    }
  }
  const closeAll = (a, bar) => {
    const [now, cmt, when] = a
    rule('B-SIG'); rule('B-CLOSE')
    if (when !== undefined) rule('B-WHEN')
    if (!truthy(when)) return
    if (!open.length) return
    if (now !== undefined && truthy(now)) { closeNow({ kind: 'all', spec: null, comment: cmt, units: sum(open, (t) => t.qty), dir: open[0].dir }); return }
    if (!closes.some((c) => c.kind === 'all')) {
      const cl = { kind: 'all', spec: null, comment: cmt, units: sum(open, (t) => t.qty), dir: open[0].dir }
      cl.row = closeRow(cl)
      cl.placed = (placed += 1)
      closes.push(cl)
    }
  }
  const exit = (a) => {
    const [id0, from0, qtyV, pctV, profit, limit, loss, stop, trP, trPts, trOff, cmt, cmtP, cmtL, cmtT, when] = a
    rule('B-SIG')
    if (when !== undefined) rule('B-WHEN')
    if (!truthy(when)) return
    rule('B-EXIT-BIND')
    const id = idText(id0, '`strategy.exit`')
    const from = from0 === undefined || from0 === '' ? '' : idText(from0, '`strategy.exit` from_entry')
    // ⭐⭐ W9-T7 [B-EXIT-LEVELS] both a price and a distance for one leg: the version's rule (`levelsFor`).
    // v4 refuses: no v4 text for the pair was read.
    const both = (abs, ticks, word) => {
      rule('B-EXIT-LEVELS')
      if (cfg.version !== 5 && cfg.version !== 6) {
        throw new BrokerRefusal(`\`strategy.exit\` with both ${word} in Pine version ${cfg.version}`, 'Q-S1k')
      }
      return { both: true, abs, ticks }
    }
    const tp = finite(profit) && finite(limit) ? both(limit, profit, '`profit` and `limit`')
      : (finite(limit) ? { abs: limit } : (finite(profit) ? { ticks: profit } : null))
    const sl = finite(loss) && finite(stop) ? both(stop, loss, '`loss` and `stop`')
      : (finite(stop) ? { abs: stop } : (finite(loss) ? { ticks: loss } : null))
    // ⭐⭐ ENGINE 158 [B-EXIT-PART-TICKS] a distance that is not a whole number of ticks is kept as it is, and the PRICE it gives goes to the tick as any level off
    // the grid does (`hist-check-776`: 207.81 ticks over 48.88 fill at 50.96, 268.25 under 63.76 at 61.07)
    if ([tp, sl].some((s) => s && s.ticks !== undefined && !Number.isInteger(s.ticks))) rule('B-EXIT-PART-TICKS')
    // ⭐⭐ W9-T7 [B-TRAIL] R6 `strategy.exit`: "This command can create trailing stop orders when its call
    // specifies a `trail_price` or `trail_points` argument and a `trail_offset` argument."
    let trail = null
    if (finite(trP) || finite(trPts) || finite(trOff)) {
      rule('B-TRAIL')
      t7DefaultTimingOnly('a trailing stop', false, true)
      // ⭐⭐ ENGINE 158 [B-TRAIL-HALF] an offset with nothing to activate it places nothing; an activation without an offset, or with one of 0, leaves at the
      // activation price itself (`hist-check-786` and `-787`, version 4)
      if (!(finite(trP) || finite(trPts)) || !finite(trOff) || Math.trunc(trOff) === 0) rule('B-TRAIL-HALF')
      if (finite(trP) && finite(trPts)) {
        throw new BrokerRefusal('`strategy.exit` with both `trail_price` and `trail_points`: "the value expected to '
          + 'activate the stop first" is not served', 'W9-X1')
      }
      // R6 remarks: "If a strategy.exit() call includes arguments for creating stop-loss and trailing stop orders, the command places only
      // the order that is supposed to fill first" ([B-STOP-TRAIL], `ordersAsPlaced`)
      if (sl) rule('B-STOP-TRAIL')
      if (finite(trOff) && trOff < 0) {
        throw new BrokerRefusal(`\`strategy.exit\` with a trail_offset of ${trOff} ticks, below 0`, 'W9-X1')
      }
      if (finite(trPts) && !(trPts > 0)) {
        throw new BrokerRefusal(`\`strategy.exit\` with trail_points ${trPts}, not above 0 `
          + '(a stop activated at once is not served)', 'W9-X1')
      }
      // [B-TRAIL-PART-TICKS] an offset that is not a whole number of ticks loses the part (`hist-check-777`: 92.9 ticks follow by 92)
      if (finite(trOff) && !Number.isInteger(trOff)) rule('B-TRAIL-PART-TICKS')
      if (finite(trP) || finite(trPts)) trail = { price: finite(trP) ? trP : NaN, points: finite(trPts) ? trPts : NaN, offset: finite(trOff) ? Math.trunc(trOff) : 0 }
    }
    // [B-EXIT-QTY] the size: `qty` wins over `qty_percent` (R6: "The command ignores this parameter if
    // the `qty` value is not na"); `qty_percent` 100 is the whole trade
    let qtySpec = null
    if (finite(qtyV)) {
      if (!(qtyV > 0)) throw new BrokerRefusal(`\`strategy.exit\` with a quantity of ${qtyV}`, 'W9-X2')
      qtySpec = { qty: qtyV }
    } else if (finite(pctV) && pctV !== 100) {
      if (!(pctV > 0 && pctV < 100)) throw new BrokerRefusal(`\`strategy.exit\` with qty_percent ${pctV}`, 'W9-X2')
      qtySpec = { pct: pctV }
    }
    if (qtySpec) { rule('B-EXIT-QTY'); t7DefaultTimingOnly('a partial `strategy.exit`', true) } // (a number of units pays as a percentage does: `hist-check-849`)
    // ⭐⭐ ENGINE 158 [B-EXIT-SAME-ID] one exit id called for two entries is two exits, each keeping its own levels (`hist-check-782` and `-783`)
    let x = exits.find((e) => e.id === id && e.fromEntry === from)
    const namesake = exits.find((e) => e.id === id && e.fromEntry !== from)
    if (!tp && !sl && !trail) {
      rule('B-EXIT-NA')
      // [B-EXIT-NA] every level na and no such exit waiting: nothing is placed
      if (x) {
        // ⭐⭐ ENGINE 158 [B-EXIT-NA-CANCEL] and one that waits is cancelled by it (`hist-check-733`, NYSE:RDDT 1D: a bracket called again with both na, the
        // trade then held to its close; kept, 24 bars differ)
        rule('B-EXIT-NA-CANCEL')
        exits = exits.filter((e) => e !== x)
        for (const r of x.rows.values()) endRow(r, 'cancelled', 'na')
      }
      return
    }
    if (namesake) {
      if (from === '' || namesake.fromEntry === '') {
        throw new BrokerRefusal(`\`strategy.exit\` \`${id}\` was called both for one entry and for every entry`, 'Q-S1k')
      }
      rule('B-EXIT-SAME-ID')
    }
    if (!x) {
      if (!exitDone.has(id)) exitDone.set(id, new Set())
      x = { id, fromEntry: from, tp, sl, trail, qtySpec, all: from === '', trades: new Set(), orders: new Set(),
        maybe: new Set(), res: new Map(), trailState: new Map(), done: exitDone.get(id), rows: new Map() }
      exits.push(x)
    }
    x.calledAt = cutCount
    // (its place among the waiting orders: an exit called again with another level has been placed again, `targetsThenLimits`)
    if (x.since === undefined || JSON.stringify([x.tp, x.sl]) !== JSON.stringify([tp, sl])) x.since = (stamps += 1)
    x.tp = tp
    x.sl = sl
    // ⭐⭐ ENGINE 158 [B-TRAIL-CHANGED] a trailing stop called again with ANOTHER distance or activation is a new one: it starts where the price is now, and the best
    // price so far is gone (`hist-check-846`, bar 67: bought at 60.50, a high of 63.88, called again at a close of 63.61: 62.38 is 1.23 behind the close)
    if (x.trail && trail && x.trailState.size && JSON.stringify(x.trail) !== JSON.stringify(trail)) { rule('B-TRAIL-CHANGED'); x.trailState.clear() }
    x.trail = trail
    x.qtySpec = qtySpec
    x.called = ++exitCalls
    x.asleep = false
    // W9-T7-F1: the labels, for the log (a `comment_*` passed, even empty, overrides `comment` on its leg)
    x.comment = labelOf(cmt)
    x.legComments = {}
    for (const [leg, v] of [['profit', cmtP], ['loss', cmtL], ['trailing', cmtT]]) {
      if (v !== undefined) x.legComments[leg] = labelOf(v)
    }
    // [B-EXIT-BIND] the open trades (and unfilled entries) with that id, or every
    // open trade when no `from_entry` is given; a call again confirms a maybe.
    // ⭐ W9-T7: each binding (re)takes this command's reservation ([B-EXIT-QTY]); a trade this exit
    // id has already exited from is not bound again.
    for (const t of open) {
      if (from === '' || t.entryId === from) bindExit(x, t, true)
    }
    for (const [t, left] of claims) if (left > 0 && t.entryId === from && !open.includes(t)) bindExit(x, t, true)
    if (from !== '') for (const o of entries) if (o.id === from) x.orders.add(o)
  }
  const cancel = (a) => {
    const [id0, when] = a
    rule('B-SIG'); rule('B-CANCEL')
    if (when !== undefined) rule('B-WHEN')
    if (!truthy(when)) return
    const id = idText(id0, '`strategy.cancel`')
    for (const e of entries.filter((o) => o.id === id)) {
      // [B-CANCEL] W9-X5 (b): an exit waiting on this `strategy.order` keeps waiting for its id (`placeOrder`)
      if (e.kind === 'order') for (const x of exits) if (x.orders.has(e) && x.fromEntry === id) x.awaits = true
      dropEntry(e, 'strategy.cancel')
    }
    for (const x of exits) if (x.id === id) for (const r of x.rows.values()) endRow(r, 'cancelled', 'strategy.cancel')
    exits = exits.filter((x) => x.id !== id)
  }
  const cancelAll = (a) => {
    rule('B-SIG'); rule('B-CANCEL')
    if (a[0] !== undefined) rule('B-WHEN')
    if (!truthy(a[0])) return
    for (const e of entries) endRow(e.row, 'cancelled', 'strategy.cancel_all')
    for (const x of exits) for (const r of x.rows.values()) endRow(r, 'cancelled', 'strategy.cancel_all')
    // ⭐⭐ ENGINE 150 — a `strategy.close()` / `close_all()` that waits for the next bar is an order too, and goes with the rest: the position
    // stays open (`hist-check-400` v2, `-413` v4, `-410` v5; NYSE:RDDT daily, 693 bars). `strategy.cancel(id)` leaves the close of that
    // id alone (`-411`). ⚰️ The close was kept, and the position shut.
    for (const c of closes) endRow(c.row, 'cancelled', 'strategy.cancel_all')
    entries = []
    exits = []
    closes = []
  }

  // ─── ⭐⭐ W9-T8: strategy.risk.* ──────────────────────────────────────────────
  /**
   * [B-RISK-ALLOW] R6 `strategy.risk.allow_entry_in`: "This function can be used to specify in which market direction
   * the strategy.entry() function is allowed to open positions." Its example: "Instead of opening a short position with
   * 10 contracts, this command will close long entries." User Manual ("Risk management", the live page, 2026-11-08):
   * "This command overrides the market direction allowed for all calls to the strategy.entry() command. If a user
   * specifies the trade direction with the strategy.risk.allow_entry_in() function (e.g., strategy.direction.long),
   * the strategy enters trades only in that direction. If the script calls an entry command in the opposite direction
   * of an open market position, the strategy generates a market order to close the position without entering a new
   * trade in that direction."
   * HYPOTHESES (W9-R1, `w9-r1-risk-allow.pine`, grades them): that close is the forbidden entry's own market order,
   * filled where and when the entry would have filled (the next open), and it closes every open trade (oldest first);
   * a forbidden entry with no position open fills nothing; an allowed entry, and `strategy.direction.all`, change nothing.
   * ⛔ Refused by name (W9-R1): a forbidden PRICE entry (the probe places market entries only). Returns `undefined`
   * when the entry proceeds as usual, else what `fillEntry` returns.
   */
  const riskAllow = (o, price, bar, exact) => {
    rule(RISK_RULES.allow)
    riskDefaultOnly('`strategy.risk.allow_entry_in`', true)
    const side = o.dir > 0 ? 'long' : 'short'
    if (allow === 'all' || allow === side) return undefined
    if (o.type !== 'market' && o.against > 0) return undefined // (sized at its call to close what stood against it, `placeOrder`)
    // (ENGINE 158: a forbidden stop with no position against it to close is not placed: `hist-check-796`, where the sell stop of its group is passed on bar 49 and the
    // buy stop still fills on bar 52)
    // (a market one the same: a short called while `strategy.order` holds one short, bar 14)
    if ((o.type !== 'market' || open.length) && !(open.length && open[0].dir !== o.dir)) {
      entries = entries.filter((e) => e !== o); endRow(o.row, 'rejected', 'risk')
      return null
    }
    // (…and against one it closes it at its level, `hist-check-796`, bar 289: 30 sold at 112.85)
    // (an exit waiting for this id keeps a reference to an order that never fills, which places nothing: `liveOrders`
    // reads only bound trades, and the exit ends with the position, `afterPositionChange`)
    entries = entries.filter((e) => e !== o)
    if (!open.length) { endRow(o.row, 'rejected', 'risk-allow-entry-in'); return null }
    // the open position is the other direction's: the allowed one (nothing else opens a trade beside a risk command,
    // `t7DefaultTimingOnly` refuses `strategy.order`)
    const keep = fillRule
    fillRule = RISK_RULES.allow
    const targets = open.slice()
    requireOldest(targets)
    logFill(o.row, bar, price, sum(targets, (t) => t.qty))
    closingWith(o.row, () => { for (const t of targets) closeTrade(t, price, bar, exact) })
    fillRule = keep
    afterPositionChange()
    return null
  }
  /**
   * ⭐⭐⭐ ENGINE 158 — THE LIMITS OF `strategy.risk.*`, MEASURED (`hist-check-692` to `-708`, NYSE:RDDT 1D, every plotted figure of every bar).
   * TradingView asks them at the four points of a bar's path, each time after that point's fills, and never between two of them: a limit reached by a
   * stop that filled half-way is acted on at the next point, at its price. ⚰️ This broker refused a run that MIGHT reach one, on the widest reading of
   * the texts (every tick, the open profit in a drawdown): open profit is in the day's loss and NOT in the drawdown.
   *   - drawdown: the net profit of closed trades, from its highest; a percent is of the initial capital plus that highest (`-707`);
   *   - the day's loss: the equity at the day's opening price, before its fills, is where it starts and what a percent is of (`-692`, `-701`);
   *   - filled orders of the day: a reversal is one order (`-703`, `-695`);
   *   - losing days: asked once the script has run on the day's last bar (`riskDayEnd`).
   */
  let netPeak = 0
  let dayStart = NaN
  let dayOrders = 0
  /** the bar whose day the strategy sits out, and whether it stopped for good */
  let haltedBar = -1
  let halted = false
  /** a day per bar: a daily chart, or a longer one (R6: "per 1 bar, if chart resolution is higher than 1 day") */
  let dayPerBar = null
  const needDays = (what) => {
    if (dayPerBar === null) {
      const at = (i) => { const v = times ? times[i] : NaN; return typeof v === 'number' ? v : Date.parse(v) / 1000 }
      dayPerBar = true
      for (let i = 1; times && i < times.length && dayPerBar; i += 1) if (!(at(i) - at(i - 1) >= 20 * 3600)) dayPerBar = false
      if (!times || times.length < 2) dayPerBar = false
    }
    if (!dayPerBar) throw new BrokerRefusal(`${what} counts by the trading day, and only a daily or a longer chart is witnessed`, 'W9-R1i')
  }
  const riskEquity = (px) => capital() + (netPts() + sum(open, (t) => (px - t.price) * t.dir * t.qty)) * pointvalue
  const past = (fall, limit) => fall >= limit - 1e-9 * Math.max(1, Math.abs(limit))
  const riskOpen = (px) => {
    dayOrders = 0
    if (dayLoss === null) return
    needDays('`strategy.risk.max_intraday_loss`')
    needSymbol()
    dayStart = riskEquity(px)
  }
  const riskAt = (px, bar) => {
    if (!haltOn || halted || haltedBar === bar) return
    if (maxDd !== null) {
      needSymbol()
      const net = netPts() * pointvalue
      netPeak = Math.max(netPeak, net)
      if (past(netPeak - net, maxDd.type === 'cash' ? maxDd.value : (capital() + netPeak) * maxDd.value / 100)) {
        halted = true
        riskHalt(RISK_RULES.drawdownHalt, px, bar)
        return
      }
    }
    if (dayLoss !== null && past(dayStart - riskEquity(px), dayLoss.type === 'cash' ? dayLoss.value : dayStart * dayLoss.value / 100)) {
      haltedBar = bar
      riskHalt(RISK_RULES.intradayLoss, px, bar)
    } else if (dayCap !== null && dayOrders > 0) {
      needDays('`strategy.risk.max_intraday_filled_orders`')
      if (dayOrders >= dayCap) { haltedBar = bar; riskHalt(RISK_RULES.intradayOrders, px, bar) }
    }
  }
  const riskDrop = () => {
    for (const o of entries) endRow(o.row, 'cancelled', 'risk')
    for (const c of closes) endRow(c.row, 'cancelled', 'risk')
    for (const x of exits) for (const r of x.rows.values()) endRow(r, 'cancelled', 'risk')
    entries = []; closes = []; exits = []
  }
  const riskHalt = (id, px, bar) => {
    rule(id)
    // (a day sat out keeps the stops and limits already waiting: `hist-check-701`, a short limit called on bar 281 and filled on 286, past the halt of 284)
    if (halted) riskDrop()
    if (open.length) riskClose(id, sum(open, (t) => t.qty), open[0].dir, px, bar)
  }
  /** the order a limit sends: `units` of a position that stood `dir`, sold (or bought back) at `px`. What is left of them opens the other way (`-700`) */
  const riskClose = (id, units, dir, px, bar) => {
    const row = logRow({ kind: 'risk', id: null, side: dir > 0 ? 'sell' : 'buy', qty: units, qtyPercent: null, type: 'market', limit: null, stop: null,
      from: null, oca: null, comment: RISK_CLOSE_LABELS[id], commentRecorded: true })
    const keep = fillRule
    fillRule = id
    orderFees = 0; orderUnits = NaN
    unmeasured = unmeasured || 'an order of `strategy.risk.*`'
    fillOrder({ id: RISK_CLOSE_LABELS[id], kind: 'order', dir: -dir, qty: units, type: 'market', placedBar: bar, row }, px, bar, true)
    fillRule = keep
  }
  let lossDaysRun = 0
  let lastDayEquity = NaN
  let dueClose = null
  /** After the script ran on the day's bar: the days that closed lower, one after another. */
  const riskDayEnd = (bar) => {
    if (lossDays === null || halted || !finite(C[bar])) return
    needDays('`strategy.risk.max_cons_loss_days`')
    const now = equityAt(bar, '`strategy.risk.max_cons_loss_days`')
    lossDaysRun = finite(lastDayEquity) && now < lastDayEquity - 1e-9 * Math.max(1, Math.abs(lastDayEquity)) ? lossDaysRun + 1 : 0
    lastDayEquity = now
    if (lossDaysRun < lossDays) return
    rule(RISK_RULES.lossDays)
    if (entries.some((e) => e.type !== 'market')) {
      throw new BrokerRefusal('`strategy.risk.max_cons_loss_days` is reached while a stop or a limit entry waits, and whether TradingView still fills it is not '
        + 'witnessed', 'W9-R1i')
    }
    halted = true
    for (const x of exits) for (const r of x.rows.values()) endRow(r, 'cancelled', 'risk')
    exits = []
    dueClose = open.length ? { units: sum(open, (t) => t.qty), dir: open[0].dir } : null
  }
  /** …and at the next open, after what was already placed: the whole size held then, whatever is left of it (`-699`, `-700`, `-706`). */
  const riskDue = (px, bar) => {
    if (dueClose === null) return
    const due = dueClose
    dueClose = null
    riskClose(RISK_RULES.lossDays, due.units, due.dir, px, bar)
  }

  // ─── the values ───────────────────────────────────────────────────────────
  const exactOpen = (what) => {
    if (open.some((t) => !t.exact)) {
      throw new BrokerRefusal(`${what} reads a trade entered at a price off the tick grid, and whether TradingView `
        + 'rounds that fill is not stated', 'Q-S1l')
    }
  }
  const exactClosed = (what) => {
    if (closed.some((t) => !t.exact)) {
      throw new BrokerRefusal(`${what} reads a trade filled at a price off the tick grid, and whether TradingView `
        + 'rounds that fill is not stated', 'Q-S1l')
    }
  }
  const sum = (arr, f) => arr.reduce((s, t) => s + f(t), 0)
  const netPts = () => sum(closed, (t) => t.profit)
  // ⭐ W9-T5 — with a commission, money figures are NET of the fees (R6 `strategy.closedtrades.profit`:
  // "reduced by the trade's commissions"). Used ONLY when `costOn`: with no commission every figure keeps its
  // pre-W9-T5 expression, so its arithmetic (and the bits) cannot move.
  const netOf = (t) => t.profit * pointvalue - t.commission
  const moneyOfClosed = () => sum(closed, netOf)
  /**
   * ⭐⭐ value read-backs — WHERE AN OPEN TRADE'S ENTRY FEE GOES, as the W9-K1 / K2 / K3 captures plot it.
   * The fee is PAID when the entry fills (R6 `strategy.opentrades.commission`: "fees paid in the open trade"), and
   * TradingView takes it off `strategy.netprofit` on that bar, NOT off `strategy.openprofit`: on every one of the
   * 372 bars each capture holds a position, the plotted S07_netprofit is the closed trades' net profit minus the
   * open trade's entry fee (-0.04547 on the first entry bar of W9-K1: 0.1% of 45.47; -1.5 on W9-K2; -5 on W9-K3)
   * and S09_openprofit is (close - entry price) x size with no fee in it. `strategy.equity` is the same number
   * either way. ⚰️ W9-T5 took the fee off the open profit (a hypothesis the captures graded, and refuted).
   * The exit fee is not paid until the exit fills and is counted nowhere before.
   */
  const openFees = () => sum(open, (t) => t.fee)
  /** ⛔ `strategy.grossprofit` / `grossloss` while an open trade has paid a fee: the K probes do not plot them, so
   *  which of the two (if either) the paid entry fee is counted in is not witnessed. Refused by name. */
  const noOpenFee = (what) => {
    // ⭐ ENGINE 153 — a percent's is in the gross loss from the bar it is paid, and in no profit (`hist-check-539`, `-540`: 692 bars each)
    if (costOn && comm.type === 'percent') { if (openFees() > 0) rule('B-AVERAGES'); return }
    if (costOn && openFees() > 0) {
      throw new BrokerRefusal(`${what} is read while an open trade has paid its entry fee, and whether TradingView counts `
        + 'that fee in it before the trade closes is not witnessed', COMM_ROW[comm.type])
    }
  }
  const capital = () => {
    if (!finite(cfg.initialCapital)) throw new BrokerRefusal('the initial capital is not settled', 'Q-S1b')
    if (defaulted.initialCapital) rule('B-DEFAULTS')
    return cfg.initialCapital
  }
  /**
   * ⭐⭐ [B-ROUND-MARK] THE PRICE OPEN TRADES ARE MARKED AT (`strategy.openprofit`, and so `strategy.equity`): the
   * bar's close, and when that close is off the tick grid, the close rounded to the nearest tick, a tie up.
   * WITNESSED on `w9-r1-risk-intraday-range-spy-15-2026-11-15` (AMEX:SPY 15m): on all 47 bars where a position is
   * open and the close is off the grid (24 ties, 10 above a half tick, 13 below), TradingView's plotted
   * `strategy.openprofit` is (rounded close - `position_avg_price`) x `position_size`, and on none is it the raw
   * close's (`strategyReadbackWitness.test.js` re-derives it from the capture alone). No RDDT 1D capture holds a
   * bar with a position and an off-grid close, so on those this asks nothing. A flat run asks nothing either.
   */
  const markPx = (bar) => {
    const c = C[bar]
    if (!open.length || !finite(c) || onTick(c)) return c
    rule('B-ROUND-MARK')
    return roundToTick(c)
  }
  /** [B-VAL] `strategy.equity` at bar `bar`'s close: initial capital + net profit + open profit. */
  const equityAt = (bar, what, at = null) => {
    // ⭐ W9-T13a N7 — equity is net of commission: every reader of it (a percent-of-equity size included,
    // not only the `strategy.equity` value) rests on the commission's rules (`commissionRulesOf`)
    askCommission()
    exactOpen(what); exactClosed(what); needSymbol()
    const mark = at === null ? markPx(bar) : at
    if (costOn) return capital() + moneyOfClosed() + sum(open, (t) => (mark - t.price) * t.dir * t.qty) * pointvalue - openFees()
    return capital() + (netPts() + sum(open, (t) => (mark - t.price) * t.dir * t.qty)) * pointvalue
  }

  /**
   * ⭐⭐ W9-T4 [B-QTY] — the size of an entry whose `qty` is na, from the declaration's
   * `default_qty_type` / `default_qty_value` (v6 reference, `strategy()`: "strategy.fixed for
   * contracts/shares/lots, strategy.cash for currency amounts, or strategy.percent_of_equity for a
   * percentage of available equity"; `strategy.entry` `qty`: "The default is na, which means that the
   * command uses the default_qty_type and default_qty_value parameters ... to determine the quantity").
   *
   * ⛔⛔ THE REFERENCE AND THE MANUAL STATE NO FORMULA for cash and percent: neither says which price
   * turns money into units, nor how a fractional result is rounded (`strategy-broker-spec.md`, Q-S1a).
   * What follows is the HYPOTHESIS the Q-S1a probes are built to grade (they plot the open size at the
   * fill and `equity` / `close` at the signal), and nothing here is served until B-QTY is pinned:
   *   - the size is taken when the order is PLACED, on the signal bar, from that bar's close;
   *   - cash:    units = value / (close × pointvalue);
   *   - percent: units = equity × value / 100 / (close × pointvalue), `equity` = `strategy.equity` at
   *     that close (the v6 constant's text: "a percentage (0-100) of equity");
   *   - rounded DOWN to whole units, served ONLY for a symbol whose minimum contract the run context
   *     states is 1 (`syminfo.mincontract`: "The smallest amount of the current symbol that can be traded
   *     ... For cryptocurrencies, it is often less than 1 token. For most other types of asset, it is
   *     often 1."). Any other minimum contract (a fraction, or a lot of more than one unit), or one the
   *     run was not told, refuses. The member door states it only for an exchange with a witnessed
   *     `symbolScope.json::min_contract` row (W9-T4-F1), so elsewhere this refuses even once B-QTY is pinned.
   * Every case the hypothesis does not reach refuses by name (Q-S1a): a price (limit / stop) order,
   * whose sizing price could be its level or the signal close; a percent order placed while trades are
   * open ("available" equity may exclude what they hold) EXCEPT the reversal at the v6 default ([B-QTY-REVERSE])
   * and a same-side order the pyramiding limit rejects (sized only if it fills); a percent value above 100; a size
   * below one whole unit.
   */
  /** the declared-or-defaulted `default_qty_type` ('fixed' / 'cash' / 'percent_of_equity', or null): ONE reading,
   *  shared by `defaultSize` and [B-FUNDS] */
  const defaultQtyType = () => (cfg.qtyType === undefined ? (finite(cfg.defaultQty) ? 'fixed' : null) : cfg.qtyType)
  /** `dir` / `kind`: the order's (W9-T4 r2026-11-17, the reversal); `out` (optional): receives `sizeEquity` (the
   *  equity a reversal was sized from, [B-FUNDS-REVERSE]) or `lazy` (a same-side size taken only at a fill). */
  /**
   * ⭐⭐ [B-QTY] (2026-12-12) THE EQUITY A PERCENT SIZE IS TAKEN FROM, TO THE LAST DIGIT. It is the value `strategy.equity` reads,
   * added up in another order: each trade's profit from its whole-tick price difference, in the order the trades closed, then
   * the capital. The two differ only in a float's last digits, which is a share when the size lands on a whole number:
   * 93,187.20 x 10% / 0.16 is 58,242 and TradingView buys 58,241; 104,907 x 10% / 0.17 is 61,710 and it buys 61,710. Every size
   * of that kind in the 2026-12-12 AAPL captures is reproduced this way, with no tolerance on the floor.
   */
  let sizedPts = 0; let sizedN = 0
  const tickPts = (x, e, t) => t.qty * (Math.round((x - e) / mintick) / Math.round(1 / mintick)) * t.dir
  const wholeTicks = () => Math.abs(Math.round(1 / mintick) * mintick - 1) < 1e-12
  const sizingEquity = (bar) => {
    const eq = equityAt(bar, '`strategy.entry` sized as a percent of equity', tickPx === null ? null : nextPx)
    if (costOn || pointvalue !== 1 || !wholeTicks()) return eq
    for (; sizedN < closed.length; sizedN += 1) { const t = closed[sizedN]; sizedPts += tickPts(t.exitPrice, t.price, t) }
    let pts = sizedPts
    const mark = open.length ? (tickPx === null ? markPx(bar) : nextPx) : NaN
    for (const t of open) pts += tickPts(mark, t.price, t)
    return pts + capital()
  }
  const defaultSize = (type, id, bar, dir, kind, out, level) => {
    const qtyType = defaultQtyType()
    if (qtyType === 'fixed') {
      if (!finite(cfg.defaultQty)) {
        throw new BrokerRefusal('this order takes the default order size, and this strategy\'s Pine version '
          + 'documents no default value', 'Q-S1a')
      }
      rule('B-QTY'); if (defaulted.qty) rule('B-DEFAULTS')
      return cfg.defaultQty
    }
    let v = cfg.qtyValue
    // ⭐⭐ ENGINE 158 [B-QTY-MARGIN0] more than 100 percent where the side's margin is 0 is 100 (`hist-check-852`: 116 of 116 orders at 300)
    if (qtyType === 'percent_of_equity' && v > 100 && (dir > 0 ? cfg.marginLong : cfg.marginShort) === 0) { rule('B-QTY-MARGIN0'); v = 100 }
    if ((qtyType !== 'cash' && qtyType !== 'percent_of_equity') || !(finite(v) && v > 0)) {
      throw new BrokerRefusal('this order takes the default order size, and the default this strategy declares '
        + '(or its Pine version documents) is a size rule this broker does not serve', 'Q-S1a')
    }
    rule('B-QTY'); if (defaulted.qty) rule('B-DEFAULTS')
    const unit = qtyType === 'cash' ? 'cash' : 'percent-of-equity'
    // ⭐ W9-T5 — whether a cash / percent size leaves room for the fee, or sizes at the slipped price, is not
    // stated, and the W9-K rows size by a fixed quantity: refused by name
    const byEquity = qtyType === 'percent_of_equity'
    const priced = type === 'market' || ((type === 'stop' || type === 'limit') && finite(level))
    const pctFee = costOn && comm.type === 'percent' && !slipTicks && byEquity
    // ⭐⭐ [B-QTY-SLIP] (2026-12-12) a market entry's percent size is taken at the close plus the slippage it will pay
    // (s2-slippage-aapl-1d-2026-12-12, 2 ticks: 85 of 85 entries; the close alone gives 21)
    // a SHORT's at the close less it (2026-12-22, size-check-6, NYSE:RDDT 1D: 34 of 34, no trade open)
    // ⭐⭐ ENGINE 158: and a stop entry's at its level so moved, a position open or not, and a cash size as a percent one (`hist-check-748`, `-758` to `-762`)
    const slips = slipTicks > 0 && type !== 'limit'
    // ⭐⭐ [B-QTY-COST] (2026-12-22) with a percent commission AND a slippage a market entry's percent size is taken at the price it
    // will pay, fee included: floor(money / ((close +/- slippage) x (1 + commission))), + for a long, - for a short (size-check-1,
    // NYSE:RDDT 1D, 41 of 41 sizes, 21 long and 20 short; the next best reading fits 21)
    const pctBoth = bothCosts && byEquity && priced
    // ⭐⭐ ENGINE 158 [B-QTY-FEE] a fee per contract is paid out of a percent size as the percent fee is, money / (price + fee) (`hist-check-756`: 59 of 59,
    // `-759`), a fee per order comes off the money first, (money - fee) / price (`-755`: 59 of 59 at 500 an order); a CASH size leaves no room for any
    // fee (`-757`, `-760`, `-762`: 339 of 339 orders)
    const perContract = costOn && comm.type === 'cash_per_contract' && byEquity ? comm.value : 0
    const perOrder = costOn && comm.type === 'cash_per_order' && byEquity ? comm.value : 0
    if ((perContract || perOrder || (costOn && !byEquity)) && priced) rule('B-QTY-FEE')
    if ((costOn || slipTicks) && (!priced || (perOrder > 0 && v !== 100))) {
      throw new BrokerRefusal(`the entry \`${id}\` takes a ${unit} default size under ${costOn ? `a commission (${comm.type})`
        : `a slippage of ${slipTicks} ticks`}, and whether the size allows for it is not stated`, costOn ? COMM_ROW[comm.type] : 'W9-K4')
    }
    // ⭐⭐ ENGINE 158 [B-FILLS-SIZE] an extra execution ([B-FILLS]) sizes a market entry at the path's NEXT point, the price it
    // fills at: the equity and the price are both of that point (`hist-check-784`, bars 2, 312 and 587: 118.67 at 148 is 119 with the trade's profit there; the
    // bar's close gives 126, the fill's own tick 120)
    if (tickPx !== null) {
      rule('B-FILLS-SIZE')
      if (type !== 'market' && !(finite(nextPx) && open.length === 0)) {
        throw new BrokerRefusal(`the ${type} entry \`${id}\` takes a ${unit} default size in an extra execution (\`calc_on_order_fills\`) while a trade is open, and the `
          + 'equity that sizes it then is not witnessed', 'Q-S1a')
      }
    }
    // ⛔ (2026-11-19, the strategy unit) a percent-of-equity STOP entry stays refused here although w9-q-s1a-size-stop-v6
    // witnesses its sizing (floor(equity / its level) on all 14 fills; the signal close refuted on all 14; bar 274's gap
    // rejected for funds): sized that way, the run reproduces every fill and size and still DIVERGEs, TradingView listing
    // trade 4 (1,636 x (170.09 - 60.68) = 178,994.76) at 178,994.77, a cent no reading of ours explains. Served only once
    // a capture accounts for that cent (capture-queue-2026-11-19-strategy-unit.md, Q-SU-STOP).
    // ⭐⭐ [B-QTY-LEVEL] (2026-12-12) a STOP or LIMIT entry is sized from its own level, on the tick it fills at (s2-breakout-stop-aapl-1d-2026-12-12:
    // 267 of 267 entries, the 24 the open gapped past included; w9-q-s1a-size-stop-v6: 14 of 14)
    // (engine 158: a cash size too, `hist-check-760` and `-762`)
    const atLevel = (type === 'stop' || type === 'limit') && finite(level)
    if (type !== 'market' && !atLevel) {
      throw new BrokerRefusal(`the ${type} entry \`${id}\` takes a ${unit} default size, and whether its level or `
        + 'the signal bar\'s close sizes it is not stated', 'Q-S1a')
    }
    if (minContract !== 1) {
      throw new BrokerRefusal(`the entry \`${id}\` takes a ${unit} default size, which this broker rounds down to `
        + `whole units, and this symbol's minimum contract is ${finite(minContract)
          ? `${minContract}, not 1 (${minContract < 1
            ? 'a fractional symbol, such as a cryptocurrency, trades in parts of a unit'
            : `this symbol trades in lots of ${minContract} units, and how this broker sizes lots is not stated`})`
          : 'not known to this run (`syminfo.mincontract` is stated only for a listing whose exchange has a '
            + 'witnessed minimum contract; a fractional symbol, such as a cryptocurrency, trades in parts of a unit)'}`,
      'Q-S1a')
    }
    needSymbol()
    let px = atLevel ? level : tickPx === null ? C[bar] : nextPx
    if (!(finite(px) && px > 0)) {
      throw new BrokerRefusal(`the entry \`${id}\` takes a ${unit} default size on a bar without a close`, 'Q-S1a')
    }
    // ⭐⭐ [B-ROUND-QTY] (2026-12-12) the close a percent size is taken from is that close on the tick grid, a tie up, as the open
    // trades are marked ([B-ROUND-MARK]). s2-cross-pct-aapl-1d-2026-12-12 (NASDAQ:AAPL 1D from its first bar, 123 trades): the first
    // entry, 10,000 at a close of 0.124442, fills 83,333 = floor(10,000 / 0.12), where the close itself gives 80,358
    if (atLevel) {
      rule(type === 'limit' ? 'B-LIMIT-ENTRY' : 'B-QTY-LEVEL')
      const up = (type === 'stop') === (dir > 0)
      if (!onTick(px)) px = Number(((up ? Math.ceil(px / mintick - 1e-6) : Math.floor(px / mintick + 1e-6)) * mintick).toFixed(tickDecimals(mintick)))
      else px = roundToTick(px)
    } else if (!onTick(px)) {
      if (qtyType !== 'percent_of_equity') {
        throw new BrokerRefusal(`the entry \`${id}\` takes a cash default size at a close of ${px}, off the tick grid of ${mintick}, and `
          + 'whether TradingView sizes it from that close or the nearest tick is witnessed only for a percent of equity', 'Q-S1a')
      }
      rule('B-ROUND-QTY')
      px = roundToTick(px)
    }
    if (pctBoth) { rule('B-QTY-COST'); if (slips) px = roundToTick(px + dir * slipTicks * mintick) }
    else if (slips) { rule('B-QTY-SLIP'); px = roundToTick(px + dir * slipTicks * mintick) }
    let money
    if (qtyType === 'cash') money = v
    else {
      // (ENGINE 158: more than 100 too, where the margin lets it be carried: `hist-check-766`, 250 at a margin of 25; `s1q-q-s1i-short-m50`, `-long-call-m25`)
      if (open.length) {
        const unstated = `the entry \`${id}\` takes a percent-of-equity default size while trades are open, `
          + 'and whether "available equity" excludes what they hold is not stated'
        const sameSide = open.every((t) => t.dir === dir)
        // ⭐⭐ Q-S1a [B-QTY-REVERSE] (2026-11-17) — a REVERSAL: a market `strategy.entry` against every open trade, at
        // the v6 default (percent 100, margins 100), no risk command. Witnessed by w9-q-s1b-defaults-v6 (NYSE:RDDT 1D,
        // report ok): each of its 12 reversals fills the open size PLUS floor(strategy.equity at the signal close,
        // the open trade's profit INCLUDED, / that close) (bar 84: 2,160 closed + floor(148,945.60 / 68.13) = 2,186
        // new = TradingView's fill of 4,346). The equity it was sized from rides on the order ([B-FUNDS-REVERSE]).
        if (!sameSide && open.every((t) => t.dir !== dir) && kind === 'entry' && type === 'market' && v === 100
          && cfg.marginLong === 100 && cfg.marginShort === 100 && (allow === null || allow === 'all')) {
          rule('B-QTY-REVERSE')
          const eq = tickPx === null ? equityAt(bar, '`strategy.entry` sized as a percent of equity') : sizingEquity(bar) // (on a fill, that point's: `hist-check-847`, bar 338)
          if (out) out.sizeEquity = eq
          money = eq * v / 100
        } else if (!sameSide && open.every((t) => t.dir !== dir) && kind === 'entry' && type === 'market' && v === 100
          && ((cfg.marginLong === 0 && cfg.marginShort === 0) || cfg.marginUnread === true) && (allow === null || allow === 'all') && out) {
          // (versions 2 and 3, which read back no margin, the same: `hist-check-771` and `-773`)
          // ⭐⭐ Q-S1a [B-QTY-REVERSE-M0] (2026-11-19, the strategy unit) — the same reversal at MARGINS 0 (the v5 default).
          // Witnessed by macd-shortlong-strategy-is-rddt-1d-2026-11-18 (community, corpus/committed, MPL-2.0; v5, percent
          // of equity 100, capital 1,000, margins read back 0, report ok): each of its 9 reversals fills the open size
          // plus floor(strategy.equity at the signal close, the open trade's profit included, / that close) (bar 88:
          // 19 + floor(1,211.28 / 62.36) = 38), and NONE is rejected for funds: bar 385's new 27 x 212.02 = 5,724.54 is
          // past the 5,497.18 it was sized from, and TradingView fills it. So no [B-FUNDS-REVERSE] check at margin 0.
          rule('B-QTY-REVERSE-M0')
          const eq = tickPx === null ? equityAt(bar, '`strategy.entry` sized as a percent of equity') : sizingEquity(bar) // (on a fill, that point's: `hist-check-847`, bar 338)
          out.reverseEquity = eq
          money = eq
        } else if (sameSide && kind === 'entry' && type === 'market' && out) {
          // ⭐ (2026-11-17) the SAME side: the size is taken only if the order fills. At the pyramiding limit it does
          // not ([B-PYR]: rejected at its fill without a size), which is what w9-q-s1b-defaults-v6 witnesses for its
          // `L2` (placed every fourth bar while long, never filled). An order of this kind that WOULD fill stops there
          // by name, with this sentence (`fillEntry`): which equity sizes it is still not stated (Q-S1a).
          // (a close already called on this bar may make room before it fills: sized now, as [B-QTY-OPEN], [B-PLACED-ORDER])
          // (engine 158: sized at its call at the pyramiding limit too, where another order may make room before it fills: `hist-check-840`)
          // ⭐⭐ [B-QTY-OPEN] (2026-12-12) an order that will fill beside (or against) an open trade is sized as any other: the
          // signal bar's `strategy.equity`, the open trade's profit included, what it holds not taken off
          // (s1q-q-s1a-pyr-pct-comm: the second entry; s1q-q-s1a-reverse-pct50: each reversal)
          rule('B-QTY-OPEN')
          money = sizingEquity(bar) * v / 100
        } else if (!sameSide && open.every((t) => t.dir !== dir) && kind === 'entry' && type === 'market' && v !== 100 && (allow === null || allow === 'all')) {
          rule('B-QTY-OPEN')
          money = sizingEquity(bar) * v / 100
        } else if (kind === 'entry' && atLevel && (allow === null || allow === 'all')) {
          // ⭐⭐ ENGINE 158: and a stop or a limit entry, from its own level (`hist-check-715`: 20%, stops both sides, called again while a trade is open)
          rule('B-QTY-OPEN')
          money = sizingEquity(bar) * v / 100
        } else if (kind === 'order' && type === 'market') {
          // ⭐⭐ ENGINE 150 — a `strategy.order()` beside or against open trades is sized the same way: the whole `strategy.equity` of the signal bar,
          // nothing taken off for what is held (`hist-check-405`, v2, 10%, up to 100 trades open: 51 of 51 sizes; without the open
          // profit 16 fit, with the holding taken off 7)
          rule('B-QTY-OPEN')
          money = sizingEquity(bar) * v / 100
        } else throw new BrokerRefusal(unstated, 'Q-S1a')
      } else money = sizingEquity(bar) * v / 100
    }
    // a hair of tolerance so 10000 / 100 does not floor to 99 through binary rounding
    // ⭐⭐ [B-QTY-COMM] (2026-12-12) a percent commission is allowed for in the size: the money buys the shares AND their entry fee
    // (s1q-q-s1a-pyr-pct-comm, 0.1%: 30,000 / (46.28 x 1.001) = 647.58 fills 647, where 30,000 / 46.28 = 648.2)
    if (pctFee) rule('B-QTY-COMM')
    const ledger = qtyType === 'percent_of_equity' && v < 100 && !costOn && pointvalue === 1
    const units = Math.floor((money - perOrder) / (px * (pctFee || pctBoth ? 1 + comm.value / 100 : 1) * pointvalue + perContract) + (ledger ? 0 : 1e-9))
    // (ENGINE 158: a percent of equity that buys less than one share, called flat: no order is placed, `hist-check-766` from bar 603 on)
    // (a cash size too, `hist-check-791`; and against an open position the order only closes it)
    // (a stop entry the same: `hist-check-844`, bars 154 to 294)
    if (units === 0 && money > 0 && out && kind === 'entry') {
      if (!open.length) out.none = true
      return 0 // (beside a trade of its own side it buys nothing either: less than one unit is no order)
    }
    // (called at the pyramiding limit with nothing left to size it from: only an order that WOULD fill stops the run)
    if (!(units >= 1) && out && kind === 'entry' && open.length >= maxEntries && open[0].dir === dir && !closes.length) {
      out.lazy = `the entry \`${id}\` takes a ${unit} default size of less than one whole unit (${money} at a close of ${px})`
      return NaN
    }
    if (money < 0 && qtyType === 'percent_of_equity') {
      throw new BrokerRefusal(`the entry \`${id}\` is sized as a percent of the equity, which is below 0 here (${money}): TradingView stops the script there too, with "Cannot create an order with negative quantity. Current qty_type is percent_of_equity and equity is less than 0."`, 'Q-S1a') // (`hist-check-878`)
    }
    if (!(units >= 1)) {
      throw new BrokerRefusal(`the entry \`${id}\` takes a ${unit} default size of less than one whole unit `
        + `(${money} at a close of ${px})`, 'Q-S1a')
    }
    return units
  }
  const tradeAt = (list, k, fn) => {
    if (!(finite(k) && Number.isInteger(k) && k >= 0 && k < list.length)) {
      throw new BrokerRefusal(`\`${fn}(${k})\` outside the ${list.length} trades`, 'Q-S1m')
    }
    return list[k]
  }
  // win / loss / even: the SIGN of a trade's profit, served off the tick grid only
  // when the trade's profit is further than one tick-quantity from zero
  const signOf = (t, what) => {
    if (costOn) {
      // W9-T5: the sign of the NET profit; off the grid, served only further than one tick-quantity from 0
      needSymbol()
      const net = netOf(t)
      if (!t.exact && Math.abs(net) <= t.qty * mintick * pointvalue) {
        throw new BrokerRefusal(`${what} reads a trade whose sign depends on an off-grid fill`, 'Q-S1l')
      }
      return Math.sign(net)
    }
    if (!t.exact) {
      needSymbol()
      if (Math.abs(t.profit) <= t.qty * mintick) {
        throw new BrokerRefusal(`${what} reads a trade whose sign depends on an off-grid fill`, 'Q-S1l')
      }
    }
    return Math.sign(t.profit)
  }
  /** ⭐ W9-T7-F1 — an order's id as a trade reads it. `asExit`: the id of the order that CLOSED the trade, which R6
   *  states only for an exit command ("corresponds to an exit ID in the strategy's trades") and strategy.order
   *  ("an entry or exit ID"); every other closing order's id TradingView generates (`exitIdOf`). */
  const idOfRow = (r, fn, asExit) => {
    if (!r) throw new BrokerRefusal(`\`${fn}\` reads a trade with no order in this broker's log`)
    const id = asExit ? exitIdOf(r) : r.kind === 'risk' ? r.comment : r.id
    if (typeof id === 'string') return id
    // ⭐⭐ value read-backs — an exit id no text states, WITNESSED by the std set's labels on the committed
    // captures (`strategyRecord.js::witnessedExitIdOf`): served behind the rule of its own witness, asked here
    const w = asExit ? witnessedExitIdOf(r) : null
    if (!w) {
      throw new BrokerRefusal(`\`${fn}\` reads a trade closed by \`strategy.${r.kind}\`, `
        + 'whose exit id TradingView generates itself, and that text is not stated', 'W9-V1')
    }
    rule(w.rule)
    return w.text
  }
  /** ⭐ W9-T7-F1 — an order's comment as a trade reads it. */
  const commentOfRow = (r, fn) => {
    if (!r) throw new BrokerRefusal(`\`${fn}\` reads a trade with no order in this broker's log`)
    if (!r.commentRecorded) {
      throw new BrokerRefusal(`\`${fn}\` reads a comment the script computes, and this broker keeps only a comment written `
        + 'as a text literal')
    }
    // ⭐⭐ ENGINE 153 [B-NO-COMMENT] an order placed without a comment has its id for one (`hist-check-535`, entries and closes alike)
    if (r.comment === null) { rule('B-NO-COMMENT'); return idOfRow(r, fn) }
    return r.comment
  }
  /** The `time` of bar `bar` as Pine reads it (UNIX milliseconds; the run's bar times are each bar's opening
   *  instant in epoch seconds, which the product door derives from the ONE gate `time` reads,
   *  `runtimeColumns.js::brokerBarTimes` over `indicators.js::barOpenInstants`, so a daily chart's ISO date keys
   *  reach the broker as the instants `time` reads, never as dates). A run that was handed no bar times, or a time
   *  that is not a number, refuses by name: a trade's time is never a bar index or a date in disguise. */
  const barTimeMs = (bar, fn) => {
    const t = timeOf(bar)
    if (!finite(t)) throw new BrokerRefusal(`\`${fn}\` reads the time of a bar this run was given no time for`)
    return t * 1000
  }
  /** ⭐⭐ ENGINE 153 [B-NO-TRADE] a trade number with no trade behind it (`-1`, one past the last, any on a chart with none yet): what is
   *  counted in units or money reads 0; a price, a bar, a time, an id or a comment reads `na` (`hist-check-535`, 25 functions, 694 bars). */
  const NO_TRADE_ZERO = /\.(?:size|commission|profit|profit_percent|max_drawdown|max_drawdown_percent|max_runup|max_runup_percent)$/
  const absentTrade = (fn, k) => {
    const list = fn.startsWith('strategy.opentrades.') ? open : fn.startsWith('strategy.closedtrades.') ? closed : null
    return list !== null && Number.isInteger(k) && (k < 0 || k >= list.length)
  }
  /** [B-EXTREMES] the kept extremes, or the reason this run has none that were measured */
  const extremesFor = (fn) => {
    capital(); needSymbol(); exactOpen(`\`${fn}\``); exactClosed(`\`${fn}\``)
    const why = coof ? '`calc_on_order_fills`' : unmeasured
    if (why !== null) {
      throw new BrokerRefusal(`\`${fn}\` in a run with ${why}, where TradingView's own was never read`, 'W9-V1')
    }
    rule('B-EXTREMES')
    return extremes
  }
  /** what a trade's percents are taken of: its entry's worth and the fee paid on it (`hist-check-532`, `-535`) */
  const staked = (t) => t.price * t.qty * pointvalue + t.fee
  /** [B-TRADE-OPEN] an open trade's profit has its entry fee AND the fee of leaving at this close taken off (`hist-check-532`, `-536`, `-537`) */
  const openTradeProfit = (t, bar, fn) => {
    exactOpen(`\`${fn}\``); needSymbol()
    if (costOn && comm.type !== 'percent') {
      throw new BrokerRefusal(`\`${fn}\` under a commission of ${comm.type}, and only a percent one was read`, COMM_ROW[comm.type])
    }
    rule('B-TRADE-OPEN')
    const mark = markPx(bar)
    return (mark - t.price) * t.dir * t.qty * pointvalue - t.fee - rawFee(t.qty, mark)
  }
  const ofTrade = (fn, k) => (fn.startsWith('strategy.open') ? tradeAt(open, k, fn) : tradeAt(closed, k, fn))
  const value = (fn, a, bar) => {
    rule('B-VAL')
    // [B-DEFAULTS] every figure net of commission rests on the commission's rules (`brokerRules.js`)
    if (COMMISSION_NET_VALUES.includes(fn)) askCommission()
    if (absentTrade(fn, a[0])) {
      rule('B-NO-TRADE')
      return NO_TRADE_ZERO.test(fn) ? 0 : NaN
    }
    switch (fn) {
      case 'strategy.position_size': return sum(open, (t) => t.dir * t.qty)
      case 'strategy.position_avg_price': {
        if (!open.length) return NaN // [B-VAL] flat -> NaN
        exactOpen('`strategy.position_avg_price`')
        return sum(open, (t) => t.price * t.qty) / sum(open, (t) => t.qty)
      }
      // ⭐ ENGINE 155 — [B-ENTRY-NAME] the oldest trade STILL open: `Bbb` once `Aa` is closed; the empty text when flat
      case 'strategy.position_entry_name': {
        rule('B-ENTRY-NAME')
        return open.length ? idOfRow(rowOf(open[0].oid), fn) : ''
      }
      case 'strategy.opentrades': return open.length
      case 'strategy.closedtrades': return closed.length
      case 'strategy.wintrades': return closed.filter((t) => signOf(t, '`strategy.wintrades`') > 0).length
      case 'strategy.losstrades': return closed.filter((t) => signOf(t, '`strategy.losstrades`') < 0).length
      case 'strategy.eventrades': return closed.filter((t) => signOf(t, '`strategy.eventrades`') === 0).length
      case 'strategy.netprofit':
        exactClosed('`strategy.netprofit`'); needSymbol(); return costOn ? moneyOfClosed() - openFees() : netPts() * pointvalue
      case 'strategy.netprofit_percent':
        exactClosed('`strategy.netprofit_percent`'); needSymbol()
        return (costOn ? moneyOfClosed() - openFees() : netPts() * pointvalue) / capital() * 100
      // W9-T5 HYPOTHESIS (W9-K1..K3): with a commission a trade is winning or losing by its NET profit (the
      // profit R6 defines), and the gross figures sum net profits
      case 'strategy.grossprofit':
        exactClosed('`strategy.grossprofit`'); needSymbol(); noOpenFee('`strategy.grossprofit`')
        if (costOn) return sum(closed, (t) => (netOf(t) > 0 ? netOf(t) : 0))
        return sum(closed, (t) => (t.profit > 0 ? t.profit : 0)) * pointvalue
      case 'strategy.grossloss':
        exactClosed('`strategy.grossloss`'); needSymbol(); noOpenFee('`strategy.grossloss`')
        if (costOn) return sum(closed, (t) => (netOf(t) < 0 ? -netOf(t) : 0)) + openFees()
        return sum(closed, (t) => (t.profit < 0 ? -t.profit : 0)) * pointvalue
      case 'strategy.openprofit': {
        exactOpen('`strategy.openprofit`'); needSymbol()
        // no fee in it: the entry fee an open trade paid is in `strategy.netprofit` (`openFees`, W9-K1..K3)
        const mark = markPx(bar)
        return sum(open, (t) => (mark - t.price) * t.dir * t.qty) * pointvalue
      }
      case 'strategy.equity': return equityAt(bar, '`strategy.equity`')
      case 'strategy.max_drawdown': return extremesFor(fn).most.drawdown
      case 'strategy.max_drawdown_percent': return extremesFor(fn).most.drawdownPercent
      case 'strategy.max_runup': return extremesFor(fn).most.runup
      case 'strategy.max_runup_percent': return extremesFor(fn).most.runupPercent
      case 'strategy.max_contracts_held_all': { const m = extremesFor(fn).most; return Math.max(m.long, m.short) }
      case 'strategy.max_contracts_held_long': return extremesFor(fn).most.long
      case 'strategy.max_contracts_held_short': return extremesFor(fn).most.short
      case 'strategy.margin_liquidation_price': {
        // R6: (equity / units - direction x average price) / (margin / 100 - direction); flat, and a long at a margin of 100, have none.
        // A short's is on the tick above (`hist-check-535`: 17 shorts, 204 bars). A long's is on the tick below, with no allowance for
        // a price a hair under one (`w9-d1-margin50-rpt`, 372 bars: -199998.68000000002 reads -199998.69 on six of them)
        capital(); needSymbol()
        if (!open.length) return NaN
        const dir = open[0].dir
        const margin = dir > 0 ? cfg.marginLong : cfg.marginShort
        if (cfg.marginUnread === true || !(margin > 0)) {
          throw new BrokerRefusal(`\`${fn}\` in a strategy with no margin, and what it reads there was never read`, 'W9-V1')
        }
        rule('B-LIQUIDATION')
        if (margin / 100 - dir === 0) return NaN
        const units = sum(open, (t) => t.qty)
        const at = ((capital() + value('strategy.netprofit', a, bar)) / (units * pointvalue) - dir * sum(open, (t) => t.qty * t.price) / units) / (margin / 100 - dir)
        const tick = dir > 0 ? Math.floor(at * (1 / mintick)) : Math.ceil(at / mintick - 1e-6)
        return Number((tick * mintick).toFixed(tickDecimals(mintick)))
      }
      case 'strategy.openprofit_percent':
        // (of the equity its trades stand on: capital, closed profit and the fees paid, `hist-check-536` to `-540`)
        rule('B-AVERAGES')
        return value('strategy.openprofit', a, bar) / (capital() + value('strategy.netprofit', a, bar)) * 100
      case 'strategy.grossprofit_percent': rule('B-AVERAGES'); return value('strategy.grossprofit', a, bar) / capital() * 100
      case 'strategy.grossloss_percent': rule('B-AVERAGES'); return value('strategy.grossloss', a, bar) / capital() * 100
      // the net profit over the trades closed, an open trade's entry fee included in it (`hist-check-536`)
      case 'strategy.avg_trade': rule('B-AVERAGES'); return closed.length ? value('strategy.netprofit', a, bar) / closed.length : NaN
      case 'strategy.avg_winning_trade':
      case 'strategy.avg_losing_trade': {
        rule('B-AVERAGES')
        const won = fn === 'strategy.avg_winning_trade'
        const count = value(won ? 'strategy.wintrades' : 'strategy.losstrades', a, bar)
        return count > 0 ? value(won ? 'strategy.grossprofit' : 'strategy.grossloss', a, bar) / count : NaN
      }
      case 'strategy.opentrades.profit': return openTradeProfit(tradeAt(open, a[0], fn), bar, fn)
      case 'strategy.opentrades.profit_percent': { const t = tradeAt(open, a[0], fn); return openTradeProfit(t, bar, fn) / staked(t) * 100 }
      case 'strategy.closedtrades.profit_percent': {
        const t = tradeAt(closed, a[0], fn)
        rule('B-TRADE-OPEN')
        return value('strategy.closedtrades.profit', a, bar) / staked(t) * 100
      }
      case 'strategy.opentrades.max_drawdown':
      case 'strategy.closedtrades.max_drawdown': extremesFor(fn); return ofTrade(fn, a[0]).worst
      case 'strategy.opentrades.max_runup':
      case 'strategy.closedtrades.max_runup': extremesFor(fn); return ofTrade(fn, a[0]).best
      case 'strategy.opentrades.max_drawdown_percent':
      case 'strategy.closedtrades.max_drawdown_percent': { extremesFor(fn); const t = ofTrade(fn, a[0]); return t.worst / staked(t) * 100 }
      case 'strategy.opentrades.max_runup_percent':
      case 'strategy.closedtrades.max_runup_percent': { extremesFor(fn); const t = ofTrade(fn, a[0]); return t.best / staked(t) * 100 }
      case 'strategy.initial_capital': return capital()
      case 'strategy.opentrades.entry_price': {
        const t = tradeAt(open, a[0], fn)
        if (!t.exact) exactOpen(`\`${fn}\``)
        return t.price
      }
      case 'strategy.opentrades.entry_bar_index': return tradeAt(open, a[0], fn).bar
      case 'strategy.opentrades.size': { const t = tradeAt(open, a[0], fn); return t.dir * t.qty }
      case 'strategy.closedtrades.entry_price': {
        const t = tradeAt(closed, a[0], fn)
        if (!t.exact) exactClosed(`\`${fn}\``)
        return t.price
      }
      case 'strategy.closedtrades.exit_price': {
        const t = tradeAt(closed, a[0], fn)
        if (!t.exact) exactClosed(`\`${fn}\``)
        return t.exitPrice
      }
      case 'strategy.closedtrades.entry_bar_index': return tradeAt(closed, a[0], fn).bar
      case 'strategy.closedtrades.exit_bar_index': return tradeAt(closed, a[0], fn).exitBar
      case 'strategy.closedtrades.size': { const t = tradeAt(closed, a[0], fn); return t.dir * t.qty }
      case 'strategy.opentrades.entry_time': return barTimeMs(tradeAt(open, a[0], fn).bar, fn)
      case 'strategy.closedtrades.entry_time': return barTimeMs(tradeAt(closed, a[0], fn).bar, fn)
      case 'strategy.closedtrades.exit_time': return barTimeMs(tradeAt(closed, a[0], fn).exitBar, fn)
      case 'strategy.closedtrades.profit': {
        const t = tradeAt(closed, a[0], fn)
        if (!t.exact) exactClosed(`\`${fn}\``)
        needSymbol()
        return costOn ? netOf(t) : t.profit * pointvalue
      }
      // ⭐ W9-T5 — the fees a trade paid: closed, its entry and exit fees; open, its entry fee (its exit fee is
      // not paid yet). With no commission, 0.
      case 'strategy.closedtrades.commission': {
        const t = tradeAt(closed, a[0], fn)
        if (costOn && comm.type === 'percent' && !t.exact) exactClosed(`\`${fn}\``)
        return t.commission
      }
      case 'strategy.opentrades.commission': {
        const t = tradeAt(open, a[0], fn)
        if (costOn && comm.type === 'percent' && !t.exact) exactOpen(`\`${fn}\``)
        return t.fee
      }
      // ⭐⭐ W9-T7-F1 — a trade's order ids and comments, off the ORDER LOG (the rows the trade carries)
      case 'strategy.opentrades.entry_id': return idOfRow(rowOf(tradeAt(open, a[0], fn).oid), fn)
      case 'strategy.closedtrades.entry_id': return idOfRow(rowOf(tradeAt(closed, a[0], fn).oid), fn)
      case 'strategy.opentrades.entry_comment': return commentOfRow(rowOf(tradeAt(open, a[0], fn).oid), fn)
      case 'strategy.closedtrades.entry_comment': return commentOfRow(rowOf(tradeAt(closed, a[0], fn).oid), fn)
      case 'strategy.closedtrades.exit_id': return idOfRow(rowOf(tradeAt(closed, a[0], fn).xid), fn, true)
      case 'strategy.closedtrades.exit_comment': {
        const r = rowOf(tradeAt(closed, a[0], fn).xid)
        if (!r) throw new BrokerRefusal(`\`${fn}\` reads a trade with no order in this broker's log`)
        // the exit of a trade an ENTRY closed (a reversal, an allow_entry_in close) is that entry's fill, its comment that entry's own
        // (`hist-check-535`: `Lo2` closed by `Sho`, placed with `in`, reads `in`)
        if (r.kind === 'entry' && r.commentRecorded && r.comment !== null) rule('B-TXT-ENTRY-CLOSE-COMMENT')
        if (!r.commentRecorded || r.comment !== null) return commentOfRow(r, fn)
        // ⭐⭐ [B-TXT-NO-COMMENT] a closing order placed WITHOUT a comment: the exit comment reads the trade's exit
        // id, whatever names it. WITNESSED by every std-set label (`entry_id > exit_id : exit_comment`): `L>X:X`
        // (an exit command), `O1>O2:O2` (strategy.order), `L>Close entry(s) order L:Close entry(s) order L`,
        // `L>Close position order:Close position order`, `L1>S:S` (a reversal). The id itself asks its own rule.
        rule('B-TXT-NO-COMMENT')
        return idOfRow(r, fn, true)
      }
      default: throw new BrokerRefusal(`\`${fn}\` is not a value this broker serves`)
    }
  }

  /** One broker op on bar `bar`: `args` positional, `undefined` where not passed. */
  const ORDERS = new Set(['strategy.entry', 'strategy.order', 'strategy.close', 'strategy.close_all', 'strategy.exit', 'strategy.cancel', 'strategy.cancel_all'])
  const call = (fn, args, bar) => {
    nowBar = bar
    // [B-RISK-*] a strategy a limit stopped takes no order: for the rest of the day, or for good
    if (haltOn && (halted || haltedBar === bar) && ORDERS.has(fn)) return undefined
    switch (fn) {
      case '#symbol':
        if (finite(args[0]) && args[0] > 0) mintick = args[0]
        if (finite(args[1]) && args[1] > 0) pointvalue = args[1]
        return undefined
      case 'strategy.entry': placeOrder(args, bar, 'entry'); return undefined
      case 'strategy.order': placeOrder(args, bar, 'order'); return undefined
      case 'strategy.close': close(args, bar); return undefined
      case 'strategy.close_all': closeAll(args, bar); return undefined
      case 'strategy.exit': exit(args); return undefined
      case 'strategy.cancel': cancel(args); return undefined
      case 'strategy.cancel_all': cancelAll(args); return undefined
      default: return value(fn, args, bar)
    }
  }

  /** What the run did — for rails and diagnostics. */
  const timeOf = (bar) => (times && Number.isInteger(bar) && bar >= 0 && bar < times.length ? times[bar] : null)
  // `exact`: every fill of the trade is on the tick grid (an off-grid fill is the open Q-S1l, and
  // the report refuses what depends on one exactly as `value` does). W9-T13a reads it.
  const tradeRecord = (t) => ({
    id: t.entryId, dir: t.dir, qty: t.qty, exact: t.exact === true,
    // W9-T5: the fees the trade paid in the account currency (closed: entry + exit; open: entry so far)
    commission: t.exitBar === undefined ? t.fee : t.commission,
    entry: { time: timeOf(t.bar), price: t.price, rule: t.entryRule },
    ...(t.exitBar === undefined ? {} : { exit: { time: timeOf(t.exitBar), price: t.exitPrice, rule: t.exitRule } }),
  })
  const summary = () => ({
    // ruling D11: the bar each rule was first asked on (-1: before the first bar). NOT part of the record.
    ruleFirstBars: Object.fromEntries(okRules),
    open: open.map((t) => ({ ...t })),
    closed: closed.map((t) => ({ ...t })),
    // ⭐⭐ W9-T1 — the record skeleton, KEYED BY BAR TIME (never bar index: a method-(b) run's
    // indexes differ by a constant). Every fill carries the `rule` it rested on, which is what a
    // grader names for the first unmatched fill. `rulesUsed` is what this run asked the ledger.
    record: {
      schema: 'uct.strategy-record/v0',
      trades: [...closed.map(tradeRecord), ...open.map(tradeRecord)],
      // W9-T13a: the symbol's tick and point value as THIS run settled them (`#symbol`), null
      // when the run never learned one. The report's currency values are price x size x pointvalue.
      symbol: { mintick: finite(mintick) ? mintick : null, pointvalue: finite(pointvalue) ? pointvalue : null },
      rulesUsed: Array.from(okRules.keys()).sort(),
      // ⭐⭐ W9-T7-F1 — the order log (`log`), each row's `opened` / `closed` DERIVED from the trades' own `oid` /
      // `xid` as indexes into `trades` above (closed first, then open: that list's order)
      orders: orderRows(),
    },
  })
  const orderRows = () => {
    const trades = [...closed, ...open]
    const opened = new Map()
    const closedBy = new Map()
    const add = (m, k, i) => { if (!m.has(k)) m.set(k, []); m.get(k).push(i) }
    trades.forEach((t, i) => {
      add(opened, t.oid, i)
      if (i < closed.length) add(closedBy, t.xid, i)
    })
    // one key order for every kind (the record is sealed by the bytes of its JSON text, T14); never NaN (JSON has none)
    const num = (v) => (finite(v) ? v : null)
    return log.map((r) => ({
      n: r.n, kind: r.kind, id: r.id, from: r.from, side: r.side, type: r.type,
      qty: num(r.qty), qtyPercent: num(r.qtyPercent), limit: num(r.limit), stop: num(r.stop),
      legs: r.legs ? { ...r.legs, trailing: r.legs.trailing ? { ...r.legs.trailing } : null } : null,
      oca: r.oca ? { ...r.oca } : null,
      comment: r.comment, commentRecorded: r.commentRecorded,
      legComments: r.legComments ? Object.fromEntries(Object.entries(r.legComments).map(([k, v]) => [k, { ...v }])) : null,
      placedTime: r.placedTime, modifiedTime: r.modifiedTime, triggerTime: r.triggerTime,
      status: r.status, why: r.why, endTime: r.endTime,
      fillTime: r.fillTime, fillPrice: num(r.fillPrice), fillQty: num(r.fillQty), rule: r.rule, leg: r.leg,
      fillSeq: r.fillSeq, fillTick: r.fillTick,
      opened: opened.get(r.n) || [],
      closed: closedBy.get(r.n) || [],
    }))
  }

  // ⭐⭐ W9-T8 [B-RISK-DDOWN] the whole run rests on staying below the limit: asked once, before the first bar (as
  // B-TICK-HIST is). The peak starts at the initial capital (the equity before any trade).
  if (maxDd !== null) {
    rule(RISK_RULES.maxDrawdown)
    riskDefaultOnly('`strategy.risk.max_drawdown`')
  }
  if (dayLoss !== null) riskDefaultOnly('`strategy.risk.max_intraday_loss`')
  if (lossDays !== null) riskDefaultOnly('`strategy.risk.max_cons_loss_days`')
  if (dayCap !== null) riskDefaultOnly('`strategy.risk.max_intraday_filled_orders`', true)
  // ⭐⭐ [B-EXEC] a default strategy executes once per CLOSED bar: a run handed a forming newest bar
  // (`data.formingBar`, the vm's) leaves it out. Asked once, before the first bar runs, after every bind
  // check above (the order the vm asked it in), and DATED on that bar: ruling D11 names it the culprit of a
  // difference on the forming bar, never of one before it, where it played no part.
  if (Number.isInteger(data.formingBar) && data.formingBar >= 0) {
    const was = nowBar
    nowBar = data.formingBar
    rule('B-EXEC')
    nowBar = was
  }
  // ⭐⭐ [B-START-DEEP] (2026-11-19, the strategy-only daily window, coordinator ruling D9) a run from the listing over
  // MORE bars than the depth served without it (`data.deepFrom`, the vm's: the chart's shared window): where
  // TradingView's backtest starts on such a chart is a question only a capture answers (rows Q-SU-7 / Q-SU-8, where
  // the chart holds the whole history). Asked once, before the first bar, after every bind check; dated on the first
  // bar past that depth, the first one only a deep start runs (ruling D11).
  if (Number.isInteger(data.deepFrom) && data.deepFrom >= 0) {
    const was = nowBar
    nowBar = data.deepFrom
    rule('B-START-DEEP')
    nowBar = was
  }

  return { beginBar, endBar, call, summary }
}

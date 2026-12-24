// app/src/components/chart/engine/runtime/tradeMarkers.js
//
// ─── ⭐⭐ W9-T12 — A STRATEGY'S TRADE MARKERS, FROM THE RUN'S RECORD ─────────────────
//
// The renderer primitive for the markers TradingView draws on a strategy's chart: an arrow at
// each order fill with the order's id (or comment) and its signed size. Pure: the run's
// `strategy` record (`strategyRecord.js`, design 3.2) in, markers out. No fill is recomputed
// here: every time, price, size and id is the broker's (`broker.js`), read off the record
// (design rule 3: one record feeds the values, the markers, the report and the server).
//
// ⭐⭐ MK-LOOK IS PINNED (2026-12-10). What a marker is ABOUT is the record's: the fill's bar time, price, side,
// size, order and its comment. How it LOOKS was a set of named hypotheses until capture row W9-MK1 read TradingView's
// own strategy-orders view (`docs/pine/evidence/2026-12-10-mk-look-markers/EVIDENCE.md`): one marker per FILLED ORDER
// (a reversal is one order), stacked on a crowded bar, by bucket colour, the tip 11 px off the bar's high / low, a
// 5 px fill-price arrow, fixed pixel sizes, the text hidden when crowded. The look lives in `../tradeMarkerPaint.js`
// (it draws with it); `__tests__/vendorHarness/mkLookMarkers.test.js` grades every marker of the three captures.
//
// ⛔⛔ PIN BEFORE SERVE (ruling D1, design rule 2). The look serves only when the committed ledger pins
// `MARKER_RULE` (`pinned(rule)`, asked HERE, when markers are asked for): `brokerPins.json` MK-LOOK, by the MATCH
// capture whose markers graded equal (`strategyHarness.js::gradeMarkersOf`). Unpinned, the member door REFUSES BY
// NAME (`runtime:strategy-unpinned`, naming the rule and capture row W9-MK1, with a member sentence) and draws
// nothing. Tests pass `isPinned` (a predicate, like `broker.js`'s `data.isPinned` and `brokerReport.js`), never a
// second argument to `pinned`; the member door (`memberTradeMarkers`) passes neither.
//
// ⭐ `MARKER_RULE` IS A PRESENTATION RULE (`brokerRules.js::PRESENTATION_RULES`, the one authority
// over its id and capture row), never an emulator rule. The ledger may name it (T1 rail:
// `isLedgerRuleId`), so pinning W9-MK1 is the ledger entry plus the `SCRIPT_ENGINE_VERSION` bump
// (design rule 7) and nothing else.
//
// ⛔ AN INDICATOR HAS NO RECORD AND GETS NO MARKERS: `null`, never a refusal (a sentence about a
// backtest on a chart that ran none would be a sentence about nothing).
//
// ⛔ A MARKER SET IS NEVER SHOWN WITH A FILL MISSING (design rule 1): a record the markers cannot
// read whole (its shape, a fill after `asOfBar`, a fill with no order in the log) refuses whole.
//
// ⭐⭐ W9-T7-F1 — EACH FILL IS FOUND THROUGH THE ORDER LOG'S OWN LINK (`orders[].opened` / `closed`, the
// trades each order opened or closed), never by matching ids and times. Its label is TradingView's text for the
// filled order (`markerLabelOf`, witnessed by MK-LOOK): the comment, else an entry's or exit's id, else
// `Close entry(s) order <id>` / `Close position order`. ⛔ A comment the script computes (never evaluated) is
// not known, and an order kind no capture drew (`strategy.order`, a margin call) is not guessed: the set refuses
// whole by name (`MARKER_UNLABELLED_GUARD`, `MARKER_UNWITNESSED_GUARD`).

import { pinned } from './brokerPins.js'
import { UNPINNED_GUARD, MARKER_RULE, PRESENTATION_RULES } from './brokerRules.js'
import { STRATEGY_WINDOW_HISTORY, runtimeStrategyOf, strategyRecordShapeErrors, exitIdOf } from './strategyRecord.js'
import { toRenderState } from '../objectRenderState.js'
import { MARKER_LOOK, bucketOf, posOf, stackOffsets } from '../tradeMarkerPaint.js'

/** The presentation rule the markers rest on, and the capture row that pins it (design 5.2),
 *  both read from the one table (`brokerRules.js`). */
export { MARKER_RULE }
export const MARKER_CAPTURE = PRESENTATION_RULES[MARKER_RULE].capture
/** The input is not a v1 strategy record the markers can read whole. */
export const MARKER_RECORD_GUARD = 'runtime:strategy-markers-record'
/** Served markers ride the script's own drawings, and this chart is not showing those yet. */
export const MARKER_WITHHELD_GUARD = 'runtime:strategy-markers-withheld'
/** The record does not carry a field every marker needs (the order log, the exit's id): a record from an
 *  engine before W9-T7-F1, which listed both in `unserved`. */
export const MARKER_UNRECORDED_GUARD = 'runtime:strategy-markers-unrecorded'
/** ⭐ W9-T7-F1 — a fill whose label the record does not know (a name TradingView makes up, a computed comment). */
export const MARKER_UNLABELLED_GUARD = 'runtime:strategy-markers-unlabelled'
export const TRADE_MARKERS_SCHEMA = 'uct.strategy-markers/v1'

/** ⭐⭐ THE LOOK, PINNED (MK-LOOK, 2026-12-10): every value is TradingView's own, read off its strategy-orders view
 *  (`../tradeMarkerPaint.js`, which draws with it, and `docs/pine/evidence/2026-12-10-mk-look-markers/EVIDENCE.md`).
 *  ⚰️ Until then each piece was a named hypothesis (`MARKER_LOOK_HYPOTHESES`); the capture contradicted five of
 *  the eight: one label per bar and side (they stack), #F23645 / #9C27B0 (they are #FF1744 / #D500F9), the size
 *  line under the label above the bar (it is on top), the tip at the fill price (it is at the bar's high / low),
 *  and a label size word (the sizes are fixed pixels). */
export { MARKER_LOOK }

const dateOf = (t) => (Number.isFinite(t) ? new Date(t * 1000).toISOString().slice(0, 10) : null)
/** ⭐ The `asOfBar` stamp (design 3.2: shown on the markers and in the report). UTC, and says so:
 *  no record carries the symbol's exchange timezone (`strategyRecord.js`, ruling D2's note). */
export function markerStampOf(asOfBar) {
  const d = dateOf(asOfBar)
  return d ? `trades through the closed bar of ${d} (UTC)` : 'no closed bar was run'
}

const refusal = (guard, sentence, extra, asOfBar) => Object.freeze({
  schema: TRADE_MARKERS_SCHEMA, status: 'refused', guard, sentence, asOfBar: asOfBar ?? null, ...extra,
})

/** The sentence a member reads while W9-MK1 is open. */
export const MARKER_UNPINNED_SENTENCE = 'Trade markers are not drawn: how TradingView draws a strategy\'s '
  + `entry and exit markers (shape, colour, text and placement) has not been measured yet (capture row ${MARKER_CAPTURE}). `
  + 'The script\'s plots are not affected.'

/** ⛔ MEMBER SENTENCES SAY WHAT IS MISSING IN WORDS: the field paths and the raw shape errors
 *  stay on the refusal (`fields`, `errors`) for a reader that diagnoses, never in the sentence. */
export const MARKER_UNRECORDED_SENTENCE = 'Trade markers are not drawn: each marker is labelled with the order '
  + "that filled, and this backtest does not keep a log of its orders yet. The script's plots are not affected."
export const MARKER_RECORD_SENTENCE = "Trade markers are not drawn: this backtest's list of trades could not be read "
  + "in full, and markers are never shown with a trade missing. The script's plots are not affected."
export const MARKER_UNLABELLED_SENTENCE = 'Trade markers are not drawn: each marker is labelled with its order\'s '
  + 'comment or name, and for at least one fill here that label is not known (a name TradingView gives a closing '
  + "order itself, or a comment the script computes). The script's plots are not affected."

export const MARKER_WITHHELD_SENTENCE = "Trade markers are not drawn: they are drawn together with the script's "
  + "own drawings, and this chart is not showing those yet. The script's plots are not affected."

/** ⭐ W9-T12 r2 (N1) — THE OUTCOME EQUALS THE PICTURE. When the layer the served markers ride is
 *  cleared (the host drawings withheld, or a render that failed), the published outcome is this
 *  refusal, never `ok` over an empty pane. An outcome that draws nothing passes through unchanged. */
const drawsAny = (r) => !!r && (r.status === 'ok' || (r.status === 'partial' && r.markers.length > 0))
export function markersWithheldWith(result) {
  if (!drawsAny(result)) return result
  return refusal(MARKER_WITHHELD_GUARD, MARKER_WITHHELD_SENTENCE, {}, result.asOfBar)
}

/** ⭐ MK-LOOK — an order kind TradingView's markers were not captured for (`strategy.order`, a margin call). */
export const MARKER_UNWITNESSED_GUARD = 'runtime:strategy-markers-unwitnessed'
export const MARKER_UNWITNESSED_SENTENCE = 'Trade markers are not drawn: at least one fill here comes from an order '
  + 'kind whose marker has not been measured on TradingView yet (a plain order command, or a margin call). '
  + "The script's plots are not affected."
/** ⭐⭐ MK-LOOK — A TIE: two or more orders filled on ONE bar, on one side, at ONE price. TradingView stacks them in the order it
 *  filled them, the first nearest the bar, and which it fills first was measured AT A BAR'S OPEN (2026-12-11,
 *  `docs/pine/evidence/2026-12-11-mk2-fill-order` S0-S13 and `-mk3-fill-order` S0-S13):
 *    1. a market order first (mk2 S12, S13; mk3 S12, S13);
 *    2. then a stop, then a limit (mk2 S8, S9; mk3 S6-S9, one level);
 *    3. within one kind, the level nearest the price first (mk2 S4, S5; mk3 S0-S5);
 *    4. otherwise the first placed first (mk2 S0-S3, S6, S7, S10; mk3 S10, S11).
 *  And one pair of market orders: a `strategy.close` placed before the opposite entry fills first (40 of 40 bars of
 *  `s1q-q-s1d-close-and-enter-rddt-1d-2026-12-10`, its report's `filledOrders`). ⚠️ INFERRED, NOT SEEN: that capture recorded no
 *  markers, so where its two arrows sit rests on the fill order and on "the first fill is nearest the bar", true of every pair seen.
 *  A tie whose fills in our broker follow those is drawn, in that order (`measuredTie`).
 *  ⛔ NOT MEASURED, SO ITS BAR IS LEFT WITHOUT MARKERS (`status: 'partial'`, this guard, and a sentence with how many bars): a tie
 *  inside a bar or at its close, any other two market orders, a trailing stop, a stop-limit, one command closing several trades.
 *  ⚰️ Until 2026-12-22 any tie refused the whole set: one bar on which a half and the rest were stopped out took every arrow away.
 *  Nothing on another bar reads the tied bar's ORDER: markers stack per bar and side (`stackOffsets`), each label and size is its own
 *  order's. One thing reads its COUNT, TradingView's text switch (`textHiddenAt`, markers in view), so the markers left out go to the
 *  painter as `blank` ones: counted, never drawn. */
export const MARKER_TIE_GUARD = 'runtime:strategy-markers-tie-order'
export const markerTieSentence = (bars) => `Trade markers are left off ${bars} ${bars === 1 ? 'bar' : 'bars'}: two or more orders `
  + 'filled there at the same price, and the order TradingView stacks such markers in has not been measured yet. Every '
  + 'other bar has its markers, and the list of trades in the strategy report has every trade.'

/** What a filled order was, for rules 1-3: `[kind, level]` (0 market, 1 stop, 2 limit), or null for one no capture tied. */
function tieKindOf(o) {
  const lv = (v) => (Number.isFinite(v) ? v : null)
  if (o.kind === 'close' || o.kind === 'close_all') return [0, null]
  if (o.kind === 'entry') {
    const stop = lv(o.stop)
    const limit = lv(o.limit)
    if (stop !== null && limit !== null) return null
    return stop !== null ? [1, stop] : limit !== null ? [2, limit] : [0, null]
  }
  if (o.kind !== 'exit' || !o.legs) return null
  const level = o.leg === 'loss' ? lv(o.legs.loss) : o.leg === 'profit' ? lv(o.legs.profit) : null
  return level === null ? null : [o.leg === 'loss' ? 1 : 2, level]
}

/** In each run of market orders filled on one tick at one price, the buys before the sells, each side in its own order (in place). */
function buysFirst(orders) {
  const market = (o) => (tieKindOf(o) || [])[0] === 0
  for (let i = 0; i < orders.length;) {
    let j = i + 1
    while (j < orders.length && market(orders[i]) && market(orders[j]) && orders[j].fillTime === orders[i].fillTime
      && orders[j].fillTick === orders[i].fillTick && orders[j].fillPrice === orders[i].fillPrice) j += 1
    if (j - i > 1) {
      const run = orders.slice(i, j)
      orders.splice(i, j - i, ...run.filter((o) => o.side === 'buy'), ...run.filter((o) => o.side !== 'buy'))
    }
    i = j
  }
}

/** Do these tied orders, in the order our broker filled them, follow the four measured rules? */
export function measuredTie(orders) {
  return orders.every((b, i) => {
    if (b.fillTick !== 'open' || !Number.isInteger(b.fillSeq)) return false
    if (i === 0) return true
    const a = orders[i - 1]
    const [ka, kb] = [tieKindOf(a), tieKindOf(b)]
    if (!ka || !kb || (a.kind === b.kind && a.id === b.id)) return false
    if (ka[0] !== kb[0]) return ka[0] < kb[0]
    if (ka[0] === 0) return a.kind === 'close' && b.kind === 'entry' && a.n < b.n
    const far = (k) => Math.abs(k[1] - b.fillPrice)
    return ka[1] === kb[1] ? a.n < b.n : far(ka) < far(kb)
  })
}

/** The order kinds whose markers the MK-LOOK captures witness, and the role each is filed under. */
const MARKER_ROLE_OF = Object.freeze({ entry: 'entry', exit: 'exit', close: 'exit', close_all: 'exit' })

/** ⭐ MK-LOOK — the text TradingView shows for a filled order (`filledOrders[].c`, the capture's `label`): its
 *  comment; else an entry's or an exit's own id; `strategy.close` = `Close entry(s) order <id>`, `close_all` =
 *  `Close position order` (both witnessed in mk-look-markers-all and w9-mk1). `null` when the record does not
 *  know it (a comment the script computes). */
export function markerLabelOf(order) {
  if (!order || order.commentRecorded !== true) return null
  if (typeof order.comment === 'string' && order.comment !== '') return order.comment
  if (order.kind === 'entry' || order.kind === 'exit') return typeof order.id === 'string' ? order.id : null
  if (order.kind === 'close') return typeof order.from === 'string' ? `Close entry(s) order ${order.from}` : null
  if (order.kind === 'close_all') return 'Close position order'
  return null
}

/** The signed size as TradingView prints it: the sign always, no thousands separator (`+1500`). */
export const qtyTextOf = (side, qty) => `${side === 'buy' ? '+' : '-'}${String(qty)}`

/**
 * The markers of one run, or why there are none.
 *
 * @param {object|null} record  the run's `strategy` record (`strategyRecord.js`), or null
 * @param {{isPinned?: (rule: string) => boolean}} [opts]  TESTS ONLY: the pin predicate
 * @returns {null | {status: 'refused', guard, sentence, asOfBar, ...}
 *               | {status: 'ok', asOfBar, stamp, markers: Array}
 *               | {status: 'partial', guard, sentence, asOfBar, stamp, markers: Array, tied: {bars, ties, markers}}}
 */
export function tradeMarkersOf(record, opts = {}) {
  if (record === null || record === undefined) return null
  const errs = strategyRecordShapeErrors(record)
  const asOfBar = record && record.window ? record.window.asOfBar : null
  if (errs.length) {
    return refusal(MARKER_RECORD_GUARD, MARKER_RECORD_SENTENCE, { errors: errs.slice() }, asOfBar)
  }
  // ⭐⭐ D1: the look is asked of the committed ledger, at the moment markers are asked for
  const isPinned = typeof opts.isPinned === 'function' ? opts.isPinned : (id) => pinned(id)
  if (!isPinned(MARKER_RULE)) {
    return refusal(UNPINNED_GUARD, MARKER_UNPINNED_SENTENCE, { rule: MARKER_RULE, capture: MARKER_CAPTURE }, asOfBar)
  }
  const unserved = record.unserved || {}
  const missing = ['orders', 'trades.exitId'].filter((k) => Object.prototype.hasOwnProperty.call(unserved, k))
  if (missing.length) {
    return refusal(MARKER_UNRECORDED_GUARD, MARKER_UNRECORDED_SENTENCE,
      { fields: missing, owners: missing.map((k) => unserved[k]) }, asOfBar)
  }
  // ⭐ W9-T7-F1: the order that opened / closed each trade, by the log's own link; each trade's fill must be
  // its order's (time and a price), or the set refuses whole
  const opener = new Map()
  const closer = new Map()
  for (const o of record.orders) {
    for (const n of o.opened) opener.set(n, o)
    for (const n of o.closed) closer.set(n, o)
  }
  const bad = []
  const tradeOf = new Map(record.trades.map((t) => [t.n, t]))
  const check = (role, t, order, time, price) => {
    if (!order || order.status !== 'filled' || order.fillTime !== time || !Number.isFinite(price)) {
      bad.push(`trade ${t.n} ${role} has no filled order`); return
    }
    if (asOfBar === null || time > asOfBar) bad.push(`trade ${t.n} ${role} after asOfBar`)
  }
  for (const t of record.trades) {
    check('entry', t, opener.get(t.n), t.entryTime, t.entryPrice)
    if (!t.open) check('exit', t, closer.get(t.n), t.exitTime, t.exitPrice)
  }
  if (bad.length) {
    return refusal(MARKER_RECORD_GUARD, MARKER_RECORD_SENTENCE, { errors: bad }, asOfBar)
  }
  // ⭐⭐ MK-LOOK: ONE MARKER PER FILLED ORDER (TradingView's `filledOrders`), in fill sequence (bar time, then the
  // order the broker filled them in: `fillSeq`; placement order for a record that does not state it). A reversal is ONE order: one entry marker whose size is what it closed plus what it
  // opened (`Short2` / `-2`). An order split over several trades (a partial exit, a FIFO exit) is one marker.
  const unlabelled = []
  const unwitnessed = []
  const orders = record.orders.filter((o) => o.status === 'filled' && (o.opened.length || o.closed.length))
    .slice().sort((a, b) => (a.fillTime - b.fillTime) || ((a.fillSeq || 0) - (b.fillSeq || 0)) || (a.n - b.n))
  // ⭐⭐ ONE TICK'S BUYS COME BEFORE ITS SELLS in TradingView's list, whatever order the script called them in (hist-check-426, -427, -433,
  // -435 and -441; every pair of market orders at one price in every capture). Stops and limits keep their place, and so does every order
  // of a script run again after a fill (`calc_on_order_fills`: its orders of one price are two passes, s1b-v4-margin-g8)
  if (!(record.settings && record.settings.calc_on_order_fills === true)) buysFirst(orders)
  const markers = []
  for (const o of orders) {
    const role = MARKER_ROLE_OF[o.kind]
    if (!role) { unwitnessed.push(`order ${o.n} (${o.kind})`); continue }
    if (!Number.isFinite(o.fillPrice) || (o.side !== 'buy' && o.side !== 'sell')) {
      bad.push(`order ${o.n} has no fill price or side`); continue
    }
    const label = markerLabelOf(o)
    if (label === null) {
      unlabelled.push(`order ${o.n} (${!o.commentRecorded ? 'a computed comment' : 'no stated name'})`)
      continue
    }
    const trades = [...o.closed, ...o.opened]
    const qty = trades.reduce((s, n) => s + ((tradeOf.get(n) || {}).qty || 0), 0)
    markers.push({
      role, id: o.kind === 'entry' || o.kind === 'exit' ? o.id : exitIdOf(o), kind: o.kind, order: o.n,
      time: o.fillTime, price: o.fillPrice, side: o.side, dir: o.side === 'buy' ? 'long' : 'short',
      bucket: bucketOf(role, o.side), pos: posOf(o.side), qty, qtyText: qtyTextOf(o.side, qty),
      trades: trades.slice().sort((a, b) => a - b), comment: o.comment, label,
    })
  }
  if (bad.length) return refusal(MARKER_RECORD_GUARD, MARKER_RECORD_SENTENCE, { errors: bad }, asOfBar)
  if (unwitnessed.length) return refusal(MARKER_UNWITNESSED_GUARD, MARKER_UNWITNESSED_SENTENCE, { fills: unwitnessed }, asOfBar)
  if (unlabelled.length) return refusal(MARKER_UNLABELLED_GUARD, MARKER_UNLABELLED_SENTENCE, { fills: unlabelled }, asOfBar)
  const groups = new Map()
  const byN = new Map(orders.map((o) => [o.n, o]))
  for (const m of markers) {
    const k = `${m.time}|${m.side}|${m.price}`
    if (groups.has(k)) groups.get(k).push(byN.get(m.order))
    else groups.set(k, [byN.get(m.order)])
  }
  const ties = [...groups.entries()].filter(([, g]) => g.length > 1 && !measuredTie(g))
  const stack = stackOffsets(markers)
  const all = markers.map((m, i) => Object.freeze({ ...m, n: i + 1, stackPx: stack[i], trades: Object.freeze(m.trades) }))
  const whole = { schema: TRADE_MARKERS_SCHEMA, status: 'ok', asOfBar, stamp: markerStampOf(asOfBar), markers: Object.freeze(all) }
  if (!ties.length) return Object.freeze(whole)
  // the bar is left out whole, both sides of it: some of a bar's markers would read as all of them
  const bars = new Set(ties.map(([, g]) => g[0].fillTime))
  return Object.freeze({ ...whole, status: 'partial', guard: MARKER_TIE_GUARD, sentence: markerTieSentence(bars.size),
    markers: Object.freeze(all.filter((m) => !bars.has(m.time))),
    tied: Object.freeze({ bars: bars.size, ties: Object.freeze(ties.map(([k]) => k)), markers: Object.freeze(all.filter((m) => bars.has(m.time))) }) })
}

/** One marker's text, as TradingView reads it top to bottom BELOW a bar: the label, then the signed size. */
export function markerText(m) {
  return `${m.label}\n${m.qtyText}`
}

/**
 * ⭐⭐ THE DRAWING: one object per marker, placed by the chart's one bar clock (`xloc: 'bar_time'`, the
 * generic render state's `label` input, so a marker the chart cannot place is dropped AND counted like any
 * drawing), carrying the marker itself for the MK-LOOK painter (`joinMarkersToState` -> `tradeMarkers`).
 */
export function tradeMarkerObjects(result) {
  if (!drawsAny(result)) return []
  const blank = new Set(result.tied ? result.tied.markers : [])
  return [...result.markers, ...blank].map((m) => ({
    id: `mk:${m.n}`,
    family: 'label',
    marker: m,
    ...(blank.has(m) ? { blank: true } : {}),
    props: {
      x: m.time * 1000,   // `xloc.bar_time` is milliseconds; the record is seconds
      xloc: 'bar_time',
      y: m.price,
      yloc: 'price',
      style: m.side === 'buy' ? 'arrowup' : 'arrowdown',
      color: MARKER_LOOK.colour[m.bucket],
      textcolor: MARKER_LOOK.colour[m.bucket],
      text: markerText(m),
      tooltip: `${result.stamp}`,
    },
  }))
}

/**
 * ⭐ W9-T12 r2 (N2) — served markers JOINED to the host program's render state, as one picture: each marker
 * placed by the generic render state (the one bar clock) and handed to the MK-LOOK painter as the state's
 * `tradeMarkers` (with its bar's high and low: the tip sits 11 px beyond them), its id and its bar appended IN
 * STEP (`liveIds[i]` was born on `createdBars[i]`), and a marker the chart cannot place (no slot, or no bar to
 * anchor to) counted in `dropped` / `unplaced`, so the member's drawing note (`objectRenderNotice.js`) counts it
 * like any dropped drawing.
 *
 * @returns {{state, liveIds: Array, createdBars: Array}} the inputs unchanged when there is nothing to add
 */
export function joinMarkersToState(state, liveIds, createdBars, markLive, { bars, tf, theme } = {}) {
  if (!state || !Array.isArray(markLive) || !markLive.length) return { state, liveIds, createdBars }
  const drawn = markLive.filter((o) => !o.blank)
  const place = (list) => toRenderState(list.map(({ marker: _m, blank: _b, ...o }) => o), { bars, tf, theme })
  const m = place(drawn)
  const barAt = new Map((bars || []).map((b, i) => [b.t, i]))
  const byId = new Map(markLive.map((o) => [o.id, o.marker]))
  const items = []
  const dropped = { ...(m.dropped || {}) }
  const unplaced = { ...(m.unplaced || {}) }
  const placedBar = new Map()
  for (const l of m.labels) {
    const mk = byId.get(l.id)
    const bi = barAt.has(l.x) ? barAt.get(l.x) : null
    const bar = bi === null ? null : bars[bi]
    const hi = bar ? Number(bar.h) : NaN
    const lo = bar ? Number(bar.l) : NaN
    if (!mk || !Number.isFinite(hi) || !Number.isFinite(lo)) {
      dropped.label = (dropped.label || 0) + 1
      unplaced.label = (unplaced.label || 0) + 1
      continue
    }
    placedBar.set(l.id, bi)
    items.push({ id: l.id, x: l.x, bx: l.bx, role: mk.role, side: mk.side, pos: mk.pos, high: hi, low: lo,
      price: mk.price, label: mk.label, qty: mk.qtyText, stackPx: mk.stackPx })
  }
  // a marker left out for its tie: only where it would stand, for the painter's count of the markers in view. Not a dropped drawing
  const blanks = markLive.filter((o) => o.blank)
  if (blanks.length) for (const l of place(blanks).labels) items.push({ id: l.id, x: l.x, bx: l.bx, blank: true })
  const plus = (a, b) => {
    const out = { ...(a || {}) }
    for (const [k, v] of Object.entries(b || {})) out[k] = (Number.isFinite(out[k]) ? out[k] : 0) + v
    return out
  }
  return {
    state: {
      ...state,
      tradeMarkers: (state.tradeMarkers || []).concat(items),
      tradeMarkerBackground: theme && typeof theme.bg === 'string' ? theme.bg : (state.tradeMarkerBackground || null),
      dropped: plus(state.dropped, dropped),
      unplaced: plus(state.unplaced, unplaced),
    },
    liveIds: (liveIds || []).concat(drawn.map((o) => o.id)),
    createdBars: (createdBars || []).concat(drawn.map((o) => (placedBar.has(o.id) ? placedBar.get(o.id) : null))),
  }
}

/** ⭐ The documents that can carry a record: a runtime document stamped with the strategy window
 *  (`memberPaneDefinition.js`, possible only with the broker gate on). Every indicator is false. */
export const drawsTradeMarkers = (def) => !!(def && def.compute && def.compute.kind === 'runtime'
  && def.meta && def.meta.runtimeHistory === STRATEGY_WINDOW_HISTORY)

/** ⭐⭐ THE MEMBER DOOR: the run's record off its column record, asked of the committed ledger.
 *  ⛔ No pin argument, ever: the test-only path is `tradeMarkersOf(record, { isPinned })`. */
export function memberTradeMarkers(cols) {
  return tradeMarkersOf(runtimeStrategyOf(cols))
}

// the published outcome lives beside the other strip stores, so the pane reads it without loading this file
export { publishTradeMarkers, tradeMarkersFor, onTradeMarkersChange, resetTradeMarkers } from '../tradeMarkerNotice.js'

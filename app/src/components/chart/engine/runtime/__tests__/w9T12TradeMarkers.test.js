// app/src/components/chart/engine/runtime/__tests__/w9T12TradeMarkers.test.js
//
// W9-T12 — trade markers from the run's record (`runtime/tradeMarkers.js`).
//
//   1. An indicator has no record and gets no markers (null, never a refusal).
//   2. The member door serves once the committed ledger pins MK-LOOK, and refuses by name when the look is not
//      pinned: `runtime:strategy-unpinned`, rule MK-LOOK, capture W9-MK1, a member sentence, nothing drawn.
//   3. The pinned look on hand-made records: one marker per filled order (long, short, partial exits, pyramiding,
//      same-bar entry + exit, two orders stacked on one bar), each with a control. A REVERSAL (one order closing
//      and opening) is graded on TradingView's own capture (`vendorHarness/mkLookMarkers.test.js`, `Short2` / -2).
//   4. A record the markers cannot read whole refuses whole (never a marker set with a fill missing).
import { describe, it, expect } from 'vitest'

import {
  tradeMarkersOf, tradeMarkerObjects, memberTradeMarkers, drawsTradeMarkers, markerText,
  MARKER_RULE, MARKER_CAPTURE, MARKER_RECORD_GUARD, MARKER_UNRECORDED_GUARD, MARKER_LOOK, markerLabelOf,
  MARKER_UNWITNESSED_GUARD, MARKER_UNWITNESSED_SENTENCE, MARKER_TIE_GUARD, markerTieSentence,
  MARKER_UNPINNED_SENTENCE, MARKER_UNRECORDED_SENTENCE, MARKER_RECORD_SENTENCE,
  publishTradeMarkers, tradeMarkersFor, onTradeMarkersChange, resetTradeMarkers,
  markersWithheldWith, joinMarkersToState, MARKER_WITHHELD_GUARD, MARKER_UNLABELLED_GUARD, MARKER_UNLABELLED_SENTENCE,
} from '../tradeMarkers.js'
import { strategyRecordOf, withStrategyRecord, strategyRecordShapeErrors, STRATEGY_WINDOW_HISTORY, STRATEGY_RECORD_UNSERVED } from '../strategyRecord.js'
import { UNPINNED_GUARD, BROKER_RULE_IDS, PRESENTATION_RULES, MARKER_RULE as RULES_MARKER_RULE } from '../brokerRules.js'
import RESOLVED from '../brokerPins.resolved.json'
import { toRenderState } from '../../objectRenderState.js'
import { orderLogFor } from './orderLogFixture.js'

const DAY = 86400
const T0 = 1714000000
const TIMES = Array.from({ length: 20 }, (_, i) => T0 + i * DAY)
const at = (i) => TIMES[i]
const PIN = { isPinned: (id) => id === MARKER_RULE }
/** the look NOT pinned (the committed ledger pins it since engine 105): a refusal to test the published outcome with */
const UNPIN = { isPinned: () => false }

/** A broker trade (`broker.js::tradeRecord` shape). */
const tr = (id, dir, qty, ei, ep, xi, xp) => ({
  id, dir, qty, exact: true,
  entry: { time: at(ei), price: ep, rule: 'B-MARKET' },
  ...(xi === undefined ? {} : { exit: { time: at(xi), price: xp, rule: 'B-MARKET' } }),
})

const DECL = { version: 5, initialCapital: 100000, defaultQty: 1, pyramiding: 2 }
/** ⭐ W9-T7-F1: the owner tag an engine BEFORE the order log put on the two fields (its `unserved`). */
const LEGACY_OWNER = 'W9-T7-F1 (order log, exitId)'
/** A record as an engine BEFORE W9-T7-F1 built it: the order log and the exit ids unserved, named. */
function rawRecord(trades) {
  const rec = strategyRecordOf({ summary: { record: { trades, orders: orderLogFor(trades), rulesUsed: ['B-MARKET'] } },
    decl: DECL, barTimes: TIMES, historyWindowBars: 5000, confirmed: true })
  rec.orders = null
  for (const t of rec.trades) t.exitId = null
  rec.unserved = { orders: LEGACY_OWNER, ...rec.unserved, 'trades.exitId': LEGACY_OWNER }
  expect(strategyRecordShapeErrors(rec)).toEqual([])
  return rec
}

/** A record with the order log the trades imply (`orderLogFor`): the exit fills by the exit command ids `exits`,
 *  and each fill's comment from `orders` (`ord(id, bar, comment)`). */
function servedRecord(trades, exits, orders) {
  const find = (id, time) => orders.find((o) => o.id === id && o.fillTime === time) || {}
  const rec = strategyRecordOf({ summary: { record: { trades, rulesUsed: ['B-MARKET'],
    orders: orderLogFor(trades, { exitIds: exits,
      entryComments: trades.map((t) => find(t.id, t.entry.time).comment),
      exitComments: trades.map((t, i) => (t.exit ? find(exits[i], t.exit.time).comment : null)) }) } },
  decl: DECL, barTimes: TIMES, historyWindowBars: 5000, confirmed: true })
  expect(strategyRecordShapeErrors(rec)).toEqual([])
  return rec
}
const ord = (id, i, comment = null) => ({ id, status: 'filled', fillTime: at(i), comment })

describe('W9-T12 1 — an indicator gets no markers', () => {
  it('no record: null from the pure function and from the member door', () => {
    expect(tradeMarkersOf(null)).toBe(null)
    expect(tradeMarkersOf(undefined, PIN)).toBe(null)
    expect(memberTradeMarkers({ acc: new Float64Array(3) })).toBe(null)
    expect(tradeMarkerObjects(null)).toEqual([])
  })

  it('only a runtime document stamped with the strategy window draws markers', () => {
    const rt = (h) => ({ compute: { kind: 'runtime' }, meta: h === undefined ? {} : { runtimeHistory: h } })
    expect(drawsTradeMarkers(rt(STRATEGY_WINDOW_HISTORY))).toBe(true)
    expect(drawsTradeMarkers(rt('listing'))).toBe(false)
    expect(drawsTradeMarkers(rt())).toBe(false)
    expect(drawsTradeMarkers({ compute: { kind: 'ast' }, meta: { runtimeHistory: STRATEGY_WINDOW_HISTORY } })).toBe(false)
    expect(drawsTradeMarkers(null)).toBe(false)
  })
})

describe('W9-T12 2 — the member door refuses by name until W9-MK1 is pinned', () => {
  const rec = () => servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)])

  it('⭐ MK-LOOK: the committed ledger pins the look, so the member door serves', () => {
    expect(Object.prototype.hasOwnProperty.call(RESOLVED.rules, MARKER_RULE)).toBe(true)
    const out = memberTradeMarkers(withStrategyRecord({}, rec()))
    expect(out.status).toBe('ok')
    expect(out.markers.map(markerText)).toEqual(['L\n+3', 'XL\n-3'])
  })

  it('with the look NOT pinned the door refuses naming MK-LOOK and W9-MK1, and draws nothing', () => {
    const out = tradeMarkersOf(rec(), { isPinned: () => false })
    expect(out.status).toBe('refused')
    expect(out.guard).toBe(UNPINNED_GUARD)
    expect(out.guard).toBe('runtime:strategy-unpinned')
    expect(out.rule).toBe('MK-LOOK')
    expect(out.capture).toBe('W9-MK1')
    expect(out.sentence).toBe(MARKER_UNPINNED_SENTENCE)
    expect(out.sentence).toMatch(/capture row W9-MK1/)
    expect(out.asOfBar).toBe(at(19))
    expect(tradeMarkerObjects(out)).toEqual([])
  })

  it('⛔ CONTROL — the same record with the look pinned (test path) is served', () => {
    expect(tradeMarkersOf(rec(), PIN).status).toBe('ok')
  })

  it('the refusal is the look, asked FIRST: a record from before the order log still names W9-MK1', () => {
    const out = tradeMarkersOf(rawRecord([tr('L', 1, 1, 2, 10, 5, 12)]), { isPinned: () => false })
    expect(out.capture).toBe(MARKER_CAPTURE)
  })

  it('⭐ W9-T7-F1: the record T11 builds NOW serves the order log and the exit ids (no longer unserved)', () => {
    expect(Object.keys(STRATEGY_RECORD_UNSERVED)).not.toContain('orders')
    expect(Object.keys(STRATEGY_RECORD_UNSERVED)).not.toContain('trades.exitId')
    // and the member door serves it (MK-LOOK pinned in the committed ledger)
    const out = memberTradeMarkers(withStrategyRecord({}, servedRecord([tr('L', 1, 1, 2, 10, 5, 12)], ['XL'], [])))
    expect(out.status).toBe('ok')
  })

  it('with the look pinned, a record from before the order log refuses by name, naming the owner', () => {
    const out = tradeMarkersOf(rawRecord([tr('L', 1, 1, 2, 10, 5, 12)]), PIN)
    expect(out.status).toBe('refused')
    expect(out.guard).toBe(MARKER_UNRECORDED_GUARD)
    expect(out.fields).toEqual(['orders', 'trades.exitId'])
    // the owners are the record's own (its `unserved`), never restated by the markers
    expect(out.owners).toEqual([LEGACY_OWNER, LEGACY_OWNER])
  })

  it('MK-LOOK is a presentation rule, read from the one table in brokerRules.js, never a broker rule', () => {
    expect(BROKER_RULE_IDS).not.toContain(MARKER_RULE)
    expect(MARKER_RULE).toBe(RULES_MARKER_RULE)
    expect(MARKER_CAPTURE).toBe(PRESENTATION_RULES[MARKER_RULE].capture)
  })

  it('member sentences carry no field path and no raw shape error (those stay on the refusal)', () => {
    const fieldPath = /\b[a-z][A-Za-z]*\.[a-z][A-Za-z_]*\b/
    const unrec = tradeMarkersOf(rawRecord([tr('L', 1, 1, 2, 10, 5, 12)]), PIN)
    const bad = tradeMarkersOf({ schema: 'nope' })
    expect(unrec.sentence).toBe(MARKER_UNRECORDED_SENTENCE)
    expect(bad.sentence).toBe(MARKER_RECORD_SENTENCE)
    expect(bad.errors.length).toBeGreaterThan(0)
    for (const sentence of [MARKER_UNPINNED_SENTENCE, MARKER_UNRECORDED_SENTENCE, MARKER_RECORD_SENTENCE]) {
      expect(sentence).not.toMatch(fieldPath)
      expect(sentence).not.toMatch(/exitId|window\.|trades\.|trades\[/)
    }
    // CONTROL: the pattern does catch the shapes the first cut put in a sentence
    expect('does not carry orders and trades.exitId yet').toMatch(fieldPath)
    expect('(window.startDate, schema)').toMatch(fieldPath)
  })
})

const ok = (rec) => {
  const out = tradeMarkersOf(rec, PIN)
  expect(out.status, JSON.stringify(out)).toBe('ok')
  return out
}
const brief = (out) => out.markers.map((m) => [m.role, m.side, m.id, m.time, m.price, m.qty, m.trades.join('+')])

describe('W9-T12 3 — the pinned look on hand-made records (one marker per filled order)', () => {
  it('a long round trip: an entry buy below the bar, an exit (a sell) above it', () => {
    const out = ok(servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)]))
    expect(brief(out)).toEqual([
      ['entry', 'buy', 'L', at(2), 10, 3, '1'],
      ['exit', 'sell', 'XL', at(5), 12, 3, '1'],
    ])
    expect(out.markers.map((m) => [m.bucket, m.pos, m.qtyText, m.stackPx])).toEqual([
      ['entryBuy', 'lower', '+3', 0],
      ['exit', 'upper', '-3', 0],
    ])
    const objs = tradeMarkerObjects(out)
    expect(objs.map((o) => [o.props.x, o.props.y, o.props.style, o.props.text, o.props.color])).toEqual([
      [at(2) * 1000, 10, 'arrowup', 'L\n+3', '#2962FF'],
      [at(5) * 1000, 12, 'arrowdown', 'XL\n-3', '#D500F9'],
    ])
  })

  it('a short round trip: an entry sell (#FF1744) above the bar, an exit buy (#D500F9, every exit) below it', () => {
    const out = ok(servedRecord([tr('S', -1, 2, 3, 20, 7, 18)], ['XS'], [ord('S', 3), ord('XS', 7)]))
    expect(brief(out)).toEqual([
      ['entry', 'sell', 'S', at(3), 20, 2, '1'],
      ['exit', 'buy', 'XS', at(7), 18, 2, '1'],
    ])
    expect(tradeMarkerObjects(out).map((o) => [o.props.style, o.props.text, o.props.color])).toEqual([
      ['arrowdown', 'S\n-2', '#FF1744'],
      ['arrowup', 'XS\n+2', '#D500F9'],
    ])
  })

  it('partial exits: one entry order split over two trades is ONE entry marker with the summed size', () => {
    const out = ok(servedRecord([tr('L', 1, 2, 2, 10, 4, 11), tr('L', 1, 1, 2, 10, 6, 13)], ['X1', 'X2'],
      [ord('L', 2), ord('X1', 4), ord('X2', 6)]))
    expect(brief(out)).toEqual([
      ['entry', 'buy', 'L', at(2), 10, 3, '1+2'],
      ['exit', 'sell', 'X1', at(4), 11, 2, '1'],
      ['exit', 'sell', 'X2', at(6), 13, 1, '2'],
    ])
  })

  it('⛔ CONTROL — two entries with the same id on DIFFERENT bars (pyramiding) stay two markers', () => {
    const out = ok(servedRecord([tr('L', 1, 1, 2, 10, 6, 13), tr('L', 1, 1, 3, 10.5, 6, 13)], ['X', 'X'],
      [ord('L', 2), ord('L', 3), ord('X', 6)]))
    expect(brief(out)).toEqual([
      ['entry', 'buy', 'L', at(2), 10, 1, '1'],
      ['entry', 'buy', 'L', at(3), 10.5, 1, '2'],
      ['exit', 'sell', 'X', at(6), 13, 2, '1+2'],
    ])
  })

  it('same-bar entry and exit: opposite sides of one bar, so neither stacks on the other', () => {
    const out = ok(servedRecord([tr('L', 1, 1, 4, 10, 4, 10.8)], ['XL'], [ord('L', 4), ord('XL', 4)]))
    expect(out.markers.map((m) => [m.role, m.pos, m.time, m.stackPx]).sort()).toEqual([
      ['entry', 'lower', at(4), 0],
      ['exit', 'upper', at(4), 0],
    ])
  })

  it('⭐ two orders on one bar and side STACK, each pushed out by the heights before it (61 px for an exit)', () => {
    // two longs closed on bar 6 by two exits of different ids (the capture's XA / XB): sells above the bar
    const out = ok(servedRecord([tr('A', 1, 1, 2, 10, 6, 13), tr('B', 1, 1, 3, 11, 6, 13.5)], ['XA', 'XB'],
      [ord('A', 2), ord('B', 3), ord('XA', 6), ord('XB', 6)]))
    const ex = out.markers.filter((m) => m.role === 'exit')
    expect(ex.map((m) => [m.label, m.pos, m.stackPx])).toEqual([['XA', 'upper', 0], ['XB', 'upper', -61]])
    // two entries on one bar below it: an entry has no base bar, so 59
    const en = ok(servedRecord([tr('A', 1, 1, 2, 10, 6, 13), tr('B', 1, 1, 2, 10.5, 7, 13)], ['XA', 'XB'],
      [ord('A', 2), ord('B', 2), ord('XA', 6), ord('XB', 7)])).markers.filter((m) => m.role === 'entry')
    expect(en.map((m) => [m.label, m.stackPx])).toEqual([['A', 0], ['B', 59]])
  })

  it('⭐⛔ an unmeasured tie leaves ITS bar without markers, both sides, and every other bar whole', () => {
    // bar 6: two sells at 13 whose fill order is not recorded, and a buy at 11 on the same bar; bars 2, 3 and 8 around it
    const out = tradeMarkersOf(servedRecord([tr('A', 1, 1, 2, 10, 6, 13), tr('B', 1, 1, 3, 11, 6, 13), tr('C', 1, 1, 6, 11, 8, 14)], ['XA', 'XB', 'XC'],
      [ord('A', 2), ord('B', 3), ord('XA', 6), ord('XB', 6), ord('C', 6), ord('XC', 8)]), PIN)
    expect([out.status, out.guard, out.sentence]).toEqual(['partial', MARKER_TIE_GUARD, markerTieSentence(1)])
    expect(out.tied.ties).toEqual([`${at(6)}|sell|13`])
    expect(out.markers.map((m) => [m.label, m.time, m.stackPx])).toEqual([['A', at(2), 0], ['B', at(3), 0], ['XC', at(8), 0]])
    expect(out.tied.markers.map((m) => m.label).sort()).toEqual(['C', 'XA', 'XB'])
    expect(markerTieSentence(1)).toMatch(/left off 1 bar: /)
    expect(markerTieSentence(2)).toMatch(/left off 2 bars: /)
    expect(markerTieSentence(2)).not.toMatch(/\b[a-z][A-Za-z]*\.[a-z][A-Za-z_]*\b/)
    // the ones left out go to the layer as blank: counted by the text switch, never drawn, never reported as dropped
    const objs = tradeMarkerObjects(out)
    expect(objs.filter((o) => o.blank).length).toBe(3)
    const bars = TIMES.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 }))
    const j = joinMarkersToState({ labels: [], dropped: {}, unplaced: {} }, [], [], objs, { bars, tf: 'D' })
    expect(j.state.tradeMarkers.filter((i) => i.blank).map((i) => i.x)).toEqual([at(6), at(6), at(6)])
    expect(j.state.tradeMarkers.filter((i) => !i.blank).length).toBe(3)
    expect([j.liveIds.length, j.createdBars.length, j.state.dropped.label]).toEqual([3, 3, 0])
    // the picture being withheld wins over a partial set too; one with nothing left to draw passes through
    expect(markersWithheldWith(out).guard).toBe(MARKER_WITHHELD_GUARD)
  })

  it('an open trade has its entry marker and no exit marker', () => {
    const out = ok(servedRecord([tr('L', 1, 1, 2, 10)], [null], [ord('L', 2)]))
    expect(brief(out)).toEqual([['entry', 'buy', 'L', at(2), 10, 1, '1']])
  })

  it('an order\'s comment replaces its id in the text; ⛔ CONTROL: an empty comment does not', () => {
    const out = ok(servedRecord([tr('L', 1, 1, 2, 10, 5, 12)], ['XL'], [ord('L', 2, 'go long'), ord('XL', 5, '')]))
    expect(out.markers.map(markerText)).toEqual(['go long\n+1', 'XL\n-1'])
  })

  it('the render objects place every marker on its bar (the one bar clock); the painter anchors it to the bar', () => {
    const out = ok(servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)]))
    const bars = TIMES.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 }))
    const rs = toRenderState(tradeMarkerObjects(out).map(({ marker: _m, ...o }) => o), { bars, tf: 'D' })
    expect(rs.labels.map((l) => [l.x, l.y])).toEqual([[at(2), 10], [at(5), 12]])
    expect(rs.dropped.label).toBe(0)
  })

  it('the result carries the asOfBar stamp', () => {
    const out = ok(servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)]))
    expect(out.asOfBar).toBe(at(19))
    expect(out.stamp).toBe(`trades through the closed bar of ${new Date(at(19) * 1000).toISOString().slice(0, 10)} (UTC)`)
  })

  it('every colour the drawing uses is the pinned look\'s (MARKER_LOOK, read off TradingView\'s palette)', () => {
    const out = ok(servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)]))
    const [o, x] = tradeMarkerObjects(out)
    expect(o.props.color).toBe(MARKER_LOOK.colour.entryBuy)
    expect(x.props.color).toBe(MARKER_LOOK.colour.exit)
    expect(o.props).not.toHaveProperty('size')
  })
})

describe('W9-T12 4 — a record the markers cannot read whole refuses whole', () => {
  it('a fill with no filled order in the log (the one shape check says so)', () => {
    const rec = servedRecord([tr('L', 1, 1, 2, 10, 5, 12)], ['XL'], [ord('L', 2)])
    rec.orders.find((o) => o.closed.includes(1)).closed = []
    const out = tradeMarkersOf(rec, PIN)
    expect(out.status).toBe('refused')
    expect(out.guard).toBe(MARKER_RECORD_GUARD)
    expect(out.errors).toEqual(['trades[0] has no closing order', 'trades[0].exitId'])
  })

  it('a fill after asOfBar', () => {
    const rec = servedRecord([tr('L', 1, 1, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)])
    rec.window.asOfBar = at(4)
    const out = tradeMarkersOf(rec, PIN)
    expect(out.guard).toBe(MARKER_RECORD_GUARD)
    expect(out.errors).toEqual(['trade 1 exit after asOfBar'])
  })

  it('a record that is not v1, refused before the pin is asked', () => {
    const out = tradeMarkersOf({ schema: 'nope' }, { isPinned: () => { throw new Error('asked') } })
    expect(out.guard).toBe(MARKER_RECORD_GUARD)
  })
})

describe('W9-T12 5 the published outcome (review F2, F3)', () => {
  const rec = () => servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)])

  it('is scoped by binder: one instance id in two scopes holds two outcomes; clearing one keeps the other', () => {
    resetTradeMarkers()
    const a = tradeMarkersOf(rec(), PIN)
    const b = tradeMarkersOf(rec(), UNPIN)
    publishTradeMarkers('i1', a, 'A')
    publishTradeMarkers('i1', b, 'B')
    expect(tradeMarkersFor('i1', 'A').status).toBe('ok')
    expect(tradeMarkersFor('i1', 'B').status).toBe('refused')
    expect(tradeMarkersFor('i1')).toBe(null)
    publishTradeMarkers('i1', null, 'B')
    expect(tradeMarkersFor('i1', 'B')).toBe(null)
    expect(tradeMarkersFor('i1', 'A').status).toBe('ok')
    resetTradeMarkers()
  })

  it('emits only when the outcome changes BY VALUE (a fresh equal object each sync emits nothing)', () => {
    resetTradeMarkers()
    const seen = []
    onTradeMarkersChange((id, scope) => seen.push(`${scope}:${id}`))
    publishTradeMarkers('i1', tradeMarkersOf(rec(), PIN), 'A')
    publishTradeMarkers('i1', tradeMarkersOf(rec(), PIN), 'A')   // equal by value, a new object
    publishTradeMarkers('i1', tradeMarkersOf(rec(), PIN), 'A')
    expect(seen).toEqual(['A:i1'])
    // CONTROL: a different outcome emits, and so does a clear; a second clear does not
    publishTradeMarkers('i1', tradeMarkersOf(rec(), UNPIN), 'A')
    publishTradeMarkers('i1', null, 'A')
    publishTradeMarkers('i1', null, 'A')
    expect(seen).toEqual(['A:i1', 'A:i1', 'A:i1'])
    resetTradeMarkers()
  })
})

describe('W9-T12 r2 helpers', () => {
  const rec = () => servedRecord([tr('L', 1, 3, 2, 10, 5, 12)], ['XL'], [ord('L', 2), ord('XL', 5)])

  it('N1: markersWithheldWith turns ok into the named refusal and passes anything else through', () => {
    const ok = tradeMarkersOf(rec(), PIN)
    const w = markersWithheldWith(ok)
    expect(w.status).toBe('refused')
    expect(w.guard).toBe(MARKER_WITHHELD_GUARD)
    expect(w.asOfBar).toBe(ok.asOfBar)
    const refused = tradeMarkersOf(rec(), UNPIN)
    expect(markersWithheldWith(refused)).toBe(refused)
    expect(markersWithheldWith(null)).toBe(null)
  })

  it('N2: joined state keeps ids and bars in step, and an unplaceable marker is dropped AND counted', () => {
    // date-keyed daily bars from bar 4 on: the entry fill (bar 2) has no bar here, the exit (bar 5) does
    const wbars = TIMES.slice(4).map((t) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o: 1, h: 2, l: 0.5, c: 1.5, v: 1 }))
    const objs = tradeMarkerObjects(tradeMarkersOf(rec(), PIN))
    const host = { lines: [{ id: 1 }], labels: [], boxes: [], tables: [], fills: [],
      dropped: { line: 0, label: 0 }, unplaced: { line: 0, label: 0 }, counts: { line: 1, label: 0 } }
    const j = joinMarkersToState(host, [1], [0], objs, { bars: wbars, tf: 'D', theme: { fg: '#000000', bg: '#FFFFFF' } })
    expect(j.liveIds).toEqual([1, ...objs.map((o) => o.id)])
    expect(j.createdBars.length).toBe(j.liveIds.length)
    expect(j.createdBars[1]).toBe(null)
    // ⭐ MK-LOOK: markers are the painter's own list, never labels; each carries its bar's high and low
    expect(j.state.labels).toEqual([])
    expect(j.state.tradeMarkers.map((m) => [m.role, m.pos, m.high, m.low, m.price, m.label, m.qty, m.stackPx]))
      .toEqual([['exit', 'upper', 2, 0.5, 12, 'XL', '-3', 0]])
    expect(j.state.tradeMarkerBackground).toBe('#FFFFFF')
    expect(j.state.dropped.label).toBe(1)
    expect(j.state.unplaced.label).toBe(1)
    expect(j.state.counts).toEqual(host.counts)
    expect(j.state.lines).toBe(host.lines)
    // CONTROL: nothing to add returns the inputs untouched
    expect(joinMarkersToState(host, [1], [0], [], {}).state).toBe(host)
  })
})

describe('W9-T7-F1 — a fill is labelled from the ORDER LOG, or the set refuses by name', () => {
  const close = (comment) => servedRecord([tr('L', 1, 2, 2, 10, 5, 12)], [null], [ord('L', 2), ...(comment ? [{ id: null, fillTime: at(5), comment }] : [])])

  it('an exit closed by strategy.close WITH a comment is labelled by the comment (R6: shown instead of the generated id)', () => {
    // orderLogFor names a close's comment by its exitComments; give it directly
    const rec = strategyRecordOf({ summary: { record: { trades: [tr('L', 1, 2, 2, 10, 5, 12)], rulesUsed: ['B-MARKET'],
      orders: orderLogFor([tr('L', 1, 2, 2, 10, 5, 12)], { exitComments: ['flat'] }) } },
    decl: DECL, barTimes: TIMES, historyWindowBars: 5000, confirmed: true })
    expect(rec.trades[0].exitId).toBe(null)
    const out = ok(rec)
    expect(out.markers.map(markerText)).toEqual(['L\n+2', 'flat\n-2'])
  })

  it('⭐ MK-LOOK: an exit closed by strategy.close with NO comment reads `Close entry(s) order <id>` (witnessed)', () => {
    const out = ok(close(null))
    expect(out.markers.map(markerText)).toEqual(['L\n+2', 'Close entry(s) order L\n-2'])
  })

  it('⭐ MK-LOOK: close_all reads `Close position order`; ⛔ strategy.order / a margin call are refused by name', () => {
    const rec = close(null)
    const x = rec.orders.find((o) => o.kind === 'close')
    expect(markerLabelOf({ ...x, kind: 'close_all' })).toBe('Close position order')
    // a kind no MK-LOOK capture drew has no label of ours, and the set's guard names it (the record's own shape
    // check refuses such a hand-edited log first, so the guard is asked of the label table here)
    for (const kind of ['order', 'margin_call']) expect(markerLabelOf({ ...x, kind, comment: null }), kind).toBe(null)
    expect(MARKER_UNWITNESSED_GUARD).toBe('runtime:strategy-markers-unwitnessed')
    expect(MARKER_UNWITNESSED_SENTENCE).not.toMatch(/\b[a-z][A-Za-z]*\.[a-z][A-Za-z_]*\b/)
  })

  it('⛔ a comment the script computes (not recorded) is never guessed: refused whole, by name', () => {
    const rec = servedRecord([tr('L', 1, 2, 2, 10, 5, 12)], ['XL'], [])
    const entry = rec.orders.find((o) => o.opened.includes(1))
    entry.commentRecorded = false
    const out = tradeMarkersOf(rec, PIN)
    expect(out.guard).toBe(MARKER_UNLABELLED_GUARD)
    expect(out.fills).toEqual(['order 1 (a computed comment)'])
    // CONTROL: the same record recorded is served
    entry.commentRecorded = true
    expect(tradeMarkersOf(rec, PIN).status).toBe('ok')
  })

  it('the unlabelled sentence names no field path', () => {
    expect(MARKER_UNLABELLED_SENTENCE).not.toMatch(/\b[a-z][A-Za-z]*\.[a-z][A-Za-z_]*\b/)
  })
})

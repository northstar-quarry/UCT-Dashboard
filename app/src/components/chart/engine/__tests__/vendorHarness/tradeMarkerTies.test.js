// app/src/components/chart/engine/__tests__/vendorHarness/tradeMarkerTies.test.js
//
// ⭐⭐ TWO FILLS ON ONE BAR AT ONE PRICE: WHICH ARROW SITS NEAREST THE BAR. (2026-12-22)
//
// TradingView stacks a bar's markers in the order it filled them. Two captures of ours asked it which of two orders that is, at a
// bar's open (`docs/pine/evidence/2026-12-11-mk2-fill-order`, `-mk3-fill-order`): 14 scenarios each, scenario n filling at the open of
// bar 34 + 12n. Every pair of both is rebuilt here as the broker's record, in TradingView's own fill order, and must be drawn; mk2's
// recorded markers grade it whole (label, size, side, stacking offset). ⛔ And the same pair filled the other way round is an order
// TradingView does not use, so it is left out: the rule is measured from both sides.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HARNESS_DIR } from './harness'
import { runOurBroker, gradeMarkersOf } from './strategyHarness.js'
import { tradeMarkersOf, measuredTie, MARKER_TIE_GUARD } from '../../runtime/tradeMarkers.js'
import { paintTradeMarkers } from '../../tradeMarkerPaint.js'
import { strategyRecordOf } from '../../runtime/strategyRecord.js'

const load = (id) => JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `${id}.json`), 'utf8'))
const PIN = { isPinned: () => true }
const lim = (id, limit) => ({ id, limit })
const stp = (id, stop) => ({ id, stop })
const entry = (id, limit) => ({ id, limit: limit === undefined ? null : limit, kind: 'entry' })
const close = () => ({ id: null, kind: 'close' })

/** Each scenario: what it proves, and its two orders AS PLACED (the script's own lines). */
const MK2 = [
  ['S0 one level: A placed first', [lim('A', 1), lim('B', 1)]],
  ['S1 one level: B placed first, against the ids', [lim('B', 1), lim('A', 1)]],
  ['S2 one level: the smaller size placed first', [lim('A', 1), lim('B', 1)]],
  ['S3 one level: the larger size placed first', [lim('A', 1), lim('B', 1)]],
  ['S4 two levels: the nearer placed last', [lim('A', 1), lim('B', 2)]],
  ['S5 two levels: the nearer placed first', [lim('A', 2), lim('B', 1)]],
  ['S6 a bracket placed last', [lim('A', 1), lim('B', 1)]],
  ['S7 a bracket placed first', [lim('A', 1), lim('B', 1)]],
  ['S8 a stop placed before a limit', [stp('A', 1e6), lim('B', 1)]],
  ['S9 a stop placed after a limit', [lim('A', 1), stp('B', 1e6)]],
  ['S10 qty_percent 50 and 100', [lim('A', 1), lim('B', 1)]],
]
const MK3 = [
  ['S0 buy limits: the nearer placed first', [lim('A', 1e6), lim('B', 2e6)]],
  ['S1 buy limits: the nearer placed last', [lim('A', 2e6), lim('B', 1e6)]],
  ['S2 buy stops: the nearer placed last', [stp('A', 1), stp('B', 2)]],
  ['S3 buy stops: the nearer placed first', [stp('A', 2), stp('B', 1)]],
  ['S4 sell stops: the nearer placed first', [stp('A', 1e6), stp('B', 2e6)]],
  ['S5 sell stops: the nearer placed last', [stp('A', 2e6), stp('B', 1e6)]],
  ['S6 one level, sell: the stop placed last', [lim('A', 56.5), stp('B', 56.5)]],
  ['S7 one level, sell: the stop placed first', [stp('A', 57.52), lim('B', 57.52)]],
  ['S8 one level, buy: the stop placed last', [lim('A', 69), stp('B', 69)]],
  ['S9 one level, buy: the stop placed first', [stp('A', 73.75), lim('B', 73.75)]],
  ['S10 an exit, then an entry, both limits', [lim('A', 1), entry('S10', 1)]],
  null, // S11: the entry reverses the position alone, one order
  ['S12 a market close placed before a limit exit', [close(), lim('A', 1)]],
  ['S13 a market close placed after a limit exit', [lim('A', 1), close()]],
]

/** The capture's fills of scenario n, in TradingView's order: the opening order, then what filled on bar 34 + 12n. */
function fillsOf(cap, n) {
  const all = cap.provenance.report.tree.filledOrders
  const open = cap.bars.rows[34 + 12 * n][1]
  const at = all.findIndex((o) => o.e && new RegExp(`^[LP]${n}$`).test(o.id))
  const rest = []
  for (let i = at + 1; i < all.length && !/^[LP]\d+$/.test(all[i].id) && all[i].p === open; i += 1) rest.push(all[i])
  return { first: all[at], pair: rest }
}

/** One scenario's record: rows in placement order, fills numbered in the order given. */
function recordOf(cap, scenarios, { swap = false, tick = 'open' } = {}) {
  const rows = []; const trades = []; const openLeft = []
  let seq = 0
  const row = (o) => { rows.push({ n: rows.length + 1, from: null, type: 'market', qty: null, qtyPercent: null, limit: null, stop: null, legs: null, oca: null,
    comment: null, commentRecorded: true, legComments: null, modifiedTime: null, triggerTime: null, status: 'filled', why: null, endTime: null,
    rule: 'B-GAP', leg: null, opened: [], closed: [], fillTick: tick, ...o }); return rows[rows.length - 1] }
  for (const [n, sc] of scenarios.entries()) {
    if (!sc) continue
    const { first, pair } = fillsOf(cap, n)
    const [t1, t2] = [cap.bars.rows[31 + 12 * n][0], cap.bars.rows[34 + 12 * n][0]]
    const dir = first.b ? 1 : -1
    const at = (time, price, qty) => ({ placedTime: time, fillTime: time, fillPrice: price, fillQty: qty })
    const L = row({ kind: 'entry', id: first.id, side: first.b ? 'buy' : 'sell', ...at(t1, first.p, first.q), fillSeq: (seq += 1), fillTick: 'open' })
    const placed = sc[1].map((o) => row({ kind: o.kind || 'exit', id: o.id, from: o.kind === 'close' ? first.id : null, side: dir > 0 ? 'sell' : 'buy',
      ...(o.kind === 'entry' ? { limit: o.limit } : {}), ...at(t2, pair[0].p, 1),
      ...(o.kind ? {} : { leg: o.stop !== undefined ? 'loss' : 'profit', legs: { profit: o.limit ?? null, loss: o.stop ?? null, trailing: null } }) }))
    expect(pair.length).toBe(2)
    for (const f of swap ? pair.slice().reverse() : pair) {
      const r = placed.find((x) => (x.id === null ? /^Close entry/.test(f.c) : x.id === f.id))
      expect(r, `${sc[0]}: ${f.id}`).toBeTruthy()
      r.fillSeq = (seq += 1); r.fillQty = f.q
      const t = { id: r.kind === 'entry' ? r.id : first.id, dir: r.kind === 'entry' ? -dir : dir, qty: f.q, exact: true,
        entry: r.kind === 'entry' ? { time: t2, price: f.p, rule: 'B-GAP' } : { time: t1, price: first.p, rule: 'B-MARKET' } }
      if (r.kind === 'entry') openLeft.push([t, r]); else { t.exit = { time: t2, price: f.p, rule: 'B-GAP' }; trades.push([t, L, r]) }
    }
  }
  trades.forEach(([, L, r], i) => { L.opened.push(i); r.closed.push(i) })
  openLeft.forEach(([, r], i) => r.opened.push(trades.length + i))
  return strategyRecordOf({ summary: { record: { trades: [...trades, ...openLeft].map(([t]) => t), orders: rows, rulesUsed: [] } }, decl: { version: 6 },
    barTimes: cap.bars.rows.map((b) => b[0]), historyWindowBars: cap.bars.rows.length, confirmed: true })
}
const one = (list, n) => list.map((s, i) => (i === n ? s : null))

describe('a tie at a bar\'s open is drawn in the order TradingView filled it', () => {
  const mk2 = load('mk2-fill-order-rddt-1d-2026-12-11')
  const mk3 = load('mk3-fill-order-rddt-1d-2026-12-11')

  it('mk2: all 33 markers of its eleven tied scenarios, as TradingView recorded them (label, size, side, offset)', () => {
    const got = tradeMarkersOf(recordOf(mk2, MK2), PIN)
    expect(got.status).toBe('ok')
    const last = mk2.bars.rows[34 + 12 * 10][0]
    // S10's rest and the later scenarios are other orders: the eleven scenarios are the capture's first 33 markers
    const want = { ...mk2.provenance.markers, markers: mk2.provenance.markers.markers.filter((m) => m.time <= last) }
    expect(want.markers.length).toBe(33)
    expect(gradeMarkersOf(want, got)).toEqual({ equal: true, n: 33, first: null })
    expect(got.markers.filter((m) => Math.abs(m.stackPx + 61) < 1e-6).length).toBe(11)
  })

  for (const [name, cap, list] of [['mk2', mk2, MK2], ['mk3', mk3, MK3]]) {
    for (const [n, sc] of list.entries()) {
      if (!sc) continue
      it(`${name} ${sc[0]}`, () => {
        const got = tradeMarkersOf(recordOf(cap, one(list, n)), PIN)
        const pair = got.markers.slice(1)
        expect([got.status, pair.length]).toEqual(['ok', 2])
        expect(pair.map((m) => m.label)).toEqual(fillsOf(cap, n).pair.map((f) => f.c))
        expect(pair[0].stackPx).toBe(0)
        expect(Math.abs(pair[1].stackPx)).toBe(61)
        // ⛔ the other way round is not TradingView's order, so the bar is left out
        const other = tradeMarkersOf(recordOf(cap, one(list, n), { swap: true }), PIN)
        expect([other.status, other.guard, other.markers.length, other.tied.markers.length]).toEqual(['partial', MARKER_TIE_GUARD, 1, 2])
      })
    }
  }

  it('⛔ the same pairs inside a bar, or at its close, are not measured: only that bar is left out', () => {
    for (const tick of ['path', 'poc', 'vertex', 'now']) {
      const got = tradeMarkersOf(recordOf(mk2, one(MK2, 0), { tick }), PIN)
      expect([tick, got.status, got.tied.bars, got.markers.map((m) => m.label)]).toEqual([tick, 'partial', 1, ['L0']])
    }
  })

  it('⛔ not measured either: two other market orders, a trailing stop, a stop-limit, one command on two trades, a record with no fill order', () => {
    const o = (n, x) => ({ n, kind: 'exit', id: `X${n}`, leg: 'profit', legs: { profit: 1, loss: null, trailing: null }, fillPrice: 10, fillTick: 'open', fillSeq: n, ...x })
    expect(measuredTie([o(1), o(2)])).toBe(true)   // CONTROL
    const close1 = (n) => o(n, { kind: 'close', id: null, leg: null, legs: null })
    const enter = (n) => o(n, { kind: 'entry', id: `S${n}`, leg: null, legs: null, limit: null, stop: null })
    expect(measuredTie([close1(1), enter(2)])).toBe(true)   // the one measured pair (below)
    expect(measuredTie([close1(2), enter(1)])).toBe(false)  // the entry placed first
    expect(measuredTie([enter(1), close1(2)])).toBe(false)
    expect(measuredTie([enter(1), enter(2)])).toBe(false)
    expect(measuredTie([o(1, { kind: 'close_all', id: null, leg: null, legs: null }), enter(2)])).toBe(false)
    expect(measuredTie([o(1), o(2, { leg: 'trailing' })])).toBe(false)
    expect(measuredTie([o(1), o(2, { kind: 'entry', limit: 1, stop: 1 })])).toBe(false)
    expect(measuredTie([o(1, { kind: 'entry', limit: 1, stop: 1 }), o(2)])).toBe(false)   // read as a stop it would come before the limit
    expect(measuredTie([o(1), o(2, { id: 'X1' })])).toBe(false)
    expect(measuredTie([o(1), o(2, { fillSeq: null })])).toBe(false)
    // three in a row: every neighbour must follow the rules
    expect(measuredTie([o(1), o(2), o(3)])).toBe(true)
    expect(measuredTie([o(1), o(3), o(2)])).toBe(false)
  })
})

describe('the markers left out still count where TradingView counts them', () => {
  // `textHiddenAt`: 41 markers in view at bar spacing 2.5 on a 637 px pane hide the text; the same pane with fewer shows it
  const ctx = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: (t, k, v) => { t[k] = v; return true } })
  const at = (n, blank) => (blank ? { id: `b${n}`, x: n, blank: true }
    : { id: `m${n}`, x: n, role: 'entry', side: 'buy', pos: 'lower', high: 2, low: 1, price: 1, label: 'L', qty: '+1', stackPx: 0 })
  const paint = (items) => paintTradeMarkers(ctx(), items, { place: (it) => it.x, priceToY: () => 50, barSpacing: 2.5, paneWidth: 637, background: '#FFFFFF' })
  it('blank ones are counted, never drawn, never reported as skipped', () => {
    const seen = Array.from({ length: 5 }, (_, i) => at(i, false))
    expect(paint(seen).textShown).toBe(true)
    const full = paint([...seen, ...Array.from({ length: 36 }, (_, i) => at(10 + i, true))])
    expect([full.textShown, full.drawn, full.skipped]).toEqual([false, 5, 0])
    // ⛔ CONTROL: out of view they do not count
    expect(paint([...seen, ...Array.from({ length: 36 }, (_, i) => at(1000 + i, true))]).textShown).toBe(true)
  })
})

describe('the broker\'s own run', () => {
  it('s1q close-and-enter: on all 40 tied bars TradingView filled the close, then the entry, and so do our markers', () => {
    // ⚠️ THE FILL ORDER IS MEASURED (the report's own list); THE ARROWS ARE INFERRED from it and from "the first fill sits nearest the
    // bar", which held on every pair mk2 recorded. This capture's markers were not recorded, so nobody has seen these two arrows.
    const cap = load('s1q-q-s1d-close-and-enter-rddt-1d-2026-12-10')
    expect(cap.provenance.markers.status).toBe('refused')
    const fo = cap.provenance.report.tree.filledOrders
    const theirs = fo.filter((o, i) => i && o.e && !fo[i - 1].e && o.tm === fo[i - 1].tm && o.p === fo[i - 1].p && o.b === fo[i - 1].b)
    expect(theirs.length).toBe(40)
    const got = tradeMarkersOf(runOurBroker(cap).record, PIN)
    expect(got.status).toBe('ok')
    const tied = got.markers.flatMap((b, i) => { const a = got.markers[i - 1]
      return a && a.time === b.time && a.side === b.side && a.price === b.price ? [[a.role, a.stackPx, b.role, Math.abs(b.stackPx), b.label, b.price]] : [] })
    expect(tied).toEqual(theirs.map((o) => ['exit', 0, 'entry', 61, o.c, o.p]))
  })

  it('w9-x2-partial: P2, placed last and nearest the open, fills first and sits nearest the bar; no arrow is left out', () => {
    const cap = load('w9-x2-partial-rddt-1d-2026-11-15')
    const r = runOurBroker(cap)
    expect(r.ok).toBe(true)
    const got = tradeMarkersOf(r.record, PIN)
    const tied = got.markers.filter((m) => m.time === cap.bars.rows.find((b) => b[1] === 118.76)[0] && m.side === 'sell')
    expect(tied.map((m) => [m.label, m.stackPx])).toEqual([['P2', 0], ['P1', -61]])
  })
})

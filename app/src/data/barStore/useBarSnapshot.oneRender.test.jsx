// ⚡⚡ (2026-12-23, R1 one render per chart per switch) A CHANGE THAT DRAWS NOTHING RENDERS NOTHING. The slow device
// re-rendered a shown chart ~4.6 times synchronously per switch (12-21 profiles, ~30 ms a render there); among them the
// store's own bookkeeping (a request started, a final that re-sources a row the device copy held, a revision counter):
// a new snapshot identity of the very same drawing. useBarSnapshot now keeps returning the snapshot the chart shows while
// the store's DRAWS THE SAME (drawnEqual), and skips the notify: no render, no transition.
// Synthetic symbols and prices only.
//   R1 drawnEqual, the predicate: a re-sourced row (new objects, the same values) and a bookkeeping field -> yes; each
//      must-NOT twin -> no: a closed row differing in any of t/o/h/l/c/v, a row added / dropped, the developing bar
//      ticked / opened / of another bucket, EACH compared field moving alone (generated from the list), another key
//   R2 through the hook: the skipped change renders NOTHING and the hook returns the shown snapshot; the next DRAWN
//      change renders once and returns the store's snapshot of now (a correction of a drawn bar re-renders)
//   R3 the skip never crosses a key, and a hidden layer reads the store as before
//   R4 drawsSameBase (the developing channel's flush rule) IS drawnEqual: one authority
//   R6 no gate, no skip (fail closed); the gate: a chart whose render reads more than its snapshot (a hold, the request in flight, the edge's proof) says
//      no, and the hook then renders the change; skipGateOpen answers no on each clause alone
//   R5 cost: drawnEqual of a 20k-row pair walks once, then answers from the memo in < 1 ms
// Mutation proof (each red, run remotely, file restored byte-equal): the skip ignoring the key check -> R3; drawnEqual
// ignoring the compared fields -> R1 fields; ignoring the closed rows' values -> R1 rows, R2 correction; ignoring the
// developing bar's values -> R1 developing; the `get` skip removed (cb skip kept) -> R2 'a render for another reason';
// the cb skip removed -> R2 'skipped counted'.
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { useBarSnapshot, drawnEqual, olderRowsStats, SNAPSHOT_FIELDS_COMPARED } from './useBarSnapshot'
import { drawsSameBase, skipGateOpen } from '../../components/chart/useBarSnapshotBars'
import { reduce, initialState } from './reducer'
import { ACTION, keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'

const K5 = keyOf({ sym: 'ONER', tf: '5' })
// (the same symbol and timeframe, another key: a window of the series ending at a date)
const KETH = keyOf({ sym: 'ONER', tf: '5', window: { to: 1_765_000_000 } })
const t = (min) => etUnix('2026-11-10', min)
const ctx = { nowMs: t(600) * 1000, streamLive: true }
const bar = (m, v) => ({ t: t(m), o: 10, h: 11, l: 9, c: 10.5, v })
const final = (m, v, key = K5) => ({ type: ACTION.PUSH_FINAL, key, since: (t(600) + 5) * 1000,
  event: { sym: 'ONER', tf: '5', t_s: t(m), bar: { t: t(m) * 1000, o: 10, h: 11, l: 9, c: 10.5, v, final: true }, rev: t(600) * 1000 + 7 } })
/** the device copy a switch paints (every row 'local') */
const local = (key = K5) => reduce(initialState(key, ctx), { type: ACTION.DEVICE_HIT, key, payload: { sym: 'ONER', bars: [570, 575, 580, 585, 590, 595].map((m) => bar(m, 1000 + m)) } }, ctx)
/** the stream restating a row the copy holds, the same values: a new bars array, the same drawing */
const restated = (s0) => reduce(s0, final(590, 1590), ctx)

/** a reader whose render reads nothing beside its snapshot (the chart's own gate: useBarSnapshotBars skipGateOpen) */
const OPEN = () => true

function fakeStore(initial) {
  let snap = initial
  const subs = new Set()
  return {
    getSnapshot: () => snap,
    getBaseSnapshot: () => snap,
    subscribe: (k, cb) => { subs.add(cb); const off = () => subs.delete(cb); off.retune = () => {}; off.setHidden = () => {}; return off },
    set(next) { snap = next; for (const cb of [...subs]) cb() },
  }
}

describe('drawnEqual (R1)', () => {
  it('a row re-sourced by a restating final: a new bars array that draws the same', () => {
    const s0 = local()
    const s1 = restated(s0)
    expect(s1, 'NON-VACUITY: a new snapshot').not.toBe(s0)
    expect(s1.bars, 'NON-VACUITY: a new bars array').not.toBe(s0.bars)
    expect(s1.bars.find((b) => b.t === t(590)).src).toBe('final')
    expect(drawnEqual(s0, s1)).toBe(true)
  })
  it('a bookkeeping field alone (the same bars array): yes', () => {
    const s0 = local()
    expect(drawnEqual(s0, { ...s0, gen: s0.gen + 3, restFrom: 5, seriesRev: 9, baseRev: s0.baseRev + 1, source: 'rest' })).toBe(true)
  })
  it.each(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k]))('a closed row differing in %s: no', (k) => {
    const s0 = local()
    for (const i of [0, 3, s0.bars.length - 1]) {
      const bars = s0.bars.map((x, j) => (j === i ? { ...x, [k]: x[k] + (k === 't' ? 1 : 0.25) } : x))
      expect(drawnEqual(s0, { ...s0, bars }), `row ${i}`).toBe(false)
    }
  })
  it('a row added or dropped: no', () => {
    const s0 = local()
    expect(drawnEqual(s0, { ...s0, bars: [...s0.bars, { ...s0.bars.at(-1), t: t(600) }] })).toBe(false)
    expect(drawnEqual(s0, { ...s0, bars: s0.bars.slice(1) })).toBe(false)
    expect(drawnEqual(s0, { ...s0, bars: s0.bars.slice(0, -1) })).toBe(false)
  })
  it('the developing bar ticked, opened, closed or of another bucket: no', () => {
    const s0 = local()
    const d = { t: t(600), o: 10, h: 11, l: 9, c: 10.5, v: 3, src: 'push' }
    const withDev = { ...s0, developing: d }
    expect(drawnEqual(withDev, { ...withDev, developing: { ...d } }), 'control: the same values, a new object').toBe(true)
    expect(drawnEqual(withDev, { ...withDev, developing: { ...d, c: 10.75 } }), 'ticked').toBe(false)
    expect(drawnEqual(s0, withDev), 'opened').toBe(false)
    expect(drawnEqual(withDev, { ...withDev, developing: null }), 'closed').toBe(false)
    expect(drawnEqual(withDev, { ...withDev, developing: { ...d, t: t(605) } }), 'another bucket').toBe(false)
  })
  it.each(SNAPSHOT_FIELDS_COMPARED.filter((k) => k !== 'developing').map((k) => [k]))('the compared field %s moving alone: no', (k) => {
    const s0 = { ...local(), newestForming: { t: t(595), forming: true } }
    const s1 = { ...restated(s0), newestForming: s0.newestForming }
    expect(drawnEqual(s0, s1), 'control: equal in every compared field').toBe(true)
    const differ = k === 'newestForming' ? { newestForming: { t: t(595), forming: false } } : { [k]: `differs:${k}` }
    expect(drawnEqual(s0, { ...s1, ...differ })).toBe(false)
    expect(drawnEqual(s0, { ...s0, ...differ }), 'the same bars array').toBe(false)
  })
  it('another key, nothing: no; the same snapshot: yes', () => {
    const s0 = local()
    // (the same symbol, timeframe and rows, another key: only the key tells them apart)
    const other = { ...s0, key: KETH }
    expect(other.key, 'NON-VACUITY: another key').not.toBe(s0.key)
    expect(drawnEqual(s0, other)).toBe(false)
    expect(drawnEqual(s0, null)).toBe(false)
    expect(drawnEqual(null, s0)).toBe(false)
    expect(drawnEqual(s0, s0)).toBe(true)
  })
})

describe('through the hook (R2, R3)', () => {
  it('R2 the skipped change renders nothing; the next drawn change (a correction) renders once with the store’s snapshot', () => {
    const s0 = local()
    const st = fakeStore(s0)
    let renders = 0
    const { result, rerender } = renderHook(() => { renders += 1; return useBarSnapshot(K5, { store: st, wake: 'base', skipGate: OPEN }) })
    expect(result.current).toBe(s0)
    const r0 = renders
    const k0 = olderRowsStats().skipped
    const s1 = restated(s0)
    act(() => { st.set(s1) })
    expect(olderRowsStats().skipped - k0, 'skipped counted').toBe(1)
    expect(renders - r0, 'a change that draws nothing renders nothing').toBe(0)
    expect(result.current, 'returns the shown snapshot').toBe(s0)
    // ...and a render that comes anyway (the parent's) reads the shown snapshot too: never a new identity of the same drawing
    rerender()
    expect(result.current, 'a render for another reason keeps the shown snapshot').toBe(s0)
    renders = r0
    // ...a correction of a drawn bar: rendered at once, the store's snapshot of now
    const s2 = reduce(s1, final(585, 4242), ctx)
    expect(s2.bars.find((b) => b.t === t(585)).v, 'NON-VACUITY: the correction landed').toBe(4242)
    act(() => { st.set(s2) })
    expect(renders - r0, 'a drawn change renders').toBe(1)
    expect(result.current).toBe(s2)
    expect(olderRowsStats().skipped - k0, 'and is never counted a skip').toBe(1)
  })
  it('R2 a reader of every change (wake all): the same rule (its developing bar is compared by value)', () => {
    const s0 = local()
    const st = fakeStore(s0)
    let renders = 0
    const { result } = renderHook(() => { renders += 1; return useBarSnapshot(K5, { store: st, skipGate: OPEN }) })
    const r0 = renders
    act(() => { st.set(restated(s0)) })
    expect(renders - r0).toBe(0)
    expect(result.current).toBe(s0)
    const ticked = { ...s0, developing: { t: t(600), o: 10, h: 11, l: 9, c: 10.5, v: 3 } }
    act(() => { st.set(ticked) })
    expect(renders - r0, 'a developing bar opened renders').toBe(1)
    expect(result.current).toBe(ticked)
  })
  it('R3 a key change returns the new key’s snapshot, never the shown one', () => {
    const s0 = local()
    const K2 = KETH
    const o0 = { ...restated(s0), key: K2 }
    const snaps = { [K5]: s0, [K2]: o0 }
    const st = { ...fakeStore(s0), getSnapshot: (k) => snaps[k], getBaseSnapshot: (k) => snaps[k] }
    const { result, rerender } = renderHook(({ k }) => useBarSnapshot(k, { store: st, wake: 'base', skipGate: OPEN }), { initialProps: { k: K5 } })
    expect(result.current).toBe(s0)
    rerender({ k: K2 })
    expect(result.current, 'the new key, though it draws the same rows').toBe(o0)
  })
  it('R3 a hidden layer reads the store as before (the skip is the shown chart’s only)', async () => {
    const s0 = local()
    const st = fakeStore(s0)
    const board = createBoardVisibility({ layer: true })
    const slot = createBoardVisibility({ layer: true, parent: board })
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: slot }, children)
    renderHook(() => useBarSnapshot(K5, { store: st, wake: 'base', skipGate: OPEN }), { wrapper })
    slot.set('hidden')
    const k0 = olderRowsStats().skipped
    await act(async () => { st.set(restated(s0)) })
    expect(olderRowsStats().skipped - k0).toBe(0)
  })
})

describe('one authority (R4) and its cost (R5)', () => {
  it('R4 drawsSameBase answers what drawnEqual answers', () => {
    const s0 = local()
    const s1 = restated(s0)
    const moved = reduce(s1, final(585, 4242), ctx)
    expect(drawsSameBase(s0, s1)).toBe(true)
    expect(drawsSameBase(s0, moved)).toBe(false)
    expect(drawsSameBase(s0, { ...s1, status: 'differs' })).toBe(false)
  })
  it('R5 a 20k-row pair: one walk, then the memo answers in under 1 ms', () => {
    const K1 = keyOf({ sym: 'ONEB', tf: '1' })
    const days = []
    for (let d = new Date(Date.UTC(2026, 6, 1)); days.length < 52; d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.push(d.toISOString().slice(0, 10))
    }
    const rowsOf = () => days.flatMap((iso) => Array.from({ length: 390 }, (_, i) => {
      const m = 9 * 60 + 30 + i
      return Object.freeze({ t: etUnix(iso, m), o: 10, h: 10.5, l: 9.5, c: 10 + (m % 7) / 100, v: 100 + (m % 11) })
    }))
    const a = { ...initialState(K1, ctx), bars: Object.freeze(rowsOf()), restSeen: true }
    const b = { ...a, bars: Object.freeze(rowsOf()), baseRev: a.baseRev + 1 }
    expect(a.bars.length).toBeGreaterThanOrEqual(20_000)
    const t0 = performance.now()
    expect(drawnEqual(a, b)).toBe(true)
    const first = performance.now() - t0
    const t1 = performance.now()
    for (let i = 0; i < 10; i++) drawnEqual(a, b)
    const memo = (performance.now() - t1) / 10
    // eslint-disable-next-line no-console
    console.log(`[R5] drawnEqual 20k rows: first ${first.toFixed(2)} ms (legacyBars of both + one walk), memo ${memo.toFixed(4)} ms`)
    expect(memo).toBeLessThan(1)
  })
})

describe('the chart\'s gate (R6)', () => {
  it('R6 (review of #6219, F1) NO GATE, NO SKIP: a reader that names no gate renders every new snapshot', () => {
    const s0 = local()
    const st = fakeStore(s0)
    let renders = 0
    const { result } = renderHook(() => { renders += 1; return useBarSnapshot(K5, { store: st, wake: 'base' }) })
    const r0 = renders
    const k0 = olderRowsStats().skipped
    const s1 = restated(s0)
    expect(drawnEqual(s0, s1), 'NON-VACUITY: it draws the same').toBe(true)
    act(() => { st.set(s1) })
    expect(olderRowsStats().skipped - k0, 'never skipped').toBe(0)
    expect(renders - r0, 'rendered').toBe(1)
    expect(result.current).toBe(s1)
  })
  it('R6 the hook renders a change that draws the same when the gate says no', () => {
    const s0 = local()
    const st = fakeStore(s0)
    let open = false
    let renders = 0
    const { result } = renderHook(() => { renders += 1; return useBarSnapshot(K5, { store: st, wake: 'base', skipGate: () => open }) })
    const r0 = renders
    const s1 = restated(s0)
    act(() => { st.set(s1) })
    expect(renders - r0, 'gate shut: rendered').toBe(1)
    expect(result.current).toBe(s1)
    open = true
    act(() => { st.set(restated(s1)) })
    expect(renders - r0, 'control: gate open, skipped').toBe(1)
    expect(result.current).toBe(s1)
  })
  it('R6 skipGateOpen: each clause alone shuts it', () => {
    const st = { key: K5, showing: true, validating: false, edge: 'closed' }
    const no = () => false, closed = () => 'closed'
    expect(skipGateOpen(st, K5, no, closed), 'control: all agree').toBe(true)
    expect(skipGateOpen(null, K5, no, closed), 'no commit yet').toBe(false)
    expect(skipGateOpen({ ...st, key: KETH }, K5, no, closed), 'another key').toBe(false)
    expect(skipGateOpen({ ...st, showing: false }, K5, no, closed), 'the commit held / refused (no rows shown)').toBe(false)
    expect(skipGateOpen(st, K5, () => true, closed), 'a request went out or came back').toBe(false)
    expect(skipGateOpen(st, K5, no, () => 'open'), 'the edge proof moved').toBe(false)
  })
})

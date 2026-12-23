// ⚡ (2026-12-21, a rig build that tallied why each change of a shown chart's base rendered synchronously: 24 of 462 redrew
// nothing, 37 more were older rows joined under a bar that had ticked) A BASE CHANGE THAT REDRAWS NOTHING RENDERS AS A
// TRANSITION. On every switch the stream re-sends the last ~15 minutes of closed bars; a final that restates a row a
// local copy holds (the device copy the switch painted) re-sources that row: a new bars array, the same candles. Each
// was a synchronous render of the whole chart in the frame's own task.
// Synthetic symbols and prices only.
//   Q1 the predicate: re-sourced rows and a developing bar that only ticked -> yes; any drawn value of a closed row, a
//      row added or dropped, a developing bar opened / closed / of another bucket, any compared field -> no
//   Q2 the reducer's own case: a local copy, then a stream final of the same values -> a new bars array that redraws
//      nothing; control: a final whose volume differs redraws
//   Q3 through the hook (the chart's base feed): scheduled as a transition, and the hook then returns the store's
//      snapshot of now; controls: a closed row's value stays synchronous, and so does every change of an `all` reader
//   Q4 a burst in separate tasks commits ONE render (the synchronous path renders once per change)
//   Q5 a hidden layer is left to its own feed
//   Q6 olderRowsOnly under a developing bar that ticked: still an older-rows change (measured: 22 of 148 changes of a
//      shown chart were a deep history joined under a ticked bar, each a synchronous full setData); a bar opened, closed
//      or rolled is not; through the hook it is a transition
// Mutation proof (each red): the wrapper always synchronous -> Q3, Q4; the predicate ignoring closed rows' values -> Q1,
// Q3 control; ignoring the developing bucket -> Q1; ignoring the compared fields -> Q1; the `base` condition dropped -> Q3
// control (`all`); olderRowsOnly comparing the developing bar by value again -> Q6.
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { useBarSnapshot, redrawsNothing, olderRowsOnly, olderRowsStats, SNAPSHOT_FIELDS_COMPARED, REDRAW_ROWS_MAX } from './useBarSnapshot'
import { reduce, initialState } from './reducer'
import { ACTION, keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'

const row = (t, c = 100, extra = {}) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10, ...extra })
const rows = (from, n, extra) => Array.from({ length: n }, (_, i) => row(from + i * 300, 100, extra))
const dev = (t, c = 100) => ({ t, o: 100, h: c + 1, l: 99, c, v: 3, src: 'push' })
const snapOf = (bars, extra = {}) => ({ key: 'K', sym: 'SIM', tf: '5', status: 'context', bars, developing: null, ...extra })
/** the same rows as new objects, re-sourced (what a restating final does to a local copy's row) */
const resourced = (bars, at = bars.length - 2) => bars.map((b, i) => (i === at ? { ...b, src: 'final', rev: 7, fin: true } : b))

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

describe('redrawsNothing (Q1)', () => {
  const T = 10_000 + 300 * 50
  const shown = snapOf(rows(10_000, 50, { src: 'local' }), { developing: dev(T, 100) })
  it('rows re-sourced (new objects, the same drawn values): yes', () => {
    const next = snapOf(resourced(shown.bars), { developing: shown.developing, baseRev: 2 })
    expect(next.bars).not.toBe(shown.bars)
    expect(next.bars[48]).not.toBe(shown.bars[48])
    expect(redrawsNothing(shown, next)).toBe(true)
  })
  it('the developing bar ticked inside its bucket (the channel paints it): yes', () => {
    expect(redrawsNothing(shown, snapOf(resourced(shown.bars), { developing: dev(T, 104) }))).toBe(true)
  })
  it('the same bars array, a field no chart renders from moved: yes', () => {
    expect(redrawsNothing(shown, snapOf(shown.bars, { developing: shown.developing, restFrom: 5, seriesRev: 9 }))).toBe(true)
  })
  it.each(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k]))('a closed row differs in %s: no', (k) => {
    const b = shown.bars.map((x, i) => (i === 20 ? { ...x, [k]: x[k] + 1 } : x))
    expect(redrawsNothing(shown, snapOf(b, { developing: shown.developing }))).toBe(false)
    const newest = shown.bars.map((x, i) => (i === 49 ? { ...x, [k]: x[k] + 1 } : x))
    expect(redrawsNothing(shown, snapOf(newest, { developing: shown.developing }))).toBe(false)
  })
  it('a row added, a row dropped: no', () => {
    expect(redrawsNothing(shown, snapOf([...shown.bars, row(T)], { developing: shown.developing }))).toBe(false)
    expect(redrawsNothing(shown, snapOf(shown.bars.slice(1), { developing: shown.developing }))).toBe(false)
    expect(redrawsNothing(shown, snapOf([row(10_000 - 300), ...shown.bars], { developing: shown.developing }))).toBe(false)
  })
  it('a developing bar opened, closed, or of another bucket: no', () => {
    const none = snapOf(shown.bars)
    expect(redrawsNothing(none, snapOf(resourced(shown.bars), { developing: dev(T) })), 'opened').toBe(false)
    expect(redrawsNothing(shown, snapOf(resourced(shown.bars))), 'closed').toBe(false)
    expect(redrawsNothing(shown, snapOf(resourced(shown.bars), { developing: dev(T + 300) })), 'another bucket').toBe(false)
    expect(redrawsNothing(none, snapOf(resourced(shown.bars))), 'control: none on either side').toBe(true)
  })
  it.each(SNAPSHOT_FIELDS_COMPARED.filter((k) => k !== 'developing').map((k) => [k]))('the compared field %s differs: no', (k) => {
    const base = { ...shown, newestForming: { t: T, forming: true } }
    const differ = k === 'newestForming' ? { newestForming: { t: T, forming: false } } : { [k]: `differs:${k}` }
    const same = { ...base, bars: resourced(base.bars) }
    expect(redrawsNothing(base, same), 'control: equal in every compared field').toBe(true)
    expect(redrawsNothing(base, { ...same, ...differ })).toBe(false)
  })
  it('another key, the same snapshot, no rows, nothing, a pair too long to compare: no', () => {
    expect(redrawsNothing(shown, { ...shown, key: 'K2', bars: resourced(shown.bars) })).toBe(false)
    expect(redrawsNothing(shown, shown)).toBe(false)
    expect(redrawsNothing(snapOf([]), snapOf([]))).toBe(false)
    expect(redrawsNothing(null, shown)).toBe(false)
    expect(redrawsNothing(shown, null)).toBe(false)
    const long = rows(10_000, REDRAW_ROWS_MAX + 1)
    expect(redrawsNothing(snapOf(long), snapOf(long.map((b) => ({ ...b }))))).toBe(false)
    const fits = rows(10_000, 2_000)
    expect(redrawsNothing(snapOf(fits), snapOf(fits.map((b) => ({ ...b }))), 'control: a pair within the bound')).toBe(true)
  })
})

describe('the reducer: a stream final restating a local copy (Q2)', () => {
  const K5 = keyOf({ sym: 'RSRC', tf: '5' })
  const t = (min) => etUnix('2026-11-10', min)
  const ctx = { nowMs: t(600) * 1000, streamLive: true }
  const bar = (m, v) => ({ t: t(m), o: 10, h: 11, l: 9, c: 10.5, v })
  const final = (m, v) => ({ type: ACTION.PUSH_FINAL, key: K5, since: (t(600) + 5) * 1000,
    event: { sym: 'RSRC', tf: '5', t_s: t(m), bar: { t: t(m) * 1000, o: 10, h: 11, l: 9, c: 10.5, v, final: true }, rev: t(600) * 1000 + 7 } })
  const local = () => reduce(initialState(K5, ctx), { type: ACTION.DEVICE_HIT, key: K5, payload: { sym: 'RSRC', bars: [570, 575, 580, 585, 590, 595].map((m) => bar(m, 1000 + m)) } }, ctx)

  it('the same values: a new bars array, the row re-sourced, nothing to redraw', () => {
    const s0 = local()
    expect(s0.bars.every((b) => b.src === 'local'), 'NON-VACUITY: a local copy').toBe(true)
    const s1 = reduce(s0, final(590, 1590), ctx)
    expect(s1.bars, 'NON-VACUITY: the base changed').not.toBe(s0.bars)
    expect(s1.bars.find((b) => b.t === t(590)).src).toBe('final')
    expect(redrawsNothing(s0, s1)).toBe(true)
    // ...and through the rest of the burst, against the snapshot the chart still shows
    const s2 = reduce(reduce(s1, final(585, 1585), ctx), final(595, 1595), ctx)
    expect(s2.bars.filter((b) => b.src === 'final').length).toBe(3)
    expect(redrawsNothing(s0, s2)).toBe(true)
  })
  it('control: a final whose volume differs redraws', () => {
    const s0 = local()
    const s1 = reduce(s0, final(590, 9999), ctx)
    expect(s1.bars.find((b) => b.t === t(590)).v).toBe(9999)
    expect(redrawsNothing(s0, s1)).toBe(false)
  })
})

describe('the shown chart through the hook (Q3, Q4, Q5)', () => {
  // (2026-12-23, R1) a developing bar that TICKS between the two snapshots: equal in every drawn value they would render
  // nothing at all (useBarSnapshot drawnEqual: useBarSnapshot.oneRender.test.jsx); a tick is the channel's to paint
  const TQ = 10_000 + 300 * 50
  const first = () => snapOf(rows(10_000, 50, { src: 'local' }), { developing: dev(TQ, 100) })
  it('Q3 a change that redraws nothing renders as a transition; the hook then returns the snapshot of now', async () => {
    const a = first()
    const st = fakeStore(a)
    const { result } = renderHook(() => useBarSnapshot('K', { store: st, wake: 'base' }))
    expect(result.current).toBe(a)
    const q0 = olderRowsStats().quiet
    const b = snapOf(resourced(a.bars), { baseRev: 2, developing: dev(TQ, 101) })
    await act(async () => { st.set(b) })
    expect(olderRowsStats().quiet - q0, 'scheduled as a transition').toBe(1)
    expect(result.current, 'and rendered: the store’s snapshot of now').toBe(b)
  })
  it('Q3 control: a closed row whose value moved stays synchronous', () => {
    const a = first()
    const st = fakeStore(a)
    const { result } = renderHook(() => useBarSnapshot('K', { store: st, wake: 'base' }))
    const q0 = olderRowsStats().quiet
    const b = snapOf(a.bars.map((x, i) => (i === 48 ? { ...x, v: 11 } : x)), { developing: a.developing })
    act(() => { st.set(b) })
    expect(olderRowsStats().quiet - q0, 'a drawn change is never deferred').toBe(0)
    expect(result.current).toBe(b)
  })
  it('Q3 control: a reader of every change (wake all) is notified synchronously', () => {
    const a = first()
    const st = fakeStore(a)
    const { result } = renderHook(() => useBarSnapshot('K', { store: st }))
    const q0 = olderRowsStats().quiet
    const b = snapOf(resourced(a.bars), { baseRev: 2, developing: dev(TQ, 101) })
    act(() => { st.set(b) })
    expect(olderRowsStats().quiet - q0).toBe(0)
    expect(result.current).toBe(b)
  })
  it('Q4 a burst in separate tasks commits one render; drawn changes render once each', async () => {
    const settle = () => new Promise((r) => setTimeout(r, 30))
    const burst = async (next) => {
      const a = first()
      const st = fakeStore(a)
      let renders = 0
      const { result, unmount } = renderHook(() => { renders += 1; return useBarSnapshot('K', { store: st, wake: 'base' }) })
      const before = renders
      let last = a
      // (outside act on purpose: each change in its own microtask checkpoint, as stream frames are separate tasks)
      const prev = globalThis.IS_REACT_ACT_ENVIRONMENT
      globalThis.IS_REACT_ACT_ENVIRONMENT = false
      try {
        for (let i = 0; i < 4; i++) { last = next(last, i); st.set(last); await Promise.resolve(); await Promise.resolve() }
        await settle()
      } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = prev }
      const out = { renders: renders - before, at: result.current, last }
      unmount()
      return out
    }
    const quiet = await burst((s, i) => snapOf(resourced(s.bars, 40 + i), { baseRev: 2 + i, developing: dev(TQ, 101 + i) }))
    expect(quiet.at, 'the burst is rendered: the newest snapshot').toBe(quiet.last)
    expect(quiet.renders, 'one render for the whole burst').toBe(1)
    const drawn = await burst((s, i) => snapOf(s.bars.map((x, j) => (j === 40 + i ? { ...x, v: 99 } : x)), { developing: s.developing }))
    expect(drawn.at).toBe(drawn.last)
    expect(drawn.renders, 'control: a drawn change renders in its own task').toBe(4)
  })
  it('Q5 a hidden layer is left to its own feed', async () => {
    const a = first()
    const st = fakeStore(a)
    const board = createBoardVisibility({ layer: true })
    const slot = createBoardVisibility({ layer: true, parent: board })
    slot.set('hidden')
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: slot }, children)
    renderHook(() => useBarSnapshot('K', { store: st, wake: 'base' }), { wrapper })
    const q0 = olderRowsStats().quiet
    await act(async () => { st.set(snapOf(resourced(a.bars), { baseRev: 2, developing: dev(TQ, 101) })) })
    expect(olderRowsStats().quiet - q0).toBe(0)
  })
})

describe('older rows joined under a developing bar (Q6)', () => {
  const T = 10_000 + 300 * 50
  const shown = snapOf(rows(10_000, 50), { developing: dev(T, 100) })
  const deeper = [...rows(10_000 - 300 * 20, 20), ...shown.bars]
  it('the bar ticked inside its bucket since the chart rendered: an older-rows change', () => {
    expect(olderRowsOnly(shown, snapOf(deeper, { developing: dev(T, 104) }))).toBe(true)
    expect(olderRowsOnly(shown, snapOf(deeper, { developing: shown.developing })), 'control: the bar as it was').toBe(true)
  })
  it('the bar opened, closed or of another bucket, or the newest closed row moved: not one', () => {
    expect(olderRowsOnly(snapOf(shown.bars), snapOf(deeper, { developing: dev(T) })), 'opened').toBe(false)
    expect(olderRowsOnly(shown, snapOf(deeper)), 'closed').toBe(false)
    expect(olderRowsOnly(shown, snapOf(deeper, { developing: dev(T + 300, 104) })), 'another bucket').toBe(false)
    const moved = [...deeper.slice(0, -1), row(deeper.at(-1).t, 101)]
    expect(olderRowsOnly(shown, snapOf(moved, { developing: dev(T, 104) })), 'the newest closed row').toBe(false)
    expect(olderRowsOnly(shown, snapOf(deeper, { developing: dev(T, 104), status: 'updating' })), 'a compared field').toBe(false)
  })
  it('through the hook: a transition, then the store’s snapshot of now', async () => {
    const st = fakeStore(shown)
    const { result } = renderHook(() => useBarSnapshot('K', { store: st, wake: 'base' }))
    const t0 = olderRowsStats().transitions
    const next = snapOf(deeper, { developing: dev(T, 104) })
    await act(async () => { st.set(next) })
    expect(olderRowsStats().transitions - t0, 'scheduled as a transition').toBe(1)
    expect(result.current).toBe(next)
  })
})

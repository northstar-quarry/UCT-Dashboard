// ⚡ (2026-12-29, the chart-speed sprint) THE MARKS A SERVER'S ANSWER LEAVES (useBarSnapshot onlyAnswerMarksMoved) WAIT FOR THE
// PAINT, ON A SWAP THAT PROVED THE PICTURE (boardVisibility `showsCurrent === 'picture'`; useDoubleBuffer shownProof decides when,
// useDoubleBuffer.samePicture.test.jsx H10-H12; the real chart: StockChart.answeredSwap.test.jsx). The real hook, on a store
// that hands it one snapshot after another:
//   A1 each compared field alone: a mark of the answer waits, anything else (an error, the developing bar, the price basis,
//      the device copy's marks...) is rendered in the show's own task
//   A2 what an answer moves, all at once: waits, counted `answered`, and lands after the paint
//   A3 CONTROL the same change on a swap that proved only the bars (`true`): in the show, and the reason is counted by name
//   A4 no server answer yet, or a newest bar that is forming on either side: in the show
//   A5 a swap that proved nothing: in the show, counted 'bars'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshot, SNAPSHOT_FIELDS_COMPARED, onlyAnswerMarksMoved, fieldsMoved, sameNonBarFields } from './useBarSnapshot'
import { keyOf } from './types'
import { BoardVisibilityContext, createBoardVisibility, hiddenFeedStats, __resetHiddenFeedForTests } from '../../components/chart/boardVisibility'

const K = keyOf({ sym: 'SYN', tf: '5' })
const BARS = Object.freeze([Object.freeze({ t: 1796417700, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })])
/** The device's copy, as a hidden chart drew it. */
const DEVICE = Object.freeze({
  key: K, sym: 'SYN', tf: '5', bars: BARS, tailStatus: null, verifiedThrough: null, completeThrough: 1796417100, error: null, status: 'provisional',
  restSeen: false, deviceRows: true, deviceExt: false, deviceDayOk: null, noDataReason: null, grid: 'g', cacheKey: 'k', extGapFrom: null, newestForming: null, developing: null,
})
/** What the server's answer for the same rows moves (StockChart.answeredSwap.test.jsx reads it off the real reducer). */
const ANSWER = Object.freeze({ tailStatus: 'verified', verifiedThrough: 1796418000, completeThrough: 1796418000, status: 'current', restSeen: true, newestForming: Object.freeze({ t: 1796417700, forming: false }) })
/** One other value for every field that is no mark of the answer. */
const OTHER = {
  sym: 'SYO', tf: '15', error: 'warming', deviceRows: false, deviceExt: true, deviceDayOk: '2026-12-04', noDataReason: 'x', grid: 'h', cacheKey: 'j', extGapFrom: 1796417100,
  developing: Object.freeze({ t: 1796418000, o: 1, h: 2, l: 0.5, c: 1.6, v: 10 }),
}
const snap = (x = {}) => Object.freeze({ ...DEVICE, ...x })
const FAKE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame']

beforeEach(() => { vi.useFakeTimers({ toFake: FAKE }); __resetHiddenFeedForTests() })
afterEach(() => { vi.useRealTimers() })

/** A hidden layer that drew `a`; the store moves to `b`; the layer is shown (`proof`): what it renders right then. */
function show(a, b, proof) {
  const cbs = new Set()
  let now = a
  const store = { subscribe: (_k, cb) => { cbs.add(cb); return () => { cbs.delete(cb) } }, getBaseSnapshot: () => now, getSnapshot: () => now }
  const vis = createBoardVisibility({ layer: true, current: true })
  const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
  const view = renderHook(() => useBarSnapshot(K, { store, wake: 'base' }), { wrapper })
  expect(view.result.current).toBe(a)
  act(() => { vis.set('hidden') })
  act(() => { now = b; for (const cb of [...cbs]) cb() })
  expect(view.result.current, 'NON-VACUITY: the hidden layer has not rendered it').toBe(a)
  act(() => { vis.showsCurrent = proof; try { vis.set('visible') } finally { vis.showsCurrent = false } })
  const inShow = view.result.current === b
  return { inShow, view }
}
const landed = async (view, b) => { await act(async () => { await vi.advanceTimersByTimeAsync(1000) }); expect(view.result.current, 'it never landed').toBe(b); view.unmount() }

describe('the marks a server answer leaves, on a swap that proved the picture', () => {
  it('A1 every compared field is one or the other', () => {
    expect([...Object.keys(ANSWER), ...Object.keys(OTHER)].sort()).toEqual([...SNAPSHOT_FIELDS_COMPARED].sort())
  })
  it.each(SNAPSHOT_FIELDS_COMPARED.map((k) => [k]))('A1 %s alone', async (k) => {
    const mark = k in ANSWER
    const a = snap({ ...ANSWER, ...(mark && k !== 'restSeen' ? { [k]: DEVICE[k] } : {}), ...(k === 'restSeen' ? { restSeen: false } : {}) })
    const b = snap({ ...ANSWER, ...(mark ? {} : { [k]: OTHER[k] }) })
    expect(fieldsMoved(a, b), 'NON-VACUITY: it is the one field that moved').toBe(k)
    const { inShow, view } = show(a, b, 'picture')
    expect(inShow, mark ? 'a mark was rendered in the press' : 'a change the chart may draw waited for the paint').toBe(!mark)
    await landed(view, b)
  })
  it('A2 the whole answer: after the paint, and counted', async () => {
    const a = snap(), b = snap(ANSWER)
    expect(sameNonBarFields(a, b), 'NON-VACUITY').toBe(false)
    const { inShow, view } = show(a, b, 'picture')
    expect(inShow).toBe(false)
    expect(hiddenFeedStats()).toMatchObject({ answered: 1, showSync: 0, showSyncWhy: {} })
    await landed(view, b)
  })
  it('A3 CONTROL only the bars proved: in the show, by name', async () => {
    const a = snap(), b = snap(ANSWER)
    const { inShow, view } = show(a, b, true)
    expect(inShow).toBe(true)
    expect(hiddenFeedStats()).toMatchObject({ answered: 0, showSync: 1, showSyncWhy: { 'tailStatus+verifiedThrough+completeThrough+status+restSeen+newestForming': 1 } })
    view.unmount()
  })
  it('A4 no answer held, or a newest bar that is forming: in the show', async () => {
    const forming = Object.freeze({ t: 1796417700, forming: true }), unsure = Object.freeze({ t: 1796417700, forming: false, unconfirmed: true })
    for (const [what, a, b] of [
      ['a saved copy joined with a later proof', snap(), snap({ verifiedThrough: 1796418000, status: 'context' })],
      ['the answer: the newest bar is forming', snap(), snap({ ...ANSWER, newestForming: forming })],
      ['the answer: not confirmed', snap(), snap({ ...ANSWER, newestForming: unsure })],
      ['it was drawn forming, and closed', snap({ ...ANSWER, newestForming: forming }), snap(ANSWER)],
    ]) {
      expect(onlyAnswerMarksMoved(a, b), what).toBe(false)
      const { inShow, view } = show(a, b, 'picture')
      expect(inShow, what).toBe(true)
      view.unmount()
    }
    expect(onlyAnswerMarksMoved(null, snap(ANSWER))).toBe(false)
    expect(onlyAnswerMarksMoved(snap(), null)).toBe(false)
  })
  it('A5 nothing proved: in the show, counted as the bars', () => {
    const { inShow, view } = show(snap(), snap(ANSWER), false)
    expect(inShow).toBe(true)
    expect(hiddenFeedStats()).toMatchObject({ answered: 0, showSync: 1, showSyncWhy: { bars: 1 } })
    view.unmount()
  })
})

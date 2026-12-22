// ⭐⭐ (2026-12-22, the slow-PC rig, off hours: after 66 of 141 presses one chart's hidden layer was first sent to the FRONT'S
// OWN symbol at its habitual timeframe, because the list had not yet named the rows around the row just pressed; that pass
// held the re-target lane p50 549 ms at 3x CPU and the row ahead was issued behind it) THE HABITUAL TIMEFRAME WAITS FOR THE
// LIST (useDoubleBuffer LIST_NAME_WAIT_MS). Through the real hook, the real lane, the real afterPaint.
//   W1 a press to a row the list named: no re-target to the habitual timeframe while the list has not named the rows around
//      it; the list's publish sends the layer to the row ahead (ONE re-target, and it is the row's)
//   W2 the list never names them: the habitual timeframe is taken when the wait ends, not before
//   W3 CONTROL a front no list row named (a ticker outside the list): the habitual timeframe at once, as before
//   W4 CONTROL a typed name is no list row: at once; a name a list ROW gave (a resting mouse) is one: it waits
//   W5 CONTROL the mount, and a widget no list walks: the habitual timeframe at once
//   W6 two widgets: neither holds the lane for a habitual pass; both take the row ahead at the list's publish
//   W7 listNamedRow, the rule itself
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))

const { useDoubleBuffer, LIST_NAME_WAIT_MS, TYPED_EXPIRY_PAD_MS, listNamedRow } = await import('./useDoubleBuffer')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

let frames
const flushFrame = () => act(() => {
  const fs = frames.splice(0)
  for (const f of fs) if (f) f(performance.now())
  vi.advanceTimersByTime(1)
})
const settings = { look: 1 }
const member = { m: 1 }
const BAR = ['5', '15', '60', 'D']
let scope
const base = (sym = 'AAA') => ({ eligible: true, sym, tf: '5', tfBar: BAR, settings, cutoff: null, scope, member, parentVis: null, panes: () => [], layerEls: () => [] })
const report = (h, i, sym, tf = '5') => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: [1] }) })
const hidden = (h) => { const r = h.result.current; const i = 1 - r.front; return `${r.syms[i]}@${r.tfs[i]}` }
const issued = () => db.doubleBufferStats().retargetLog.map((r) => `${r.sym}@${r.tf}`)
/** A widget on AAA whose hidden layer holds the row ahead (BBB), then pressed to `to`. */
const walked = (to) => {
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
  report(h, h.result.current.front, 'AAA')
  flushFrame()
  expect(hidden(h), 'NON-VACUITY: the list named the row ahead and the layer took it').toBe('BBB@5')
  db.doubleBufferStats().retargetLog.length = 0
  act(() => { h.rerender(base(to)) })
  expect(h.result.current.syms[h.result.current.front]).toBe(to)
  return h
}

beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (h) => { frames[h - 1] = null })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  scope = {}
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__setDoubleBufferForTests(true)
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], ['ZZA', 'ZZB'])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete document.hidden; nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null) })

describe('the habitual timeframe waits for the list to name the rows around a row it named', () => {
  it('W1 a press to a named row: no habitual re-target; the list\'s publish sends the layer to the row ahead', () => {
    const h = walked('BBB')
    flushFrame(); flushFrame()
    act(() => { vi.advanceTimersByTime(LIST_NAME_WAIT_MS - 100) })
    flushFrame()
    expect(issued(), 'a re-target was issued before the list named the rows').toEqual([])
    expect(hidden(h)).not.toBe('BBB@15')
    act(() => { nf.publishScanNeighbors('BBB', ['CCC', 'DDD'], ['AAA', 'ZZA']) })
    flushFrame()
    expect(issued()).toEqual(['CCC@5'])
    expect(hidden(h)).toBe('CCC@5')
    // ...and the wait's own timer, armed before the publish, re-plans nothing
    act(() => { vi.advanceTimersByTime(LIST_NAME_WAIT_MS * 2) })
    flushFrame(); flushFrame()
    expect(issued()).toEqual(['CCC@5'])
  })

  it('W2 the list never names them: the habitual timeframe when the wait ends, not before', () => {
    const h = walked('BBB')
    flushFrame()
    act(() => { vi.advanceTimersByTime(LIST_NAME_WAIT_MS - 50) })
    flushFrame()
    expect(issued()).toEqual([])
    act(() => { vi.advanceTimersByTime(50 + TYPED_EXPIRY_PAD_MS + 5) })
    flushFrame(); flushFrame()
    expect(issued()).toEqual(['BBB@15'])
    expect(hidden(h)).toBe('BBB@15')
  })

  it('W3 CONTROL a front no list row named: the habitual timeframe at once', () => {
    const h = walked('QQQ')
    flushFrame(); flushFrame()
    expect(issued()).toEqual(['QQQ@15'])
    expect(hidden(h)).toBe('QQQ@15')
  })

  it('W4 CONTROL a typed name is no list row (at once); a name a list row gave is one (it waits)', () => {
    act(() => { nf.publishTypedNext('AAA', 'TTT') })
    let h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    report(h, h.result.current.front, 'AAA')
    flushFrame()
    db.doubleBufferStats().retargetLog.length = 0
    act(() => { h.rerender(base('TTT')) })
    flushFrame(); flushFrame()
    expect(issued(), 'a typed ticker: the habitual timeframe at once').toEqual(['TTT@15'])
    h.unmount()

    nf.__resetScanForTests(); db.__resetRetargetLaneForTests()
    nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], ['ZZA', 'ZZB'])
    act(() => { nf.publishTypedNext('AAA', 'CCC', { row: true }) })
    h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    report(h, h.result.current.front, 'AAA')
    flushFrame()
    db.doubleBufferStats().retargetLog.length = 0
    act(() => { h.rerender(base('CCC')) })
    flushFrame(); flushFrame()
    expect(issued(), 'a row a resting mouse named: it waits for the list').toEqual([])
    act(() => { nf.publishScanNeighbors('CCC', ['DDD', 'EEE'], ['BBB', 'AAA']) })
    flushFrame()
    expect(issued()).toEqual(['DDD@5'])
  })

  it('W5 CONTROL the mount, and a widget no list walks: the habitual timeframe at once', () => {
    nf.__resetScanForTests()
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    report(h, h.result.current.front, 'AAA')
    flushFrame()
    expect(hidden(h), 'the mount').toBe('AAA@15')
    db.doubleBufferStats().retargetLog.length = 0
    act(() => { h.rerender(base('BBB')) })
    flushFrame(); flushFrame()
    expect(issued(), 'no list named BBB around AAA').toEqual(['BBB@15'])
  })

  it('W6 two widgets: the lane is never held for a habitual pass; both take the row ahead at the publish', () => {
    const a = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    const b = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    report(a, a.result.current.front, 'AAA'); report(b, b.result.current.front, 'AAA')
    flushFrame()
    const one = hidden(a) === 'BBB@5' ? a : b
    report(one, 1 - one.result.current.front, 'BBB')
    flushFrame(); flushFrame()
    expect([hidden(a), hidden(b)], 'NON-VACUITY: both layers took the row ahead').toEqual(['BBB@5', 'BBB@5'])
    db.doubleBufferStats().retargetLog.length = 0
    act(() => { a.rerender(base('BBB')); b.rerender(base('BBB')) })
    flushFrame(); flushFrame()
    expect(db.retargetLaneState().busy, 'a habitual pass holds the lane').toBe(null)
    expect(issued().filter((x) => x.endsWith('@15'))).toEqual([])
    act(() => { nf.publishScanNeighbors('BBB', ['CCC', 'DDD'], ['AAA', 'ZZA']) })
    flushFrame()
    const first = [hidden(a), hidden(b)].filter((x) => x === 'CCC@5').length
    expect(first, 'the first widget took the row ahead at the publish').toBe(1)
    const lead = hidden(a) === 'CCC@5' ? a : b
    report(lead, 1 - lead.result.current.front, 'CCC')
    flushFrame(); flushFrame()
    expect([hidden(a), hidden(b)]).toEqual(['CCC@5', 'CCC@5'])
    expect(issued().filter((x) => x.endsWith('@15'))).toEqual([])
  })

  it('W7 listNamedRow: a list\'s row, never a typed name alone', () => {
    expect(listNamedRow('AAA', 'BBB')).toBe(true)
    expect(listNamedRow('aaa', 'ccc')).toBe(true)
    expect(listNamedRow('AAA', 'ZZA'), 'the row behind is the list\'s too').toBe(true)
    expect(listNamedRow('AAA', 'QQQ')).toBe(false)
    expect(listNamedRow(null, 'BBB')).toBe(false)
    expect(listNamedRow('AAA', null)).toBe(false)
    nf.publishTypedNext('AAA', 'TTT')
    expect(listNamedRow('AAA', 'TTT'), 'a typed ticker').toBe(false)
    expect(listNamedRow('AAA', 'BBB'), 'the list\'s rows stand beside a typed name').toBe(true)
    nf.publishTypedNext('AAA', 'BBB')
    expect(listNamedRow('AAA', 'BBB'), 'typed, and not from a row: a typed ticker').toBe(false)
    nf.publishTypedNext('AAA', 'BBB', { row: true })
    expect(listNamedRow('AAA', 'BBB'), 'named by a row').toBe(true)
  })
})

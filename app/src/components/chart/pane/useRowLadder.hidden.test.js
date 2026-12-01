// ⚡ (2026-12-01, the owner's session on production: 395 long frames in 162 s of flipping; ChartPane's frame callback
// spent 3.9 s in FORCED style/layout, the React scheduler 7.4 s more) A PANE ON A HIDDEN LAYER READS NO LAYOUT IN A FRAME
// OR A COMMIT. The double buffer's hidden panes (two per chart on a desktop) and a kept board's panes re-target and
// re-render while nobody sees them; each of their header fits forced a layout of the whole board. Hidden, the fit is taken
// in idle time; a pane shown before that runs it on the show, before the paint (a microtask of the flip's task).
//   H1 (red first) hidden: a switch requests no frame and reads nothing in its commit; idle time reads and steps the fit
//   H2 shown while the fit is still owed: it runs in the next frame, before paint (not in the task of the show)
//   H5 a pane mounted hidden, shown before it ever measured: its first read is in the frame, not the flip's commit
//   H3 CONTROL visible: the switch reads in the frame, exactly as before
//   H4 a pane MOUNTED hidden: its first measure waits for idle time too
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { __resetOwedFitsForTests, __notePressForTests, OWED_FIT_QUIET_MS, owedFitStats } from './useRowLadder'

let need = 0, reads = 0, frames = [], idles = [], hidden = false, shownCbs = new Set()
function useHarness(props) {
  const [level, setLevel] = useState(0)
  useRowLadder({
    on: true, max: 9, level, setLevel, deferMeasure: true, isClipped: () => { reads++; return level < need },
    hiddenNow: () => hidden, subscribeVisibility: (cb) => { shownCbs.add(cb); return () => shownCbs.delete(cb) }, ...props,
  })
  return level
}
const runFrame = () => { const q = frames; frames = []; for (const f of q) f.cb(0) }
// (2026-12-01) the owed fits run as a batch in the slot after a frame, once input is quiet: a frame, then its zero timer, as
// many rounds as the steps take (one step per pane per batch)
const runIdle = () => { for (let i = 0; i < 30; i++) act(() => { vi.advanceTimersByTime(OWED_FIT_QUIET_MS); runFrame(); vi.advanceTimersByTime(1) }) }
const show = () => { hidden = false; for (const cb of [...shownCbs]) cb({}) }
let saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  need = 0; reads = 0; frames = []; idles = []; hidden = false; shownCbs = new Set()
  __resetOwedFitsForTests()
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.requestIdleCallback, globalThis.cancelIdleCallback]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
  globalThis.requestIdleCallback = (cb) => { idles.push({ id: ++id, cb }); return id }
  globalThis.cancelIdleCallback = (x) => { idles = idles.filter((f) => f.id !== x) }
})
afterEach(() => {
  vi.useRealTimers()
  ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.requestIdleCallback, globalThis.cancelIdleCallback] = saved
})
const mount = (n = 2) => {
  need = n
  const h = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
  expect(h.result.current).toBe(n)
  return h
}

describe('useRowLadder on a hidden layer', () => {
  it('H1 (red first) hidden: no frame, no read in the commit; the fit is read and stepped in idle time', () => {
    const { result, rerender } = mount(2)
    hidden = true
    reads = 0
    need = 4
    rerender({ width: 800, content: 'GOOGL' })
    expect(reads, 'a hidden pane read layout in its commit').toBe(0)
    // (2026-12-01) the owed-fit batch asks for the slot after a frame; nothing is READ until it runs
    expect(reads).toBe(0)
    runIdle()
    expect(result.current).toBe(4)
    expect(reads).toBeGreaterThan(0)
  })
  // ⚡⚡ (2026-12-01, owner-board ABBA 46682393041, CPU profiles mapped to source) THE FIT OF A SHOWN PANE IS READ IN THE
  // FRAME, NOT IN THE TASK OF THE PRESS. On a double-buffer flip the shown pane's owed fit ran in a microtask of the key task,
  // and a shadow pane never measured took its FIRST read synchronously in the flip's commit: ~24 ms of forced layout per
  // arrow press (318 of 712 ms of the presses' key tasks), the whole board laid out right after the flip's writes. Both now
  // wait for the next animation frame, before its paint (a shown header is still never painted unfitted).
  it('H2 (red first) shown while the fit is owed: nothing is read in the task of the show; the next frame fits it', async () => {
    const { result, rerender } = mount(2)
    hidden = true
    need = 5
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(2)
    reads = 0
    frames = []
    await act(async () => { show(); await Promise.resolve(); await Promise.resolve() })
    expect(reads, 'the shown pane read layout in the task of the show').toBe(0)
    expect(frames.length, 'no frame asked for the fit of the shown pane').toBeGreaterThan(0)
    for (let i = 0; i < 6 && frames.length; i++) act(() => { runFrame() })
    expect(result.current, 'the pane shown before idle time was not fitted in the next frame').toBe(5)
    expect(reads).toBeGreaterThan(0)
  })
  it('H5 (red first) a pane mounted hidden and shown before it ever measured: its first read is in the frame, not the commit', async () => {
    hidden = true
    need = 3
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(reads).toBe(0)
    frames = []
    await act(async () => { show(); await Promise.resolve() })
    reads = 0
    rerender({ width: 800, content: 'AAPL', tick: 1 })
    expect(reads, 'the first read ran in the commit of the flip').toBe(0)
    for (let i = 0; i < 6 && frames.length; i++) act(() => { runFrame() })
    expect(result.current).toBe(3)
  })
  it('H3 CONTROL visible: the switch reads in the next frame, as before', () => {
    const { result, rerender } = mount(2)
    reads = 0
    need = 3
    rerender({ width: 800, content: 'MSFT' })
    expect([reads, frames.length]).toEqual([0, 1])
    runFrame()
    expect(result.current).toBe(3)
    expect(owedFitStats().batches).toBe(0)
  })
  it('H4 mounted hidden: the first measure waits for idle time', () => {
    hidden = true
    need = 3
    const { result } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(reads).toBe(0)
    expect(result.current).toBe(0)
    runIdle()
    expect(result.current).toBe(3)
  })
})

// ⭐⭐ (2026-12-01, the owner's production session: the idle fits were 1.9 s of FORCED layout in 5.6 min, up to 83 ms each)
describe('the owed fits: one batch, after a paint, never near input', () => {
  it('O1 (red first) a pane owed a fit reads nothing within OWED_FIT_QUIET_MS of a press, nor before the frame', () => {
    const { result, rerender } = mount(2)
    hidden = true
    need = 3
    reads = 0
    __notePressForTests(Date.now())
    rerender({ width: 800, content: 'GOOGL' })
    act(() => { vi.advanceTimersByTime(OWED_FIT_QUIET_MS - 50); runFrame(); vi.advanceTimersByTime(1) })
    expect(reads, 'the owed fit read layout right after a press').toBe(0)
    act(() => { vi.advanceTimersByTime(100) })
    expect(reads, 'the owed fit read before the frame').toBe(0)
    act(() => { runFrame(); vi.advanceTimersByTime(1) })
    expect(reads).toBe(1)
    runIdle()
    expect(result.current).toBe(3)
  })
  it('O2 two panes owed: both READ before either steps (no write between two reads), one step each per batch', () => {
    const log = []
    let needA = 2, needB = 2
    const useP = (name, needOf) => {
      const [level, setLevel] = useState(0)
      useRowLadder({ on: true, max: 9, level, setLevel, deferMeasure: true,
        isClipped: () => { log.push(`read:${name}`); return level < needOf() },
        hiddenNow: () => hidden, subscribeVisibility: () => () => {}, width: 800, content: name === 'a' ? cA : cB })
      if (log.length && log[log.length - 1] !== `level:${name}:${level}`) log.push(`level:${name}:${level}`)
      return level
    }
    let cA = 'A1', cB = 'B1'
    const a = renderHook(() => useP('a', () => needA)), b = renderHook(() => useP('b', () => needB))
    hidden = true; needA = 4; needB = 4; cA = 'A2'; cB = 'B2'
    a.rerender(); b.rerender()
    log.length = 0
    act(() => { vi.advanceTimersByTime(OWED_FIT_QUIET_MS); runFrame(); vi.advanceTimersByTime(1) })
    const firstLevel = log.findIndex((x) => x.startsWith('level:'))
    const reads = log.filter((x) => x.startsWith('read:'))
    expect(reads.slice(0, 2).sort(), 'both panes read in the batch').toEqual(['read:a', 'read:b'])
    expect(log.indexOf('read:b') < firstLevel && log.indexOf('read:a') < firstLevel, `a step came between two reads: ${log.join(' ')}`).toBe(true)
    expect(reads.length, `a step re-read in the same batch: ${log.join(' ')}`).toBe(2)
    runIdle()
    expect([a.result.current, b.result.current], log.join(' ') + ' stats ' + JSON.stringify(owedFitStats()) + ' frames ' + frames.length).toEqual([4, 4])
  })
})

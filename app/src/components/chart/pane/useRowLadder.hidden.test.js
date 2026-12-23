// ⚡ (2026-12-01, the owner's session on production: 395 long frames in 162 s of flipping; ChartPane's frame callback
// spent 3.9 s in FORCED style/layout, the React scheduler 7.4 s more) A PANE ON A HIDDEN LAYER READS NO LAYOUT IN A FRAME
// OR A COMMIT. The double buffer's hidden panes (two per chart on a desktop) and a kept board's panes re-target and
// re-render while nobody sees them; each of their header fits forced a layout of the whole board. Hidden, the fit is taken
// in idle time; a pane shown before that runs it on the show, before the paint (a microtask of the flip's task).
//   H1 (red first) hidden: a switch requests no frame and reads nothing in its commit; idle time reads and steps the fit
//   H2 shown while the fit is still owed: it runs on the show (a microtask), not later
//   H3 CONTROL visible: the switch reads in the frame, exactly as before
//   H4 a pane MOUNTED hidden: its first measure waits for idle time too
//   O3 (2026-12-17) a pane on the layer a decided typed name aims reads its owed fit right after the next frame, no quiet wait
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
  it('H2 shown while the fit is owed: it runs on the show, in a microtask of that task', async () => {
    const { result, rerender } = mount(2)
    hidden = true
    need = 5
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(2)
    reads = 0
    expect(owedFitStats().onShow).toBe(0)
    frames = []   // (the owed batch's own after-frame request: another path)
    await act(async () => { show(); await Promise.resolve() })
    // ⚡ (2026-12-23, R2a) the show's microtask reads once and takes ONE step; the step's re-read waits for the show's
    // frame (a forced layout of the board inside the press's task otherwise), which steps on before its paint
    expect(reads, 'the owed fit was not read on the show').toBe(1)
    expect(result.current).toBe(3)
    expect(frames.length, 'the step\'s re-read asked for the frame').toBe(1)
    act(() => { runFrame() })
    expect(result.current, 'the pane shown before idle time was not fitted before the show\'s paint').toBe(5)
    // (2026-12-13, the rig's diagnostics) counted: a fit the show paid for
    expect(owedFitStats().onShow).toBe(1)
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
  it('H2b (2026-12-19, red first) the show of an AIMED pane (a decided typed name\'s layer) reads nothing in its own task: its frame does', async () => {
    const { result, rerender } = mount(2)
    hidden = true
    need = 5
    rerender({ width: 800, content: 'GOOGL', aimedNow: () => true })
    frames = []   // (the aimed batch's own after-frame read is another path: H2b is about the show)
    reads = 0
    await act(async () => { show(); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(reads, 'a forced layout in the typed flip\'s own task').toBe(0)
    expect(result.current).toBe(2)
    expect(frames.length, 'the show asked for its frame').toBe(1)
    act(() => { runFrame() })
    expect(reads).toBeGreaterThan(0)
    expect(result.current, 'the pane was not fitted in the show\'s frame').toBe(5)
    expect(owedFitStats().onShow).toBe(1)
  })
  it('H2c CONTROL the same show NOT aimed (a click, an arrow) still reads in a microtask of the show\'s task', async () => {
    const { result, rerender } = mount(2)
    hidden = true
    need = 5
    rerender({ width: 800, content: 'GOOGL', aimedNow: () => false })
    frames = []
    reads = 0
    await act(async () => { show(); await Promise.resolve() })
    expect(reads, 'the show that is not aimed read its fit in the task, as measured best (#5399)').toBe(1)
    // (2026-12-23, R2a) one step there; its re-read goes to the frame, before the paint
    expect(result.current).toBe(3)
    expect(frames.length).toBe(1)
    act(() => { runFrame() })
    expect(result.current).toBe(5)
    expect(frames.length).toBe(0)
  })
  it('H2d an aimed pane hidden again before its show\'s frame reads nothing in it; an unmount cancels the frame request', async () => {
    const { result, rerender, unmount } = mount(2)
    hidden = true
    need = 5
    rerender({ width: 800, content: 'GOOGL', aimedNow: () => true })
    frames = []
    reads = 0
    await act(async () => { show(); await Promise.resolve() })
    hidden = true
    act(() => { runFrame() })
    expect(reads).toBe(0)
    expect(result.current).toBe(2)
    frames = []
    await act(async () => { show(); await Promise.resolve() })
    expect(frames.length, 'the show asked for its frame').toBe(1)
    unmount()
    expect(frames.length, 'the unmounted pane left its frame request').toBe(0)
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
  // ⚡ (2026-12-17, the slow-PC typed sweeps: the flip's frame forced the board's layout for this very fit on every typed Enter) the
  // pane of the layer a DECIDED typed name aims (`aimedNow`) reads its fit right after the next frame, a press just made or not;
  // the batch's other panes keep the quiet rule (O1 is the control: the same pane, not aimed)
  it('O3 an AIMED pane reads its owed fit after the next frame even right after a press; a pane beside it that is not aimed still waits', async () => {
    let aimed = true
    const log = []
    const useP = (name, aim, needOf, contentOf) => {
      const [level, setLevel] = useState(0)
      useRowLadder({ on: true, max: 9, level, setLevel, deferMeasure: true,
        isClipped: () => { log.push(`read:${name}`); return level < needOf() },
        hiddenNow: () => hidden, subscribeVisibility: () => () => {}, width: 800, content: contentOf(), aimedNow: aim })
      return level
    }
    let needA = 2, needB = 2, cA = 'A1', cB = 'B1'
    const a = renderHook(() => useP('a', () => aimed, () => needA, () => cA))
    const b = renderHook(() => useP('b', () => false, () => needB, () => cB))
    hidden = true; needA = 3; needB = 3; cA = 'A2'; cB = 'B2'
    log.length = 0
    __notePressForTests(Date.now())
    a.rerender(); b.rerender()
    expect(log, 'read in the commit').toEqual([])
    act(() => { runFrame(); vi.advanceTimersByTime(1) })
    expect(log, 'the aimed pane did not read right after the frame (or the other pane did)').toEqual(['read:a'])
    expect(owedFitStats().aimed).toBe(1)
    runIdle()
    expect([a.result.current, b.result.current], log.join(' ')).toEqual([3, 3])
    expect(log.filter((x) => x === 'read:b').length, 'NON-VACUITY: the other pane was fitted by the quiet batch').toBeGreaterThan(0)
    // the aim lapsed: the same pane waits for quiet again
    aimed = false
    needA = 4; cA = 'A3'
    log.length = 0
    __notePressForTests(Date.now())
    a.rerender()
    act(() => { runFrame(); vi.advanceTimersByTime(1) })
    expect(log, 'a pane no longer aimed read right after a press').toEqual([])
    runIdle()
    expect(a.result.current).toBe(4)
  })
})

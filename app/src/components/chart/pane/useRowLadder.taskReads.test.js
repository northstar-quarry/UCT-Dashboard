// ⚡⚡ (2026-12-23, R2a: the slow-device traces at 3x CPU) NO COMMIT MADE IN A TASK READS THE HEADER ROW'S LAYOUT. Source-mapped,
// the forced style/layout of `isClipped` (284 ms over 11 of 39 switches, 104.6 ms in one arrow keydown, 67.8 + 36.8 in one
// click) was the commit's layout-effect read (`read <- useRowLadder's last layout effect`) inside the press's own task: a
// commit whose switch key had ALREADY been read (the row's text or level moving after it, a width change, a step's re-read
// after an owed fit ran on the show). Only a key change was deferred to the frame. Now every read a commit owes waits for
// the next animation frame, before its paint; a read whose answer is already known (`clipKnown`: no layout) stays at once.
//   T1 (red on master) a commit whose key was read (the row's content moves) reads nothing; its frame reads once
//   T2 ...and a row that then clips is stepped INSIDE that frame (flushSync): the first paint shows the settled level
//   T3 NEGATIVE: the answer is known (clipKnown) -> read at once in the commit, no frame asked
//   T4 NEGATIVE: the first measure of a mount still reads at once (ChartPane.widthBeforePaint)
//   T5 NEGATIVE: without deferMeasure every read is in the commit (as before)
//   T6 the ladder's own frame read still steps and re-reads synchronously (one frame callback settles any climb)
//   N1 (the safety net) a commit made INSIDE a frame callback: its read is taken on the row's ResizeObserver delivery of
//      that same frame (after its layout, before its paint), never left for the next frame
//   N2 NEGATIVE: a commit made in a task: the frame's callback reads first and DROPS the net; the delivery reads nothing
//   N3 no row element (fitEl absent / null): the frame's callback alone, nothing observed; unmount leaves nothing armed
//   S1 NEGATIVE (c-r2a: moving them cost clicks a frame) a click/arrow show's owed fit reads AND steps in the show's task,
//      nothing in its frame; S2 the aimed show reads in its frame and re-reads there at once
//   L1 (red on #6253's head, its review LOW-1) a mount whose climb ENDS AT THE LAST LEVEL (a long header in a narrow pane):
//      the pane's next switch, in a later task, reads nothing in its task (the mount chain's flag no longer sticks)
//   L2 (review LOW-2) the layer goes hidden between a task commit and its frame: the frame reads nothing, the fit is owed
//      (the owed batch or the show takes it)
// jsdom lays nothing out: `isClipped` is a fake (the row clips below `need`); rAF and ResizeObserver are manual queues.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { __resetOwedFitsForTests, frameNetPending, owedFitStats, owedFitsPending } from './useRowLadder'

let need = 0, reads = 0, renders = 0, frames = [], observers = [], hidden = false, shownCbs = new Set()
const row = { id: 'row' }
function useHarness(props) {
  renders++
  const [level, setLevel] = useState(0)
  useRowLadder({
    on: true, max: 9, level, setLevel, deferMeasure: true, isClipped: () => { reads++; return level < need },
    fitEl: () => row, hiddenNow: () => hidden, subscribeVisibility: (cb) => { shownCbs.add(cb); return () => shownCbs.delete(cb) },
    ...props,
  })
  return level
}
const runFrame = () => { const q = frames; frames = []; for (const f of q) f.cb(0) }
// a ResizeObserver delivery: every observed target, as the rendering step does after layout
const deliver = () => { for (const o of observers) { const t = [...o.targets]; if (t.length) o.cb(t.map((target) => ({ target }))) } }
const observed = () => observers.reduce((n, o) => n + o.targets.size, 0)
let saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  need = 0; reads = 0; renders = 0; frames = []; observers = []; hidden = false; shownCbs = new Set()
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.push(this) }
    observe(t) { this.targets.add(t) }
    unobserve(t) { this.targets.delete(t) }
    disconnect() { this.targets.clear() }
  }
  __resetOwedFitsForTests()
})
afterEach(() => {
  vi.useRealTimers()
  ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver] = saved
  __resetOwedFitsForTests()
})
const mount = (n = 2, extra = {}) => {
  need = n
  const p0 = { width: 800, content: 'AAPL|1', deferKey: 'AAPL', ...extra }
  const h = renderHook((p) => useHarness(p), { initialProps: p0 })
  expect(h.result.current, 'the first measure, at once').toBe(n)
  expect(frames.length).toBe(0)
  return { ...h, p0 }
}

describe('useRowLadder: no layout read in a task commit', () => {
  it('T1 (red on master) a commit whose key was already read reads nothing; its frame reads once', () => {
    const { result, rerender, p0 } = mount(2)
    reads = 0
    rerender({ ...p0, content: 'AAPL|22' })           // the same switch key, the row's content moved (in a task)
    expect(reads, 'a forced layout read inside the task commit').toBe(0)
    expect(frames.length).toBe(1)
    act(() => runFrame())
    expect([reads, result.current, frames.length]).toEqual([1, 2, 0])
  })

  it('T2 a row that clips after the change is stepped inside that one frame (the first paint shows the settled level)', () => {
    const { result, rerender, p0 } = mount(2)
    need = 5
    rerender({ ...p0, content: 'AAPL|333' })
    expect(result.current).toBe(2)
    runFrame()                                          // (no act: what the callback itself committed)
    expect(result.current).toBe(5)
    expect(frames.length, 'a step left for a later frame (a staged paint)').toBe(0)
  })

  it('T3 NEGATIVE: an answer already known (no layout) is read at once in the commit, no frame asked', () => {
    const { result, rerender, p0 } = mount(2, { clipKnown: () => true })
    reads = 0
    need = 3
    rerender({ ...p0, content: 'AAPL|22' })
    expect(reads).toBeGreaterThan(0)
    expect([result.current, frames.length]).toEqual([3, 0])
  })

  it('T3b a SWITCH (the key moves) still waits for the frame even when its answer is known', () => {
    const { result, rerender, p0 } = mount(2, { clipKnown: () => true })
    reads = 0
    rerender({ ...p0, content: 'MSFT|1', deferKey: 'MSFT' })
    expect([reads, frames.length]).toEqual([0, 1])
    act(() => runFrame())
    expect(result.current).toBe(2)
  })

  it('T4 NEGATIVE: the first measure of a mount reads at once', () => {
    mount(3)
    expect(reads).toBeGreaterThan(0)
  })

  it('T5 NEGATIVE: without deferMeasure every read is in the commit', () => {
    const { result, rerender, p0 } = mount(2, { deferMeasure: false })
    reads = 0
    need = 4
    rerender({ ...p0, content: 'AAPL|22' })
    expect(reads).toBeGreaterThan(0)
    expect([result.current, frames.length]).toEqual([4, 0])
    expect(observed()).toBe(0)
  })

  it('T6 the frame read steps and re-reads synchronously: one callback settles a long climb', () => {
    const { result, rerender, p0 } = mount(1)
    need = 7
    rerender({ ...p0, content: 'AAPL|4444' })
    reads = 0
    runFrame()
    expect(result.current).toBe(7)
    expect(reads).toBe(7)                               // clipped at 1..6, fits at 7
    expect(frames.length).toBe(0)
  })

  it('N1 a commit made INSIDE a frame callback is read on that frame\'s ResizeObserver delivery, before its paint', () => {
    const { result, rerender, p0 } = mount(2)
    need = 4
    reads = 0
    // a frame callback (the live store's per-frame flushSync) commits the change: our frame request lands in the NEXT frame
    frames.push({ id: 999, cb: () => rerender({ ...p0, content: 'AAPL|4444' }) })
    const first = frames.splice(0)
    for (const f of first) f.cb(0)
    expect(reads).toBe(0)
    expect(frames.length, 'the deferred read asked for a frame').toBe(1)
    expect(observed(), 'the row is observed for this frame\'s delivery').toBe(1)
    // ...this frame's layout, then its ResizeObserver delivery: the read is taken there, the next frame's request dropped
    deliver()
    expect(result.current, 'the frame painted the row clipped').toBe(4)
    expect(frames.length, 'a read left for the next frame').toBe(0)
    expect(observed()).toBe(0)
    expect(owedFitStats().net).toBe(1)
  })

  it('N2 NEGATIVE: a task commit: the frame callback reads first and drops the net; the delivery reads nothing', () => {
    const { result, rerender, p0 } = mount(2)
    need = 3
    rerender({ ...p0, content: 'AAPL|22' })
    expect(observed()).toBe(1)
    reads = 0
    runFrame()
    expect([reads > 0, result.current]).toEqual([true, 3])
    expect(observed(), 'the net was left armed after the frame read').toBe(0)
    const r = reads
    deliver()
    expect(reads).toBe(r)
    expect(owedFitStats().net).toBe(0)
    expect(frameNetPending()).toBe(0)
  })

  it('N3 no row element: the frame alone, nothing observed; an unmount leaves no frame and no net', () => {
    const { rerender, p0, unmount } = mount(2, { fitEl: () => null })
    rerender({ ...p0, content: 'AAPL|22' })
    expect([frames.length, observed()]).toEqual([1, 0])
    unmount()
    expect(frames.length).toBe(0)
    const h = mount(2)
    h.rerender({ ...h.p0, content: 'AAPL|22' })
    expect(observed()).toBe(1)
    h.unmount()
    expect([frames.length, observed(), frameNetPending()]).toEqual([0, 0, 0])
  })

  it('S1 NEGATIVE a click/arrow show: the owed fit reads and steps in the show\'s task; nothing goes to its frame', async () => {
    const { result, rerender, p0 } = mount(2, { aimedNow: () => false })
    hidden = true
    need = 4
    rerender({ ...p0, content: 'GOOGL|1', deferKey: 'GOOGL' })
    frames = []
    reads = 0
    await act(async () => { hidden = false; for (const cb of [...shownCbs]) cb({}); await Promise.resolve() })
    expect(reads, 'clipped at 2, 3; fits at 4: all in the show\'s task').toBe(3)
    expect(result.current).toBe(4)
    expect(frames.length, 'the click\'s show moved its steps into its frame (c-r2a: a frame later on clicks)').toBe(0)
  })

  it('S2 NEGATIVE: the aimed show reads in its frame and re-reads there at once', async () => {
    const { result, rerender, p0 } = mount(2, { aimedNow: () => true })
    hidden = true
    need = 4
    rerender({ ...p0, content: 'GOOGL|1', deferKey: 'GOOGL' })
    frames = []
    reads = 0
    await act(async () => { hidden = false; for (const cb of [...shownCbs]) cb({}); await Promise.resolve() })
    expect(reads).toBe(0)
    expect(frames.length).toBe(1)
    act(() => runFrame())
    expect(result.current).toBe(4)
    expect(frames.length, 'the aimed show\'s steps left a read for a later frame').toBe(0)
  })

  it('L1 (review LOW-1) a mount that climbs to the last level: the next switch reads nothing in its task', async () => {
    need = 12                                           // clips at every level: the climb ends on max (9)
    let remembered = 0
    const p0 = { width: 800, content: 'AAPL|1', deferKey: 'AAPL', startOnKeyChange: true, startLevelFor: () => remembered }
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: p0 })
    expect(result.current, 'NON-VACUITY: the mount climbed to the last level').toBe(9)
    expect(frames.length).toBe(0)
    await Promise.resolve()                             // the mount's task is over (a switch is a later task)
    reads = 0
    need = 6
    remembered = 5                                      // MSFT last fitted at 5 here: the switch starts there
    rerender({ ...p0, content: 'MSFT|1', deferKey: 'MSFT' })
    expect(reads, 'a forced layout read inside the switch task (the mount chain flag stuck at the last level)').toBe(0)
    expect(frames.length).toBe(1)
    act(() => runFrame())
    expect([result.current, frames.length]).toEqual([6, 0])
  })

  it('L2 (review LOW-2) the layer goes hidden before a task commit\'s frame: the frame reads nothing, the fit is owed', async () => {
    const { result, rerender, p0 } = mount(2, { aimedNow: () => false })
    need = 4
    rerender({ ...p0, content: 'AAPL|22' })            // a task commit: its read waits for the frame
    expect(frames.length).toBe(1)
    reads = 0
    hidden = true                                       // ...and the layer is hidden before that frame
    act(() => runFrame())
    expect(reads, 'a layout read of a hidden layer in the frame').toBe(0)
    expect([result.current, owedFitsPending()]).toEqual([2, 1])
    await act(async () => { hidden = false; for (const cb of [...shownCbs]) cb({}); await Promise.resolve() })
    expect(reads, 'NON-VACUITY: the show reads the owed fit').toBeGreaterThan(0)
    expect(result.current).toBe(4)
  })
})

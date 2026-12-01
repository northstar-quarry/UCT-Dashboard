// ⚡ (2026-12-01, the owner's session on production: 395 long frames in 162 s of flipping; ChartPane's frame callback
// spent 3.9 s in FORCED style/layout, the React scheduler 7.4 s more) A PANE ON A HIDDEN LAYER READS NO LAYOUT IN A FRAME
// OR A COMMIT. The double buffer's hidden panes (two per chart on a desktop) and a kept board's panes re-target and
// re-render while nobody sees them; each of their header fits forced a layout of the whole board. Hidden, the fit is taken
// in idle time; a pane shown before that runs it on the show, before the paint (a microtask of the flip's task).
//   H1 (red first) hidden: a switch requests no frame and reads nothing in its commit; idle time reads and steps the fit
//   H2 shown while the fit is still owed: it runs on the show (a microtask), not later
//   H3 CONTROL visible: the switch reads in the frame, exactly as before
//   H4 a pane MOUNTED hidden: its first measure waits for idle time too
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder from './useRowLadder'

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
const runIdle = () => { const q = idles; idles = []; for (const f of q) f.cb({ timeRemaining: () => 50, didTimeout: false }) }
const show = () => { hidden = false; for (const cb of [...shownCbs]) cb({}) }
let saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  need = 0; reads = 0; frames = []; idles = []; hidden = false; shownCbs = new Set()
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
    expect(frames.length, 'a hidden pane asked a frame for its fit').toBe(0)
    runFrame()
    expect(reads).toBe(0)
    act(() => runIdle())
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
    await act(async () => { show(); await Promise.resolve() })
    expect(result.current, 'the pane shown before idle time was not fitted on the show').toBe(5)
    expect(reads).toBeGreaterThan(0)
    expect(idles.length, 'the idle fit stays queued after the show fitted it').toBe(0)
  })
  it('H3 CONTROL visible: the switch reads in the next frame, as before', () => {
    const { result, rerender } = mount(2)
    reads = 0
    need = 3
    rerender({ width: 800, content: 'MSFT' })
    expect([reads, frames.length]).toEqual([0, 1])
    runFrame()
    expect(result.current).toBe(3)
    expect(idles.length).toBe(0)
  })
  it('H4 mounted hidden: the first measure waits for idle time', () => {
    hidden = true
    need = 3
    const { result } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(reads).toBe(0)
    expect(result.current).toBe(0)
    act(() => runIdle())
    expect(result.current).toBe(3)
  })
})

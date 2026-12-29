// ⭐⭐ (2026-12-29, `uct.press.readsFirst`; the review of #6710: the long part of an early fit is ONE pass, the first read of the
// page's layout after the hidden charts are drawn; at 3x on three charts 30 of 58 clicks still had two fits left to pay for)
// A SLICE OF EARLY FITS TAKES EVERY PANE'S READ FIRST, THEN THE STEPS (useRowLadder `_runSliceReadsFirst`). On a clock the test
// holds, priced as the page is: a read after anything was written makes the layout pass (PASS ms, over the slice by itself),
// a read of a clean page costs CLEAN ms.
//   R1 three panes that fit as they are: all three are done in the task that drew them, for one pass; their shows read nothing
//   R2 CONTROL the switch off: the first pane alone; the other two are still owed, and their shows pay
//   R3 panes that clip: one step in the spent slice, the others put off ahead of the one that stepped; every pane ends at the
//      level it needs, and each fit is counted once
//   R4 a pane that fits is done although a pane before it stepped and spent the slice
//   R5 a pane put off and shown before its turn is fitted by its show, whole; the slice after it leaves it alone
//   R6 a pane shown or gone before the slice is not read
//   R7 the pane that spends the slice ends its fit with it (cheap passes): the ones put off still get their turn
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState, useLayoutEffect } from 'react'
import useRowLadder, { __resetOwedFitsForTests, __notePressForTests, EARLY_FIT_SLICE_MS, owedFitStats, owedFitsPending } from './useRowLadder'
import { __setPressReadsFirstForTests } from '../pressSwitch'

const PASS = 30, CLEAN = 0.4
let clock, dirty, log, frames, saved, spy, pass
const need = {}, hidden = {}, shown = {}
function useHarness({ name, content }) {
  const [level, setLevel] = useState(0)
  useLayoutEffect(() => { dirty = true })   // (every commit writes the header)
  useRowLadder({
    on: true, max: 9, width: 800, content, level, setLevel, deferMeasure: true,
    isClipped: () => { log.push(name); clock += dirty ? pass : CLEAN; dirty = false; return level < need[name] },
    hiddenNow: () => hidden[name], subscribeVisibility: (cb) => { shown[name].add(cb); return () => shown[name].delete(cb) },
    earlyNow: () => true,
  })
  return level
}
const micro = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const endOfTask = () => act(micro)
const nextSlice = () => act(async () => { const q = frames; frames = []; for (const f of q) f.cb(0); vi.advanceTimersByTime(1); await micro() })
const show = (name) => act(async () => { hidden[name] = false; for (const cb of [...shown[name]]) cb({}); await micro() })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  pass = PASS; clock = 1000; dirty = true; log = []; frames = []
  spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
  __resetOwedFitsForTests(); __setPressReadsFirstForTests(true)
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
})
afterEach(() => {
  spy.mockRestore(); __setPressReadsFirstForTests(null); vi.useRealTimers()
  ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved
})
/** Three charts of one board, fitted at level 2; then hidden and re-targeted in ONE task to a row that needs `levels`. */
function board(levels) {
  const names = ['A', 'B', 'C']
  const h = names.map((name) => { need[name] = 2; hidden[name] = false; shown[name] = new Set(); return renderHook((p) => useHarness(p), { initialProps: { name, content: 'AAPL' } }) })
  expect(h.map((x) => x.result.current), 'NON-VACUITY: fitted while shown').toEqual([2, 2, 2])
  __notePressForTests(Date.now())   // (the press on the row: the quiet batch waits, as on the page)
  names.forEach((n, i) => { hidden[n] = true; need[n] = levels[i] })
  h.forEach((x, i) => x.rerender({ name: names[i], content: 'GOOGL' }))
  log.length = 0; dirty = true
  return { h, levels: () => h.map((x) => x.result.current) }
}

describe('a slice of early fits reads every pane first', () => {
  it('R1 three panes that fit as they are: done in one pass, and their shows read nothing', async () => {
    expect(PASS, 'NON-VACUITY: the pass alone spends the slice').toBeGreaterThan(EARLY_FIT_SLICE_MS)
    board([2, 2, 2])
    await endOfTask()
    expect(log, 'one read a pane, in the task that drew them').toEqual(['A', 'B', 'C'])
    expect(owedFitsPending(), 'a fit was left for its show').toBe(0)
    expect(owedFitStats()).toMatchObject({ early: 3, earlyCut: 0, earlyAhead: 2 })
    expect(owedFitStats().earlyMaxMs, 'one pass and two clean reads').toBeCloseTo(PASS + 2 * CLEAN, 1)
    log.length = 0
    for (const n of ['A', 'B', 'C']) await show(n)
    expect(log).toEqual([])
    expect(owedFitStats().onShow).toBe(0)
  })
  it('R2 CONTROL the switch off: the first pane alone, and the other shows pay', async () => {
    __setPressReadsFirstForTests(false)
    board([2, 2, 2])
    await endOfTask()
    expect(log).toEqual(['A'])
    expect(owedFitsPending()).toBe(2)
    log.length = 0
    for (const n of ['A', 'B', 'C']) await show(n)
    expect(log).toEqual(['B', 'C'])
    expect(owedFitStats()).toMatchObject({ onShow: 2, early: 1, earlyAhead: 0 })
  })
  it('R3 panes that clip: one step in the spent slice, the others next, and each fit counted once', async () => {
    const b = board([4, 3, 3])
    await endOfTask()
    expect(log).toEqual(['A', 'B', 'C'])
    expect(b.levels(), 'one step, the first pane\'s').toEqual([3, 2, 2])
    expect(owedFitsPending()).toBe(3)
    log.length = 0
    await nextSlice()
    expect(log.slice(0, 3), 'the ones put off go ahead of the one that stepped').toEqual(['B', 'C', 'A'])
    expect(b.levels()).toEqual([3, 3, 2])
    for (let i = 0; i < 8 && owedFitsPending(); i++) await nextSlice()
    expect(owedFitsPending()).toBe(0)
    expect(b.levels()).toEqual([4, 3, 3])
    expect(owedFitStats()).toMatchObject({ early: 3, onShow: 0 })
  })
  it('R4 a pane that fits is done although one before it spent the slice', async () => {
    const b = board([4, 2, 2])
    await endOfTask()
    expect(b.levels()).toEqual([3, 2, 2])
    expect(owedFitsPending(), 'only the pane that steps is left').toBe(1)
    expect(owedFitStats().earlyAhead).toBe(2)
  })
  it('R5 a pane put off and shown before its turn is fitted by its show', async () => {
    const b = board([4, 5, 2])
    await endOfTask()
    expect(b.levels(), 'NON-VACUITY: B was put off').toEqual([3, 2, 2])
    await show('B')
    expect(b.levels()).toEqual([3, 5, 2])
    expect(owedFitStats().onShow).toBe(1)
    log.length = 0
    for (let i = 0; i < 6; i++) await nextSlice()
    expect(log.includes('B'), 'read again though it was shown').toBe(false)
    expect(b.levels()).toEqual([4, 5, 2])
  })
  it('R6 a pane shown or gone before the slice is not read', async () => {
    const b = board([2, 2, 2])
    hidden.B = false
    b.h[2].unmount()
    await endOfTask()
    expect(log).toEqual(['A'])
  })

  it('R7 the pane that spends the slice ends its fit with it: the ones put off still get their turn', async () => {
    pass = 5
    expect(pass + 2 * CLEAN, 'NON-VACUITY: the three reads leave time in the slice').toBeLessThan(EARLY_FIT_SLICE_MS)
    expect(2 * pass, 'NON-VACUITY: ...and one step spends it').toBeGreaterThan(EARLY_FIT_SLICE_MS)
    const b = board([3, 3, 3])
    await endOfTask()
    expect(b.levels()).toEqual([3, 2, 2])
    expect(owedFitStats().earlyCut, 'NON-VACUITY: no fit was cut, so none asked for the next slice').toBe(0)
    await nextSlice()
    expect(b.levels()[1], 'nobody asked for the next slice').toBe(3)
    await nextSlice()
    expect(b.levels()).toEqual([3, 3, 3])
    expect(owedFitsPending()).toBe(0)
  })
})

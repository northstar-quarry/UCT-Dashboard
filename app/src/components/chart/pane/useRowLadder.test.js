// The one-row header ladder's fit (2026-11-19): a symbol switch keeps the level it has and the re-fit from the
// full row waits until the content rests, so a scan never pays ~10 synchronous re-renders per switch. A wider
// pane still re-fits at once; a clipped row still steps up before paint. jsdom lays nothing out, so `isClipped`
// is a fake: the row "needs" a level and clips below it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { REFIT_REST_MS } from './useRowLadder'

let need = 0                 // the level at which the row stops clipping
let renders = 0
let reads = 0                // isClipped calls: each is a forced layout on the real header
function useHarness(props) {
  renders++
  const [level, setLevel] = useState(0)
  useRowLadder({ on: true, max: 9, level, setLevel, isClipped: () => { reads++; return level < need }, ...props })
  return level
}

beforeEach(() => { vi.useFakeTimers(); need = 0; renders = 0; reads = 0 })
afterEach(() => { vi.useRealTimers() })

describe('useRowLadder', () => {
  it('climbs before paint until the row fits', () => {
    need = 3
    const { result } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(result.current).toBe(3)
  })

  it('a NEW SYMBOL keeps the level it has: no synchronous re-climb', () => {
    need = 3
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(result.current).toBe(3)
    renders = 0
    rerender({ width: 800, content: 'MSFT' })
    expect(result.current).toBe(3)
    expect(renders).toBe(1)                       // one render for the switch itself, no ladder steps
  })

  it('...and re-fits from the full row once the content has rested', () => {
    need = 3
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    rerender({ width: 800, content: 'MSFT' })
    need = 1                                       // MSFT's header is shorter: it can show more
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS - 10) })
    expect(result.current).toBe(3)               // a scan passing through never re-fits
    act(() => { vi.advanceTimersByTime(20) })
    expect(result.current).toBe(1)
  })

  it('a switch that keeps changing (a scan) never re-fits', () => {
    need = 2
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'A0' } })
    need = 0
    for (let i = 1; i < 10; i++) { rerender({ width: 800, content: `A${i}` }); act(() => { vi.advanceTimersByTime(800) }) }
    expect(result.current).toBe(2)
  })

  it('a new symbol whose header is LONGER still steps up before paint', () => {
    need = 2
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    need = 4
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(4)
  })

  it('a WIDER pane re-fits from the full row at once', () => {
    need = 3
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 600, content: 'AAPL' } })
    need = 1
    rerender({ width: 900, content: 'AAPL' })
    expect(result.current).toBe(1)
  })

  it('a NARROWER pane keeps the steps taken', () => {
    need = 2
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 900, content: 'AAPL' } })
    need = 0
    rerender({ width: 700, content: 'AAPL' })
    expect(result.current).toBe(2)
  })

  // ⚡ (2026-11-26) the rested re-fit walks DOWN from the level it has: the same level as a climb from 0, in two renders
  // when the fit is unchanged (it reset to 0 and re-climbed: one render and one forced layout per level)
  it('the rested re-fit with an unchanged fit takes two renders and two layout reads, not one per level', () => {
    need = 8
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(result.current).toBe(8)
    rerender({ width: 800, content: 'MSFT' })
    renders = 0
    reads = 0
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
    expect(result.current).toBe(8)
    expect(renders, 'level 7 (clips), back to level 8').toBe(2)
    expect(reads, 'one read per render').toBe(2)
  })

  it('the rested re-fit lands where a climb from the full row lands, for every level it starts on and every fit', () => {
    for (let from = 0; from <= 9; from++) {
      for (let fit = 0; fit <= from; fit++) {
        need = from
        const { result, rerender, unmount } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'A' } })
        expect(result.current).toBe(from)
        need = fit                                                     // the rested content needs this level
        rerender({ width: 800, content: 'B' })
        act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
        expect(result.current, `from ${from}, fit ${fit}`).toBe(fit)
        unmount()
      }
    }
  })

  it('a switch during the walk down ends it: the new content is fitted by the climb, never left clipped', () => {
    need = 5
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    rerender({ width: 800, content: 'MSFT' })
    need = 2
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
    expect(result.current).toBe(2)
    need = 6                                                           // a longer header arrives
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(6)
  })
})

// ⚡ (2026-11-26, the board switch) A REMOUNTED PANE STARTS AT ITS LAST FIT. A board switch mounts every chart pane anew,
// and each climbed its header ladder from the full row: one render of the pane (and StockChart under it) plus one
// forced layout per level (4.7 ms of a two-chart board switch, production build). A pane that has fitted at this width
// before now starts at that level and checks it the way the rested re-fit does: one step down (clipped there: back up
// one, done). The levels that fit are a run from the fitted level up, so it lands where the climb from 0 lands.
describe('useRowLadder: a remounted pane starts at its last fit', () => {
  const mount = (props) => renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL', ...props } })

  it('S1 (red first) a pane that fitted at this width before lands on that level with 3 layout reads, not one per level', () => {
    need = 6
    const settled = []
    const { result } = mount({ startLevelFor: (w) => (w === 800 ? 6 : 0), onSettled: (l) => settled.push(l) })
    expect(result.current).toBe(6)
    expect(reads, `${reads} layout reads to land on the level it fitted at`).toBeLessThanOrEqual(3)
    expect(settled.at(-1)).toBe(6)
  })

  it('S2 a remembered level that is now too HIGH (the header got shorter) walks down to the level the climb finds', () => {
    need = 2
    const { result } = mount({ startLevelFor: () => 6 })
    expect(result.current).toBe(2)
  })

  it('S3 a remembered level that is now too LOW (the header got longer) climbs on to the level the climb finds', () => {
    need = 5
    const { result } = mount({ startLevelFor: () => 2 })
    expect(result.current).toBe(5)
  })

  it('S4 the settled level is reported (what the next mount starts from), and a pane with nothing remembered climbs from 0', () => {
    need = 4
    const settled = []
    const { result } = mount({ startLevelFor: () => 0, onSettled: (l) => settled.push(l) })
    expect(result.current).toBe(4)
    expect(settled.at(-1)).toBe(4)
    // (2026-11-29) 0..2 climbed, then [2, 9] bisected (useRowLadder.bisect.test.js): 3 + 3 reads; the level is the climb's
    expect(reads).toBe(6)
  })

  it('S5 a remembered level at a DIFFERENT width is not used: the climb from 0', () => {
    need = 3
    const { result } = mount({ width: 640, startLevelFor: (w) => (w === 800 ? 6 : 0) })
    expect(result.current).toBe(3)
    expect(reads).toBe(5)   // (2026-11-29) 0..2 climbed, then [2, 9] bisected: the climb's level
  })
})

// (2026-11-29, the flip's ladder reads) a switch starts from the level that key last fitted at (startOnKeyChange)
describe('startOnKeyChange', () => {
  it('a switch to a key with a remembered level lands there, with no step-by-step climb', () => {
    const fits = { SPY: 0, DXC: 7 }
    let key = 'SPY'
    need = 0
    const { result, rerender } = renderHook((p) => useHarness({ ...p, startOnKeyChange: true, deferKey: key, startLevelFor: () => fits[key] }), { initialProps: { width: 800, content: 'SPY' } })
    expect(result.current).toBe(0)
    need = 7
    key = 'DXC'
    renders = 0
    rerender({ width: 800, content: 'DXC' })
    expect(result.current).toBe(7)
    expect(renders).toBeLessThanOrEqual(4)          // the switch, the start, its one-step-down check and back: never 7 steps
  })
  it('without a remembered level (0) the row keeps the level it has, as before', () => {
    let key = 'SPY'
    need = 3
    const { result, rerender } = renderHook((p) => useHarness({ ...p, startOnKeyChange: true, deferKey: key, startLevelFor: () => 0 }), { initialProps: { width: 800, content: 'SPY' } })
    expect(result.current).toBe(3)
    key = 'MSFT'
    rerender({ width: 800, content: 'MSFT' })
    expect(result.current).toBe(3)
  })
})

// (2026-11-29, the per-press reads) the rested re-fit's futile step down is reported, and skipped when it is known
describe('futile re-fits', () => {
  it('a step down that clips is reported (onDescentFailed), and a known one is not tried again (no read)', () => {
    need = 3
    const failed = []
    let known = false
    const { result, rerender } = renderHook((p) => useHarness({ ...p, onDescentFailed: (l) => { failed.push(l); known = true }, skipRefit: () => known }), { initialProps: { width: 800, content: 'AAPL' } })
    expect(result.current).toBe(3)
    rerender({ width: 800, content: 'AAPL|x' })          // new content: its re-fit runs once it has rested
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
    expect(failed).toEqual([3])                            // 3 -> 2 clipped -> back to 3, reported
    rerender({ width: 800, content: 'AAPL|y' })           // (its commit reads once, as any content change does)
    reads = 0
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
    expect(reads).toBe(0)                                  // known futile: no step down, no read at the rest
    expect(result.current).toBe(3)
  })
})

// (review of #3350) levels <= 2 are not monotone (the full label vs the ticker): a switch whose remembered start is <= 2
// climbs from the full row and settles at the LOWEST level that fits, never a descent that stops at the first clip
describe('startOnKeyChange at the non-monotone levels', () => {
  it('fits at 0 and 2, clips at 1: a remembered 2 still settles at 0', () => {
    const fitsAt = { 0: true, 1: false, 2: true }
    function useOdd(props) {
      const [level, setLevel] = useState(3)
      useRowLadder({ on: true, max: 9, level, setLevel, isClipped: () => !(fitsAt[level] ?? true), ...props })
      return level
    }
    let key = 'A'
    const { result, rerender } = renderHook((p) => useOdd({ ...p, startOnKeyChange: true, deferKey: key, startLevelFor: () => (key === 'B' ? 2 : 0) }), { initialProps: { width: 800, content: 'A' } })
    key = 'B'
    rerender({ width: 800, content: 'B' })
    expect(result.current).toBe(0)
  })
})

describe('startOnKeyChange re-checks a low remembered level', () => {
  it('already at a remembered 2 that could be 1: the switch tightens to 1', () => {
    let key = 'A'
    // A needs the ticker (2); B's row fits at 1, but at 2 it fits too: only a re-check finds the 1
    const fits = { A: { 0: false, 1: false, 2: true }, B: { 0: false, 1: true, 2: true } }
    function useLow(props) {
      const [level, setLevel] = useState(2)
      useRowLadder({ on: true, max: 9, level, setLevel, isClipped: () => !(fits[key][level] ?? true), ...props })
      return level
    }
    const { result, rerender } = renderHook((p) => useLow({ ...p, startOnKeyChange: true, deferKey: key, startLevelFor: () => 2 }), { initialProps: { width: 800, content: 'A' } })
    key = 'B'
    rerender({ width: 800, content: 'B' })
    expect(result.current).toBe(1)
  })
})

// (review of #3350, M1) the re-check costs 2-3 reads from the full row; a level PROVED for that key at this width (its climb
// read the level below clipped) is checked once instead
describe('startOnKeyChange: a proved low level is checked once', () => {
  function useKeyed(fits, keyOf, props) {
    const [level, setLevel] = useState(3)
    useRowLadder({ on: true, max: 9, level, setLevel, isClipped: () => { reads++; return !(fits[keyOf()][level] ?? true) }, ...props })
    return level
  }
  for (const l of [1, 2]) {
    it(`a proved ${l}: one read on the switch, and the row stays at ${l}`, () => {
      let key = 'A'
      const fits = { A: { 0: false, 1: false, 2: false }, B: { 0: false, 1: l <= 1, 2: true } }
      const { result, rerender } = renderHook((p) => useKeyed(fits, () => key, { ...p, startOnKeyChange: true, deferKey: key,
        startLevelFor: () => (key === 'B' ? l : 0), startProvedFor: () => key === 'B' }), { initialProps: { width: 800, content: 'A' } })
      expect(result.current).toBe(3)
      key = 'B'
      reads = 0
      rerender({ width: 800, content: 'B' })
      expect(result.current).toBe(l)
      expect(reads, 'reads on the switch to a proved level').toBe(1)
    })
  }
  it('an UNPROVED remembered 2 still re-checks from the full row (and finds the 1)', () => {
    let key = 'A'
    const fits = { A: { 0: false, 1: false, 2: false }, B: { 0: false, 1: true, 2: true } }
    const { result, rerender } = renderHook((p) => useKeyed(fits, () => key, { ...p, startOnKeyChange: true, deferKey: key,
      startLevelFor: () => (key === 'B' ? 2 : 0), startProvedFor: () => false }), { initialProps: { width: 800, content: 'A' } })
    key = 'B'
    rerender({ width: 800, content: 'B' })
    expect(result.current).toBe(1)
  })
  it('a proved level that now clips climbs on from it', () => {
    let key = 'A'
    const fits = { A: { 0: false, 1: false, 2: false }, B: { 0: false, 1: false, 2: false, 3: true } }
    const { result, rerender } = renderHook((p) => useKeyed(fits, () => key, { ...p, startOnKeyChange: true, deferKey: key,
      startLevelFor: () => (key === 'B' ? 2 : 0), startProvedFor: () => true }), { initialProps: { width: 800, content: 'A' } })
    key = 'B'
    rerender({ width: 800, content: 'B' })
    expect(result.current).toBe(3)
  })
  it('onSettled says proved for a climb from the full row, not for a level kept from other content', () => {
    need = 2
    const out = []
    const { rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'A', onSettled: (lv, pr) => out.push([lv, pr]) } })
    expect(out.at(-1)).toEqual([2, true])
    out.length = 0
    rerender({ width: 800, content: 'B', onSettled: (lv, pr) => out.push([lv, pr]) })
    expect(out.at(-1)).toEqual([2, false])
  })
})

// (review of #3350) the proof is for the content it was read on: proved at 2 with content A, the switch back with content B
// (a shorter info row) where 1 fits re-checks from the full row and lands at 1 in the switch's own commit (before paint)
describe('a proof is per content', () => {
  it('proved at 2 on A; back with B where 1 fits: 1, with no timer run', () => {
    let key = 'X'
    let content = 'X'
    const proofs = { 'B|A': 2 }   // `${key}|${content}` -> the proved level
    const fits = { X: { 0: false, 1: false, 2: false }, B: { 0: false, 1: true, 2: true } }
    function useP(props) {
      const [level, setLevel] = useState(3)
      useRowLadder({ on: true, max: 9, level, setLevel, isClipped: () => !(fits[key][level] ?? true), ...props })
      return level
    }
    const { result, rerender } = renderHook((p) => useP({ ...p, startOnKeyChange: true, deferKey: key,
      startLevelFor: () => (key === 'B' ? 2 : 0), startProvedFor: () => proofs[`${key}|${content}`] === 2 }), { initialProps: { width: 800, content } })
    expect(result.current).toBe(3)
    key = 'B'; content = 'B-short'
    rerender({ width: 800, content })
    expect(result.current).toBe(1)
  })
  it('a step taken because the row read clipped is proved', () => {
    need = 3
    const out = []
    const { rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'A', onSettled: (lv, pr) => out.push([lv, pr]) } })
    need = 4
    out.length = 0
    rerender({ width: 800, content: 'B', onSettled: (lv, pr) => out.push([lv, pr]) })   // kept 3 clips: one step to 4
    expect(out.at(-1)).toEqual([4, true])
  })
})

// (2026-11-29, the zero-shift trace) the step log is opt-in: nothing without window.__uctLadderTrace, the steps with it
describe('the opt-in step log', () => {
  afterEach(() => { delete window.__uctLadderTrace; delete window.__uctLadderTraceArmed; delete window.__uctLadderTraceTotal })
  it('records nothing unless a diagnostic run asked for it', () => {
    need = 2
    renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(window.__uctLadderTrace).toBeUndefined()
  })
  it('records the start and every decision when asked', () => {
    window.__uctLadderTrace = []
    need = 2
    renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    const kinds = window.__uctLadderTrace.map((r) => r.k)
    expect(kinds[0]).toBe('start')
    expect(kinds.filter((k) => k === 'act').length).toBeGreaterThanOrEqual(3)
    expect(window.__uctLadderTrace.some((r) => r.k === 'act' && r.clipped === true && r.l === 0)).toBe(true)
  })
  it('marks itself armed, counts every entry and keeps only the LAST 400', () => {
    window.__uctLadderTrace = Array.from({ length: 400 }, (_, i) => ({ old: i }))
    delete window.__uctLadderTraceTotal
    need = 2
    renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(window.__uctLadderTraceArmed).toBe('ladder-v2')
    expect(window.__uctLadderTrace.length).toBe(400)
    expect(window.__uctLadderTrace[399].k).toBeDefined()        // the newest kept
    expect(window.__uctLadderTrace[0].old).toBeGreaterThan(0)   // the oldest dropped
    expect(window.__uctLadderTraceTotal).toBeGreaterThan(3)
  })
})

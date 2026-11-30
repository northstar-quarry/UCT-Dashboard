// THE COLD FIT BISECTS (2026-11-29, the cold first open of /charts: ~95 ms of forced layouts on the paint path, rig
// 46290894220). A pane fitting from nothing (a mount, a wider pane; no remembered level) used to climb one level per read.
//   B1  EQUALITY: for every ladder length and every level the row first fits at (and "never fits"), the level chosen is the
//       one the one-per-read climb chose: min(need, max). The levels are cumulative (ChartPane: every step is
//       `rowLevel >= n`), so "clipped at l" is monotone in l; B4 pins that.
//   B2  FEWER READS: the climb to BISECT_FROM, then at most ceil(log2(max - BISECT_FROM + 1)) + 1 more; for a fit at least that deep, never more than the climb's
//       (a fit within the first level or two can take a read or two more than the climb did: the price of the bound).
//   B3  NO HEADER JUMP: every probe is a layout-effect re-render of the mount's own commit chain (no frame, no timer is
//       asked for), so the browser cannot paint a level before the final one: the fit is complete when the mount returns.
//   B4  the ladder's levels in ChartPane are all `rowLevel >= <n>` (cumulative): the monotonicity B1 rests on.
// A switch (a content change at the same width) still climbs one level per read: useRowLadder.frame.test.js F3.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { renderHook } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { BISECT_FROM } from './useRowLadder'

let rafAsked = 0
let origRaf
beforeEach(() => { vi.useFakeTimers(); rafAsked = 0; origRaf = globalThis.requestAnimationFrame; globalThis.requestAnimationFrame = () => { rafAsked++; return 0 } })
afterEach(() => { vi.useRealTimers(); globalThis.requestAnimationFrame = origRaf })

function run(max, need, clippedAt = null) {
  let reads = 0
  const { result } = renderHook(() => {
    const [level, setLevel] = useState(0)
    useRowLadder({ on: true, max, level, setLevel, width: 800, content: 'AAPL', isClipped: () => { reads++; return clippedAt ? clippedAt(level) : level < need } })
    return level
  })
  return { level: result.current, reads }
}

describe('the cold fit bisects the ladder', () => {
  it('B1/B2/B3 every ladder length x every first-fitting level', () => {
    for (let max = 1; max <= 16; max++) {
      // the climb to BISECT_FROM (3 reads), then a bisection of [BISECT_FROM, max]
      const bound = BISECT_FROM + 1 + Math.ceil(Math.log2(Math.max(1, max - BISECT_FROM) + 1)) + 1
      for (let need = 0; need <= max + 1; need++) {
        const { level, reads } = run(max, need)   // no timer advanced, no frame run: B3
        const climb = Math.min(need, max)
        expect(level, `max ${max} need ${need}`).toBe(climb)                       // B1
        expect(reads, `reads max ${max} need ${need}`).toBeLessThanOrEqual(Math.max(bound, 1))  // B2
        if (climb + 1 >= bound) expect(reads).toBeLessThanOrEqual(climb + 1)   // a deep fit: never more than the climb
      }
    }
    expect(rafAsked).toBe(0)   // B3: no probe waits for a frame
  })
  it('B2 the board measured on the rig (~12 levels climbed): 13 reads before, at most 6 now', () => {
    expect(run(14, 12).reads).toBeLessThanOrEqual(6)
  })
  it('B4 the ladder levels in ChartPane are cumulative (`rowLevel >= n`)', () => {
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/chart/pane/ChartPane.jsx'), 'utf8')
    const uses = src.match(/rowLevel\s*(>=|<=|===|==|<|>|!==)/g) || []
    expect(uses.length).toBeGreaterThan(8)
    expect(uses.filter((u) => !/>=$/.test(u))).toEqual([])
  })
})

describe('review of #3287: the label-swapping levels are climbed, not bisected', () => {
  it('fits at 1, clips at 2-3 (a narrow cold company name under titleMode company): level 1, as the climb', () => {
    for (let max = 3; max <= 16; max++) {
      expect(run(max, 0, (l) => l === 0 || l === 2 || l === 3).level, `max ${max}`).toBe(1)
    }
  })
  it('below BISECT_FROM the fit reads one level at a time; the bisection starts at level 2', () => {
    expect(BISECT_FROM).toBe(2)
    for (let need = 0; need <= BISECT_FROM; need++) expect(run(14, need).reads).toBe(need + 1)
  })
})


// (2026-11-29, the mount-commit PR) the settled level equals the one-per-read climb's across widths and contents: a row
// whose first fitting level depends on both (a narrower pane or a longer header needs a deeper level), mounted at every
// pair, and one pane widened step by step (each wider width is a fit from nothing: startFrom at 0, no memory)
describe('equality with the linear climb across widths and contents', () => {
  const MAX = 14
  const needOf = (w, c) => Math.max(0, Math.min(MAX + 1, Math.ceil((900 - w) / 40) + c.length - 3))
  const climb = (w, c) => { let l = 0; while (l < MAX && l < needOf(w, c)) l++; return l }
  const WIDTHS = [300, 340, 380, 466, 520, 610, 700, 800, 900]
  const CONTENTS = ['SPY', 'AAPL', 'GOOGL', 'BRK.B x', 'A VERY LONG NAME']
  function useW(props) {
    const [level, setLevel] = useState(0)
    useRowLadder({ on: true, max: MAX, level, setLevel, isClipped: () => level < needOf(props.width, props.content), ...props })
    return level
  }
  it('every (width, content) mount settles where the climb does', () => {
    for (const w of WIDTHS) for (const c of CONTENTS) {
      const { result, unmount } = renderHook((p) => useW(p), { initialProps: { width: w, content: c } })
      expect(result.current, `w ${w} c ${c}`).toBe(climb(w, c))
      unmount()
    }
  })
  it('one pane widened step by step settles where the climb does at every width', () => {
    for (const c of CONTENTS) {
      const { result, rerender, unmount } = renderHook((p) => useW(p), { initialProps: { width: WIDTHS[0], content: c } })
      for (const w of WIDTHS) {
        rerender({ width: w, content: c })
        expect(result.current, `w ${w} c ${c}`).toBe(climb(w, c))
      }
      unmount()
    }
  })
})

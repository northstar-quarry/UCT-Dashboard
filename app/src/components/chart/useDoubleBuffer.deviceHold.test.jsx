// ⛔⛔ (2026-12-02) A FLIP ASKS THE DEVICE RULE THE SWITCH ASKS (prefetch.deviceHold, hooks/useSymbolHandoff `refusedNow`).
// A hidden intraday chart that painted this browser's device copy, its own request unanswered, keeps that copy when it
// goes behind (2 minutes, a rolled bucket): its own paint rule exempts a key it has shown, the store's bars did not
// move, and the bars proof passes. The switch holds such a copy back; so must the flip.
//   H1 CONTROL: the rule holds nothing (a server answer, no device rows): the press flips; the rule was asked for the
//      hidden chart's own key, as a read only (`peekOnly`)
//   H2 'stale': refused 'device-hold', the normal switch; never a flip
//   H3 'ext-hours': refused the same way
//   H4 the handoff's early look (flipReady.flipReadyFor) agrees: it never promises a flip the press refuses
//   H5 the rule throwing is no refusal and no crash (a proof never costs a press)
//   H6 nothing asked when the press is refused before (no hidden layer on the row)
//   (the rule itself, on the real store: data/barStore/prefetch.tailDevice.test.js T3)
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
const HOLD = vi.hoisted(() => ({ answer: null, calls: [], saved: null }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true,
  savedHold: () => { if (HOLD.saved === 'throw') throw new Error('x'); return HOLD.saved },
  deviceHold: (sym, tf, opts) => { HOLD.calls.push([sym, tf, opts]); if (HOLD.answer === 'throw') throw new Error('x'); return HOLD.answer } }))
// the hidden layer's waiting re-render (forwardWhileCurrent), driven per test: `pending` says one waits; the flush runs it
const FR = vi.hoisted(() => ({ pending: false, onFlush: null }))
vi.mock('./boardVisibility', async (orig) => {
  const m = await orig()
  return {
    ...m,
    hasPendingCurrent: (vis) => FR.pending || m.hasPendingCurrent(vis),
    flushCurrentNow: (vis) => { if (!FR.pending) return m.flushCurrentNow(vis); FR.pending = false; FR.onFlush?.(); return 1 },
  }
})

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const { flipReadyFor } = await import('./flipReady')
import fs from 'node:fs'
import path from 'node:path'

const ROWS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bar = (i, c = 10) => ({ t: 1_700_000_000 + i * 86_400, o: c, h: c + 1, l: c - 1, c, v: 100 })
const store = new Map()
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
const SCOPE = {}, MEMBER = {}
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: '5', tfBar: ['5', '60', 'D'], settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return null
}
const reportOne = (i) => act(() => { const s = last.syms[i], tf = last.tfs[i]; last.reporters[i]({ sym: s, tf, ext: false, bars: store.get(keyOf(s, tf)), cutoff: null }) })
const flush = () => act(() => { for (const f of frames.splice(0)) f() })
const settle = () => { for (let k = 0; k < 4; k++) { last.syms.forEach((s, i) => { if (s) reportOne(i) }); flush() } }
const centre = (sym) => {
  const at = (k) => ROWS[(((ROWS.indexOf(sym) + k) % ROWS.length) + ROWS.length) % ROWS.length]
  act(() => { nf.publishScanNeighbors(sym, [at(1), at(2)], [at(-1), at(-2)]) })
}
const stats = () => db.doubleBufferStats()
beforeEach(() => {
  frames.length = 0; last = null; FR.pending = false; FR.onFlush = null
  HOLD.answer = null; HOLD.saved = null; HOLD.calls.length = 0
  store.clear()
  for (const s of ROWS) for (const tf of ['5', '60', 'D']) store.set(keyOf(s, tf), Object.freeze([bar(0), bar(1), bar(2)]))
  __setDoubleBufferBarsSourceForTests((k) => store.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  __resetTfHabitForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** BBB in front, CCC prepared and reported on a hidden layer. */
function ready() {
  centre('BBB')
  const h = render(<Widget sym="BBB" />)
  settle()
  expect(last.syms.some((s, i) => i !== last.front && s === 'CCC'), 'NON-VACUITY: the next row is prepared').toBe(true)
  HOLD.calls.length = 0
  return h
}

describe('useDoubleBuffer: a flip asks the device rule the switch asks', () => {
  it('H1 CONTROL: nothing held back: the press flips, and the rule was asked for the hidden chart key as a read only', () => {
    const h = ready()
    const f = last.front
    h.rerender(<Widget sym="CCC" />)
    expect(stats().why).toEqual({ flip: 1 })
    expect(last.front).not.toBe(f)
    expect(HOLD.calls.length).toBeGreaterThan(0)
    for (const c of HOLD.calls) expect(c).toEqual(['CCC', '5', { showExtended: false, viewWindow: null, peekOnly: true }])
  })

  for (const [name, answer] of [['H2', 'stale'], ['H3', 'ext-hours']]) {
    it(`${name} the device rule holds the copy back ('${answer}'): refused 'device-hold', the normal switch`, () => {
      const h = ready()
      const f = last.front
      HOLD.answer = answer
      h.rerender(<Widget sym="CCC" />)
      expect(stats().why).toEqual({ 'device-hold': 1 })
      expect(stats().flips).toBe(0)
      expect(last.front, 'the front layer takes the new symbol itself').toBe(f)
      expect(last.syms[f]).toBe('CCC')
    })
  }

  // (2026-12-10) and the switch's rule for a saved copy no server answer has confirmed (prefetch.savedHold)
  for (const answer of ['behind', 'stale']) {
    it(`H7 the saved copy is held back ('${answer}'): refused 'saved-hold', the normal switch; the early look agrees`, () => {
      const h = ready()
      const f = last.front
      expect(flipReadyFor(MEMBER, 'CCC'), 'CONTROL').toBe(true)
      HOLD.saved = answer
      expect(flipReadyFor(MEMBER, 'CCC')).toBe(false)
      h.rerender(<Widget sym="CCC" />)
      expect(stats().why).toEqual({ 'saved-hold': 1 })
      expect(stats().flips).toBe(0)
      expect(last.front).toBe(f)
    })
  }
  it('H8 the saved rule throwing is no refusal', () => {
    const h = ready()
    HOLD.saved = 'throw'
    h.rerender(<Widget sym="CCC" />)
    expect(stats().why).toEqual({ flip: 1 })
  })

  it('H4 the early look agrees: no flip promised while the copy is held back', () => {
    ready()
    expect(flipReadyFor(MEMBER, 'CCC'), 'CONTROL').toBe(true)
    HOLD.answer = 'stale'
    expect(flipReadyFor(MEMBER, 'CCC')).toBe(false)
  })

  it('H5 the rule throwing is no refusal', () => {
    const h = ready()
    HOLD.answer = 'throw'
    h.rerender(<Widget sym="CCC" />)
    expect(stats().why).toEqual({ flip: 1 })
  })

  it('H6 a press refused before the rule (no layer on the row) does not ask it', () => {
    const h = ready()
    HOLD.answer = 'stale'
    h.rerender(<Widget sym="EEE" />)
    expect(stats().flips).toBe(0)
    expect(stats().why['device-hold']).toBeUndefined()
    expect(HOLD.calls).toEqual([])
  })

  it('the hunk as written (comments stripped, with a control)', () => {
    const js = fs.readFileSync(path.resolve(import.meta.dirname, 'useDoubleBuffer.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/deviceHold\(report\.sym, report\.tf, \{ showExtended: !!report\.ext, viewWindow: reportWindow\(report\), peekOnly: true \}\)/g)).toHaveLength(1)
    expect(js.match(/deviceHold\(/g), 'the one call, and it is the read-only one').toHaveLength(1)
    expect(js.match(/why: 'device-hold'/g)).toHaveLength(1)
    expect(js.match(/why: 'shadow-short'/g), 'CONTROL').toHaveLength(1)
  })
})

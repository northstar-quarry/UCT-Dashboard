// ⚡⚡ (2026-12-28, the press profile, design A: 22 of the 33 charts that refused a swap at normal speed were refused 'stale'
// with the layer's re-render WAITING) FRESHEN, THEN SWAP (useDoubleBuffer's freshener: flipReady setFlipFreshen). A hidden
// layer that DREW the pressed row and is only behind the store runs its waiting re-render in the press, and the press swaps
// to it. Two phases: `would` answers without rendering anything; `run` freshens and asks the unchanged proof again.
//   F1 stale, its re-render waiting, everything else alike: would is 'freshen' and renders nothing; run runs the waiting
//      re-render as a synchronous pass, the layer's new report proves the flip, and the chart swaps (the swap's own door)
//   F2 stale with NOTHING waiting: no (there is no re-render to run: the normal switch, as before)
//   F3 a view difference ('view-zoom'): no, and nothing is rendered for it
//   F4 the hidden layer on another row ('shadow-other-row'), or not reported: no
//   F5 the device rule would hold the copy back ('device-hold'), the saved-copy rule ('saved-hold'), rows short of the view
//      ('shadow-short'): no
//   F6 a page whose press draws are over budget: no
//   F7 the switch off: no, and run does nothing
//   F8 what a swap refuses anyway: a replay cutoff, a widget showing its symbol outside its layers (`swapOk`), a store that
//      names no revision, a layer out of the document: no
//   F9 a freshen that did not end in a proved flip is counted (`freshenRefused`) and stops the freshens on the page for
//      FRESHEN_LOST_BACKOFF_MS; then one may try again
//   F10 a layer that swaps as it is answers 'swap', and nothing runs
//   F11 the log: a swap after a freshen says so (`fresh`, `swap`: freshenSwapped); a press React-rendered after one too
//       (`fresh`, no `swap`: freshenLost, the count the two-phase ask keeps at 0)
//   F12 the question changes nothing: after `would` the press is still decided on the layer's own report ('stale')
//   F13 (the review of #6671, finding 2) `run` FRAMES the freshened layer as its report would have (the mirror: the front's
//       width at the pin the layer's reserve gives now), once, after the flush and before the proof reads the views. A
//       layer that READS at its pin is framed too (its pass has stated another frame the library has not drawn yet: on
//       the real chart, StockChart.freshenPass.test.jsx R2 / R3); one whose pin is not known is left alone
//   F14 (finding 5) the device rule, the saved-copy rule and the cover are asked AGAIN after the freshen: a refusal that
//       appears during the pass stops the swap (F5 sets each before `would`, which only shows the question is asked first)
//   F15 (finding 3) THE FRESHEN'S OWN BUDGET, wired: a page whose freshens cost over the budget (no press pre-render sample
//       at all: a keyboard session) stops freshening, counted `freshenHeld.budget`; the press is the React switch and is
//       counted in `stalePending` beside `freshenLost`; one press per FRESHEN_REPROBE_MS freshens again
//   F16 a page over budget on POINTER draws is held too, and is re-probed the same way (never off until reload)
//   F17 the stop after a lost freshen is counted `freshenHeld.backoff`; a press with nothing waiting asks no decision
//   F18 (the second review) a freshen is counted under the press KIND the host handed down (`freshenBy`); none: 'sym'
//   F19 (the referee's runs on #6671) A LAYER TOO DEEP IS NOT FRESHENED: when the rows its pass WILL hold (the store's
//       now, not the rows it drew) are over FRESHEN_MAX_ROWS, `would` is no before anything is rendered, counted
//       `freshenHeld.rows`; at the cap it freshens, and the freshen is logged with its rows (`freshenCosts`)
//       (the cap's own arithmetic: doubleBuffer.freshenBudget.test.js B8, B9)
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
const HOLD = vi.hoisted(() => ({ device: null, saved: null, rows: 0 }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => HOLD.rows, deepPending: () => true, lakePending: () => true, historyComplete: () => false,
  deviceHold: () => HOLD.device, savedHold: () => HOLD.saved }))
// the hidden layer's waiting re-render (boardVisibility forwardWhileCurrent), driven per test: `pending` says one waits; the
// flush runs it (`onFlush`: what the layer's chart does then) and notes whether it ran inside a synchronous pass
const FR = vi.hoisted(() => ({ pending: false, onFlush: null, inSync: [], over: false }))
vi.mock('./boardVisibility', async (orig) => {
  const m = await orig()
  return {
    ...m,
    hasPendingCurrent: (vis) => FR.pending || m.hasPendingCurrent(vis),
    pressRenderOverBudget: () => FR.over || m.pressRenderOverBudget(),
    flushCurrentNow: (vis) => {
      if (!FR.pending) return m.flushCurrentNow(vis)
      FR.inSync.push(m.syncPassRunning())
      FR.pending = false
      FR.onFlush?.()
      return 1
    },
  }
})

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __setDoubleBufferRevForTests, __endProofTaskForTests, __resetFlipSwapStatsForTests, __resetFreshenForTests, FRESHEN_LOST_BACKOFF_MS, flipSwapStats } = await import('./useDoubleBuffer')
const { flipFreshenWould, flipFreshen, flipSwapCan, flipSwapApply, flipReadyFor } = await import('./flipReady')
const { __setPressFreshenForTests } = await import('./pressSwitch')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC']
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes, last, rev, reads, els
const SCOPE = {}, MEMBER = {}
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => els, ...props })
  React.useLayoutEffect(() => { last = v })
  return null
}
const reportNow = (i, sym, extra = {}) => { last.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null, ...extra }) }
const report = (i, sym, extra) => act(() => { reportNow(i, sym, extra) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const bar = (t, c) => Object.freeze({ t, o: c, h: c, l: c, c, v: 1 })
const stats = () => db.doubleBufferStats()

beforeEach(() => {
  frames.length = 0; last = null; rev = 1; reads = 0
  FR.pending = false; FR.onFlush = null; FR.inSync.length = 0; FR.over = false
  HOLD.device = null; HOLD.saved = null; HOLD.rows = 0
  for (const [i, s] of SYMS.entries()) bars[s] = Object.freeze([bar(1, i + 1), bar(2, i + 2), bar(3, i + 3)])
  __setDoubleBufferBarsSourceForTests((k, r) => (r && bars[r.sym]) || null)
  __setDoubleBufferRevForTests(() => rev)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => { reads += 1; return p.m }; p.viewDo = () => {}; return p })
  els = [0, 1].map(() => document.body.appendChild(document.createElement('div')))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetFlipSwapStatsForTests(); __resetFreshenForTests(); __endProofTaskForTests()
  __setPressFreshenForTests(true)
})
afterEach(() => {
  for (const el of els) el.remove()
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferRevForTests(null); __endProofTaskForTests()
  __setPressFreshenForTests(null); __resetFreshenForTests()
  vi.useRealTimers()
})

/** Front AAA drawn and reported, the hidden layer on BBB and reported. */
function start(props = {}, extra = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" {...props} />)
  report(0, 'AAA', extra)
  flushFrames()
  expect(last.syms, 'NON-VACUITY: the hidden layer holds the row ahead').toEqual(['AAA', 'BBB'])
  report(1, 'BBB', extra)
  __endProofTaskForTests()
  reads = 0
  return h
}
/** The store takes other bars for BBB than the hidden chart drew (an older bar differs: no tail flip), and that chart's
 *  re-render waits; run, it reports the store's bars of now, as the chart's own pass does. */
function goStale({ waiting = true, extra = {} } = {}) {
  bars.BBB = Object.freeze([bar(1, 7), bar(2, 3), bar(3, 4), bar(4, 5)])
  rev += 1
  FR.pending = waiting
  FR.onFlush = () => reportNow(1, 'BBB', extra)
}

describe('useDoubleBuffer: freshen, then swap', () => {
  it('F1 stale with its re-render waiting: would says freshen and renders nothing; run freshens in a synchronous pass and the chart swaps', () => {
    start()
    goStale()
    act(() => {
      expect(flipSwapCan(MEMBER, 'BBB'), 'NON-VACUITY: the layer does not swap as it is').toBe(false)
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(FR.inSync, 'the question ran the hidden re-render').toEqual([])
      expect(FR.pending).toBe(true)
      expect(flipFreshen(MEMBER, 'BBB'), 'the freshened layer does not swap').toBe(true)
      expect(FR.inSync, 'the waiting re-render did not run as ONE synchronous pass').toEqual([true])
      expect(flipSwapCan(MEMBER, 'BBB')).toBe(true)
      expect(flipSwapApply(MEMBER, 'BBB')).toBe(true)
    })
    expect(flipSwapStats().applied).toBe(1)
    expect(stats().freshened).toBe(1)
    expect(stats().freshenRefused).toBe(0)
    expect(stats().freshenBy).toEqual({ sym: 1 })
    expect(stats().freshenMs.length).toBe(1)
    expect(stats().why).toEqual({ flip: 1 })
  })

  it('F2 stale with nothing waiting: no', () => {
    start()
    goStale({ waiting: false })
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB'), 'NON-VACUITY: stale').toBe(false)
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    expect(stats().freshened).toBe(0)
  })

  it('F3 a view difference once current: no, and nothing is rendered', () => {
    start()
    goStale()
    panes[1].m = { ...meta(), frame: { fromRight: 300, toRight: -8, locked: false } }   // another zoom: 'view-zoom'
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    expect(FR.inSync, 'a layer was rendered for a press the view refuses').toEqual([])
    expect(FR.pending).toBe(true)
  })

  it('F4 the hidden layer on another row, or not reported: no', () => {
    start()
    goStale()
    act(() => { expect(flipFreshenWould(MEMBER, 'CCC')).toBe(false) })
    expect(FR.inSync).toEqual([])
    // not reported: the layer re-targeted to CCC, its chart yet to draw it
    nf.publishScanNeighbors('AAA', ['CCC'], [])
    flushFrames()
    act(() => {})
    FR.pending = true
    act(() => { expect(flipFreshenWould(MEMBER, 'CCC'), 'a layer that never drew the row was freshened').toBe(false) })
    expect(FR.inSync).toEqual([])
  })

  for (const [name, set] of [['device-hold', () => { HOLD.device = 'stale' }], ['saved-hold', () => { HOLD.saved = 'behind' }], ['shadow-short', () => { HOLD.rows = 1 }]]) {
    it(`F5 ${name} once current: no`, () => {
      start()
      goStale()
      act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'CONTROL: without the rule it freshens').toBe('freshen') })
      set()
      act(() => {
        expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
        expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
      })
      expect(FR.inSync).toEqual([])
    })
  }

  it('F6 a page whose press draws are over budget: no', () => {
    start()
    goStale()
    FR.over = true
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    expect(FR.inSync).toEqual([])
    FR.over = false
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'CONTROL').toBe('freshen') })
  })

  it('F7 the switch off: no, and run does nothing', () => {
    start()
    goStale()
    __setPressFreshenForTests(false)
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    expect(FR.inSync).toEqual([])
    expect(reads, 'the switch off still read the views').toBe(0)
    expect(stats().freshened + stats().freshenMissed).toBe(0)
  })

  it('F8 what a swap refuses anyway: a cutoff, swapOk false, no revision, a layer out of the document', () => {
    // a replay cutoff both layers drew under
    const cut = '2020-01-02'
    start({ cutoff: cut }, { cutoff: cut })
    goStale({ extra: { cutoff: cut } })
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB'), 'NON-VACUITY: stale under the cutoff').toBe(false)
      expect(flipFreshenWould(MEMBER, 'BBB'), 'freshened under a replay cutoff (a swap is never applied there)').toBe(false)
    })
    expect(stats().log.length).toBe(0)
  })
  it('F8b swapOk false: no', () => {
    start({ swapOk: () => false })
    goStale()
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    expect(FR.inSync).toEqual([])
  })
  it('F8c a store that names no revision: no', () => {
    start()
    goStale()
    __setDoubleBufferRevForTests(() => null)
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    __setDoubleBufferRevForTests(() => rev)
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'CONTROL').toBe('freshen') })
  })
  it('F8d a layer out of the document: no', () => {
    start()
    goStale()
    els[1].remove()
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    expect(FR.inSync).toEqual([])
  })

  it('F9 a freshen that proved no flip is counted and stops the freshens for FRESHEN_LOST_BACKOFF_MS', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    start()
    goStale()
    FR.onFlush = () => {}   // the re-render ran and the chart reported nothing new (its report waits for the host worker)
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB'), 'a layer that did not report was called swappable').toBe(false)
      expect(flipSwapCan(MEMBER, 'BBB')).toBe(false)
    })
    expect(stats().freshened).toBe(1)
    expect(stats().freshenRefused).toBe(1)
    // the re-render waits again: nobody freshens on this page for the backoff
    FR.pending = true
    FR.onFlush = () => reportNow(1, 'BBB')
    act(() => { vi.advanceTimersByTime(FRESHEN_LOST_BACKOFF_MS - 1000) })
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'freshened again right after a lost freshen').toBe(false) })
    expect(FR.inSync.length).toBe(1)
    act(() => { vi.advanceTimersByTime(2000) })
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB'), 'the backoff never ended').toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
    })
    expect(stats().freshened).toBe(2)
    expect(stats().freshenRefused).toBe(1)
  })

  it('F10 a layer that swaps as it is answers swap, and nothing runs', () => {
    start()
    FR.pending = true   // (a re-render waits, yet the layer's bars are the store's: pending is not stale)
    FR.onFlush = () => { throw new Error('a current layer was flushed') }
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('swap')
      expect(flipSwapApply(MEMBER, 'BBB')).toBe(true)
    })
    expect(FR.inSync).toEqual([])
    expect(stats().freshened).toBe(0)
    expect(stats().log.at(-1)).toMatchObject({ why: 'flip' })
    expect(stats().log.at(-1).fresh, 'a swap with no freshen was logged as freshened').toBeUndefined()
  })

  it('F11 the log says which presses were freshened: swapped, or React-rendered after all', () => {
    const h = start()
    goStale()
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
      expect(flipSwapApply(MEMBER, 'BBB')).toBe(true)
    })
    expect(stats().log.at(-1)).toMatchObject({ sym: 'BBB', why: 'flip', fresh: true, swap: true })
    expect(stats().freshenSwapped).toBe(1)
    expect(stats().freshenLost).toBe(0)
    // back on AAA with BBB hidden and stale again: this time the press is React-rendered in the freshen's own task
    act(() => { h.rerender(<Widget sym="BBB" />) })
    __endProofTaskForTests()
    nf.publishScanNeighbors('BBB', ['AAA'], [])
    report(1, 'BBB')
    flushFrames()
    report(0, 'AAA')
    expect(last.syms[last.front], 'NON-VACUITY: BBB in front').toBe('BBB')
    expect(last.syms.includes('AAA'), 'NON-VACUITY: AAA on the hidden layer').toBe(true)
    __endProofTaskForTests()
    bars.AAA = Object.freeze([bar(1, 9), bar(2, 8), bar(3, 7), bar(4, 6)])
    rev += 1
    FR.pending = true
    FR.onFlush = () => reportNow(0, 'AAA')
    act(() => {
      expect(flipFreshenWould(MEMBER, 'AAA')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'AAA')).toBe(true)
      h.rerender(<Widget sym="AAA" />)   // the board wrote the symbol at once: a sibling could not swap
    })
    expect(stats().log.at(-1)).toMatchObject({ sym: 'AAA', why: 'flip', fresh: true, swap: false })
    expect(stats().freshenLost).toBe(1)
    expect(stats().freshenSwapped).toBe(1)
  })

  it('F12 the question changes nothing: the press is still decided on the layer own report', () => {
    const h = start()
    goStale()
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      h.rerender(<Widget sym="BBB" />)
    })
    expect(stats().why, 'would-it-flip-once-current was taken for the decision').toEqual({ stale: 1 })
    expect(stats().flips).toBe(0)
    expect(last.front, 'the normal switch of the front').toBe(0)
    expect(stats().log.at(-1).fresh).toBeUndefined()
  })

  it('F13 run frames the freshened layer as its report would have, after the flush and before the proof', () => {
    start()
    goStale()
    const seq = []
    // the freshened chart's pass moved it off its pin: the bar it lacked came in, the reserve it was pinned with went
    // (pinReserve 0) and the library kept its right edge, one bar past the pin its reserve gives now (the front: 160 bars
    // wide on a 1000 px plot, a 5% margin: 8 bars)
    FR.onFlush = () => { seq.push('flush'); reportNow(1, 'BBB'); panes[1].m = { ...meta(), pinReserve: 0, frame: { fromRight: 151, toRight: -9, locked: false } } }
    panes[1].viewDo = (cmd, f) => { seq.push([cmd, f.fromRight, f.toRight]); panes[1].m = { ...panes[1].m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: false } } }
    const read = panes[1].getDateMeta
    panes[1].getDateMeta = () => { seq.push('read'); return read() }
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(seq.filter((x) => Array.isArray(x)), 'the question framed a layer').toEqual([])
      seq.length = 0
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
      expect(flipSwapApply(MEMBER, 'BBB')).toBe(true)
    })
    const writes = seq.filter((x) => Array.isArray(x))
    expect(writes.length, 'the freshened layer was not framed in the press, or not once').toBe(1)
    expect(writes[0][0]).toBe('restoreView')
    expect(writes[0][1], 'the frame is not the front width at the pin').toBeCloseTo(152, 6)
    expect(writes[0][2], 'the frame is not the pin the layer reserve gives now').toBeCloseTo(-8, 6)
    const at = seq.findIndex((x) => Array.isArray(x))
    expect(seq.indexOf('flush'), 'NON-VACUITY: the waiting re-render ran').toBeGreaterThan(-1)
    expect(seq.indexOf('flush'), 'the layer was framed before its re-render ran').toBeLessThan(at)
    expect(seq.lastIndexOf('read'), 'the proof was asked before the layer was framed').toBeGreaterThan(at)
    expect(flipSwapStats().applied).toBe(1)
    expect(stats().freshenRefused).toBe(0)
  })

  it('F13b a freshened layer that READS at its pin is framed too; one whose pin is not known is left alone', () => {
    start()
    goStale()
    const writes = []
    // right after its pass the chart reads at the pin (152, -8), and its pass has stated another frame for the library's
    // next draw (StockChart.freshenPass.test.jsx R3): the pin is stated again
    FR.onFlush = () => { reportNow(1, 'BBB'); panes[1].m = { ...meta(), pinReserve: 0 } }
    panes[1].viewDo = (cmd, f) => { writes.push([cmd, f.fromRight, f.toRight]) }
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
    })
    expect(writes.length, 'a layer that read at its pin was not framed: the frame its pass stated is what the library draws').toBe(1)
    expect(writes[0][0]).toBe('restoreView')
    expect(writes[0][1]).toBeCloseTo(152, 6)
    expect(writes[0][2]).toBeCloseTo(-8, 6)
    // no reserve reported (the pin is not known): nothing is written (F1's chart)
    writes.length = 0
    bars.BBB = Object.freeze([bar(1, 9), bar(2, 3), bar(3, 4), bar(4, 5)])
    rev += 1
    FR.pending = true
    FR.onFlush = () => { reportNow(1, 'BBB'); panes[1].m = meta() }
    __endProofTaskForTests()
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
    })
    expect(writes, 'a frame was written for a chart whose pin is not known').toEqual([])
  })

  const CLOCK = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
  it('F15 the freshen own budget: a page whose freshens are slow stops freshening; one press per re-probe tries again', () => {
    vi.useFakeTimers({ toFake: CLOCK })
    start()
    // a keyboard session: no press pre-render sample at all, three freshens that each cost over the budget
    for (const over of [40, 50, 60]) db.noteFreshen(true, true, 'sym', db.FRESHEN_BUDGET_MS + over, performance.now())
    expect(FR.over, 'NON-VACUITY: the press pre-render budget says nothing').toBe(false)
    goStale()
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB'), 'a page over the freshen budget freshened').toBe(false)
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    expect(FR.inSync).toEqual([])
    expect(stats().freshenHeld.budget, 'the press held back was not counted').toBeGreaterThan(0)
    expect(stats().freshenHeld.backoff).toBe(0)
    // one press per FRESHEN_REPROBE_MS still freshens: a new sample
    act(() => { vi.advanceTimersByTime(db.FRESHEN_REPROBE_MS - 2000) })
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'freshened again inside the re-probe window').toBe(false) })
    act(() => { vi.advanceTimersByTime(4000) })
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB'), 'an over-budget page never tried again').toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
    })
    expect(FR.inSync).toEqual([true])
    expect(stats().freshenMs.length, 'the re-probe took no sample').toBe(4)
  })

  it('F15b a press held back is the React switch, counted in stalePending beside freshenLost', () => {
    const h = start()
    for (const over of [40, 50, 60]) db.noteFreshen(true, true, 'sym', db.FRESHEN_BUDGET_MS + over, performance.now())
    goStale()
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false)
      h.rerender(<Widget sym="BBB" />)
    })
    expect(stats().why).toEqual({ stale: 1 })
    expect(stats().stalePending.sym, 'a press React rendered with a re-render waiting is not in stalePending').toBe(1)
    expect(stats().freshenLost, 'a press that was never freshened was counted lost').toBe(0)
    expect(stats().freshenHeld.budget).toBeGreaterThan(0)
  })

  it('F16 a page over budget on pointer draws is held, and re-probed too', () => {
    vi.useFakeTimers({ toFake: CLOCK })
    start()
    goStale()
    FR.over = true
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    expect(stats().freshenHeld.budget).toBe(1)
    act(() => { vi.advanceTimersByTime(db.FRESHEN_REPROBE_MS - 1000) })
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    act(() => { vi.advanceTimersByTime(2000) })
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB'), 'a page over on pointer draws never freshens again (off until reload)').toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(true)
    })
    expect(FR.inSync).toEqual([true])
    expect(stats().freshened).toBe(1)
  })

  it('F17 the stop after a lost freshen is counted; a press with nothing waiting asks no decision', () => {
    start()
    goStale()
    FR.onFlush = () => {}   // the re-render ran and the chart reported nothing new
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB')).toBe(false)
    })
    FR.pending = true
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    expect(stats().freshenHeld).toEqual({ budget: 0, backoff: 1, rows: 0 })
    // nothing waiting: the two free questions answer before any view is read
    __resetFreshenForTests()
    FR.pending = false
    __endProofTaskForTests()
    reads = 0
    const held = { ...stats().freshenHeld }
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB')).toBe(false) })
    expect(stats().freshenHeld, 'a press with nothing to freshen was counted as held').toEqual(held)
  })

  it('F18 a freshen is counted under the press kind the host handed down; none handed, or a nonsense: sym', () => {
    start()
    for (const [n, kind, want] of [[1, 'arrow', { arrow: 1 }], [2, 'click', { arrow: 1, click: 1 }], [3, undefined, { arrow: 1, click: 1, sym: 1 }], [4, 'Not A Kind!', { arrow: 1, click: 1, sym: 2 }]]) {
      bars.BBB = Object.freeze([bar(1, 30 + n), bar(2, 3), bar(3, 4), bar(4, 5)])
      rev += 1
      FR.pending = true
      FR.onFlush = () => reportNow(1, 'BBB')
      __endProofTaskForTests()
      act(() => {
        expect(flipFreshenWould(MEMBER, 'BBB')).toBe('freshen')
        expect(flipFreshen(MEMBER, 'BBB', kind)).toBe(true)
      })
      expect(stats().freshenBy, String(kind)).toEqual(want)
    }
  })

  // ── (the referee's runs on #6671) what a freshen costs follows the rows of its layer ──
  it('F19 a layer too deep is not freshened: refused on the rows its pass will hold, before anything is rendered; at the cap it freshens', () => {
    start()
    goStale()
    // a deep 60-minute history lands in the store for the row (the layer drew 3 rows of it; an older bar differs: stale)
    const deep = (n) => Object.freeze(Array.from({ length: n }, (_, i) => bar(i + 1, i === 0 ? 7 : 5)))
    bars.BBB = deep(db.FRESHEN_MAX_ROWS + 1)
    rev += 1
    act(() => { expect(flipFreshenWould(MEMBER, 'BBB'), 'a layer over the row cap would be freshened').toBe(false) })
    expect(FR.pending, 'the waiting re-render was run').toBe(true)
    expect(FR.inSync, 'a synchronous pass ran').toEqual([])
    expect(stats().freshenHeld, 'the press held back was not counted').toEqual({ budget: 0, backoff: 0, rows: 1 })
    // asked to run all the same: nothing is rendered
    act(() => { expect(flipFreshen(MEMBER, 'BBB')).toBe(false) })
    expect(FR.pending).toBe(true)
    expect(stats().freshened).toBe(0)
    // CONTROL, at the cap: the same press freshens and swaps, and is logged with its rows
    __endProofTaskForTests()
    bars.BBB = deep(db.FRESHEN_MAX_ROWS)
    rev += 1
    act(() => {
      expect(flipFreshenWould(MEMBER, 'BBB'), 'a layer AT the cap was refused').toBe('freshen')
      expect(flipFreshen(MEMBER, 'BBB', 'click')).toBe(true)
    })
    expect(stats().freshened).toBe(1)
    expect(stats().freshenCosts).toEqual([{ rows: db.FRESHEN_MAX_ROWS, ms: expect.any(Number) }])
  })
  // ── (end of E1) ──

  for (const [name, set] of [['the device rule', () => { HOLD.device = 'stale' }], ['the saved-copy rule', () => { HOLD.saved = 'behind' }], ['the cover (rows short of the view)', () => { HOLD.rows = 1 }]]) {
    it(`F14 ${name} is asked AGAIN after the freshen: a refusal that appears in the pass stops the swap`, () => {
      start()
      goStale()
      // every rule says yes before the pass (`would`), and this one says no once the layer has drawn the store's rows of now
      FR.onFlush = () => { reportNow(1, 'BBB'); set() }
      act(() => {
        expect(flipFreshenWould(MEMBER, 'BBB'), 'NON-VACUITY: every rule passes before the pass').toBe('freshen')
        expect(flipFreshen(MEMBER, 'BBB'), 'the freshened layer was called swappable on the answer given BEFORE its pass').toBe(false)
        expect(flipSwapCan(MEMBER, 'BBB'), 'the swap itself did not ask the rule again').toBe(false)
        expect(flipSwapApply(MEMBER, 'BBB')).toBe(false)
      })
      expect(FR.inSync, 'NON-VACUITY: the pass ran').toEqual([true])
      expect(flipSwapStats().applied).toBe(0)
      expect(stats().freshened).toBe(1)
      expect(stats().freshenRefused, 'a refused freshen was not counted').toBe(1)
    })
  }
})

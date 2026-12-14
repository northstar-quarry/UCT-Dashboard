// app/src/components/chart/typedPace.test.jsx
//
// ⭐⭐ (2026-12-14, the slow-PC typed sweeps at ~4x CPU: keys 97-105 ms apart, past every fixed gate) THE TYPED LANES' GATES ARE
// THE TYPIST'S OWN GAP ON A BUSY PAGE (./typedPace):
//   TP1 the rule: base without a pace, below TYPED_PACE_MIN_GAP_MS, or on a quiet page; else longer than the gap, capped
//   TP2 the busy probe pressBoard installs: a long frame during the typing, or a measured slow device; nothing else
//   TP3 SymbolSearch at a slow typist's pace on a busy page: a prefix that IS a ticker (F on the way to FA) is told to no
//       lane (intent, candidates, exact); the text the member stops on is told once (CONTROL: a quiet page tells F at once)
//   TP4 the device lane (createTypedLocal) names no prefix typed through at that pace (CONTROL: a quiet page names it)
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  typedGateMs, typedPaceGap, noteTypedText, resetTypedText, msSinceTypedText, typedPaceStretched, setTypedPaceBusyProbe,
  __resetTypedPaceForTests, TYPED_PACE_MIN_GAP_MS, TYPED_PACE_MAX_MS, TYPED_PACE_PAUSE_MS,
} from './typedPace'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const POP = { v: 't', symbols: ['CRBG', 'CRBN', 'CRM', 'CRWD', 'CRS', 'AAPL', 'F', 'FA'], pop: [40, 300, 2, 3, 90, 1, 5, 6] }

let clock = 0
beforeEach(() => { clock = 0; __resetTypedPaceForTests({ now: () => clock }); setTypedPaceBusyProbe(null) })
afterEach(() => { cleanup(); setTypedPaceBusyProbe(null); __resetTypedPaceForTests() })

const typeAt = (texts, gap, start = 0) => texts.forEach((t, i) => noteTypedText(t, start + i * gap))

describe('TP1 the gate rule', () => {
  it('base with no pace yet, on a quiet page, or for a typist faster than the floor', () => {
    expect(typedGateMs(80)).toBe(80)                          // nothing typed
    setTypedPaceBusyProbe(() => true)
    noteTypedText('G', 0)
    expect(typedPaceGap(), 'one text is no gap').toBe(null)
    expect(typedGateMs(80)).toBe(80)
    typeAt(['G', 'GL', 'GLD'], 50)                            // a fast typist (the normal-PC rig: 35-50 ms)
    expect(typedPaceGap()).toBe(50)
    expect(TYPED_PACE_MIN_GAP_MS).toBeGreaterThan(50)
    expect(typedGateMs(80)).toBe(80)
    expect(typedGateMs(0), 'a no-pause lane keeps no pause').toBe(0)
    __resetTypedPaceForTests({ now: () => clock })
    typeAt(['G', 'GL', 'GLD'], 105)
    setTypedPaceBusyProbe(() => false)                        // a slow typist on a QUIET page
    expect(typedGateMs(80)).toBe(80)
    expect(typedPaceStretched()).toBe(false)
  })
  it('a slow typist on a busy page: longer than the gap (x1.3), never shorter than base, capped', () => {
    const seen = []
    setTypedPaceBusyProbe((gap) => { seen.push(gap); return true })
    typeAt(['G', 'GL', 'GLD'], 105)
    expect(typedGateMs(80)).toBe(137)                         // ceil(105 x 1.3)
    expect(typedGateMs(0)).toBe(137)
    expect(typedGateMs(140), 'never shorter than its base').toBe(140)
    expect(seen.at(-1), 'the probe is told the pace').toBe(105)
    expect(typedPaceStretched()).toBe(true)
    __resetTypedPaceForTests({ now: () => clock })
    typeAt(['A', 'AB', 'ABC', 'ABCD'], 400)
    expect(typedGateMs(0)).toBe(TYPED_PACE_MAX_MS)
  })
  it('the pace is the median of the last three gaps; a pause is not a gap; the same text is no keystroke', () => {
    setTypedPaceBusyProbe(() => true)
    noteTypedText('A', 0); noteTypedText('AB', 100); noteTypedText('AB', 150); noteTypedText('ABC', 220)
    expect(typedPaceGap()).toBe(120)                          // [100, 120]: the upper median
    noteTypedText('ABCD', 220 + TYPED_PACE_PAUSE_MS + 1)      // a pause
    expect(typedPaceGap()).toBe(120)
    noteTypedText('ABCDE', 220 + TYPED_PACE_PAUSE_MS + 91)
    noteTypedText('ABCDEF', 220 + TYPED_PACE_PAUSE_MS + 181)
    expect(typedPaceGap()).toBe(90)                           // [120, 90, 90]
    clock = 220 + TYPED_PACE_PAUSE_MS + 200
    expect(msSinceTypedText()).toBe(19)
  })
  it('a search that opens starts the text again and keeps the device\'s pace', () => {
    typeAt(['G', 'GL', 'GLD'], 105)
    resetTypedText()
    expect(typedPaceGap()).toBe(105)
    expect(msSinceTypedText()).toBe(Infinity)
    noteTypedText('', 5000); noteTypedText('M', 5010)
    expect(typedPaceGap(), 'the first change of a new text is no gap; one quick key does not move the median').toBe(105)
  })
})

describe('TP2 the busy probe pressBoard installs', () => {
  it('a long frame during the typing makes it busy; one before it, or none, does not; a slow device does', async () => {
    const pb = await import('./pressBoard')
    const bv = await import('./boardVisibility')
    pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests()
    typeAt(['G', 'GL', 'GLD'], 110)
    expect(typedGateMs(80), 'no long frame: a quiet page').toBe(80)
    const now = performance.now()
    pb.__takeLongFramesForTests([{ startTime: now - 1000, duration: 60 }])      // ended 940 ms ago: before the typing
    expect(typedGateMs(80)).toBe(80)
    pb.__takeLongFramesForTests([{ startTime: now - 200, duration: 60 }])       // ended 140 ms ago: during it
    expect(typedGateMs(80)).toBe(143)
    pb.__resetPressBoardForTests()
    expect(typedGateMs(80)).toBe(80)
    for (const ms of [70, 80, 90]) bv.notePressRenderCost(ms)                     // a measured slow device
    expect(pb.slowPressDevice()).toBe(true)
    expect(typedGateMs(80)).toBe(143)
    bv.__resetPressRenderForTests()
  })
})

describe('TP3 SymbolSearch at a slow typist\'s pace', () => {
  beforeEach(async () => {
    ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : { symbols: [] }) }))
  })
  const run = async (busy) => {
    const { default: SymbolSearch } = await import('./SymbolSearch')
    const onTypedIntent = vi.fn()
    const onTypedCandidates = vi.fn()
    const onTypedExact = vi.fn()
    render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={onTypedIntent} onTypedCandidates={onTypedCandidates} onTypedExact={onTypedExact} />)
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
    await wait(30)                                     // (real timers: the universe loads)
    const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
    vi.useFakeTimers()
    try {
      __resetTypedPaceForTests({ now: () => Date.now() })
      setTypedPaceBusyProbe(() => busy)
      const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      // a typist 110 ms a key (the slow PC's own pace), then F on the way to FA
      for (const v of ['c', 'cr', 'crb', '', 'f', 'fa']) { act(() => { fireEvent.change(input, { target: { value: v } }) }); await step(110) }
      await step(400)
    } finally { vi.useRealTimers() }
    const names = (fn) => fn.mock.calls.map((c) => c[0])
    return { intent: names(onTypedIntent), candidates: names(onTypedCandidates), exact: names(onTypedExact) }
  }
  it('CONTROL a quiet page: the prefix F is told at once to every lane, as before', async () => {
    const r = await run(false)
    expect(r.intent).toEqual(['F', 'FA'])
    expect(r.exact).toEqual(['F', 'FA'])
    expect(r.candidates).toContainEqual(['F'])
    expect(r.candidates).toContainEqual(['CRBG', 'CRBN'])
  })
  it('a busy page: no prefix is told to any lane; the text the member stops on is told once', async () => {
    const r = await run(true)
    expect(r.intent).toEqual(['FA'])
    expect(r.exact).toEqual(['FA'])
    expect(r.candidates).toEqual([['FA']])
  })
})

describe('TP4 the device lane names no prefix typed through at that pace', () => {
  const run = async (busy) => {
    const { createTypedLocal } = await import('./typedLocal')
    vi.useFakeTimers()
    try {
      const publish = vi.fn(() => true)
      const reads = []
      const lane = createTypedLocal({ deviceWarm: (s) => { reads.push(s); return Promise.resolve(true) }, deviceWarmBackground: (s) => { reads.push(`bg:${s}`) }, devicePaints: () => true, publish })
      setTypedPaceBusyProbe(() => busy)
      const ctx = { center: 'AAPL', tf: '5', covers: () => true }
      const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      noteTypedText('G', 0); noteTypedText('GL', 110)
      clock = 110
      lane.report(['GL', 'GLD', 'GLW'], ctx)
      await step(110)
      clock = 220
      noteTypedText('GLD', 220)
      lane.report(['GLD', 'GLDM'], ctx)
      await step(400)
      return { named: publish.mock.calls.filter((c) => c[1] != null).map((c) => c[1]), reads }
    } finally { vi.useRealTimers() }
  }
  it('CONTROL a quiet page: the prefix GL is named and its other completions read (the 80 ms hold is shorter than the gap)', async () => {
    const r = await run(false)
    expect(r.named).toEqual(['GL', 'GLD'])
    expect(r.reads).toContain('bg:GLD')
  })
  it('a busy page: only the text the member stops on is named; the prefix\'s other completions are never read', async () => {
    const r = await run(true)
    expect(r.named).toEqual(['GLD'])
    expect(r.reads).toEqual(['GL', 'GLD', 'bg:GLDM'])
  })
})

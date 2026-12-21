// app/src/components/chart/typedLocal.test.jsx
//
// The device lane of the typed text (2026-12-02, zero-network item 1): three completions with no pause, read from the
// device only, and the top one named the typed next symbol exactly when its device copy paints and covers the view.
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'
import { describe, it, test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch, { TYPED_CANDIDATES_DEBOUNCE_MS, TYPED_CANDIDATES_K } from './SymbolSearch'
import { createTypedLocal, publishTypedLocal, typedLocalList, typedDecided, typedExact, typedNameable, typedPredicted, typedDominant, TYPED_DOMINANT_RATIO, TYPED_LOCAL_K, TYPED_LOCAL_DELAY_MS, TYPED_LOCAL_SETTLE_MS, TYPED_EXACT_HOLD_MS, TYPED_LINKED_WAIT_MS } from './typedLocal'
import { setTypedPaceBusyProbe, noteTypedText, __resetTypedPaceForTests } from './typedPace'
// (2026-12-11) every intent and candidate list carries its text's origin gate (`{ originGate }`): what was TOLD, without it
// (2026-12-14) ...and its `exact` flag (the text IS the ticker told: the switch tails leave at once, ChartPane tailExact)
// (2026-12-17) ...and its `decided` flag (typedDecided: nothing the member can still type makes another ticker of it)
const told = (fn) => fn.mock.calls.map((c) => (c.length === 2 && c[1] && typeof c[1] === 'object' && 'originGate' in c[1] && Object.keys(c[1]).every((k) => k === 'originGate' || k === 'exact' || k === 'decided') ? [c[0]] : c))


const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const POP = { v: 't', symbols: ['CRBG', 'CRBN', 'CRM', 'CRWD', 'CRS', 'AAPL', 'F', 'FA'], pop: [40, 300, 2, 3, 90, 1, 5, 6] }

beforeEach(async () => {
  ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
  global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : { symbols: [] }) }))
})

afterEach(() => { cleanup() })

const openSearch = async (props = {}) => {
  const onTypedLocal = vi.fn()
  const onTypedCandidates = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} onTypedCandidates={onTypedCandidates} onTypedLocal={onTypedLocal} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await wait(10)
  return { input: screen.getByRole('textbox', { name: 'Search symbol or company' }), onTypedLocal, onTypedCandidates }
}

describe('TL1 SymbolSearch tells three completions with no pause', () => {
  it('the budget: three, no delay, and more than the fetch lane tells', () => {
    expect(TYPED_LOCAL_K).toBe(3)
    expect(TYPED_LOCAL_DELAY_MS).toBe(0)
    expect(TYPED_LOCAL_K).toBeGreaterThan(TYPED_CANDIDATES_K)
    expect(TYPED_CANDIDATES_DEBOUNCE_MS).toBeGreaterThan(30)       // the control below needs a real pause to stand inside
  })
  it('a keystroke is told BEFORE the fetch lane\'s pause ends, with the top three by rank', async () => {
    const { input, onTypedLocal, onTypedCandidates } = await openSearch()
    fireEvent.change(input, { target: { value: 'cr' } })
    await wait(20)
    expect(onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']]])
    // CONTROL: the fetch lane has not spoken yet at this instant, and does after its pause
    expect(onTypedCandidates).not.toHaveBeenCalled()
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(told(onTypedCandidates)).toEqual([[['CRM', 'CRWD']]])
  })
  it('every key is told (no settle); the same list is not told twice; a one-letter prefix tells nothing', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'c' } }); await wait(15)
    expect(onTypedLocal).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'cr' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crb' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crbg' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crbg ' } }); await wait(15)
    // (2026-12-17) CRBG is decided (the ticker, and no longer one starts with it): told so
    expect(onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']], [['CRBG', 'CRBN']], [['CRBG'], { decided: true }]])
  })
  it('a paste is one change: told at once, the pasted ticker first', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'CRWD' } })
    await wait(15)
    expect(onTypedLocal.mock.calls).toEqual([[['CRWD'], { decided: true }]])
  })
  it('the chart\'s own symbol is never told; a one-letter ticker tells only itself', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'aapl' } }); await wait(15)
    expect(onTypedLocal).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'f' } }); await wait(15)
    expect(onTypedLocal.mock.calls).toEqual([[['F']]])
  })
  it('F1 the search closing (Escape) or unmounting tells null ONCE, and only after it told a list', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.keyDown(input, { key: 'Escape' })
    await wait(15)
    expect(onTypedLocal, 'null told with nothing told before').not.toHaveBeenCalled()
    cleanup()
    const again = await openSearch()
    fireEvent.change(again.input, { target: { value: 'cr' } }); await wait(15)
    fireEvent.keyDown(again.input, { key: 'Escape' }); await wait(15)
    expect(again.onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']], [null]])
    cleanup()
    await wait(5)
    expect(again.onTypedLocal).toHaveBeenCalledTimes(2)
    // unmounted while open, after a list
    const third = await openSearch()
    fireEvent.change(third.input, { target: { value: 'cr' } }); await wait(15)
    cleanup()
    expect(third.onTypedLocal.mock.calls.at(-1)).toEqual([null])
  })
  it('without the prop nothing changes (the list helper is pure)', async () => {
    const { input, onTypedCandidates } = await openSearch({ onTypedLocal: null })
    fireEvent.change(input, { target: { value: 'cr' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(told(onTypedCandidates)).toEqual([[['CRM', 'CRWD']]])
    expect(typedLocalList('cr', { sym: 'AAPL' })).toEqual(['CRM', 'CRWD', 'CRBG'])
    expect(typedLocalList('cr', { sym: 'CRM' })).toEqual(['CRWD', 'CRBG', 'CRS'])
    expect(typedLocalList('', { sym: 'AAPL' })).toEqual([])
  })
})

// (2026-12-10) every linked chart reads its own timeframe for the name told here, so only what Enter would open NOW is told
describe('TE the typed text that IS a ticker is told once it held', () => {
  const HELD = TYPED_EXACT_HOLD_MS + 25
  const type = (input, v) => fireEvent.change(input, { target: { value: v } })

  it('told once, sooner than the fetch lane; never before it held', async () => {
    expect(TYPED_EXACT_HOLD_MS).toBeLessThan(TYPED_CANDIDATES_DEBOUNCE_MS)
    const onTypedExact = vi.fn()
    const { input } = await openSearch({ onTypedExact })
    // (2026-12-17) F has longer tickers (FA): it holds. A DECIDED ticker (CRWD: none longer) is told at once (TD3)
    type(input, 'f'); await wait(10)
    expect(onTypedExact).not.toHaveBeenCalled()
    await wait(HELD)
    expect(onTypedExact.mock.calls).toEqual([['F']])
    type(input, 'f '); await wait(HELD)
    expect(onTypedExact).toHaveBeenCalledTimes(1)
  })

  it('a guess is never told: a prefix, however long it holds, nor a ticker typed straight through', async () => {
    const onTypedExact = vi.fn()
    const { input, onTypedLocal } = await openSearch({ onTypedExact })
    type(input, 'cr'); await wait(HELD)
    type(input, 'crb'); await wait(HELD)
    expect(onTypedLocal, 'NON-VACUITY: its completions were').toHaveBeenCalled()
    type(input, 'f'); await wait(5)
    type(input, 'fa'); await wait(HELD)
    expect(onTypedExact.mock.calls).toEqual([['FA']])
  })

  it('nor the symbol on the chart, nor after Enter; a new search tells again', async () => {
    const onTypedExact = vi.fn()
    const { input } = await openSearch({ onTypedExact })
    type(input, 'aapl'); await wait(HELD)
    type(input, 'crm'); fireEvent.keyDown(input, { key: 'Enter' }); await wait(HELD)
    expect(onTypedExact).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i })); await wait(10)
    type(screen.getByRole('textbox', { name: 'Search symbol or company' }), 'crs'); await wait(HELD)
    expect(onTypedExact.mock.calls).toEqual([['CRS']])
  })
})

// a device whose reads resolve when the test says so, and a settle clock the test turns
const rig = (over = {}) => {
  const gates = new Map()
  const paints = new Set()
  const urgent = []
  const background = []
  const timers = []
  const publish = vi.fn()
  const tl = createTypedLocal({
    deviceWarm: vi.fn((s, tf, o) => { urgent.push([s, tf, o]); return new Promise((res) => gates.set(s, res)) }),
    deviceWarmBackground: vi.fn((s, tf, o) => { background.push([s, tf, o]); return Promise.resolve(true) }),
    devicePaints: vi.fn((s) => paints.has(s)),
    publish,
    timers: { set: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return t }, clear: (t) => { t.off = true } },
    ...over,
  })
  return {
    tl, publish, urgent, background, timers, paints,
    land: async (s, ok = true) => { if (ok) paints.add(s); gates.get(s)?.(ok); await flush() },
    settle: async () => { for (const t of timers.splice(0)) if (!t.off) t.fn(); await flush() },
  }
}
const CTX = (over = {}) => ({ center: 'AAPL', tf: 'D', showExtended: false, covers: () => true, ...over })

describe('TL2 reads at the keystroke, names only when the text held', () => {
  it('F4 at the keystroke ONE urgent read (the top one); the others wait for the text to hold, on the background lane', async () => {
    const r = rig()
    expect(r.tl.report(['crm', 'CRWD', 'CRBG', 'CRBN'], CTX({ showExtended: true }))).toEqual(['CRM', 'CRWD', 'CRBG'])
    expect(r.urgent).toEqual([['CRM', 'D', { showExtended: true }]])
    expect(r.background).toEqual([])
    expect(r.timers.map((t) => t.ms)).toEqual([TYPED_LOCAL_SETTLE_MS])
    await r.settle()
    expect(r.background).toEqual([['CRWD', 'D', { showExtended: true }], ['CRBG', 'D', { showExtended: true }]])
    expect(r.urgent.length).toBe(1)
  })
  it('F4 latest only: a text typed through never sends its second and third', async () => {
    const r = rig()
    r.tl.report(['NVDA', 'NVO', 'NVS'], CTX())
    r.tl.report(['NVDA', 'NVDL'], CTX())
    r.tl.report(['NVDA'], CTX())
    await r.settle()
    expect(r.background, 'a superseded text read its other names').toEqual([])
    expect(r.urgent.map((u) => u[0])).toEqual(['NVDA', 'NVDA', 'NVDA'])
  })
  it('F2 three fast keystrokes: ONE publish, of the text they stop on, and only after it held', async () => {
    const r = rig()
    r.tl.report(['NVO', 'NVS'], CTX());   await r.land('NVO')
    r.tl.report(['NVDL', 'NVDA'], CTX()); await r.land('NVDL')
    r.tl.report(['NVDA'], CTX());         await r.land('NVDA')
    expect(r.publish, 'named before the text held').not.toHaveBeenCalled()
    await r.settle()
    expect(r.publish.mock.calls).toEqual([['AAPL', 'NVDA']])
  })
  it('F2 the read may land after the settle: named then (a paste and a pause)', async () => {
    const r = rig()
    r.tl.report(['CRWD'], CTX())
    await r.settle()
    expect(r.publish).not.toHaveBeenCalled()
    await r.land('CRWD')
    expect(r.publish.mock.calls).toEqual([['AAPL', 'CRWD']])
  })
  it('never named: the device rule refuses the copy, it does not cover the view, or the read threw', async () => {
    for (const how of ['refused', 'short', 'throws']) {
      const r = rig(how === 'throws' ? { deviceWarm: () => { throw new Error('x') } } : {})
      r.tl.report(['CRM'], CTX({ covers: () => how !== 'short' }))
      await r.land('CRM', how === 'short')
      await r.settle()
      expect(r.publish, how).not.toHaveBeenCalled()
    }
  })
  it('a moved chart or a newer intent (live false) names nothing; the own symbol and duplicates are dropped', async () => {
    const r = rig()
    r.tl.report(['CRS'], CTX({ live: () => false }))
    await r.land('CRS'); await r.settle()
    expect(r.publish).not.toHaveBeenCalled()
    expect(r.tl.report(['AAPL', 'crm', 'CRM'], CTX())).toEqual(['CRM'])
    expect(r.tl.report([], CTX())).toEqual([])
    expect(r.tl.report(null, CTX())).toEqual([])
  })
})

describe('TL3 the search closed', () => {
  it('F1 a read in flight when the search closes names nothing afterwards', async () => {
    const r = rig()
    r.tl.report(['CRM'], CTX())
    await r.settle()
    expect(r.tl.end({ withdraw: true })).toBe(false)             // nothing was named: nothing to withdraw
    await r.land('CRM')
    expect(r.publish, 'published for a closed search').not.toHaveBeenCalled()
    // CONTROL: the same sequence without the close names it
    const c = rig()
    c.tl.report(['CRM'], CTX()); await c.settle(); await c.land('CRM')
    expect(c.publish.mock.calls).toEqual([['AAPL', 'CRM']])
  })
  it('B a publish that was skipped (the name already stood: the other lane\'s) is not withdrawn on close', async () => {
    const publish = vi.fn((c, typed) => typed === null)          // a name: skipped (false); a withdrawal would go through
    const r = rig({ publish })
    r.tl.report(['CRM'], CTX()); await r.land('CRM'); await r.settle()
    expect(publish.mock.calls).toEqual([['AAPL', 'CRM']])
    expect(r.tl.end({ withdraw: true, standing: () => 'CRM' })).toBe(false)
    expect(publish.mock.calls, 'withdrew a name it never published').toEqual([['AAPL', 'CRM']])
  })
  it('F1 a name this lane published is withdrawn on close while it still stands, once', async () => {
    const r = rig()
    r.tl.report(['CRM'], CTX()); await r.land('CRM'); await r.settle()
    expect(r.tl.end({ withdraw: true, standing: () => 'CRM' })).toBe(true)
    expect(r.publish.mock.calls).toEqual([['AAPL', 'CRM'], ['AAPL', null]])
    expect(r.tl.end({ withdraw: true, standing: () => 'CRM' })).toBe(false)
    // another name stands there now (another lane): left alone; and end() without withdraw never publishes
    const o = rig()
    o.tl.report(['CRM'], CTX()); await o.land('CRM'); await o.settle()
    expect(o.tl.end({ withdraw: true, standing: () => 'TSLA' })).toBe(false)
    const p = rig()
    p.tl.report(['CRM'], CTX()); await p.land('CRM'); await p.settle()
    expect(p.tl.end()).toBe(false)
    expect(o.publish).toHaveBeenCalledTimes(1)
    expect(p.publish).toHaveBeenCalledTimes(1)
  })
})

describe('TL4 one name, never the standing one (the pair of the pool is never cleared: F5)', () => {
  test('a name that is already the typed next symbol is not published again; null always is', () => {
    const publish = vi.fn()
    expect(publishTypedLocal('AAPL', 'CRM', { publish, topOf: () => 'CRM' })).toBe(false)
    expect(publish).not.toHaveBeenCalled()
    // CONTROLS: another name standing, none standing, a reader that throws, no reader at all, a withdrawal
    expect(publishTypedLocal('AAPL', 'CRS', { publish, topOf: () => 'CRM' })).toBe(true)
    expect(publishTypedLocal('AAPL', 'CRM', { publish, topOf: () => null })).toBe(true)
    expect(publishTypedLocal('AAPL', 'CRM', { publish, topOf: () => { throw new Error('x') } })).toBe(true)
    expect(publishTypedLocal('AAPL', 'CRM', { publish })).toBe(true)
    expect(publishTypedLocal('AAPL', null, { publish, topOf: () => null })).toBe(true)
    expect(publish.mock.calls).toEqual([['AAPL', 'CRS'], ['AAPL', 'CRM'], ['AAPL', 'CRM'], ['AAPL', 'CRM'], ['AAPL', null]])
  })
  test('against neighborFrames as it is on this branch, and as the typed top-2 work stores it ({sym, second})', async () => {
    const nf = await import('./neighborFrames')
    nf.__setNeighborFramesForTests(true)
    nf.__resetScanForTests()
    try {
      nf.publishTypedNext('AAPL', 'CRM')
      const spy = vi.fn(nf.publishTypedNext)
      expect(publishTypedLocal('AAPL', 'CRM', { publish: spy, topOf: nf.typedNextFor })).toBe(false)
      expect(publishTypedLocal('AAPL', 'CRWD', { publish: spy, topOf: nf.typedNextFor })).toBe(true)
      expect(nf.typedNextFor('AAPL')).toBe('CRWD')
    } finally { nf.__resetScanForTests(); nf.__setNeighborFramesForTests(null) }
    // the pair form: a store holding a second beside the top; the reader of the top answers the top either way
    const pair = new Map([['AAPL', { sym: 'CRM', second: 'CRWD' }]])
    const publishPair = vi.fn((c, t) => { if (t) pair.set(c, { sym: t, second: null }); else pair.delete(c) })
    expect(publishTypedLocal('AAPL', 'CRM', { publish: publishPair, topOf: (c) => pair.get(c)?.sym ?? null })).toBe(false)
    expect(pair.get('AAPL').second, 'a one-name publish cleared the second').toBe('CRWD')
  })
})

// (#3719 x #3723) ONE "the close was a choice" mechanism: the search tells BOTH lanes `selected`
describe('TL-S the close report of both lanes carries the choice', () => {
  it('Enter on a result: onTypedLocal(null, { selected: true }) and onTypedCandidates(null, { selected: true }); CONTROL Escape: null alone', async () => {
    const a = await openSearch()
    fireEvent.change(a.input, { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(a.onTypedLocal.mock.calls.some((c) => Array.isArray(c[0])), 'NON-VACUITY: the device lane was told a list').toBe(true)
    fireEvent.keyDown(a.input, { key: 'Enter' })
    await wait(60)
    expect(a.onTypedLocal.mock.calls.filter((c) => c[0] === null)).toEqual([[null, { selected: true }]])
    expect(told(a.onTypedCandidates).filter((c) => c[0] === null)).toEqual([[null, { selected: true }]])
    cleanup()
    const b = await openSearch()
    fireEvent.change(b.input, { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    fireEvent.keyDown(document, { key: 'Escape' })
    await wait(60)
    expect(b.onTypedLocal.mock.calls.filter((c) => c[0] === null), 'CONTROL').toEqual([[null]])
    expect(told(b.onTypedCandidates).filter((c) => c[0] === null), 'CONTROL').toEqual([[null]])
  })

  // (review of #3719) THE CHOICE IS FORGOTTEN ONLY WHEN A SEARCH OPENS. Enter hides the dialog at once and closes it after
  // the charts' frame (rAF + setTimeout): `open` is still true in that gap. A host that hands the search a new
  // onTypedCandidates in the gap (its parent re-rendered) re-ran the effect that cleared the flag on every run while
  // open: the close then went out plain, both lanes withdrew the typed names, and the chosen symbol lost its flip.
  it('TL-S2 (red first) a new onTypedCandidates inside the closing gap after Enter: both lanes still close with { selected: true }', async () => {
    const onTypedLocal = vi.fn()
    const candidates = []                                     // what every onTypedCandidates identity was told, in order
    const cand = () => (...args) => { candidates.push(args) }
    const props = { sym: 'AAPL', onSymbolChange: vi.fn(), onTypedIntent: vi.fn(), onTypedLocal }
    const v = render(<SymbolSearch {...props} onTypedCandidates={cand()} />)
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
    await wait(10)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search symbol or company' }), { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedLocal.mock.calls.some((c) => Array.isArray(c[0])), 'NON-VACUITY: the device lane was told a list').toBe(true)
    expect(candidates.some((c) => Array.isArray(c[0])), 'NON-VACUITY: the fetch lane was told a list').toBe(true)
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search symbol or company' }), { key: 'Enter' })
    v.rerender(<SymbolSearch {...props} onTypedCandidates={cand()} />)   // a new identity, inside the gap
    expect(candidates.filter((c) => c[0] === null), 'SCENE: the re-render landed before the close').toEqual([])
    await wait(60)
    expect(onTypedLocal.mock.calls.filter((c) => c[0] === null)).toEqual([[null, { selected: true }]])
    expect(candidates.filter((c) => c[0] === null)).toEqual([[null, { selected: true }]])
  })

  // (review of #3719, L1) A REOPEN INSIDE THE GAP CALLS THE CHOICE OFF. The search stays open (reshow), so its next close
  // is its own: an Escape after it withdraws the names. CONTROL: the same Enter with no reopen closes as a choice.
  it('TL-S3 Enter, then openWith through the ref before the close, then Escape: both lanes get null alone; CONTROL no reopen: selected', async () => {
    const ref = createRef()
    const a = await openSearch({ ref })
    fireEvent.change(a.input, { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(a.onTypedLocal.mock.calls.some((c) => Array.isArray(c[0])), 'NON-VACUITY: the device lane was told a list').toBe(true)
    fireEvent.keyDown(a.input, { key: 'Enter' })
    act(() => { ref.current.openWith('X') })                  // before the rAF: the close is called off
    await wait(60)
    expect(screen.getByRole('textbox', { name: 'Search symbol or company' }), 'SCENE: the search is open again').toBeInTheDocument()
    expect(a.onTypedLocal.mock.calls.filter((c) => c[0] === null), 'SCENE: no close went out yet').toEqual([])
    fireEvent.keyDown(document, { key: 'Escape' })
    await wait(60)
    expect(a.onTypedLocal.mock.calls.filter((c) => c[0] === null)).toEqual([[null]])
    expect(told(a.onTypedCandidates).filter((c) => c[0] === null)).toEqual([[null]])
    cleanup()
    const b = await openSearch({ ref: createRef() })
    fireEvent.change(b.input, { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    fireEvent.keyDown(b.input, { key: 'Enter' })
    await wait(60)
    expect(b.onTypedLocal.mock.calls.filter((c) => c[0] === null), 'CONTROL').toEqual([[null, { selected: true }]])
    expect(told(b.onTypedCandidates).filter((c) => c[0] === null), 'CONTROL').toEqual([[null, { selected: true }]])
  })

  // ...and the open edge is where it is forgotten: the same search, opened again after a chosen close, closes plain on Escape
  it('TL-S4 a search opened again after a chosen close: its Escape tells both lanes null alone', async () => {
    const a = await openSearch()
    fireEvent.change(a.input, { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    fireEvent.keyDown(a.input, { key: 'Enter' })
    await wait(60)
    expect(a.onTypedLocal.mock.calls.filter((c) => c[0] === null), 'SCENE: the first close was a choice').toEqual([[null, { selected: true }]])
    a.onTypedLocal.mockClear(); a.onTypedCandidates.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /click to search/i }))
    await wait(10)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search symbol or company' }), { target: { value: 'cr' } })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(a.onTypedLocal.mock.calls.some((c) => Array.isArray(c[0])), 'NON-VACUITY: the second search told a list').toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    await wait(60)
    expect(a.onTypedLocal.mock.calls.filter((c) => c[0] === null)).toEqual([[null]])
    expect(told(a.onTypedCandidates).filter((c) => c[0] === null)).toEqual([[null]])
  })
})

// ⭐ (2026-12-11, the typed-ticker render probe: 31 of 198 typed Enters on four linked charts found the hidden layers on
// another row; 22 a ticker whose chart held a copy SAVED this session, which no device rule names)
//   TL5a a held copy the switch paints (prefetch.heldPaints) names the top one as a device copy does; neither: nothing
//   TL5b WHAT IS TYPED NOW: AK (top AKAM) -> AKA (top AKA, itself a ticker) -> AKAM: the prefix's read landing after the
//        longer text never names it, and the last text's top is the name
//   TL5c a changed or deleted text takes this lane's standing name back at once (a new top, `[]`); not a name another
//        lane stands with; the same top keeps it
//   TL5d the search tells `[]` once when the text is emptied (or no ticker starts with it) after it told a list
describe('TL5 the held copy, and what is typed now', () => {
  it('TL5a a held copy the switch paints names the top one; a copy neither rule paints names nothing', async () => {
    for (const held of [true, false]) {
      const heldPaints = vi.fn(() => held)
      const r = rig({ heldPaints })
      r.tl.report(['CRM'], CTX({ tf: '5' }))
      await r.land('CRM', false)                       // the device copy does not paint (none, or refused)
      await r.settle()
      expect(r.publish.mock.calls, `held ${held}`).toEqual(held ? [['AAPL', 'CRM']] : [])
      expect(heldPaints).toHaveBeenCalledWith('CRM', '5', { showExtended: false })
    }
    // CONTROL: a lane given no heldPaints names nothing for the same copy (as before)
    const r = rig()
    r.tl.report(['CRM'], CTX())
    await r.land('CRM', false); await r.settle()
    expect(r.publish).not.toHaveBeenCalled()
  })
  it('TL5b AK -> AKA -> AKAM: never the prefix after the longer text; the last text names AKAM', async () => {
    const standing = { v: null }
    const publish = vi.fn((c, s) => { standing.v = s })
    const r = rig({ heldPaints: () => true, publish })
    const ctx = CTX({ standing: () => standing.v })
    r.tl.report(['AKAM'], ctx); await r.land('AKAM'); await r.settle()          // "AK": its top completion
    expect(publish.mock.calls).toEqual([['AAPL', 'AKAM']])
    r.tl.report(['AKA', 'AKAM'], ctx)                                            // "AKA": the prefix, its read out
    r.tl.report(['AKAM'], ctx)                                                   // "AKAM" typed before it landed
    await r.land('AKA'); await r.settle(); await r.land('AKAM'); await r.settle()
    expect(publish.mock.calls.filter(([, s]) => s === 'AKA'), 'the prefix named after the longer text').toEqual([])
    expect(standing.v).toBe('AKAM')
  })
  it('TL5c a changed text (another top) and a deleted one (`[]`) take the name back at once; the same top keeps it', async () => {
    const standing = { v: null }
    const publish = vi.fn((c, s) => { standing.v = s })
    const r = rig({ publish })
    const ctx = CTX({ standing: () => standing.v })
    r.tl.report(['NVDA'], ctx); await r.land('NVDA'); await r.settle()
    expect(publish.mock.calls).toEqual([['AAPL', 'NVDA']])
    r.tl.report(['NVDA', 'NVDL'], ctx); await r.settle()                        // the same top: kept
    expect(publish.mock.calls.length).toBe(1)
    r.tl.report(['NVDS'], ctx)                                                   // "NVDS": another top, its copy not in
    expect(publish.mock.calls.length, '(review of #4769) taken back between keys, before the text held').toBe(1)
    await r.settle()
    expect(publish.mock.calls.at(-1), 'the changed text left NVDA held').toEqual(['AAPL', null])
    await r.land('NVDS')
    expect(standing.v, 'NON-VACUITY: the new top is named').toBe('NVDS')
    r.tl.report([], ctx)                                                         // Backspace to nothing
    expect(standing.v, 'taken back before the text held').toBe('NVDS')
    await r.settle()
    expect(publish.mock.calls.at(-1), 'the deleted text left NVDS held').toEqual(['AAPL', null])
    // a name ANOTHER lane put there since is not this lane's to take back
    r.tl.report(['AMD'], ctx); await r.land('AMD'); await r.settle()
    standing.v = 'TSLA'
    const n = publish.mock.calls.length
    r.tl.report([], ctx); await r.settle()
    expect(publish.mock.calls.length, 'withdrew the other lane’s name').toBe(n)
  })
})

describe('TL5d the search tells an emptied text', () => {
  it('told `[]` once after a list (Backspace to nothing, then a text no ticker starts with), never before one', async () => {
    const { input, onTypedLocal, onTypedCandidates } = await openSearch()
    fireEvent.change(input, { target: { value: 'zq' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedLocal, 'CONTROL: nothing told before a list').not.toHaveBeenCalled()
    expect(onTypedCandidates).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'cr' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    fireEvent.change(input, { target: { value: '' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    fireEvent.change(input, { target: { value: 'zq' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']], [[]]])
    expect(told(onTypedCandidates)).toEqual([[['CRM', 'CRWD']], [[]]])
  })
})

// ⭐⭐ (2026-12-17, the slow-PC typed sweeps: 1-9 of ~66 typed charts flipped; the names waited for the typist's gap and
// reached the hidden layers after Enter) A DECIDED TEXT IS NAMED AT ONCE (typedDecided):
//   TD1 the rule: the ticker with no longer one (CRWD, FA), the one ticker a prefix can become (CRW -> CRWD), the top the
//       text before had on top; never a one-letter text, a ticker with longer ones (F), a prefix of several (CRB), or with
//       no universe held
//   TD2 the device lane: a decided report names the top the moment its read lands, with no hold even on a busy page, and
//       reads none of its other names; CONTROL: the same report undecided waits for the hold
//   TD3 SymbolSearch on a busy page: a decided text is told to the device lane (`{ decided: true }`), the exact lane and the
//       intent lane (`decided: true`) at once; CONTROL: a ticker with longer ones (F) still waits out the typist's gap
// Mutation proof (remote runs): the decided branch of createTypedLocal.report removed -> TD2 red; the exact lane's `decided ? 0`
// removed -> TD3 red; the intent lane's `decided ? 0` removed -> TD3 red.
describe('TD a decided text is named at once', () => {
  it('TD1 the rule', async () => {
    const tu = await import('../../lib/tickerUniverse')
    expect(typedDecided('crwd', 'CRWD'), 'NO UNIVERSE: nothing is decided').toBe(false)
    await openSearch()                                            // (loads the universe: POP)
    expect(tu.isKnownTicker('CRWD'), 'NON-VACUITY: the universe is held').toBe(true)
    expect(typedDecided('crwd', 'CRWD')).toBe(true)
    expect(typedDecided('fa', 'FA')).toBe(true)
    expect(typedDecided('crw', 'CRWD'), 'the one ticker CRW can become').toBe(true)
    expect(typedDecided('f', 'F'), 'one letter').toBe(false)
    expect(typedDecided('crb', 'CRBG'), 'CRBG and CRBN').toBe(false)
    expect(typedDecided('cr', 'CRM'), 'a prefix of five').toBe(false)
    expect(typedDecided('cr', 'CRM', 'CRM'), 'the top the text before had on top').toBe(true)
    expect(typedDecided('crb', 'CRBG', 'CRM'), 'another top before').toBe(false)
    expect(typedDecided('', 'CRM', 'CRM')).toBe(false)
  })

  it('TD2 the device lane: named the moment its read lands, no hold on a busy page; CONTROL: undecided waits', async () => {
    __resetTypedPaceForTests({ now: () => 0 })
    setTypedPaceBusyProbe(() => true)
    try {
      noteTypedText('G', 0); noteTypedText('GL', 110); noteTypedText('GLD', 220)   // a slow typist on a busy page
      const r = rig()
      r.tl.report(['GLD'], CTX({ decided: true }))
      expect(r.timers, 'a decided text arms no hold').toEqual([])
      await r.land('GLD')
      expect(r.publish.mock.calls).toEqual([['AAPL', 'GLD', { decided: true }]])
      expect(r.background, 'nothing else is read').toEqual([])
      const c = rig()
      c.tl.report(['GLD', 'GLDM'], CTX())
      await c.land('GLD')
      expect(c.publish, 'CONTROL: undecided, it waits for the hold').not.toHaveBeenCalled()
      expect(c.timers.map((t) => t.ms)[0], 'the typist\'s gap, stretched').toBeGreaterThan(TYPED_LOCAL_SETTLE_MS)
      await c.settle()
      expect(c.publish.mock.calls).toEqual([['AAPL', 'GLD']])
    } finally { setTypedPaceBusyProbe(null); __resetTypedPaceForTests() }
  })

  it('TD3 SymbolSearch on a busy page tells a decided text to every lane at once; CONTROL: F still waits', async () => {
    const onTypedExact = vi.fn()
    const onTypedIntent = vi.fn()
    const { input, onTypedLocal } = await openSearch({ onTypedExact, onTypedIntent })
    __resetTypedPaceForTests()
    setTypedPaceBusyProbe(() => true)
    try {
      // a slow typist (gaps ~110 ms) on a busy page: every gate is stretched past 100 ms
      for (const v of ['c', 'cr']) { fireEvent.change(input, { target: { value: v } }); await wait(110) }
      onTypedExact.mockClear(); onTypedIntent.mockClear(); onTypedLocal.mockClear()
      fireEvent.change(input, { target: { value: 'crw' } })        // the one ticker it can become: CRWD
      await wait(25)
      expect(onTypedLocal.mock.calls).toEqual([[['CRWD'], { decided: true }]])
      expect(onTypedIntent.mock.calls.map((c) => [c[0], c[1]?.decided]), 'the intent lane: no gap').toEqual([['CRWD', true]])
      await wait(85)
      fireEvent.change(input, { target: { value: 'crwd' } })       // the ticker, none longer
      await wait(25)
      expect(onTypedExact.mock.calls, 'the exact lane: no hold, no gap').toEqual([['CRWD']])
      // CONTROL: F (FA is longer) is not decided: nothing yet at the same instant
      for (const v of ['', 'fa']) { fireEvent.change(input, { target: { value: v } }); await wait(110) }
      onTypedExact.mockClear(); onTypedIntent.mockClear()
      fireEvent.change(input, { target: { value: 'f' } })
      await wait(25)
      expect(onTypedExact, 'CONTROL: F waits out the gap').not.toHaveBeenCalled()
      expect(onTypedIntent, 'CONTROL: F waits out the gap').not.toHaveBeenCalled()
      await wait(250)
      expect(onTypedExact.mock.calls, 'NON-VACUITY: then told').toEqual([['F']])
    } finally { setTypedPaceBusyProbe(null); __resetTypedPaceForTests() }
  })
})

// ⛔ (2026-12-17, the slow-PC typed sweeps, production too: P, T, C, G named on busy pages) AN UNDECIDED ONE-LETTER TEXT IS NEVER
// NAMED: its layers drew it in front of the next key. Its read still goes.
// Mutation proof (remote runs): the `typedNameable` clause removed from maybeName -> TN2 red.
describe('TN a one-letter text is never named', () => {
  it('TN1 the rule', () => {
    expect(typedNameable('F')).toBe(false)
    expect(typedNameable('FA')).toBe(true)
    expect(typedNameable('')).toBe(false)
    expect(typedNameable('F', true), 'a decided letter (none is today: typedDecided)').toBe(true)
  })
  it('TN2 the device lane reads the letter and never names it, held or not; CONTROL: two letters are named', async () => {
    const r = rig()
    r.tl.report(['F'], CTX())
    expect(r.urgent.map((u) => u[0]), 'the letter is still read').toEqual(['F'])
    await r.land('F')
    await r.settle()
    expect(r.publish, 'a one-letter name').not.toHaveBeenCalled()
    r.tl.report(['FA'], CTX())
    await r.land('FA')
    await r.settle()
    expect(r.publish.mock.calls, 'CONTROL').toEqual([['AAPL', 'FA']])
  })
})

// ⭐ (2026-12-17, the slow-PC typed sweeps: the final text's device read started at its last key and landed 80-500 ms later)
// THE NAME THE MEMBER IS MOST LIKELY STILL TYPING IS READ A KEY EARLY, INTO THE DEVICE'S CACHE ONLY, ONE READ AT A TIME.
// Mutation proof (remote runs): the `ahead(...)` call removed from report -> TP2 red; the one-slot wait removed (every guess
// read at once) -> TP2 red; `typedPredicted` passed to onTypedLocal removed from the hook -> TP3 red.
describe('TP the predicted name', () => {
  it('TP1 the rule: an exact ticker longer ones extend guesses the best of those; nothing else does', () => {
    expect(typedPredicted('aap', ['AAP', 'AAPL', 'AAPD'])).toBe('AAPL')
    expect(typedPredicted('goog', ['GOOG', 'GOOGL'])).toBe('GOOGL')
    expect(typedPredicted('amz', ['AMZN']), 'the top is already the completion (read at this key)').toBe(null)
    expect(typedPredicted('cr', ['CRM', 'CRWD']), 'no exact ticker').toBe(null)
    expect(typedPredicted('f', ['F', 'FA']), 'one letter').toBe(null)
    expect(typedPredicted('crwd', ['CRWD']), 'nothing longer').toBe(null)
  })
  it('TP2 the lane reads the guess after the top one, at every linked timeframe, one guess at a time, the newest replacing a waiting one', async () => {
    const ahead = []
    const gates = []
    const r = rig({ deviceAhead: vi.fn((s, tf, o) => { ahead.push([s, tf, o]); return new Promise((res) => gates.push(res)) }) })
    const X = (o = {}) => CTX({ center: 'SPY', ...o })
    r.tl.report(['AAP', 'AAPL'], X({ ahead: 'AAPL', alsoTfs: ['60', 'D'] }))
    expect(r.urgent.map((u) => u[0]), 'the top one first, on the urgent lane').toEqual(['AAP'])
    // (2026-12-17) the top at the linked timeframe first (TLK1), then the guess; every such read on the device's urgent lane
    const U = { showExtended: false, urgent: true }
    expect(ahead, 'the guess, at this timeframe and the linked ones').toEqual([['AAP', '60', U], ['AAPL', 'D', U], ['AAPL', '60', U]])
    r.tl.report(['GOO', 'GOOG'], X({ ahead: 'GOOG' }))
    r.tl.report(['GOOG', 'GOOGL'], X({ ahead: 'GOOGL' }))
    expect(ahead.length, 'a second guess read while one is in the worker').toBe(3)
    for (const g of gates.splice(0)) g(true)
    await flush()
    expect(ahead.slice(3), 'the newest guess, the waiting one replaced').toEqual([['GOOGL', 'D', U]])
    r.tl.report(['MSFT'], X())                                     // a text with no guess empties the slot
    r.tl.report(['MS', 'MSTR'], X({ ahead: 'MSTR' }))
    r.tl.report(['MSF', 'MSFT'], X())
    for (const g of gates.splice(0)) g(true)
    await flush()
    expect(ahead.length, 'a guess the next text did not keep was read').toBe(4)
    expect(r.publish, 'a guess is never named').not.toHaveBeenCalled()
  })
  it('TP3 SymbolSearch tells the guess with the list for an exact ticker longer ones extend', async () => {
    ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe')
      ? { v: 't2', symbols: ['GOOG', 'GOOGL', 'GOLD', 'AAPL'], pop: [50, 60, 5, 1] } : { symbols: [] }) }))
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'goog' } })
    await wait(20)
    // (2026-12-21, typedExact) ...and says the text IS its top ticker
    expect(onTypedLocal.mock.calls.at(-1)).toEqual([['GOOG', 'GOOGL'], { ahead: 'GOOGL', exact: true }])
    fireEvent.change(input, { target: { value: 'googl' } })
    await wait(20)
    expect(onTypedLocal.mock.calls.at(-1), 'CONTROL: nothing longer, decided: no guess').toEqual([['GOOGL'], { decided: true }])
  })
})

// ⚡ (2026-12-17) THE DEVICE LANE IS TOLD IN THE KEYSTROKE'S OWN TASK (its read left ~100 ms after the key, from a 0 ms timer queued
// behind the page's work), and A ONE-LETTER TOP IS READ INTO THE DEVICE'S CACHE ONLY (never named: no store entry for it).
// Mutation proof (remote runs): the 0 ms timer restored in useTypedLocalReport -> TK1 red; the letter read on the urgent lane
// again -> TK2 red.
describe("TK the keystroke's own task, the letter's cache read", () => {
  it("TK1 the list is told before the keystroke's task ends (no timer)", async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'cr' } })
    expect(onTypedLocal.mock.calls, 'told from a later task').toEqual([[['CRM', 'CRWD', 'CRBG']]])
  })
  it("TK2 a one-letter top goes to the device cache, not the store's urgent read; its hold still takes back an older name", async () => {
    const ahead = []
    const r = rig({ deviceAhead: vi.fn((s, tf) => { ahead.push([s, tf]); return Promise.resolve(true) }) })
    const X = (o = {}) => CTX({ center: 'SPY', ...o })
    r.tl.report(['FA'], X())
    await r.land('FA'); await r.settle()
    expect(r.publish.mock.calls, 'NON-VACUITY: two letters named').toEqual([['SPY', 'FA']])
    r.tl.report(['F'], X({ alsoTfs: ['60'] }))
    expect(r.urgent.map((u) => u[0]), 'the letter on the urgent lane').toEqual(['FA'])
    expect(ahead).toEqual([['F', 'D'], ['F', '60']])
    await r.settle()
    expect(r.publish.mock.calls.at(-1), 'the older name is taken back once the letter held').toEqual(['SPY', null])
  })
})

// ⭐ (2026-12-17) A TICKER MANY TIMES BUSIER THAN EVERY LONGER ONE IT STARTS IS DECIDED (GLD on the way to GLDM); GOOG / GOOGL is
// not; a longer one this member opens more is not. Mutation proof (remote runs): typedDominant's clause removed from
// typedDecided -> TDm2 red; the history check removed -> TDm1 red.
describe('TDm a dominant ticker is decided', () => {
  it('TDm1 the rule', async () => {
    ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
    const hist = await import('../../lib/typedHistory')
    hist.__resetTypedHistoryForTests()
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe')
      ? { v: 't3', symbols: ['GLD', 'GLDM', 'GOOG', 'GOOGL', 'KO', 'KOS', 'AAPL'], pop: [10, 10 * TYPED_DOMINANT_RATIO + 1, 5, 4, 20, 20 * TYPED_DOMINANT_RATIO - 1, 1] } : { symbols: [] }) }))
    expect(typedDominant('GLD'), 'NO UNIVERSE: nothing').toBe(false)
    await openSearch()
    expect(typedDominant('GLD')).toBe(true)
    expect(typedDominant('GOOG'), 'GOOGL is busier').toBe(false)
    expect(typedDominant('KO'), 'KOS short of the ratio').toBe(false)
    expect(typedDominant('GLDM'), 'nothing longer').toBe(false)
    expect(typedDominant('G'), 'one letter').toBe(false)
    hist.noteOpened('GLDM', { weight: 5 })
    expect(typedDominant('GLD'), 'this member opens GLDM').toBe(false)
    hist.__resetTypedHistoryForTests()
  })
  it("TDm2 typedDecided and the search's lanes take it: GLD is told decided", async () => {
    ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
    ;(await import('../../lib/typedHistory')).__resetTypedHistoryForTests()
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe')
      ? { v: 't4', symbols: ['GLD', 'GLDM', 'GOOG', 'GOOGL', 'AAPL'], pop: [10, 400, 5, 4, 1] } : { symbols: [] }) }))
    const { input, onTypedLocal } = await openSearch()
    expect(typedDecided('gld', 'GLD')).toBe(true)
    expect(typedDecided('goog', 'GOOG'), 'CONTROL').toBe(false)
    fireEvent.change(input, { target: { value: 'gld' } })
    await wait(10)
    expect(onTypedLocal.mock.calls.at(-1)).toEqual([['GLD', 'GLDM'], { decided: true }])
  })
})
// ⭐ (2026-12-17, the slow-PC typed sweeps: the linked 60m chart's copy of the decided name joined the store 250-450 ms after the
// name, its read having left only at the deciding key; the name re-targeted every layer in the task of its own read, and the
// linked layer drew it only after Enter) THE LINKED CHARTS' READS GO EARLIER AND THE DECIDED NAME WAITS FOR THEM.
describe('TLK the linked charts of a typed name', () => {
  it('TLK1 an undecided top is read at the linked timeframes, into the cache only, BEFORE its own read; a decided top is not (its host reads it)', async () => {
    const order = []
    const r = rig({ deviceAhead: vi.fn((s, tf, o) => { order.push(['cache', s, tf, o?.urgent === true]); return Promise.resolve(true) }) })
    const X = (o = {}) => CTX({ center: 'SPY', alsoTfs: ['D', '60', '5'], ...o })
    // the store's own read is logged by the rig (`urgent`); interleave both logs by wrapping deviceWarm's push
    const urgentPush = r.urgent.push.bind(r.urgent)
    r.urgent.push = (x) => { order.push(['store', x[0], x[1]]); return urgentPush(x) }
    r.tl.report(['CRM', 'CRWD'], X())
    expect(order, 'the linked copies first, cache only, urgent lane; then the top at this timeframe').toEqual([
      ['cache', 'CRM', '60', true], ['cache', 'CRM', '5', true], ['store', 'CRM', 'D']])
    order.length = 0
    r.tl.report(['CRWD'], X({ decided: true }))
    expect(order, 'CONTROL: a decided top reads only its own key here').toEqual([['store', 'CRWD', 'D']])
  })

  it('TLK2 a decided name waits for its linked reads once its own landed, TYPED_LINKED_WAIT_MS at most; CONTROL: none to wait for', async () => {
    let done
    const linkedRead = new Promise((res) => { done = res })
    const r = rig()
    r.tl.report(['GLD'], CTX({ decided: true, linkedRead }))
    await r.land('GLD')
    expect(r.publish, 'told before the linked copies landed').not.toHaveBeenCalled()
    expect(r.timers.map((t) => t.ms), 'the bound').toEqual([TYPED_LINKED_WAIT_MS])
    done([]); await flush()
    expect(r.publish.mock.calls).toEqual([['AAPL', 'GLD', { decided: true }]])
    await r.settle()
    expect(r.publish, 'told once').toHaveBeenCalledTimes(1)
    const b = rig()
    b.tl.report(['GLD'], CTX({ decided: true, linkedRead: new Promise(() => {}) }))
    await b.land('GLD')
    expect(b.publish, 'BOUND: nothing before it').not.toHaveBeenCalled()
    await b.settle()
    expect(b.publish.mock.calls, 'BOUND: told once it ran out').toEqual([['AAPL', 'GLD', { decided: true }]])
    const c = rig()
    c.tl.report(['GLD'], CTX({ decided: true }))
    await c.land('GLD')
    expect(c.publish.mock.calls, 'CONTROL: no linked reads, told when its own landed').toEqual([['AAPL', 'GLD', { decided: true }]])
  })

  it('TLK3 a name standing undecided is told again as decided (no new draw: the same name); CONTROL: already decided, or undecided again', () => {
    const publish = vi.fn()
    const topOf = () => 'GLD'
    expect(publishTypedLocal('AAPL', 'GLD', { publish, topOf, decided: true, decidedOf: () => false }), 'still the other lane\u2019s').toBe(false)
    expect(publish.mock.calls).toEqual([['AAPL', 'GLD', { decided: true }]])
    publish.mockClear()
    publishTypedLocal('AAPL', 'GLD', { publish, topOf, decided: true, decidedOf: () => true })
    publishTypedLocal('AAPL', 'GLD', { publish, topOf, decidedOf: () => false })
    publishTypedLocal('AAPL', 'GLD', { publish, topOf, decided: true })
    expect(publish, 'CONTROL').not.toHaveBeenCalled()
  })
})

// ⚡ (2026-12-21, the typed-only diag sweep: the slow typed names were UNDECIDED exact tickers, PG/BA/MS, named only when the
// paced hold ended, 0-70 ms before Enter) AN EXACT TICKER WHOSE COPY COVERS THE VIEW IS NAMED WITHOUT THE HOLD (typedExact):
//   TX1 the rule (the text IS its top ticker; never one letter, never without the universe)
//   TX2 exact + copy painting and covering the view when its read lands: named at the landing, before the hold; the hold's
//       end publishes nothing again. CONTROL: the same text not exact waits for the hold
//   TX3 CONTROL: exact, but the copy does not cover the view when it lands: the hold stands (named at its end, covering)
//   TX4 BA named early, the member keeps typing BABA: BA is never named again after BABA's text (the flip at Enter is
//       useDoubleBuffer's, unchanged: useDoubleBuffer.typedRetarget Y14)
//   TX5 a one-letter exact text is never named (TN stands)
//   TX6 SymbolSearch tells `exact` with an undecided exact text only
// Mutation proof (remote runs): see the PR body.
describe('TX an exact ticker whose copy covers the view is named without the hold', () => {
  it('TX1 the rule', async () => {
    const tu = await import('../../lib/tickerUniverse')
    expect(typedExact('crm', ['CRM']), 'NO UNIVERSE').toBe(false)
    await openSearch()
    expect(tu.isKnownTicker('CRM'), 'NON-VACUITY: the universe is held').toBe(true)
    expect(typedExact('crm', ['CRM', 'CRWD'])).toBe(true)
    expect(typedExact(' crm ', ['CRM'])).toBe(true)
    expect(typedExact('cr', ['CRM', 'CRWD']), 'a prefix').toBe(false)
    expect(typedExact('crm', ['CRWD', 'CRM']), 'not its top').toBe(false)
    expect(typedExact('f', ['F', 'FA']), 'one letter').toBe(false)
    expect(typedExact('zzzz', ['ZZZZ']), 'no ticker').toBe(false)
    expect(typedExact('crm', [])).toBe(false)
  })
  it('TX2 named when its read lands, before the hold; the hold publishes nothing again; CONTROL: not exact waits for the hold', async () => {
    const r = rig()
    r.tl.report(['MS', 'MSFT', 'MSTR'], CTX({ exact: true }))
    await r.land('MS')
    expect(r.publish.mock.calls, 'named at the landing').toEqual([['AAPL', 'MS']])
    await r.settle()
    expect(r.publish.mock.calls, 'the hold named it again').toEqual([['AAPL', 'MS']])
    const c = rig()
    c.tl.report(['MS', 'MSFT', 'MSTR'], CTX())
    await c.land('MS')
    expect(c.publish, 'CONTROL: named before the hold').not.toHaveBeenCalled()
    await c.settle()
    expect(c.publish.mock.calls).toEqual([['AAPL', 'MS']])
  })
  it('TX3 CONTROL: exact, its copy short of the view when it lands: the hold stands', async () => {
    const r = rig()
    let cover = false
    r.tl.report(['MS', 'MSFT'], CTX({ exact: true, covers: () => cover }))
    await r.land('MS')
    expect(r.publish, 'a copy short of the view named early').not.toHaveBeenCalled()
    cover = true
    await r.settle()
    expect(r.publish.mock.calls).toEqual([['AAPL', 'MS']])
    const p = rig()
    p.tl.report(['MS', 'MSFT'], CTX({ exact: true }))
    await p.land('MS', false)
    expect(p.publish, 'a copy the device rule does not paint named early').not.toHaveBeenCalled()
  })
  it('TX3b the name an older text stands on is not taken back at a short exact copy\'s landing, only at the hold\'s end', async () => {
    const r = rig()
    r.tl.report(['MSFT'], CTX())
    await r.land('MSFT'); await r.settle()
    expect(r.publish.mock.calls, 'NON-VACUITY: the older name stands').toEqual([['AAPL', 'MSFT']])
    r.tl.report(['MS', 'MSTR'], CTX({ exact: true, covers: (s) => s !== 'MS' }))
    await r.land('MS')
    expect(r.publish.mock.calls, 'taken back at the landing of a copy short of the view').toEqual([['AAPL', 'MSFT']])
    await r.settle()
    expect(r.publish.mock.calls, 'CONTROL: the hold ends, the older name is taken back').toEqual([['AAPL', 'MSFT'], ['AAPL', null]])
  })
  it('TX4 BA named early, then BABA typed: BA is never named after BABA', async () => {
    const r = rig()
    r.tl.report(['BA', 'BABA', 'BAC'], CTX({ exact: true }))
    await r.land('BA')
    expect(r.publish.mock.calls).toEqual([['AAPL', 'BA']])
    r.tl.report(['BABA'], CTX({ exact: true }))
    await r.land('BABA')
    await r.settle()
    const calls = r.publish.mock.calls.map((x) => x[1])
    expect(calls[calls.length - 1]).toBe('BABA')
    expect(calls.slice(calls.indexOf('BABA')), 'BA after BABA').not.toContain('BA')
  })
  it('TX5 a one-letter exact text is never named', async () => {
    const r = rig()
    r.tl.report(['F', 'FA'], CTX({ exact: true }))
    await r.land('F')
    await r.settle()
    expect(r.publish).not.toHaveBeenCalled()
  })
  it('TX6 SymbolSearch tells exact with an undecided exact text only (never a prefix, never one letter, never a decided one)', async () => {
    const BAP = { v: 't', symbols: ['BA', 'BABA', 'BAC', 'B', 'CRM'], pop: [100, 90, 80, 5, 50] }
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? BAP : { symbols: [] }) }))
    const { input, onTypedLocal } = await openSearch()
    const last = (top) => onTypedLocal.mock.calls.filter((c) => c[0] && c[0][0] === top).pop()
    fireEvent.change(input, { target: { value: 'B' } }); await wait(5)
    fireEvent.change(input, { target: { value: 'BA' } }); await wait(5)
    expect(last('BA'), 'NON-VACUITY: BA was told').toBeTruthy()
    expect(last('BA')[1]?.decided, 'BA is undecided (BABA, BAC)').not.toBe(true)
    expect(last('BA')[1]?.exact).toBe(true)
    fireEvent.change(input, { target: { value: 'BAB' } }); await wait(5)
    expect(last('BABA'), 'NON-VACUITY: BAB was told').toBeTruthy()
    expect(last('BABA')[1]?.exact, 'a prefix').not.toBe(true)
    fireEvent.change(input, { target: { value: '' } }); await wait(5)
    fireEvent.change(input, { target: { value: 'B' } }); await wait(5)
    const b = onTypedLocal.mock.calls.filter((c) => c[0] && c[0][0] === 'B').pop()
    expect(b, 'NON-VACUITY: B was told').toBeTruthy()
    expect(b[1]?.exact, 'one letter').not.toBe(true)
    fireEvent.change(input, { target: { value: 'CRM' } }); await wait(5)
    expect(last('CRM'), 'NON-VACUITY: CRM was told').toBeTruthy()
    expect(last('CRM')[1], 'decided: told decided, not exact').toEqual({ decided: true })
  })
  it('TX7 an exact text with no guess beside it (its longer ticker is the chart itself) is told exact alone', async () => {
    const BAP = { v: 't', symbols: ['BA', 'BABA'], pop: [100, 90] }
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? BAP : { symbols: [] }) }))
    const onTypedLocal = vi.fn()
    render(<SymbolSearch sym="BABA" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} onTypedCandidates={vi.fn()} onTypedLocal={onTypedLocal} />)
    fireEvent.click(screen.getByRole('button', { name: /BABA — click to search/i }))
    await wait(10)
    const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
    fireEvent.change(input, { target: { value: 'B' } }); await wait(5)
    fireEvent.change(input, { target: { value: 'BA' } }); await wait(5)
    const ba = onTypedLocal.mock.calls.filter((c) => c[0] && c[0][0] === 'BA').pop()
    expect(ba, 'NON-VACUITY: BA was told').toBeTruthy()
    expect(ba).toEqual([['BA'], { exact: true }])
  })
})

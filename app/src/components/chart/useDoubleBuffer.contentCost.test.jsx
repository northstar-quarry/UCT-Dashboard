// (review of #3707) Current-by-content must cost a press nothing it can avoid, and must never pass a bar the chart draws
// differently:
//   C1 a pair of arrays is WALKED ONCE: the second ask of the same pair, equal or different, reads no bar
//   C2 a pair longer than BARS_EQUAL_MAX is never walked
//   C3 the press after a hidden layer's report reads no bar: the pair was proved in the task after the report
//   C4 a flip that was 'view-short' with its history whole keeps `byContent` (contentFlips counts it)
//   R1 the rows the store and the resampler build hold t/o/h/l/c/v plus NAMED bookkeeping only: a new drawn field would
//      have to join the comparison (barsContentEqual and barsRenderPlan compare exactly those six)
//   P1 the chart's first pass after a content flip plans 'noop'; the first tick 'incremental'; a prepend or a new last
//      row is never 'noop'
//   T1-T3 the next-task re-frame: not for a layer that became the front, not for one re-targeted meanwhile, and the
//      timer dies with the widget
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
const HC = vi.hoisted(() => ({ whole: false }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => HC.whole }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { barsRenderPlan } = await import('./renderPlan')
const { resampleForSpec } = await import('../../utils/resampleBars')
const { barsContentEqual, flipDecision, BARS_EQUAL_MAX, barsEqualStats } = db

// every read of a bar's time is counted (the walk reads `t` of every bar it visits)
let reads = 0
const bar = (i, over = {}) => {
  const b = { o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 + i, ...over }
  const t = 1_700_000_000 + i * 60
  Object.defineProperty(b, 't', { get() { reads += 1; return t }, enumerable: true })
  return Object.freeze(b)
}
const series = (n, over = () => null) => Object.freeze(Array.from({ length: n }, (_, i) => bar(i, over(i) || {})))

describe('barsContentEqual: a pair is walked once', () => {
  beforeEach(() => { reads = 0 })
  it('C1 the second ask of the same pair reads no bar, equal or different', () => {
    const a = series(500), b = series(500)
    expect(barsContentEqual(a, b)).toBe(true)
    expect(reads, 'NON-VACUITY: the first ask walked the bars').toBeGreaterThanOrEqual(1000)
    reads = 0
    expect(barsContentEqual(a, b)).toBe(true)
    expect(barsContentEqual(b, a)).toBe(true)
    expect(reads).toBe(0)
    const c = series(500, (i) => (i === 100 ? { c: 1 } : null))
    expect(barsContentEqual(a, c)).toBe(false)
    reads = 0
    expect(barsContentEqual(a, c)).toBe(false)
    expect(barsContentEqual(c, a)).toBe(false)
    expect(reads).toBe(0)
    // another array of the same bars is another pair: walked
    expect(barsContentEqual(a, series(500))).toBe(true)
    expect(reads).toBeGreaterThan(0)
  })
  it('C1b flipDecision asked three times in one press walks the pair once', () => {
    const settings = { a: 1 }
    const a = series(300), now = series(300)
    const want = { sym: 'BBB', tf: 'D', ext: false, settings, replay: false }
    const report = { sym: 'BBB', tf: 'D', ext: false, bars: a, settings }
    const w0 = barsEqualStats().walks
    for (let k = 0; k < 3; k++) expect(flipDecision(want, report, () => now, () => 'ok')).toEqual({ flip: true, why: 'flip', byContent: true })
    expect(barsEqualStats().walks - w0).toBe(1)
  })
  it('C2 a pair longer than BARS_EQUAL_MAX is never walked', () => {
    expect(BARS_EQUAL_MAX).toBe(60_000)
    const one = bar(0)
    const a = new Array(BARS_EQUAL_MAX + 1).fill(one), b = new Array(BARS_EQUAL_MAX + 1).fill(one)
    reads = 0
    expect(barsContentEqual(a, b)).toBe(false)
    expect(reads).toBe(0)
  })
})

const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const store = {}
const settings = { look: 1 }
const meta = (width = 160) => { const toRight = -(width * 0.05); return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 } }
let panes
let writes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [] })
const rep = (h, i, sym, bars = store[sym]) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars, cutoff: null }) })
const idle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

describe('useDoubleBuffer: the cost of current-by-content, and the next-task re-frame', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('requestIdleCallback', undefined)
    HC.whole = false
    for (const s of ['AAA', 'BBB', 'CCC']) store[s] = series(400)
    const byKey = new Map(['AAA', 'BBB', 'CCC'].map((s) => [keyOf(s), s]))
    __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
    writes = []
    panes = [0, 1].map((i) => {
      const p = { m: meta(), focus: () => {} }
      p.getDateMeta = () => p.m
      p.viewDo = (op, f) => { if (op === 'restoreView') { writes.push(i); p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: false } } } }
      return p
    })
    nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
    db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
    nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

  async function ready() {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    rep(h, 0, 'AAA')
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    rep(h, 1, 'BBB')
    await idle(1500)
    return h
  }

  it('C3 the store already holds another array of the same bars when the layer reports: proved in the next task, the press reads no bar', async () => {
    const h = await ready()
    const drew = store.BBB
    store.BBB = series(400)                                   // the store rebuilt its array (the same bars)
    rep(h, 1, 'BBB', drew)                                    // the hidden chart's pass drew the earlier array
    reads = 0
    await idle(0)
    expect(reads, 'NON-VACUITY: the pair was walked in the task after the report').toBeGreaterThanOrEqual(800)
    reads = 0
    h.rerender({ ...base(), sym: 'BBB' })                     // the press
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(1)
    expect(reads).toBe(0)
  })

  it('C4 a view-short flip on whole history keeps byContent', async () => {
    const h = await ready()
    const drew = store.BBB
    store.BBB = series(400)
    rep(h, 1, 'BBB', drew)
    await idle(0)
    panes[1].m = { ...panes[0].m, rows: 50 }                  // the hidden chart holds 50 rows under a 160-bar frame
    HC.whole = false
    expect(db.viewParity(panes[0].m, panes[1].m, { tf: 'D' }), 'NON-VACUITY').toBe('view-short')
    HC.whole = true                                           // ...and its history is proved whole: it flips, short
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(1)
  })

  it('C4b CONTROL: the same press on the very array is not counted by content', async () => {
    const h = await ready()
    panes[1].m = { ...panes[0].m, rows: 50 }
    HC.whole = true
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(0)
  })

  it('T1 the layer became the FRONT between its report and the next task: not framed', async () => {
    const h = await ready()
    panes[0].m = meta(300)
    writes.length = 0
    rep(h, 1, 'BBB')
    panes[1].m = panes[0].m                                   // (its view matches: the press flips)
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().flips).toBe(1)
    writes.length = 0
    await idle(0)
    expect(writes).not.toContain(1)
  })

  it('T2 the layer was RE-TARGETED between its report and the next task: not framed until it reports again', async () => {
    const h = await ready()
    panes[0].m = meta(300)
    writes.length = 0
    rep(h, 1, 'BBB')
    act(() => { nf.publishTypedNext('AAA', 'CCC') })          // a typed ticker: re-targeted in this very task
    expect(h.result.current.syms[1], 'NON-VACUITY: re-targeted before the next task').toBe('CCC')
    await idle(0)
    expect(writes).toEqual([])
    rep(h, 1, 'CCC')
    await idle(0)
    expect(writes).toEqual([1])                               // CONTROL: its own report frames it
  })

  it('T3 the widget unmounts between the report and the next task: nothing runs', async () => {
    const h = await ready()
    panes[0].m = meta(300)
    writes.length = 0
    rep(h, 1, 'BBB')
    h.unmount()
    await idle(2000)
    expect(writes).toEqual([])
  })
})

describe('the six compared fields are the whole of a drawn bar', () => {
  const ALLOW = ['rev', 'fin', 'src', 'ab']                  // the store's bookkeeping: never drawn
  const SIX = ['t', 'o', 'h', 'l', 'c', 'v']
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const read = (rel) => strip(fs.readFileSync(path.resolve(import.meta.dirname, rel), 'utf8'))
  const keysOf = (lit) => [...lit.matchAll(/(?:^|[{,]\s*)([A-Za-z_]\w*)\s*:/g)].map((m) => m[1])

  it('R1 every row literal the reducer builds holds the six fields plus named bookkeeping only', () => {
    const src = read('../../data/barStore/reducer.js')
    const rows = [...src.matchAll(/\{ t: [^{}]*?\bo: [^{}]*?\bc: [^{}]*?\}/g)].map((m) => m[0])
    expect(rows.length, 'CONTROL: the scan sees the row literals').toBeGreaterThanOrEqual(5)
    for (const lit of rows) {
      const extra = keysOf(lit).filter((k) => !SIX.includes(k))
      expect(extra.filter((k) => !ALLOW.includes(k)), lit).toEqual([])
    }
    // a row re-made by spread adds only bookkeeping
    const spreads = [...src.matchAll(/freezeBar\(\{ \.\.\.\w+, ([^{}]*?)\}\)/g)].map((m) => m[1])
    expect(spreads.length).toBeGreaterThanOrEqual(1)
    for (const s of spreads) expect(keysOf('{ ' + s + ' }').filter((k) => !ALLOW.includes(k)), s).toEqual([])
  })

  it('R1b the legacy copy and every resampled row hold exactly the six fields', () => {
    const adapter = read('../../data/barStore/adapter.js')
    const copy = adapter.match(/function toLegacyBar\(b, tf\) \{[\s\S]*?\n\}/)
    expect(copy).toBeTruthy()
    expect(copy[0]).toContain('return { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }')
    const day = (i) => ({ t: `2024-01-${String(i + 1).padStart(2, '0')}`, o: 1, h: 2, l: 0.5, c: 1.5, v: 10, rev: 3, fin: true, src: 'rest', drawn: 'x' })
    const base = Array.from({ length: 20 }, (_, i) => day(i))
    for (const spec of [{ kind: 'nDaily', n: 2 }, { kind: 'nWeekly', n: 2 }, { kind: 'nMonthly', n: 2 }]) {
      const out = resampleForSpec(base, spec)
      expect(out.length).toBeGreaterThan(0)
      for (const r of out) expect(Object.keys(r).filter((k) => !SIX.includes(k) && !ALLOW.includes(k)), spec.kind).toEqual([])
    }
  })

  it('R1c barsContentEqual and barsRenderPlan compare the same six fields', () => {
    const eq = read('./doubleBuffer.js').match(/export function barsContentEqual[\s\S]*?\n\}/)[0]
    const plan = read('./renderPlan.js').match(/export function barsRenderPlan[\s\S]*?\n\}/)[0]
    for (const f of SIX) {
      expect(eq, f).toMatch(new RegExp(`x\\.${f} !== y\\.${f}`))
      expect(plan, f).toMatch(new RegExp(`a\\.${f} === b\\.${f}`))
    }
  })

  it('P1 after a content flip the chart plans noop; the first tick incremental; a prepend or a new row is never noop', () => {
    const plain = (i, over = {}) => ({ t: 1_700_000_000 + i * 60, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 + i, ...over })
    const drew = Array.from({ length: 50 }, (_, i) => plain(i))
    const now = drew.map((b) => ({ ...b }))
    expect(barsContentEqual(now, drew)).toBe(true)
    expect(barsRenderPlan(drew, now).mode).toBe('noop')
    const ticked = now.slice(0, -1).concat([plain(49, { c: 99 })])
    expect(barsContentEqual(ticked, drew)).toBe(false)
    expect(barsRenderPlan(now, ticked)).toEqual({ mode: 'incremental', lastBar: ticked[49] })
    const prepended = [plain(-2), plain(-1), ...now]
    expect(barsContentEqual(prepended, drew)).toBe(false)
    expect(barsRenderPlan(now, prepended).mode).toBe('full')
    const appended = [...now, plain(50)]
    expect(barsContentEqual(appended, drew)).toBe(false)
    expect(barsRenderPlan(now, appended).mode).not.toBe('noop')
  })
})

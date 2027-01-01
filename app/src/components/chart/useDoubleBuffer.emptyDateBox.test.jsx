// (2027-01-01, `uct.press.dateSwap`) ⛔ WITH AN EMPTY DATE BOX EVERY PRESS GOES THE WAY IT WENT. The double buffer carries every
// press of a linked chart; the date swap put a date of its own on its layers. Each walk below is one way a press goes (a swap, each
// kind of refusal, a timeframe, a date gone to by a step button, a replay, a typed name, a mouse on a row, the swap before React), and
// WAYS is what the code from BEFORE the change did on it, recorded by running this very file on that code: after every step the
// layer in front, what each layer holds and shows, how often the hook rendered, how often the hidden chart was framed, and the
// decisions taken.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { const t = setTimeout(fn, 0); return () => { clearTimeout(t); return false } } }))
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(`${a[0]}@${a[1]}:${a[3]}`) } }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false, deviceHold: () => null, savedHold: () => null }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const fr = await import('./flipReady')
const { __resetTfHabitForTests } = await import('./tfHabit')

const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
let n = 0
const fresh = (sym, tf) => { const b = Object.freeze([{ t: 1, o: 1, h: 1, l: 1, c: ++n, v: 1 }, { t: 2, o: 1, h: 1, l: 1, c: 1, v: 1 }]); bars.set(keyOf(sym, tf), b); return b }
const S0 = Object.freeze({ look: 1 })
const split = (k) => (k ? { date: k.split('|')[0], width: Number(k.split('|')[1]) } : null)
const meta = (anchor = null, over = {}) => {
  const a = split(anchor)
  const f = a ? { fromRight: 400 + a.width, toRight: 400 } : { fromRight: 152, toRight: -8 }
  return { frame: { ...f, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000, anchor: a, anchorFrame: a ? f : null, anchorEarliest: false, ...over }
}
let panes, props, renders, member, framed, h
const go = (over) => { props = { ...props, ...over }; h.rerender(props) }
const now = () => h.result.current
const report = (i, over = {}) => act(() => {
  const r = now()
  if (!r.syms[i]) return
  panes[i].m = meta(props.anchor)
  r.reporters[i]({ sym: r.syms[i], tf: r.tfs[i], ext: false, bars: bars.get(keyOf(r.syms[i], r.tfs[i])), cutoff: props.cutoff || null, anchor: props.anchor || null, ...over })
})
const idle = async (ms = 600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const settle = async () => { for (let k = 0; k < 3; k++) { report(0); report(1); await idle() } }
const at = () => { const r = now(); return `${r.front}[${r.syms.map((s, i) => `${s ?? '-'}@${r.tfs[i] ?? '-'}${r.handles[i].state === 'visible' ? '*' : ''}`).join(' ')}] r${renders} f${framed} ${db.doubleBufferStats().log.map((x) => `${x.press}:${x.why}`).join(',')} ${painted.join(',')}`.trim() }

/** the memory the device reports (navigator.deviceMemory; undefined: none, as Safari and Firefox) */
const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { configurable: true, value: gb })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0; bars.clear(); renders = 0; framed = 0; n = 0; member = { m: 1 }
  for (const s of ['AAA', 'BBB', 'CCC', 'DDD']) for (const tf of ['60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  const els = [0, 1].map(() => document.body.appendChild(document.createElement('div')))
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {}, viewDo: () => { framed += 1 } }; p.getDateMeta = () => p.m; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__setDoubleBufferForTests(true)
  __resetTfHabitForTests()
  props = { eligible: true, sym: 'AAA', tf: 'D', tfBar: ['60', 'D', 'W'], settings: S0, cutoff: null, anchor: null, dateDraft: null, scope: {}, member, parentVis: null, panes: () => panes, layerEls: () => els }
})
afterEach(() => { memory(undefined); h?.unmount(); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null); __setDoubleBufferBarsSourceForTests(null) })

const list = () => { nf.publishScanNeighbors('AAA', ['BBB'], []); nf.publishScanNeighbors('BBB', ['CCC'], ['AAA']); nf.publishScanNeighbors('CCC', ['DDD'], ['BBB']) }
const WALKS = {
  'a ticker, then the next': [list, () => go({ sym: 'BBB' }), settle, () => go({ sym: 'CCC' }), settle],
  'a ticker and back before the hidden chart moved': [list, () => go({ sym: 'BBB' }), () => report(1), () => go({ sym: 'AAA' }), settle],
  'a ticker the hidden chart does not hold': [list, () => go({ sym: 'DDD' }), settle, () => go({ sym: 'AAA' }), settle],
  'a ticker whose candles moved': [list, () => { fresh('BBB', 'D') }, () => go({ sym: 'BBB' }), settle],
  'a ticker before the hidden chart drew': [list, () => go({ sym: 'BBB' }), () => go({ sym: 'CCC' }), () => go({ sym: 'DDD' }), settle],
  'a timeframe, no list': [() => {}, () => go({ tf: 'W' }), settle, () => go({ tf: 'D' }), settle, () => go({ tf: '60' }), settle],
  'a timeframe with a list, then the next ticker': [list, () => go({ tf: 'W' }), settle, () => go({ sym: 'BBB' }), settle],
  'a ticker and a timeframe at once': [list, () => go({ sym: 'BBB', tf: 'W' }), settle],
  'dates gone to, left, and a ticker at each': [list, () => go({ anchor: '2026-10-15|160' }), settle, () => go({ sym: 'BBB' }), settle, () => go({ anchor: '2026-09-15|160' }), () => go({ sym: 'CCC' }), settle, () => go({ anchor: null }), settle, () => go({ sym: 'DDD' }), settle],
  'a date gone to and a ticker before the hidden chart followed': [list, () => go({ anchor: '2026-10-15|160' }), () => go({ sym: 'BBB' }), settle],
  'a date and a timeframe, no list': [() => {}, () => go({ anchor: '2026-10-15|160' }), settle, () => go({ tf: 'W' }), settle, () => go({ anchor: null }), settle],
  'a replay': [list, () => go({ cutoff: '2026-11-01' }), settle, () => go({ sym: 'BBB' }), settle, () => go({ tf: 'W' }), settle, () => go({ cutoff: null }), settle],
  'a typed name, Enter': [list, () => act(() => nf.publishTypedNext('AAA', 'DDD')), settle, () => go({ sym: 'DDD' }), settle],
  'a typed name that runs out': [list, () => act(() => nf.publishTypedNext('AAA', 'DDD')), settle, () => idle(nf.TYPED_NEXT_MS + 200), settle, () => go({ sym: 'BBB' }), settle],
  'a row under the mouse, clicked': [list, () => act(() => nf.publishTypedNext('AAA', 'CCC', { row: true })), settle, () => go({ sym: 'CCC' }), settle],
  'a swap before React, and back': [list, () => { fr.flipReadyFor(member, 'BBB'); act(() => { fr.flipSwapApply(member, 'BBB') }) }, () => go({ sym: 'BBB' }), settle, () => go({ sym: 'AAA' }), settle],
  'a hand-set price scale': [list, () => { panes[0].m = meta(null, { priceAuto: false }) }, () => go({ sym: 'BBB' }), settle],
  'another zoom': [list, () => { panes[0].m = meta(null, { frame: { fromRight: 72, toRight: -8, locked: false } }); now().viewChanged(0) }, () => go({ sym: 'BBB' }), settle],
}
const WAYS = {
  "a ticker, then the next": ["0[AAA@D* BBB@D] r5 f0","1[AAA@D BBB@D*] r7 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r10 f0 sym:flip BBB@D:flip","0[CCC@D* BBB@D] r12 f0 sym:flip,sym:flip BBB@D:flip,CCC@D:flip","0[CCC@D* DDD@D] r15 f0 sym:flip,sym:flip BBB@D:flip,CCC@D:flip"],
  "a ticker and back before the hidden chart moved": ["0[AAA@D* BBB@D] r5 f0","1[AAA@D BBB@D*] r7 f0 sym:flip BBB@D:flip","1[AAA@D BBB@D*] r7 f0 sym:flip BBB@D:flip","0[AAA@D* BBB@D] r9 f0 sym:flip,sym:flip BBB@D:flip,AAA@D:flip","0[AAA@D* BBB@D] r9 f0 sym:flip,sym:flip BBB@D:flip,AAA@D:flip"],
  "a ticker the hidden chart does not hold": ["0[AAA@D* BBB@D] r5 f0","0[DDD@D* BBB@D] r7 f0 sym:shadow-other-row","0[DDD@D* DDD@W] r10 f0 sym:shadow-other-row","0[AAA@D* DDD@W] r12 f0 sym:shadow-other-row,sym:shadow-other-row","0[AAA@D* BBB@D] r15 f0 sym:shadow-other-row,sym:shadow-other-row"],
  "a ticker whose candles moved": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r5 f0","0[BBB@D* BBB@D] r7 f0 sym:stale","0[BBB@D* CCC@D] r10 f0 sym:stale"],
  "a ticker before the hidden chart drew": ["0[AAA@D* BBB@D] r5 f0","1[AAA@D BBB@D*] r7 f0 sym:flip BBB@D:flip","1[AAA@D CCC@D*] r9 f0 sym:flip,sym:shadow-other-row BBB@D:flip","1[AAA@D DDD@D*] r11 f0 sym:flip,sym:shadow-other-row,sym:shadow-other-row BBB@D:flip","1[DDD@W DDD@D*] r14 f0 sym:flip,sym:shadow-other-row,sym:shadow-other-row BBB@D:flip"],
  "a timeframe, no list": ["0[AAA@D* AAA@W] r5 f0","1[AAA@D AAA@W*] r7 f0 tf:flip AAA@W:flip","1[AAA@D AAA@W*] r7 f0 tf:flip AAA@W:flip","0[AAA@D* AAA@W] r9 f0 tf:flip,tf:flip AAA@W:flip,AAA@D:flip","0[AAA@D* AAA@W] r9 f0 tf:flip,tf:flip AAA@W:flip,AAA@D:flip","0[AAA@60* AAA@W] r11 f0 tf:flip,tf:flip,tf:shadow-other-tf AAA@W:flip,AAA@D:flip","0[AAA@60* AAA@D] r14 f0 tf:flip,tf:flip,tf:shadow-other-tf AAA@W:flip,AAA@D:flip"],
  "a timeframe with a list, then the next ticker": ["0[AAA@D* BBB@D] r5 f0","0[AAA@W* BBB@D] r7 f0 tf:shadow-other-row","0[AAA@W* BBB@W] r10 f0 tf:shadow-other-row","1[AAA@W BBB@W*] r12 f0 tf:shadow-other-row,sym:flip BBB@W:flip","1[CCC@W BBB@W*] r15 f0 tf:shadow-other-row,sym:flip BBB@W:flip"],
  "a ticker and a timeframe at once": ["0[AAA@D* BBB@D] r5 f0","0[BBB@W* BBB@D] r7 f0 sym:sym-and-tf","0[BBB@W* CCC@W] r10 f0 sym:sym-and-tf"],
  "dates gone to, left, and a ticker at each": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r6 f0","0[AAA@D* BBB@D] r6 f0","1[AAA@D BBB@D*] r8 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r11 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r12 f0 sym:flip BBB@D:flip","1[CCC@D CCC@D*] r14 f0 sym:flip,sym:anchor BBB@D:flip","1[DDD@D CCC@D*] r17 f0 sym:flip,sym:anchor BBB@D:flip","1[DDD@D CCC@D*] r18 f0 sym:flip,sym:anchor BBB@D:flip","1[DDD@D CCC@D*] r18 f0 sym:flip,sym:anchor BBB@D:flip","0[DDD@D* CCC@D] r20 f0 sym:flip,sym:anchor,sym:flip BBB@D:flip,DDD@D:flip","0[DDD@D* DDD@W] r21 f0 sym:flip,sym:anchor,sym:flip BBB@D:flip,DDD@D:flip"],
  "a date gone to and a ticker before the hidden chart followed": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r6 f0","0[BBB@D* BBB@D] r8 f0 sym:anchor","0[BBB@D* CCC@D] r11 f0 sym:anchor"],
  "a date and a timeframe, no list": ["0[AAA@D* AAA@W] r5 f0","0[AAA@D* AAA@W] r6 f0","0[AAA@D* AAA@W] r6 f0","1[AAA@D AAA@W*] r8 f0 tf:flip AAA@W:flip","1[AAA@D AAA@W*] r8 f0 tf:flip AAA@W:flip","1[AAA@D AAA@W*] r9 f0 tf:flip AAA@W:flip","1[AAA@D AAA@W*] r9 f0 tf:flip AAA@W:flip"],
  "a replay": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r6 f0","0[AAA@D* BBB@D] r6 f0","1[AAA@D BBB@D*] r8 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r11 f0 sym:flip BBB@D:flip","1[CCC@D BBB@W*] r13 f0 sym:flip,tf:shadow-other-row BBB@D:flip","1[CCC@W BBB@W*] r16 f0 sym:flip,tf:shadow-other-row BBB@D:flip","1[CCC@W BBB@W*] r17 f0 sym:flip,tf:shadow-other-row BBB@D:flip","1[CCC@W BBB@W*] r17 f0 sym:flip,tf:shadow-other-row BBB@D:flip"],
  "a typed name, Enter": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* DDD@D] r6 f0","0[AAA@D* DDD@D] r6 f0","1[AAA@D DDD@D*] r8 f0 sym:flip DDD@D:flip","1[DDD@W DDD@D*] r11 f0 sym:flip DDD@D:flip"],
  "a typed name that runs out": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* DDD@D] r6 f0","0[AAA@D* DDD@D] r6 f0","0[AAA@D* BBB@D] r9 f0","0[AAA@D* BBB@D] r9 f0","1[AAA@D BBB@D*] r11 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r14 f0 sym:flip BBB@D:flip"],
  "a row under the mouse, clicked": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* CCC@D] r6 f0","0[AAA@D* CCC@D] r6 f0","1[AAA@D CCC@D*] r8 f0 sym:flip CCC@D:flip","1[DDD@D CCC@D*] r11 f0 sym:flip CCC@D:flip"],
  "a swap before React, and back": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r5 f0","1[AAA@D BBB@D*] r7 f0 sym:flip BBB@D:flip","1[CCC@D BBB@D*] r10 f0 sym:flip BBB@D:flip","1[CCC@D AAA@D*] r12 f0 sym:flip,sym:shadow-other-row BBB@D:flip","1[BBB@D AAA@D*] r15 f0 sym:flip,sym:shadow-other-row BBB@D:flip"],
  "a hand-set price scale": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r5 f0","0[BBB@D* BBB@D] r7 f0 sym:view-price","0[BBB@D* CCC@D] r10 f0 sym:view-price"],
  "another zoom": ["0[AAA@D* BBB@D] r5 f0","0[AAA@D* BBB@D] r5 f0","0[BBB@D* BBB@D] r7 f0 sym:view-zoom","0[BBB@D* CCC@D] r10 f0 sym:view-zoom"],
}

describe.each([[8], [undefined]])('with an empty date box every press goes the way it went (a device that reports %s GB)', (gb) => {
  it.each(Object.keys(WALKS))('%s', async (name) => {
    memory(gb)
    h = renderHook((p) => { renders += 1; return useDoubleBuffer(p) }, { initialProps: props })
    const [first, ...steps] = WALKS[name]
    await act(async () => { first() })
    await settle()
    const way = [at()]
    for (const s of steps) { await s(); way.push(at()) }
    if (!WAYS[name]) console.log(`WAY ${JSON.stringify(name)}: ${JSON.stringify(way)},`)
    expect(way).toEqual(WAYS[name])
  })
})

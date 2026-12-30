// ⚡⚡ (2026-12-29) THE HOOK SWAPS TO A HIDDEN CHART THAT SHOWS THE SAME PICTURE FROM OTHER ROWS (chart/samePicture through
// doubleBuffer flipDecision). A 5-minute regular-hours board; the hidden layer drew a device's regular-hours rows; the
// server's whole day then joined them in the store.
//   H1 the press swaps to it, and the layer is shown marked 'tail': its waiting re-render runs after the paint
//   H2 CONTROL the switch off: 'stale', the normal switch of the front, as before
//   H3 CONTROL a regular bar moved: 'stale', named 'price'; H4 a chart that did not say what it reads (`rowsBack`): 'reads'
//   H5 the store moved to another picture between the render and the commit: shown, but not as proved current
//   H6 ...and to another array of the same picture: still 'tail' (the commit proves it again by the same rule)
//   H7 the pair a press would compare is walked in the quiet task after the layer's report, not in the press
//   H8 the rule said yes and the cover rule then refused: counted 'after', and the press is the normal switch
//   H9 the layer's drawings are asked about at the press: one made after its report, starting before its rows, is refused
// ⚡ (2026-12-29) ...AND A SWAP THE WHOLE-ARRAY RULES ALLOWED ASKS THE SAME RULE WHEN A RE-RENDER WAITS (`shownProof`). The older
// rows joined in front of the drawn ones; the layer is shown marked 'picture', so the marks a server's answer left on its
// snapshot wait for the paint too (data/barStore/useBarSnapshot.answerMarks.test.jsx). Each through React's commit and
// through the direct swap (flipReady):
//   H10 marked 'picture'
//   H11 CONTROL nothing waits, or the switch off: `true`, as before, and nothing walked
//   H12 the rule says no (what the chart reads is not known; a drawing starts before the drawn rows; the gold volume bar stands
//       in the older rows): `true`, as before
//   H13 a chart shown without its previous day's lines (a piece of a session held): `lines` in the press's record
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
const held = vi.hoisted(() => ({ rows: 0 }))
const bump = vi.hoisted(() => ({ fn: null }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => held.rows, historyComplete: () => false, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __setDoubleBufferRevForTests, __endProofTaskForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { addPendingCurrent } = await import('./boardVisibility')
const { flipSwapApply } = await import('./flipReady')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { samePictureStats, samePictureWhy } = await import('./samePicture')
const { __setPressSamePictureForTests, __setPressSamePictureWideForTests } = await import('./pressSwitch')
const { noteMemberView } = await import('./paintLog')
const { isRthBar } = await import('./barTime')
const { etUnix } = await import('../../data/barStore/__fixtures__/seededSeries')

const bar = (t, x = {}) => Object.freeze({ t, o: 10, h: 12, l: 9, c: 11, v: (t - 1.7e9) / 60, ...x })
const DATES = []
for (let ms = Date.UTC(2026, 10, 13); DATES.length < 10; ms -= 86_400_000) { const d = new Date(ms); if (d.getUTCDay() % 6) DATES.unshift(d.toISOString().slice(0, 10)) }
const WHOLE = Object.freeze(DATES.flatMap((d) => Array.from({ length: 192 }, (_, i) => bar(etUnix(d, 240 + i * 5)))))
const DEVICE = Object.freeze(WHOLE.filter((b) => isRthBar(b.t)).map((b) => Object.freeze({ ...b })))
const settings = { look: 1 }
const store = {}
let rev = 1
let panes, last = null, els = []
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 780 })
const SCOPE = {}, MEMBER = {}
const Layer = React.memo(function Layer() { return null })
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: '5', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => els, ...props })
  if (bump.fn && v.syms[v.front] === 'BBB') { const f = bump.fn; bump.fn = null; f() }   // (after the render's decision, before its commit)
  React.useLayoutEffect(() => { last = v })
  return <>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</>
}
const report = (i, sym, bars, x = {}) => act(() => { last.reporters[i]({ sym, tf: '5', ext: false, bars, cutoff: null, rowsBack: 200, drawingsFrom: () => Infinity, labelRows: () => 12, heldRows: () => Infinity, panesStand: () => true, prevDayStands: () => true, ...x }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const set = (rows) => { store.BBB = Object.freeze([...rows]); rev += 1 }

beforeEach(() => {
  frames.length = 0; last = null; held.rows = 0; bump.fn = null; rev = 1
  store.AAA = WHOLE; store.BBB = DEVICE
  const byKey = new Map(['AAA', 'BBB'].flatMap((s) => [false, true].map((ext) => [chartKeyFor({ sym: s, resolvedTf: '5', showExtended: ext, replayCutoff: null, hasOverride: false }), s])))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
  __setDoubleBufferRevForTests(() => rev)
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  __setPressSamePictureForTests(true)
  db.__resetDoubleBufferStatsForTests()
  __endProofTaskForTests()
  els = []
})
afterEach(() => {
  for (const e of els) e.remove()
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferRevForTests(null); __setPressSamePictureForTests(null); __setPressSamePictureWideForTests(null)
  __endProofTaskForTests()
})

/** Front AAA drawn; the hidden layer on BBB drew the device's rows and reported (`x`: more of its report). */
function start(x = {}, front = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA', store.AAA, front)
  flushFrames()
  const s = [0, 1, 2].find((i) => i !== last.front && last.syms[i] === 'BBB')
  expect(s, 'NON-VACUITY: a hidden layer holds BBB').not.toBeUndefined()
  report(s, 'BBB', DEVICE, x)
  const seen = []
  const hd = last.handles[s], orig = hd.flip.bind(hd)
  hd.flip = (to) => { if (to === 'visible') seen.push(hd.showsCurrent); return orig(to) }
  return { h, s, seen }
}
/** The press through the direct swap: no React render. */
const swap = () => { let done = false; act(() => { __endProofTaskForTests(); done = flipSwapApply(MEMBER, 'BBB') }); return done }
const press = (h) => act(() => { __endProofTaskForTests(); h.rerender(<Widget sym="BBB" />) })

describe('useDoubleBuffer: the same picture from other rows', () => {
  it('H1 the server\'s whole day joined the device\'s rows: the press swaps, its catch-up after the paint', () => {
    const { h, s, seen } = start()
    set(WHOLE)
    press(h)
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(last.front).toBe(s)
    expect(seen).toEqual(['tail'])
    expect(samePictureStats()).toMatchObject({ let: 1, refused: 0 })
  })
  it('H2 CONTROL the switch off: the press it was', () => {
    __setPressSamePictureForTests(false)
    const { h, seen } = start()
    set(WHOLE)
    press(h)
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(last.front).toBe(0)
    expect(seen).toEqual([])
    expect(samePictureStats()).toMatchObject({ let: 0, refused: 0, walks: 0 })
  })
  it('H3 CONTROL a regular bar moved: stale, by name', () => {
    const { h, seen } = start()
    set(WHOLE.map((b) => (b.t === etUnix(DATES[9], 800) ? bar(b.t, { c: 11.5 }) : b)))
    press(h)
    expect(seen, 'a refused press showed the hidden layer').toEqual([])
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(samePictureStats()).toMatchObject({ let: 0, refused: 1 })
    expect(samePictureWhy()).toEqual({ price: 1 })
    expect(last.front).toBe(0)
  })
  it('H4 a chart that did not say what it reads is left as it was', () => {
    const { h } = start({ rowsBack: null })
    set(WHOLE)
    press(h)
    expect(samePictureStats()).toMatchObject({ let: 0, refused: 1, walks: 0 })
    expect(samePictureWhy()).toEqual({ reads: 1 })
    expect(last.front).toBe(0)
  })
  it('H5 the store moved to another picture between the render and the commit: not shown as proved', () => {
    const { h, s, seen } = start()
    set(WHOLE)
    bump.fn = () => set(WHOLE.map((b) => (b.t === etUnix(DATES[9], 800) ? bar(b.t, { c: 11.5 }) : b)))
    press(h)
    expect(bump.fn, 'NON-VACUITY: the store moved').toBe(null)
    expect(last.front).toBe(s)
    expect(seen.length).toBe(1)
    expect(seen[0], 'its catch-up would have waited for the paint over bars that moved').toBeFalsy()
  })
  it('H6 ...to another array of the same picture: proved again, still after the paint', () => {
    const { h, seen } = start()
    set(WHOLE)
    bump.fn = () => set(WHOLE)
    press(h)
    expect(bump.fn).toBe(null)
    expect(seen).toEqual(['tail'])
  })
  it('H7 the pair is walked off the press', async () => {
    const { h, s } = start()
    set(WHOLE)
    report(s, 'BBB', DEVICE)   // (a later pass of the layer still on the device's rows; its quiet task follows)
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(samePictureStats().walks, 'NON-VACUITY: nothing was walked before the press').toBe(1)
    press(h)
    expect(samePictureStats()).toMatchObject({ let: 1, walks: 1 })
  })
  it('H8 the same picture, short of the view by the cover rule: the normal switch, counted', () => {
    const { h } = start()
    set(WHOLE)
    held.rows = 10
    press(h)
    expect(db.doubleBufferStats().why).toEqual({ 'shadow-short': 1 })
    expect(samePictureStats()).toMatchObject({ let: 0, refused: 1 })
    expect(samePictureWhy()).toEqual({ after: 1 })
    expect(last.front).toBe(0)
  })
  it.each([['on its first bar', 0, { let: 1, refused: 0 }, {}], ['before it', -300, { let: 0, refused: 1 }, { drawing: 1 }]])(
    'H9 older rows joined too, and a drawing made after the layer reported starts %s', (_, by, stats, why) => {
      const { h, s } = start()
      const drawn = Object.freeze(DEVICE.slice(40))
      let from = Infinity
      report(s, 'BBB', drawn, { drawingsFrom: () => from })
      set(WHOLE)
      from = drawn[0].t + by
      press(h)
      expect(samePictureStats()).toMatchObject(stats)
      expect(samePictureWhy()).toEqual(why)
      expect(last.front === s).toBe(by === 0)
    })
})

describe.each([['React commits the swap', false], ['the direct swap', true]])('the older rows joined, a re-render waits: %s', (_, direct) => {
  const DRAWN = Object.freeze(DEVICE.slice(40))
  const seenAt = (x = {}, { waits = true, now = DEVICE } = {}) => {
    if (direct) els = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')))
    const { h, s, seen } = start()
    report(s, 'BBB', DRAWN, x)
    set(now)
    const off = waits ? addPendingCurrent(last.handles[s], () => {}) : () => {}
    if (direct) expect(swap(), 'NON-VACUITY: the direct swap ran').toBe(true)
    else press(h)
    off()
    expect(db.doubleBufferStats().why, 'NON-VACUITY: the press swaps by the whole-array rules').toEqual({ flip: 1 })
    expect(samePictureStats(), 'not a press this rule let through').toMatchObject({ let: 0, refused: 0 })
    expect(seen.length).toBe(1)
    return seen[0]
  }
  it('H10 it is told that the picture stands', () => { expect(seenAt()).toBe('picture') })
  it('H11 CONTROL nothing waits, or the switch off: as before', () => {
    expect(seenAt({}, { waits: false })).toBe(true)
    expect(samePictureStats().walks).toBe(0)
  })
  it('H11 CONTROL the switch off', () => {
    __setPressSamePictureForTests(false)
    expect(seenAt()).toBe(true)
    expect(samePictureStats().walks).toBe(0)
  })
  it('H13 a chart shown without its previous day\'s lines is named in the press\'s record, and when they came', () => {
    let came = null
    seenAt({ prevDayStands: () => false, prevDayLate: (cb) => { came = cb; return true } })
    const S = db.doubleBufferStats(), entry = S.log.at(-1), rec = S.retargetLog.findLast((r) => r.sym === 'BBB' && r.tf === '5')
    expect(entry).toMatchObject({ sym: 'BBB', why: 'flip', lines: 'missing' })
    expect(rec, 'the record the rig keeps whole').toMatchObject({ lines: 'missing' })
    expect(S.lines).toEqual({ missing: 1, late: 0 })
    came()
    for (const e of [entry, rec]) { expect(e.lines).toBe('late'); expect(e.linesMs).toBeGreaterThanOrEqual(0) }
    expect(S.lines).toEqual({ missing: 1, late: 1 })
  })
  it.each([['has them', { prevDayLate: () => false }], ['does not say', {}], ['throws', { prevDayLate: () => { throw new Error('gone') } }]])('H13 CONTROL a chart that %s: no word', (_, x) => {
    seenAt(x)
    const S = db.doubleBufferStats()
    expect(S.log.at(-1)).not.toHaveProperty('lines')
    expect(S.retargetLog.some((r) => 'lines' in r)).toBe(false)
    expect(S.lines).toEqual({ missing: 0, late: 0 })
  })
  it('H12 what it reads is not known: as before', () => { expect(seenAt({ rowsBack: null })).toBe(true) })
  it('H12 a drawing starts before the drawn rows: as before', () => { expect(seenAt({ drawingsFrom: () => DRAWN[0].t - 300 })).toBe(true) })
  it('H12 the gold volume bar stands in the older rows: as before', () => {
    expect(seenAt({}, { now: DEVICE.map((b, i) => (i === 20 ? bar(b.t, { v: 9e9 }) : b)) })).toBe(true)
  })
})

// ⚡ (2026-12-29) THE EXTENDED VIEW (its own switch): every row is drawn, and the rows compared are the ones across the view the
// front shows, not a flat 600. The hidden chart lacks one row, 1,000 back.
describe.each([['React commits the swap', false], ['the direct swap', true]])('the extended view, a row joined far back: %s', (_, direct) => {
  const EXT = { ext: true, rowsBack: 200 }
  const lacks = (back) => Object.freeze(WHOLE.filter((b, i) => i !== WHOLE.length - back))
  const go = ({ span = 80, x = {}, back = 1000, moving = false } = {}) => {
    if (span) noteMemberView(MEMBER, span, { tf: '5' })
    if (direct) els = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')))
    const { h, s, seen } = start({}, { ext: true })
    report(s, 'BBB', lacks(back), { ...EXT, ...x })
    set(WHOLE)
    if (moving) __setDoubleBufferRevForTests(() => (rev += 1))   // (the store never stands still: no proof is carried)
    const swapped = direct ? swap() : (press(h), last.front === s)
    return { swapped, seen }
  }
  it('H13 swapped, its catch-up after the paint', () => {
    __setPressSamePictureWideForTests(true)
    expect(go()).toEqual({ swapped: true, seen: ['tail'] })
  })
  it('H13 swapped, a row nearer than a flat 600 but past all this view reads', () => {
    __setPressSamePictureWideForTests(true)
    expect(go({ back: 400 })).toEqual({ swapped: true, seen: ['tail'] })
  })
  it('H13 the store moved since the decision: React\'s swap proves it again, the direct one leaves it to React', () => {
    __setPressSamePictureWideForTests(true)
    expect(go({ back: 400, moving: true })).toEqual(direct ? { swapped: false, seen: [] } : { swapped: true, seen: ['tail'] })
  })
  it('H13 CONTROL its switch off, though the regular-hours one is on', () => {
    __setPressSamePictureWideForTests(false)
    expect(go()).toEqual({ swapped: false, seen: [] })
  })
  it('H13 CONTROL the view is wider than the equal rows', () => {
    __setPressSamePictureWideForTests(true)
    expect(go({ span: 900 })).toEqual({ swapped: false, seen: [] })
  })
  it('H13 CONTROL a chart that does not say how wide its time labels are', () => {
    __setPressSamePictureWideForTests(true)
    expect(go({ x: { labelRows: undefined } })).toEqual({ swapped: false, seen: [] })
  })
})

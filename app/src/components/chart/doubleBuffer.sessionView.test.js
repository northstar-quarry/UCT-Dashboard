// ⭐ (2026-12-21, the slow-PC rig on production: 43 of 43 arrow presses refused 'stale' had a hidden re-render waiting on a
// store that held MORE rows than the layer drew, 40 with the same oldest row: 1,078 5m rows drawn, 1,762 held, and the
// normal switch that followed drew the same 1,078) THE FLIP'S PROOF READS THE ROWS THE CHART DRAWS.
// The pre-market and after-hours rows of a key join its regular-session rows after the device's copy painted (the server's
// answer carries both sessions). A regular-hours chart hides them (chartDerived.sessionBarsOf), so the hidden layer drew
// exactly the candles the normal switch would draw now; the whole-array proof refused it.
//   V0 NON-VACUITY: the store's array holds more rows, its regular-hours view is the drawn rows; an EXTENDED chart draws
//      them all and is still refused 'stale'
//   V1 a regular-hours chart: the flip, marked `session`
//   V2 CONTROL any field of any DRAWN bar differs: 'stale'
//   V3 the developing regular-session bar ticked: a tail flip, `session`; V3b one newer regular-session bar (the drawn
//      newest CLOSED since the layer drew): 'stale' (2026-12-22); two newer, or a drawn bar the store no longer holds: 'stale'
//   V4 older rows joined too: the flip only when the drawn rows cover the view (`need`, counted in DRAWN rows)
//   V5 CONTROL a daily chart and a custom timeframe draw the array itself: refused as before
//   V6 the whole-array proofs are unchanged and never marked `session`
//   V7 drawnRowsOf: one filter per array, the array itself when nothing is hidden
//   V8 the layer's own array held some hidden rows (an after-hours tail): compared by what it drew
//   V9 (2026-12-22, red first) PREPARED AT t0, THE STORE'S TAIL UPDATED AT t1, THE PRESS AT t2: the bar that was forming at
//      t0 closed at t1 with other values and a new one forms: never flipped on the drawn rows (its tail is not the store's);
//      CONTROL the same bucket still forming at t1 (only its prices moved): the session tail flip; CONTROL the whole array
//      (nothing hidden joined) keeps its tail rule as before
//   V10 drawsSameButDeveloping: the same drawn candles but the developing one, on the chart's view; CONTROLS a closed
//      drawn bar differs, a newer row, an extended view of an array with hidden rows
import { describe, it, expect } from 'vitest'
import { flipDecision, drawnRowsOf, drawnRowsProof, drawsSameButDeveloping } from './doubleBuffer'
import { keepRthBars } from './barTime'

// 2026-12-14 (Mon) and 2026-12-15 (Tue), regular sessions 09:30-16:00 ET = 14:30-21:00 UTC
const open = (d) => Date.UTC(2026, 11, d, 14, 30) / 1000
const bar = (t, c = 10) => Object.freeze({ t, o: c, h: c + 1, l: c - 1, c, v: 100 })
const copy = (b) => Object.freeze({ ...b })
const rth = (d, n = 78) => Array.from({ length: n }, (_, i) => bar(open(d) + i * 300))
const pre = (d, n = 6) => Array.from({ length: n }, (_, i) => bar(open(d) - (n - i) * 300, 9))
const post = (d, n = 4) => Array.from({ length: n }, (_, i) => bar(open(d) + (78 + i) * 300, 11))
const drawn = Object.freeze([...rth(14), ...rth(15)])   // what the hidden chart drew: the device's regular-session copy
const joinedOf = (a14 = rth(14).map(copy), a15 = rth(15).map(copy)) => Object.freeze([...pre(14), ...a14, ...post(14), ...pre(15), ...a15, ...post(15)])
const joined = joinedOf()                              // the store now: both sessions, the regular rows equal bars in new objects
const settings = { a: 1 }
const want = { sym: 'BBB', tf: '5', ext: false, settings }
const report = { sym: 'BBB', tf: '5', ext: false, bars: drawn, settings }
const ok = () => 'ok'
const STALE = { flip: false, why: 'stale' }

describe('the flip rule: the rows a regular-hours chart draws', () => {
  it('V0 NON-VACUITY: more rows in the store, the same rows drawn; an extended chart is refused', () => {
    expect(joined.length).toBe(drawn.length + 20)
    expect(keepRthBars(joined).map((b) => b.t)).toEqual(drawn.map((b) => b.t))
    expect(flipDecision({ ...want, ext: true }, { ...report, ext: true }, () => joined, ok)).toEqual(STALE)
  })

  it('V1 a regular-hours chart flips, marked session', () => {
    expect(flipDecision(want, report, () => joined, ok)).toEqual({ flip: true, why: 'flip', byContent: true, session: true })
    expect(drawnRowsProof(joined, report)).toEqual({ cur: true, session: true })
    // the view still decides after the bars
    expect(flipDecision(want, report, () => joined, () => 'view-short')).toEqual({ flip: false, why: 'view-short' })
  })

  it('V2 CONTROL: any field of any drawn bar differs: stale', () => {
    for (const at of [0, 77, 78, 154]) {
      for (const f of ['o', 'h', 'l', 'c', 'v']) {
        const a = [...rth(14), ...rth(15)].map(copy)
        a[at] = Object.freeze({ ...a[at], [f]: a[at][f] + 1 })
        const now = joinedOf(a.slice(0, 78), a.slice(78))
        expect(flipDecision(want, report, () => now, ok), `${f} of drawn bar ${at}`).toEqual(STALE)
      }
    }
  })

  it('V3 the developing regular-session bar ticked: a tail flip, by session', () => {
    const a15 = rth(15).map(copy)
    a15[77] = Object.freeze({ ...a15[77], c: a15[77].c + 0.01 })
    const now = Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...a15])
    expect(flipDecision(want, report, () => now, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, session: true })
  })

  it('V3b one newer regular-session bar is a tail flip; two newer, or a drawn bar gone, are stale', () => {
    const short = Object.freeze([...rth(14), ...rth(15, 70)])   // drawn mid-session on the 15th
    const rep = { ...report, bars: short }
    const store = (n) => Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...rth(15, n).map(copy)])
    expect(flipDecision(want, rep, () => store(70), ok)).toEqual({ flip: true, why: 'flip', byContent: true, session: true })
    // (2026-12-22) the drawn newest has closed since: its final values are unproved (V9)
    expect(flipDecision(want, rep, () => store(71), ok)).toEqual(STALE)
    expect(flipDecision(want, rep, () => store(72), ok)).toEqual(STALE)
    expect(flipDecision(want, rep, () => store(69), ok)).toEqual(STALE)
    // a drawn bar in the middle the store no longer holds
    const gone = [...rth(14), ...rth(15)].map(copy); gone.splice(40, 1)
    expect(flipDecision(want, report, () => Object.freeze([...pre(14), ...gone, ...post(15)]), ok)).toEqual(STALE)
  })

  it('V4 older rows joined too: only when the drawn rows cover the view', () => {
    const deeper = Object.freeze([...pre(11), ...rth(11), ...post(11), ...joined])   // Friday the 11th joined in front, both sessions
    expect(flipDecision({ ...want, need: 0 }, report, () => deeper, ok)).toEqual(STALE)
    expect(flipDecision({ ...want, need: drawn.length }, report, () => deeper, ok)).toEqual({ flip: true, why: 'flip', byContent: true, session: true })
    expect(flipDecision({ ...want, need: drawn.length + 1 }, report, () => deeper, ok)).toEqual(STALE)
  })

  it('V5 CONTROL: a daily chart and a custom timeframe draw the array itself', () => {
    const d = Object.freeze(['2026-12-10', '2026-12-11', '2026-12-14'].map((t, i) => bar(t, 10 + i)))
    const more = Object.freeze([bar('2026-12-09', 9), ...d.map(copy)])
    expect(drawnRowsOf(more, { tf: 'D', ext: false })).toBe(more)
    expect(flipDecision({ ...want, tf: 'D' }, { ...report, tf: 'D', bars: d }, () => more, ok)).toEqual(STALE)
    expect(drawnRowsOf(joined, { tf: '120', ext: false })).toBe(joined)
    expect(flipDecision({ ...want, tf: '120' }, { ...report, tf: '120' }, () => joined, ok)).toEqual(STALE)
  })

  it('V6 the whole-array proofs are unchanged, and never marked session', () => {
    expect(flipDecision(want, report, () => drawn, ok)).toEqual({ flip: true, why: 'flip' })
    expect(flipDecision(want, report, () => drawn.map(copy), ok)).toEqual({ flip: true, why: 'flip', byContent: true })
    const ticked = drawn.map(copy); ticked[155] = Object.freeze({ ...ticked[155], c: 10.01 })
    expect(flipDecision(want, report, () => ticked, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true })
    expect(drawnRowsProof(drawn, report)).toEqual({ cur: true, session: false })
    expect(drawnRowsProof(null, report)).toEqual({ cur: false, session: false })
    expect(drawnRowsProof(joined, { ...report, bars: null })).toEqual({ cur: false, session: false })
    expect(flipDecision(want, { ...report, bars: null }, () => joined, ok)).toEqual(STALE)
  })

  it('V7 drawnRowsOf filters an array once, and answers the array itself when nothing is hidden', () => {
    const v = drawnRowsOf(joined, report)
    expect(v).not.toBe(joined)
    expect(v.length).toBe(drawn.length)
    expect(drawnRowsOf(joined, report)).toBe(v)
    expect(drawnRowsOf(drawn, report)).toBe(drawn)
    expect(drawnRowsOf(joined, { ...report, ext: true })).toBe(joined)
    expect(drawnRowsOf(null, report)).toBe(null)
  })

  it('V8 the layer drew an array with an after-hours tail of its own: compared by what it drew', () => {
    const own = Object.freeze([...rth(14), ...rth(15), ...post(15, 2)])
    expect(flipDecision(want, { ...report, bars: own }, () => joined, ok)).toEqual({ flip: true, why: 'flip', byContent: true, session: true })
  })

  it('V9 (red first) prepared at t0, the tail closed at t1, the press at t2: never flipped on the drawn rows', () => {
    // t0: the hidden chart drew the 15th to its 60th bar, the 60th FORMING (close 10, volume 100)
    const t0 = Object.freeze([...rth(14), ...rth(15, 60)])
    const rep = { ...report, bars: t0 }
    // t1: the server's answer of both sessions joined; the 60th bar CLOSED at other values and the 61st forms
    const closed = (vals) => { const a = rth(15, 61).map(copy); a[59] = Object.freeze({ ...a[59], ...vals }); return a }
    const t1 = Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...closed({ c: 10.4, h: 11.4, v: 260 })])
    expect(drawnRowsProof(t1, rep)).toEqual({ cur: false, session: false })
    expect(flipDecision(want, rep, () => t1, ok)).toEqual(STALE)
    // ...even when the closed bar's values happen to equal what was drawn: one bar newer is not the drawn tail
    const same = Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...rth(15, 61).map(copy)])
    expect(flipDecision(want, rep, () => same, ok)).toEqual(STALE)
    // CONTROL: at t1 the 60th bar is still forming, its prices moved: the session tail flip (its developing bar is painted
    // from the store's newest at the show: useBarSnapshotBars devFlushTakes `view`)
    const ticked = (() => { const a = rth(15, 60).map(copy); a[59] = Object.freeze({ ...a[59], c: 10.4, h: 11.4, v: 260 }); return a })()
    const t1b = Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...ticked])
    expect(drawnRowsProof(t1b, rep)).toEqual({ cur: 'tail', session: true })
    expect(flipDecision(want, rep, () => t1b, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, session: true })
    // CONTROL: the whole array (nothing hidden joined) keeps the tail rule's one newer row, as before
    const whole = Object.freeze([...rth(14).map(copy), ...rth(15, 61).map(copy)])
    expect(drawnRowsProof(whole, rep)).toEqual({ cur: 'tail', session: false })
  })

  it('V10 drawsSameButDeveloping: the same drawn candles but the developing one, on the view the chart draws', () => {
    const v = { tf: '5', ext: false }
    const ticked = (() => { const a = rth(15).map(copy); a[77] = Object.freeze({ ...a[77], c: 10.3, v: 180 }); return a })()
    const tickedJoined = Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...ticked])
    expect(drawsSameButDeveloping(drawn, tickedJoined, v)).toBe(true)
    expect(drawsSameButDeveloping(drawn, joined, v)).toBe(true)
    // CONTROL: a closed drawn bar differs
    const off = (() => { const a = rth(15).map(copy); a[76] = Object.freeze({ ...a[76], v: 101 }); return a })()
    expect(drawsSameButDeveloping(drawn, Object.freeze([...pre(14), ...rth(14).map(copy), ...post(14), ...pre(15), ...off]), v)).toBe(false)
    // CONTROL: a newer row (the drawn newest closed since)
    expect(drawsSameButDeveloping(Object.freeze([...rth(14), ...rth(15, 77)]), joined, v)).toBe(false)
    // CONTROL: an extended chart draws every row, the hidden ones too
    expect(drawsSameButDeveloping(drawn, joined, { tf: '5', ext: true })).toBe(false)
    expect(drawsSameButDeveloping(drawn, joined, null)).toBe(false)
  })
})

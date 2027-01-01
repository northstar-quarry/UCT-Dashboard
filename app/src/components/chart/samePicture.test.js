// ⚡⚡ (2026-12-29) THE SAME PICTURE FROM OTHER ROWS (samePicture.js, and doubleBuffer flipDecision which asks it): a
// regular-hours chart that drew a device's rows shows what the normal switch would draw once the server's whole day has
// joined them, because the rows that joined are never drawn. All prices are synthetic.
//   SP1 pre- and post-market rows joined (a half day's 13:00 close included): the flip, marked `tail` (its catch-up after the
//       paint) and `same`; the whole-array rules call it 'stale' (non-vacuity), and so does the switch off, answer for answer
//   SP2 a price, a volume, a bar missing on either side, a newer bar: refused, each by its name
//   SP3 older rows joined as well: the equal rows must cover the view, two sessions, and what the studies read back
//   SP4 the gold bar (the highest volume held) crossing the edge of the equal rows: refused; staying on its side: not
//   SP5 a regular-session row off the grid: refused; an off-grid row outside the session: never drawn, never counted
//   SP6 what is never asked: the extended view, D / W / M, a custom timeframe, a replay, a date, no need, a chart that
//       reads more than its rows (`rowsBack` null)
//   SP7 the older rules answer first and as before (same array, same bars, older rows, the developing bar): no walk
//   SP8 a pair is walked once
//   SP9 THE ORACLE: on random edits, a yes means chartDerived.sessionBarsOf gives the same newest rows for both arrays
//       (what the chart draws), and two arrays it draws alike are never refused by a price, a volume or a missing bar
//   SP10 the counts per press: let through, refused and why, and a press another rule refused afterwards ('after')
//   SP12 a volume is exact, as a price is: the smallest restatement of a closed bar is refused
//   SP13 a drawing that starts before the equal rows: refused, by its name; on them, or with every drawn row equal: not
//   SP17 a volume a share or two apart, in a row that is off screen and read by no study and no drawing: not refused. One row nearer, one
//       share more, or a price beside it: refused. Never in the extended view, and not with its switch off
//   SP18 ...and the gold bar is the same one on both sides
//   SP19 THE ORACLE of SP17: on random volumes, a yes means the same bars on screen, the same volume highs and averages there, and
//       the same gold bar wherever it is on screen
//   SP11 the cost, printed: 1,500 and 45,000 rows, as a press asks (its view alone) and the whole arrays
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { flipDecision, noteDecision, doubleBufferStats, barsCurrentFor, barsCurrentButTail, __resetDoubleBufferStatsForTests } from './doubleBuffer'
import { samePictureRefusal, samePictureWalk, samePictureStats, samePictureWhy, SAME_PICTURE_MAX, DRAWING_ROWS } from './samePicture'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests, __setPressSoftVolumeForTests } from './pressSwitch'
import { sessionBarsOf, computeHVC, highestVolumeBar } from './chartDerived'
import { isRthBar } from './barTime'
import { etUnix } from '../../data/barStore/__fixtures__/seededSeries'

const HALF = '2026-11-27'   // the day after Thanksgiving: the regular session ends at 13:00 ET
/** `n` weekdays (Thanksgiving left out), oldest first, the last on or before 2026-12-04. */
function days(n) {
  const out = []
  for (let ms = Date.UTC(2026, 11, 4); out.length < n; ms -= 86_400_000) {
    const d = new Date(ms), iso = d.toISOString().slice(0, 10)
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && iso !== '2026-11-26') out.push(iso)
  }
  return out.reverse()
}
// (the volume grows with time, so the highest one held is the newest bar's unless a test says otherwise)
const bar = (t, x = {}) => Object.freeze({ t, o: 50 + (t / 300) % 7, h: 60, l: 40, c: 51 + (t / 300) % 5, v: (t - 1.7e9) / 60, ...x })
/** Whole days (04:00 to 20:00 ET) of `step`-minute rows; the undrawn ones at prices no regular bar has. */
function wholeDays(n, step = 5) {
  const out = []
  for (const d of days(n)) {
    const close = d === HALF ? 780 : 960
    for (let m = 240; m < 1200; m += step) out.push(m >= 570 && m < close ? bar(etUnix(d, m)) : bar(etUnix(d, m), { o: 200, h: 220, l: 190, c: 210, v: 9e6 }))
  }
  return Object.freeze(out)
}
const copy = (rows) => Object.freeze(rows.map((b) => Object.freeze({ ...b })))
const drawnOf = (rows) => copy(rows.filter((b) => isRthBar(b.t)))
const NOW = wholeDays(16)                 // 16 days of 5-minute rows, the half day among them
const DRAWN = drawnOf(NOW)                // what a device's copy of the same days holds
const settings = { a: 1 }
const want = { sym: 'BBB', tf: '5', ext: false, settings, need: 600 }
const rep = (bars, x = {}) => ({ sym: 'BBB', tf: '5', ext: false, bars, settings, rowsBack: 200, drawingsFrom: () => Infinity, labelRows: () => 12, heldRows: () => Infinity, panesStand: () => true, prevDayStands: () => true, ...x })
const ok = () => 'ok'
const at = (rows, i, x) => { const r = [...rows]; const k = i < 0 ? r.length + i : i; r[k] = Object.freeze({ ...r[k], ...x }); return Object.freeze(r) }

beforeEach(() => { __setPressSamePictureForTests(true); __setPressSamePictureWideForTests(false); __resetDoubleBufferStatsForTests() })
afterEach(() => { __setPressSamePictureForTests(null); __setPressSamePictureWideForTests(null); __setPressSoftVolumeForTests(null) })

describe('the same picture from other rows', () => {
  it('SP1 the whole day joined a copy of its regular hours: the flip, caught up after the paint', () => {
    expect(NOW.length).toBe(16 * 192)
    expect(DRAWN.length, 'the half day holds 42 bars, the others 78').toBe(15 * 78 + 42)
    expect(barsCurrentFor(NOW, DRAWN, 600), 'NON-VACUITY: the whole-array rule says yes').toBe(false)
    expect(barsCurrentButTail(NOW, DRAWN, 600)).toBe(false)
    expect(flipDecision(want, rep(DRAWN), () => NOW, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, same: true })
    __setPressSamePictureForTests(false)
    expect(flipDecision(want, rep(DRAWN), () => NOW, ok), 'off is not the decision it was').toEqual({ flip: false, why: 'stale' })
  })

  it('SP1b only post-market rows newer than the drawn newest bar, or only pre-market ones joined', () => {
    const morning = Object.freeze(NOW.filter((b, i) => isRthBar(b.t) || i > NOW.length - 49))   // the last evening alone
    expect(morning.length).toBe(DRAWN.length + 48)
    expect(samePictureRefusal(rep(DRAWN), morning, 600)).toBe(null)
    expect(samePictureRefusal(rep(morning), NOW, 600), 'both sides hold undrawn rows, not the same ones').toBe(null)
  })

  it('SP2 a drawn bar that differs is refused by its name', () => {
    const no = (now, drawn = DRAWN) => flipDecision(want, rep(drawn), () => now, ok)
    const idx = NOW.findLastIndex((b) => isRthBar(b.t)) - 5
    for (const k of ['o', 'h', 'l', 'c']) expect(no(at(NOW, idx, { [k]: 55.5 })), k).toEqual({ flip: false, why: 'stale', same: 'price' })
    expect(no(at(NOW, idx, { v: 4 }))).toEqual({ flip: false, why: 'stale', same: 'volume' })
    expect(no(Object.freeze(NOW.filter((_, i) => i !== idx)))).toEqual({ flip: false, why: 'stale', same: 'missing' })
    expect(no(NOW, Object.freeze(DRAWN.filter((_, i) => i !== DRAWN.length - 9)))).toEqual({ flip: false, why: 'stale', same: 'missing' })
    // the newest bar: the drawn rows end one bar before the store's
    expect(no(NOW, Object.freeze(DRAWN.slice(0, -1)))).toEqual({ flip: false, why: 'stale', same: 'missing' })
    // a half day's afternoon is not regular session; a full day's is
    const aft = NOW.findIndex((b) => b.t === etUnix(HALF, 800))
    expect(aft).toBeGreaterThan(0)
    expect(no(at(NOW, aft, { c: 1 }))).toMatchObject({ flip: true })
    const full = NOW.findIndex((b) => b.t === etUnix('2026-12-03', 800))
    expect(no(at(NOW, full, { c: 1 }))).toMatchObject({ flip: false, same: 'price' })
  })

  it('SP3 older rows joined too: the equal rows cover the view, two sessions and the studies\' reach', () => {
    const drawn = Object.freeze(DRAWN.slice(-700))
    expect(samePictureRefusal(rep(drawn), NOW, 600)).toBe(null)
    expect(samePictureRefusal(rep(drawn), NOW, 700)).toBe(null)
    expect(samePictureRefusal(rep(drawn), NOW, 701), 'short of the view').toBe('short')
    // `need` holds the view and 400 rows for the averages: 700 equal rows leave a study 500 left of a 200-bar view
    expect(samePictureRefusal(rep(drawn, { rowsBack: 500 }), NOW, 600)).toBe(null)
    expect(samePictureRefusal(rep(drawn, { rowsBack: 501 }), NOW, 600), 'a study reads past the equal rows').toBe('reach')
    // ...and a study that reads every row held is answered only by a pair that differs in nothing it draws
    expect(samePictureRefusal(rep(DRAWN, { rowsBack: Infinity }), NOW, 600)).toBe(null)
    // on 1 minute the previous day's levels are up to 780 rows back
    const m1 = wholeDays(4, 1), d1 = drawnOf(m1)
    expect(samePictureRefusal(rep(Object.freeze(d1.slice(-779)), { tf: '1' }), m1, 600)).toBe('short')
    expect(samePictureRefusal(rep(Object.freeze(d1.slice(-780)), { tf: '1' }), m1, 600)).toBe(null)
    // a difference older than all of that does not matter, a difference inside it keeps its name
    expect(samePictureRefusal(rep(at(DRAWN, 3, { c: 1 })), NOW, 600)).toBe(null)
    expect(samePictureRefusal(rep(at(DRAWN, -599, { c: 1 })), NOW, 600)).toBe('price')
  })

  it('SP4 the gold bar may not cross the edge of the equal rows', () => {
    const drawn = Object.freeze(DRAWN.slice(-700))
    const first = NOW.findIndex((b) => b.t === drawn[0].t)
    const older = NOW.slice(0, first).findLastIndex((b) => isRthBar(b.t))
    // the store's older rows hold the highest volume: gold leaves the bar the hidden chart painted
    expect(samePictureRefusal(rep(drawn), at(NOW, older, { v: 5e6 }), 600)).toBe('gold')
    // ...the equal rows hold it on both sides: nothing moves
    const top = etUnix('2026-12-03', 600)
    const now = at(at(NOW, older, { v: 5e6 }), NOW.findIndex((b) => b.t === top), { v: 7e6 })
    expect(samePictureRefusal(rep(at(drawn, drawn.findIndex((b) => b.t === top), { v: 7e6 })), now, 600)).toBe(null)
    // ...an older bar just as loud as the loudest of them: the earliest of equals is gold
    expect(samePictureRefusal(rep(drawn), at(NOW, older, { v: drawn[699].v }), 600)).toBe('gold')
    expect(samePictureRefusal(rep(drawn), at(NOW, older, { v: drawn[699].v - 1 }), 600)).toBe(null)
    // an undrawn row's volume (9,000,000 here) is no candidate
    expect(samePictureRefusal(rep(drawn), NOW, 600)).toBe(null)
  })

  it('SP5 rows off the grid', () => {
    const add = (rows, b) => Object.freeze([...rows, b].sort((x, y) => x.t - y.t))
    const rth = bar(etUnix('2026-12-04', 700) + 50)
    expect(samePictureRefusal(rep(add(DRAWN, rth)), add(NOW, rth), 600), 'a regular-session stray is folded before it is drawn').toBe('offgrid')
    expect(samePictureRefusal(rep(DRAWN), add(NOW, bar(etUnix('2026-12-04', 995) + 50, { c: 1 })), 600), 'a post-market stray').toBe(null)
    // hourly: 09:30, 10:30 ... are regular starts, 09:00 and 16:00 are not drawn
    const h = Object.freeze(days(120).flatMap((d) => [480, 540, 570, 630, 690, 750, 810, 870, 930, 960, 1020]
      .filter((m) => d !== HALF || m < 780 || m >= 960).map((m) => bar(etUnix(d, m)))))
    expect(samePictureRefusal(rep(drawnOf(h), { tf: '60' }), h, 600)).toBe(null)
  })

  it('SP6 what is never asked', () => {
    const no = (x, need = 600, now = NOW) => samePictureRefusal(rep(DRAWN, x), now, need)
    expect(no({ ext: true })).toBe('ext')
    for (const tf of ['D', 'W', 'M', '240', '10', '2']) expect(no({ tf }), tf).toBe('tf')
    expect(no({ cutoff: '2026-11-20' })).toBe('dated')
    expect(no({ anchor: '2026-11-20|120' })).toBe('dated')
    for (const rowsBack of [null, undefined, NaN, '200']) expect(no({ rowsBack }), String(rowsBack)).toBe('reads')
    expect(no({}, 0)).toBe('need')
    expect(no({}, 600, null)).toBe('bars')
    expect(no({}, 600, Object.freeze([]))).toBe('bars')
    expect(no({}, 600, { length: 3 })).toBe('bars')
    expect(samePictureRefusal(rep(DRAWN), Object.freeze(new Array(SAME_PICTURE_MAX + 1).fill(NOW[0])), 600)).toBe('long')
    expect(samePictureRefusal(rep(Object.freeze([{ t: '2026-12-04' }])), Object.freeze([{ t: '2026-12-04' }]), 1)).toBe('row')
    // nothing drawn on either side proves nothing
    const eve = Object.freeze(NOW.slice(-48))
    expect(samePictureRefusal(rep(Object.freeze(NOW.slice(-40))), eve, 1)).toBe('bars')
    __setPressSamePictureForTests(false)
    expect(no({})).toBe('off')
  })

  it('SP7 the older rules answer first, unchanged, and nothing is walked', () => {
    const d = (now, drawn) => flipDecision(want, rep(drawn, { rowsBack: null }), () => now, ok)
    expect(d(DRAWN, DRAWN)).toEqual({ flip: true, why: 'flip' })
    expect(d(copy(DRAWN), DRAWN)).toEqual({ flip: true, why: 'flip', byContent: true })
    expect(d(copy(DRAWN), Object.freeze(DRAWN.slice(-700)))).toEqual({ flip: true, why: 'flip', byContent: true })
    expect(d(at(DRAWN, -1, { c: 52.5 }), DRAWN)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true })
    expect(samePictureStats().walks).toBe(0)
    // a chart that cannot say what it reads: refused as before, with the rule's name beside it
    expect(d(NOW, DRAWN)).toEqual({ flip: false, why: 'stale', same: 'reads' })
    // a later rule still decides
    expect(flipDecision(want, rep(DRAWN), () => NOW, () => 'view-zoom')).toEqual({ flip: false, why: 'view-zoom', same: 'after' })
  })

  it('SP8 a pair is walked once', () => {
    const now = copy(NOW), drawn = copy(DRAWN)
    for (let i = 0; i < 4; i++) expect(samePictureRefusal(rep(drawn), now, 600)).toBe(null)
    expect(samePictureStats()).toMatchObject({ walks: 1, memo: 3 })
    // no further than the picture needs; a pair asked for more is walked again, and that walk answers both from then on
    expect(samePictureWalk(now, drawn, '5', 600)).toEqual({ n: 600, end: 'enough', gold: false, since: drawn[drawn.length - 600].t })
    expect(samePictureStats().walks).toBe(1)
    expect(samePictureWalk(now, drawn, '5')).toEqual({ n: DRAWN.length, end: 'whole', gold: false, since: DRAWN[0].t })
    expect(samePictureWalk(now, drawn, '5', 600).end).toBe('whole')
    expect(samePictureStats().walks).toBe(2)
    // the studies' reach is walked too when it is the longest: 700 rows back of the oldest bar in view (600 less the lookback)
    const deep = copy(NOW)
    expect(samePictureRefusal(rep(drawn, { rowsBack: 500 }), deep, 600)).toBe(null)
    expect(samePictureWalk(deep, drawn, '5', 700)).toMatchObject({ n: 700, end: 'enough' })
  })

  it('SP9 the oracle: what sessionBarsOf draws', () => {
    let seed = 20261229
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const P = { intradayLike: true, isIntraday: true, showExtended: false, tf: '5' }
    const seen = { yes: 0, no: 0 }
    const eq = (a, b) => a.length === b.length && a.every((x, i) => ['t', 'o', 'h', 'l', 'c', 'v'].every((k) => x[k] === b[i][k]))
    for (let r = 0; r < 400; r++) {
      let now = NOW, drawn = rnd(2) ? DRAWN : Object.freeze(DRAWN.slice(-(600 + rnd(500))))
      const edits = rnd(3)
      for (let e = 0; e < edits; e++) {
        const side = rnd(2), src = side ? now : drawn
        // (half the edits near the newest rows, where they are drawn in view)
        const i = rnd(2) ? src.length - 1 - rnd(300) : rnd(src.length)
        const kind = rnd(4)
        const out = kind === 0 ? src.filter((_, k) => k !== i) : kind === 1 ? at(src, i, { c: 7 }) : kind === 2 ? at(src, i, { v: 3 })
          : [...src, bar(src[i].t + 60 * rnd(5))].sort((x, y) => x.t - y.t)
        if (side) now = Object.freeze(out); else drawn = Object.freeze(out)
      }
      const no = samePictureRefusal(rep(drawn), now, 600)
      const A = sessionBarsOf(now, P), B = sessionBarsOf(drawn, P)
      if (no === null) { seen.yes += 1; expect(eq(A.slice(-600), B.slice(-600)), `round ${r}: a yes over two pictures`).toBe(true) }
      else {
        seen.no += 1
        if (eq(A, B)) expect(['offgrid', 'order'], `round ${r}: the same picture refused as ${no}`).toContain(no)
      }
    }
    expect(seen.yes, 'NON-VACUITY').toBeGreaterThan(60)
    expect(seen.no, 'NON-VACUITY').toBeGreaterThan(60)
  })

  it('SP10 the counts per press', () => {
    const press = (report, now, view = ok) => noteDecision(flipDecision(want, report, () => now, view), 'BBB')
    press(rep(DRAWN), DRAWN)                                     // current by array: not this rule's press
    press(rep(DRAWN), NOW)
    press(rep(DRAWN), at(NOW, NOW.findIndex((b) => b.t === etUnix('2026-12-04', 700)), { c: 1 }))
    press(rep(DRAWN, { rowsBack: null }), NOW)
    press(rep(DRAWN), NOW, () => 'view-zoom')
    expect(doubleBufferStats().samePicture).toMatchObject({ let: 1, refused: 3 })
    expect(doubleBufferStats().samePictureWhy).toEqual({ price: 1, reads: 1, after: 1 })
    // where the rig reads them: on the page's object, each holding nothing but numbers (it drops a counter object that does not)
    expect(window.__uctDoubleBuffer.samePicture).toBe(samePictureStats())
    expect(window.__uctDoubleBuffer.samePictureWhy).toBe(samePictureWhy())
    for (const o of [samePictureStats(), samePictureWhy()]) expect(Object.values(o).every((v) => typeof v === 'number')).toBe(true)
    expect(doubleBufferStats()).toMatchObject({ flips: 2, why: { flip: 2, stale: 2, 'view-zoom': 1 } })
    expect(doubleBufferStats().log.map((x) => x.same)).toEqual([null, true, 'price', 'reads', 'after'])
  })

  it('SP12 a volume is exact: no restatement is small enough', () => {
    const t = etUnix('2026-12-03', 700), i = NOW.findIndex((b) => b.t === t)
    const no = (now, drawn = DRAWN) => samePictureRefusal(rep(drawn), now, 600)
    for (const k of [1.0000001, 0.9999999, 1.0009, 1.004]) expect(no(at(NOW, i, { v: NOW[i].v * k })), String(k)).toBe('volume')
    for (const x of [0, null, undefined, NaN]) expect(no(at(NOW, i, { v: x })), String(x)).toBe('volume')
    expect(no(copy(NOW)), 'CONTROL the same volumes in other objects').toBe(null)
  })

  it('SP13 a drawing stands on the rows that were compared', () => {
    const no = (drawn, from, now = NOW, x = {}) => samePictureRefusal(rep(drawn, { drawingsFrom: () => from, ...x }), now, 600)
    // older rows joined: the drawing's first bar is among the rows the hidden chart drew, or it is not
    const drawn = Object.freeze(DRAWN.slice(-700)), first = drawn[0].t
    expect(no(drawn, first)).toBe(null)
    expect(no(drawn, first - 1), 'pinned to the first bar: it moves when older rows join').toBe('drawing')
    expect(no(drawn, Infinity), 'no drawing').toBe(null)
    expect(no(drawn, -Infinity), 'a time nobody can read').toBe('drawing')
    for (const drawingsFrom of [null, undefined, first]) expect(no(drawn, 0, NOW, { drawingsFrom }), 'a chart that does not say').toBe('drawing')
    // every drawn row equal: the bar an older point is pinned to is the same bar
    expect(no(DRAWN, DRAWN[0].t - 9e6)).toBe(null)
    expect(no(DRAWN, -Infinity)).toBe(null)
    // rows differ further back than the view, the sessions and the studies need: a drawing among those is refused, one after them not
    const k = 200, moved = at(DRAWN, k, { c: 1 })
    expect(no(moved, Infinity), 'NON-VACUITY: the picture without a drawing').toBe(null)
    expect(no(moved, DRAWN[k + 1].t)).toBe(null)
    expect(no(moved, DRAWN[k + 1].t - 1)).toBe('drawing')
    expect(no(Object.freeze(DRAWN.filter((_, i) => i !== k)), DRAWN[k].t), 'a bar missing there moves the point one slot').toBe('drawing')
    // a pair walked for no drawing is walked on for one, once
    const a = copy(NOW), b = at(DRAWN, 3, { c: 1 }), w0 = samePictureStats().walks
    expect(no(b, Infinity, a)).toBe(null)
    expect(no(b, DRAWN[50].t, a)).toBe(null)
    expect(no(b, DRAWN[60].t, a)).toBe(null)
    expect(no(b, DRAWN[3].t, a)).toBe('drawing')
    expect(no(b, DRAWN[2].t, a)).toBe('drawing')
    expect(samePictureStats().walks - w0).toBe(3)
    // ...and no further back than DRAWING_ROWS
    const m1 = wholeDays(10, 1), d1 = drawnOf(m1), last = d1.length - DRAWING_ROWS
    expect(last, 'NON-VACUITY: more rows than that').toBeGreaterThan(100)
    expect(no(d1, d1[last].t, m1, { tf: '1' })).toBe(null)
    expect(no(d1, d1[last].t - 1, copy(m1), { tf: '1' })).toBe('drawing')
    expect(samePictureWalk(copy(m1), d1, '1', 780, -Infinity).n).toBe(DRAWING_ROWS)
    // counted under its name
    noteDecision(flipDecision(want, rep(drawn, { drawingsFrom: () => first - 1 }), () => NOW, ok), 'BBB')
    expect(samePictureWhy()).toEqual({ drawing: 1 })
  })

  it('SP14 the time labels: picked from the left end of the series, so older rows can change which days are named', () => {
    // 15 minutes, 26 bars a day, under labels wider than a day (a small widget, zoomed out below about 3 px a bar)
    const now = wholeDays(60, 15), all = drawnOf(now)
    const november = all.findIndex((b) => new Date(b.t * 1000).getUTCMonth() === 10), back = all.length - 1 - november
    expect([new Date(all[november - 1].t * 1000).getUTCMonth(), back > 550], 'NON-VACUITY: a month starts there').toEqual([9, true])
    const drawn = copy(all.slice(-(back + 400)))   // ...and October's own start is not among them
    const r = (x, bars = drawn) => rep(bars, { tf: '15', ...x })
    const wide = { labelRows: () => 28 }
    // the start of the month names what follows it, if it stands left of the view, to the row
    expect(samePictureRefusal(r(wide), now, back + 396)).toBe(null)
    expect(samePictureRefusal(r(wide), now, back + 397)).toBe('labels')
    expect(samePictureRefusal(r({ labelRows: () => 12 }), now, back + 397), 'days stand clear of each other').toBe(null)
    // ...and if nothing nearer than a label can stand before it, to the row
    expect(samePictureRefusal(r({ labelRows: () => 399 }), now, 600)).toBe(null)
    expect(samePictureRefusal(r({ labelRows: () => 400 }), now, 600)).toBe('labels')
    for (const labelRows of [undefined, () => null, () => 0]) expect(samePictureRefusal(r({ labelRows }), now, 600), String(labelRows)).toBe('labels')
    // every drawn row equal: nothing to follow from
    expect(samePictureRefusal(r({ labelRows: () => 5000 }, all), now, 600)).toBe(null)
    // ...and only a start the library holds counts: it is handed the newest rows of a long series, to the row
    const holds = (n) => samePictureRefusal(r({ ...wide, heldRows: () => n }), now, 600)
    expect([holds(back + 29), holds(back + 28), holds(0), holds(null)]).toEqual([null, 'labels', 'labels', 'labels'])
    expect(samePictureRefusal(r({ ...wide, heldRows: undefined }), now, 600)).toBe('labels')
    const asked = []
    samePictureRefusal(r({ ...wide, heldRows: (span) => { asked.push(span); return 600 } }), now, 1000)
    expect(asked, 'the view, and as much narrower as it may be').toEqual([604, 599])
    // the two days a 1-minute picture needs hold an hour's start, and one day's, 389 bars back
    const m1 = wholeDays(4, 1), d1 = drawnOf(m1)
    expect(samePictureRefusal(rep(Object.freeze(d1.slice(-780)), { tf: '1', labelRows: () => 17 }), m1, 600)).toBe(null)
    expect(samePictureRefusal(rep(Object.freeze(d1.slice(-780)), { tf: '1', labelRows: () => 391 }), m1, 600)).toBe('labels')
  })

  it('SP16 the previous day\'s lines: a chart that has none yet, or that does not say, is not the finished picture', () => {
    for (const prevDayStands of [undefined, null, () => false, () => null]) {
      expect(samePictureRefusal(rep(DRAWN, { prevDayStands }), NOW, 600), 'every drawn row equal').toBe('levels')
      expect(samePictureRefusal(rep(Object.freeze(DRAWN.slice(-700)), { prevDayStands }), NOW, 600), 'older rows held by the store').toBe('levels')
    }
    expect(samePictureRefusal(rep(DRAWN), NOW, 600), 'CONTROL: they stand').toBe(null)
    expect(flipDecision(want, rep(DRAWN, { prevDayStands: () => false }), () => NOW, ok)).toMatchObject({ flip: false, why: 'stale', same: 'levels' })
    expect(samePictureRefusal(rep(at(DRAWN, -5, { c: 1 }), { prevDayStands: () => false }), NOW, 600), 'the rows first').toBe('price')
  })

  it('SP15 the panes: a chart whose next drawing sizes them anew, or that does not say', () => {
    for (const panesStand of [undefined, () => false, () => null]) {
      expect(samePictureRefusal(rep(DRAWN, { panesStand }), NOW, 600), 'every drawn row equal').toBe('panes')
      expect(samePictureRefusal(rep(Object.freeze(DRAWN.slice(-700)), { panesStand }), NOW, 600)).toBe('panes')
    }
    expect(flipDecision(want, rep(DRAWN, { panesStand: () => false }), () => NOW, ok)).toMatchObject({ flip: false, why: 'stale', same: 'panes' })
    expect(samePictureRefusal(rep(at(DRAWN, -5, { c: 1 }), { panesStand: () => false }), NOW, 600), 'asked last').toBe('price')
  })

  // the `k`-th drawn row back of the newest, changed on the store's side
  const back = (k, rows = NOW) => rows.findIndex((b) => b.t === DRAWN[DRAWN.length - 1 - k].t)
  const plus = (k, x, rows = NOW) => at(rows, back(k, rows), { v: rows[back(k, rows)].v + x })
  // (the view 200 bars wide, its edge 4, the studies 200: rows 0 to 403 are on screen or read)
  const FREE = 404

  it('SP17 a few shares in a row nobody sees and nothing reads', () => {
    const no = (now, x = {}, need = 600) => samePictureRefusal(rep(DRAWN, x), now, need)
    for (const x of [1, 2, -1, -2]) {
      expect(no(plus(FREE, x)), `${x} shares`).toBe(null)
      expect(no(plus(FREE - 1, x)), `${x} shares, one row nearer`).toBe('volume')
      expect(no(plus(0, x)), `${x} shares, the newest row`).toBe('volume')
    }
    for (const x of [3, -3]) expect(no(plus(FREE, x)), `${x} shares`).toBe('volume')
    for (const v of [0, null, undefined, NaN]) expect(no(at(NOW, back(FREE), { v })), String(v)).toBe('volume')
    expect(no(at(at(NOW, back(500), { v: 1 }), back(FREE), { v: 1 }), {}), 'another bar altogether').toBe('volume')
    // a thin bar: two shares are a column's height there, seen by who scrolls back before the answer comes. 2,000 shares on both sides, or refused
    for (const [drawn, v, is] of [[2000, 2001, null], [2002, 2000, null], [2000, 1999, 'volume'], [1999, 2000, 'volume'], [1999, 2001, 'volume'], [2, 1, 'volume'], [2, 0, 'volume'], [2, null, 'volume']])
      expect(samePictureRefusal(rep(at(DRAWN, back(FREE, DRAWN), { v: drawn })), at(NOW, back(FREE), { v }), 600), `${drawn} shares against ${v}`).toBe(is)
    expect(no(at(plus(FREE, 1), back(FREE), { h: 60.01 })), 'a price beside it').toBe('price')
    expect(no(Object.freeze(DRAWN.map((b, i) => (i < DRAWN.length - FREE ? { ...b, v: b.v + 1 } : b)))), 'every row older than that').toBe(null)
    // what is read or seen reaches further: so does the strict part
    expect([no(plus(FREE, 1), { rowsBack: 201 }), no(plus(FREE + 1, 1), { rowsBack: 201 })], 'a longer study').toEqual(['volume', null])
    expect([no(plus(FREE + 99, 1), {}, 700), no(plus(FREE + 100, 1), {}, 700)], 'a view 300 bars wide').toEqual(['volume', null])
    // a drawing: its own bar and everything newer are read
    const on = (k) => ({ drawingsFrom: () => DRAWN[DRAWN.length - 1 - k].t })
    expect([no(plus(449, 1), on(450)), no(plus(450, 1), on(450)), no(plus(451, 1), on(450))], 'a drawing on row 450').toEqual(['volume', 'volume', null])
    expect(no(plus(FREE, 1), { drawingsFrom: undefined }), 'a chart that does not say').toBe('volume')
    // the same pair asked again: another drawing or a longer study is another answer, the same question is not walked twice
    const pair = plus(FREE, 1)
    expect([no(pair), no(pair, on(FREE + 5)), no(pair), no(pair, { rowsBack: 201 }), no(pair, on(FREE - 1))], 'one pair, asked anew').toEqual([null, 'volume', null, 'volume', null])
    const w0 = samePictureStats().walks
    expect([no(pair, on(FREE - 1)), samePictureStats().walks - w0]).toEqual([null, 0])
    __setPressSamePictureWideForTests(true)
    expect(no(plus(450, 1, DRAWN), { ext: true }), 'the extended view').toBe('volume')
    __setPressSoftVolumeForTests(false)
    expect(no(plus(FREE, 1)), 'its switch off').toBe('volume')
    expect(no(NOW)).toBe(null)
    expect(flipDecision(want, rep(DRAWN), () => plus(FREE, 1), ok)).toEqual({ flip: false, why: 'stale', same: 'volume' })
    __setPressSoftVolumeForTests(true)
    expect(flipDecision(want, rep(DRAWN), () => plus(FREE, 1), ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, same: true })
  })

  it('SP18 the gold bar is the same one on both sides', () => {
    const put = (rows, set) => Object.entries(set).reduce((r, [k, v]) => at(r, r.findIndex((b) => b.t === DRAWN[DRAWN.length - 1 - k].t), { v }), rows)
    const no = (now, drawn) => samePictureRefusal(rep(put(DRAWN, drawn)), put(NOW, now), 600)
    expect(no({ 450: 7e6 + 2 }, { 450: 7e6 }), 'the same bar').toBe(null)
    expect(no({ 10: 7e6, 450: 7e6 - 1 }, { 10: 7e6, 450: 7e6 + 1 }), 'on screen here, far back there').toBe('gold')
    expect(no({ 10: 7e6, 450: 7e6 }, { 10: 7e6, 450: 7e6 - 1 }), 'as loud, and earlier').toBe('gold')
    expect(no({ 450: 7e6 + 2, 460: 7e6 + 1 }, { 450: 7e6, 460: 7e6 + 1 }), 'another bar').toBe('gold')
    expect(no({ 10: 7e6, 450: 7e6 - 1, 700: 8e6 }, { 10: 7e6, 450: 7e6 + 1, 700: 8e6 }), 'older and louder on both').toBe(null)
    expect(no({ 10: 7e6, 700: 7e6 }, { 10: 7e6, 700: 7e6 - 1 }), 'past the rows compared').toBe('gold')
    expect(no({ 450: 7e6 + 1, 700: 7e6 }, { 450: 7e6, 700: 7e6 }), 'past the rows compared, by the share that differs').toBe('gold')
  })

  it('SP19 the oracle: what is on screen', () => {
    let seed = 20270101
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 8) % n }
    const P = { intradayLike: true, isIntraday: true, showExtended: false, tf: '5' }
    const mean = (rows, i, n) => { let s = 0; for (let k = i - n + 1; k <= i; k++) s += rows[k].v; return s / n }
    const seen = { yes: 0, no: 0, soft: 0 }
    for (let r = 0; r < 300; r++) {
      const loud = rnd(3) ? null : rnd(600)   // (a third of the rounds: two loud bars, near each other in volume)
      let now = NOW, drawn = DRAWN
      if (loud !== null) for (const k of [loud, rnd(1200)]) { const t = DRAWN[DRAWN.length - 1 - k].t; now = at(now, now.findIndex((b) => b.t === t), { v: 7e6 + rnd(3) }); drawn = at(drawn, drawn.findIndex((b) => b.t === t), { v: 7e6 + rnd(3) }) }
      for (let e = rnd(4); e > 0; e--) now = plus(rnd(4) ? 440 + rnd(700) : rnd(1200), rnd(5) - 2, now)
      const no = samePictureRefusal(rep(drawn, { rowsBack: 252 }), now, 600)
      if (no !== null) { seen.no += 1; continue }
      seen.yes += 1
      const A = sessionBarsOf(now, P), B = sessionBarsOf(drawn, P), from = A.length - 204
      if (A.slice(-600).some((b, i) => b.v !== B[B.length - 600 + i].v)) seen.soft += 1
      const ha = computeHVC(A), hb = computeHVC(B), ga = highestVolumeBar(A).t, gb = highestVolumeBar(B).t
      const shown = (rows, hvc, gold) => rows.slice(from).map((b, k) => [b.t, b.o, b.h, b.l, b.c, b.v, hvc.has(b.t), b.t === gold, mean(rows, from + k, 50), mean(rows, from + k, 252)])
      expect(shown(B, hb, gb), `round ${r}`).toEqual(shown(A, ha, ga))
    }
    expect(seen.soft, 'NON-VACUITY: yes over volumes that differ').toBeGreaterThan(30)
    expect(seen.no, 'NON-VACUITY').toBeGreaterThan(50)
  })

  it('SP11 the cost of one walk, printed (never a gate: a shared runner)', () => {
    const line = []
    for (const [n, step] of [[8, 5], [47, 1], [235, 5]]) {
      const now = wholeDays(n, step), drawn = drawnOf(now)
      const one = (max) => {
        const ms = []
        for (let k = 0; k < 21; k++) { const a = Object.freeze([...now]); const s = performance.now(); samePictureWalk(a, drawn, String(step), max); ms.push(performance.now() - s) }
        const first = ms[0]
        ms.sort((x, y) => x - y)
        return `first ${first.toFixed(3)} ms, p50 ${ms[10].toFixed(3)}, worst ${ms[20].toFixed(3)}`
      }
      line.push(`${now.length} rows (${drawn.length} drawn, ${step}m): a press ${one(1000)}; whole ${one(Infinity)}`)
    }
    console.info(`samePicture walk: ${line.join(' | ')}`)
    expect(line.length).toBe(3)
  })
})

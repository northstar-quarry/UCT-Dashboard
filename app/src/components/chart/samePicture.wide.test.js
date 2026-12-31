// ⚡⚡ (2026-12-29) THE SAME PICTURE FROM OTHER ROWS, WHERE EVERY ROW IS DRAWN: the extended-hours view, and D / W / M (samePicture.js).
// The rows differ far back; a yes means that what is on screen follows from rows both sides hold. All prices are synthetic.
//   W1 its own switch: off (the regular-hours one on or off) the answers are the ones they were
//   W2 rows joined in the middle of the older ones: yes; at the edge of what the view, its studies and the newest two sessions
//      read, by one row: yes and no
//   W3 a view whose width nobody knows: the rows the switch itself asks (`need`)
//   W4 the newest bar while it trades: may differ; not when it is closed, not a newer one, not with the gold bar, not on W / M
//   W5 the gold bar and the drawings, on rows of every session and on dates
//   W6 D / W / M: rows named by a date
//   W7 the time labels: no answer without them, and the walk goes further back for them; W7b the panes, asked last
//   W8 THE ORACLE: where labelsStand says yes, the library's own choice of labels is the same in view whatever stood before
//      the equal rows; and without it the choice does move (non-vacuity)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { flipDecision, barsCurrentFor } from './doubleBuffer'
import { samePictureRefusal, samePictureStats, labelsStand, EDGE_ROWS, DRAWING_ROWS, __resetSamePictureStatsForTests } from './samePicture'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests } from './pressSwitch'
import { drawingsFromDate } from './drawingTimeBase'
import { isRthBar, toChartTime } from './barTime'
import { renderWindowRows, renderWindowStartFor } from './windowedChart'
import { etUnix } from '../../data/barStore/__fixtures__/seededSeries'

function days(n, last = Date.UTC(2026, 11, 4)) {
  const out = []
  for (let ms = last; out.length < n; ms -= 86_400_000) { const d = new Date(ms); if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10)) }
  return out.reverse()
}
const bar = (t, i, x = {}) => Object.freeze({ t, o: 50 + i % 7, h: 60, l: 40, c: 51 + i % 5, v: 1000 + i, ...x })
const H60 = Object.freeze(days(60).flatMap((d) => Array.from({ length: 16 }, (_, k) => etUnix(d, 240 + k * 60))).map((t, i) => bar(t, i)))   // 60m, 04:00 to 20:00
const DAY = Object.freeze(days(1500).map((t, i) => bar(t, i)))
const at = (rows, back, x) => { const r = [...rows], k = r.length - back; r[k] = Object.freeze({ ...r[k], ...x }); return Object.freeze(r) }   // (back 1: the newest)
const without = (rows, ...back) => Object.freeze(rows.filter((_, i) => !back.includes(rows.length - i)))
const SPAN = 80
const seen = { span: SPAN, forming: false }
const rep = (bars, x = {}) => ({ sym: 'BBB', tf: '60', ext: true, bars, settings: 1, rowsBack: 200, drawingsFrom: () => Infinity, labelRows: () => 12, heldRows: () => Infinity, panesStand: () => true, prevDayStands: () => true, ...x })
const repD = (bars, x = {}) => rep(bars, { tf: 'D', drawingsFrom: () => '~', ...x })
const no = (now, r, s = seen, need = 600) => samePictureRefusal(r, now, need, s)
const READ = SPAN + EDGE_ROWS + 200   // the rows the picture above is made of

// THE LIBRARY'S OWN CHOICE: lightweight-charts 5.2.0 `buildMarksImpl`, over the weights of its time scale (`weightByTime`)
const WITHIN = [[43200, 33], [21600, 32], [10800, 31], [3600, 30], [1800, 22], [300, 21], [60, 20]]
const weight = (a, b) => (a.slice(0, 4) !== b.slice(0, 4) ? 70 : a.slice(0, 7) !== b.slice(0, 7) ? 60 : a.slice(0, 10) !== b.slice(0, 10) ? 50
  : WITHIN.find(([s]) => Math.floor(Date.parse(a) / 1000 / s) !== Math.floor(Date.parse(b) / 1000 / s))[1])
const kept = (times, wide) => {
  const by = new Map()
  times.forEach((t, i) => { const w = i ? weight(times[i - 1], t) : 70; if (!by.has(w)) by.set(w, []); by.get(w).push(i) })
  let marks = []
  for (const w of [...by.keys()].sort((a, b) => b - a)) {
    const prev = marks; marks = []
    let p = 0, right = Infinity, left = -Infinity
    for (const i of by.get(w)) {
      while (p < prev.length) { if (prev[p] < i) { left = prev[p]; marks.push(prev[p]); p += 1; right = Infinity } else { right = prev[p]; break } }
      if (right - i >= wide && i - left >= wide) { marks.push(i); left = i }
    }
    for (; p < prev.length; p++) marks.push(prev[p])
  }
  return marks.sort((a, b) => a - b)
}

beforeEach(() => { __setPressSamePictureForTests(true); __setPressSamePictureWideForTests(true); __resetSamePictureStatsForTests() })
afterEach(() => { __setPressSamePictureForTests(null); __setPressSamePictureWideForTests(null) })

describe('the same picture where every row is drawn', () => {
  it('W1 its own switch', () => {
    const drawn = without(H60, 400, 500)
    expect(barsCurrentFor(H60, drawn, 600), 'NON-VACUITY: stale by the whole arrays').toBe(false)
    const want = { sym: 'BBB', tf: '60', ext: true, settings: 1, need: 600, seen: () => seen }
    const d = () => flipDecision(want, rep(drawn), () => H60, () => 'ok')
    expect(d()).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, same: true })
    __setPressSamePictureWideForTests(false)
    expect(d()).toEqual({ flip: false, why: 'stale', same: 'ext' })
    expect(no(DAY, repD(without(DAY, 900), { ext: false }))).toBe('tf')
    __setPressSamePictureForTests(false)
    expect(d()).toEqual({ flip: false, why: 'stale' })
    // ...and this one alone answers nothing for the regular-hours view
    __setPressSamePictureWideForTests(true)
    expect(d()).toMatchObject({ flip: true })
    expect(no(H60, rep(drawn, { ext: false }))).toBe('off')
    // a width that throws is a width nobody knows
    expect(flipDecision({ ...want, seen: () => { throw new Error('x') } }, rep(drawn), () => H60, () => 'ok')).toMatchObject({ flip: false, same: 'missing' })
  })

  it('W2 the rows the picture is made of, to the row', () => {
    for (const x of [{ c: 1 }, { v: 1 }]) {
      expect(no(H60, rep(at(H60, READ + 1, x)))).toBe(null)
      expect(no(H60, rep(at(H60, READ, x)))).toBe('reach')
      expect(no(H60, rep(at(H60, SPAN + EDGE_ROWS, x), { rowsBack: 0 }))).toBe('c' in x ? 'price' : 'volume')
    }
    expect(no(H60, rep(without(H60, READ + 1)))).toBe(null)
    expect(no(H60, rep(without(H60, 30)))).toBe('missing')
    expect(no(without(H60, 30), rep(H60))).toBe('missing')
    // a narrow view: the newest two sessions carry the previous day's levels
    const s = { span: 10, forming: false }
    expect(no(H60, rep(at(H60, 33, { c: 1 }), { rowsBack: 0, labelRows: () => 1 }), s)).toBe(null)
    expect(no(H60, rep(at(H60, 33, { c: 1 }), { rowsBack: 0, labelRows: () => 18 }), s), 'no day start stands clear of the one before').toBe('labels')
    expect(no(H60, rep(at(H60, 32, { c: 1 }), { rowsBack: 0, labelRows: () => 1 }), s)).toBe('price')
    // fewer rows than the view on one side
    expect(no(H60, rep(Object.freeze(H60.slice(-60))))).toBe('short')
    expect(no(H60, rep(H60, { rowsBack: null }))).toBe('reads')
    expect(no(H60, rep(H60, { cutoff: '2026-11-20' }))).toBe('dated')
    for (const tf of ['240', '10', '2']) expect(no(H60, rep(H60, { tf })), tf).toBe('tf')
  })

  it('W3 the width nobody knows', () => {
    for (const s of [null, { span: null, forming: false }, { span: NaN }]) {
      expect(no(H60, rep(at(H60, 601, { c: 1 })), s)).toBe(null)
      expect(no(H60, rep(at(H60, 600, { c: 1 })), s)).toBe('price')
    }
  })

  it('W4 the newest bar while it trades', () => {
    const live = { span: SPAN, forming: true }, tick = at(H60, 1, { c: 58, h: 61, v: 1100 })
    const now = without(tick, 400)
    expect(no(now, rep(at(H60, 1, { v: 900 })), live)).toBe(null)
    expect(no(now, rep(at(H60, 1, { v: 900 }))), 'closed: it was restated').toBe('price')
    expect(no(now, rep(at(at(H60, 1, { v: 900 }), 2, { c: 1 })), live), 'the bar before it').toBe('price')
    expect(no(now, rep(without(H60, 1)), live), 'a bar the hidden chart does not have').toBe('missing')
    // the loudest bar held is gold: the live one is it on one side
    expect(no(at(now, 1, { v: 9e6 }), rep(at(H60, 1, { v: 900 })), live)).toBe('gold')
    expect(no(now, rep(at(H60, 1, { v: 9e6 })), live)).toBe('gold')
    // asked closed and open of one pair: two answers
    const a = at(H60, 1, { v: 901 })
    expect([no(now, rep(a), live), no(now, rep(a)), no(now, rep(a), live)]).toEqual([null, 'price', null])
    const d = at(DAY, 1, { v: 900 }), dn = at(without(DAY, 900), 1, { v: 901 })
    expect(no(dn, repD(d), live)).toBe(null)
    for (const tf of ['W', 'M']) expect(no(dn, repD(d, { tf }), live), tf).toBe('volume')
  })

  it('W5 the gold bar and the drawings', () => {
    // every session's volume counts: the loudest of all is a pre-market bar among the older rows of one side
    expect(new Date(toChartTime(H60[H60.length - 400].t) * 1000).getUTCHours(), 'NON-VACUITY: outside the regular session').toBeLessThan(9)
    expect(no(at(H60, 400, { v: 9e6 }), rep(H60))).toBe('gold')
    expect(no(at(at(H60, 400, { v: 9e6 }), 50, { v: 9e7 }), rep(at(H60, 50, { v: 9e7 })))).toBe(null)
    const drawn = without(H60, 400), from = (b) => ({ drawingsFrom: () => H60[H60.length - b].t })
    expect(no(H60, rep(drawn, from(399)))).toBe(null)
    expect(no(H60, rep(drawn, from(400)))).toBe('drawing')
    expect(no(H60, rep(drawn, { drawingsFrom: null }))).toBe('drawing')
    const D = without(DAY, 900), day = (b) => ({ drawingsFrom: () => DAY[DAY.length - b].t })
    expect(no(DAY, repD(D, day(899)))).toBe(null)
    expect(no(DAY, repD(D, day(900)))).toBe('drawing')
    expect(no(DAY, repD(D, { drawingsFrom: () => '' }))).toBe('drawing')
    expect(no(DAY, repD(D, { drawingsFrom: undefined }))).toBe('drawing')
    expect(no(DAY, repD(D, { drawingsFrom: () => Infinity })), 'an intraday answer is none here').toBe('drawing')
  })

  it('W6 D / W / M', () => {
    for (const ext of [true, false]) {
      expect(no(DAY, repD(at(DAY, READ + 1, { v: 1 }), { ext }))).toBe(null)
      expect(no(DAY, repD(at(DAY, READ, { v: 1 }), { ext }))).toBe('reach')
      expect(no(DAY, repD(at(DAY, 40, { v: 1 }), { ext }))).toBe('volume')
      expect(no(DAY, repD(without(DAY, 40), { ext }))).toBe('missing')
    }
    const week = Object.freeze(DAY.filter((_, i) => i % 5 === 4)), month = Object.freeze(DAY.filter((b, i) => i && b.t.slice(0, 7) !== DAY[i - 1].t.slice(0, 7)))
    const s = { span: 40, forming: false }
    expect(no(week, repD(at(week, 290, { c: 1 }), { tf: 'W' }), s)).toBe(null)
    expect(no(month, repD(month.map((b) => ({ ...b })), { tf: 'M' }), s), 'every row equal').toBe(null)
    expect(no(H60, repD(H60))).toBe('row')
    expect(no(DAY, rep(DAY.map((b) => ({ ...b }))))).toBe('row')
  })

  it('W7 the time labels', () => {
    const drawn = without(H60, 400)
    for (const labelRows of [undefined, () => null, () => NaN, () => 0]) expect(no(H60, rep(drawn, { labelRows })), String(labelRows)).toBe('labels')
    // days of 16 bars under labels 20 wide: a day may be left out, a month never; the month's start left of the view is further back
    const wide = { rowsBack: 0, labelRows: () => 20 }
    expect(no(H60, rep(without(H60, 400), wide))).toBe('labels')
    expect(no(H60, rep(without(H60, 900), wide))).toBe(null)
    // every row equal: nothing to follow from
    expect(no(H60, rep(H60.map((b) => ({ ...b })), { labelRows: () => 5000 }))).toBe(null)
    // the walk is remembered with its longest answer
    const a = Object.freeze([...H60]), walks = samePictureStats().walks
    for (let i = 0; i < 3; i++) expect(no(a, rep(drawn))).toBe(null)
    expect(samePictureStats().walks - walks).toBe(1)
    expect(DRAWING_ROWS).toBeGreaterThan(600)
  })

  it('W7b the panes: a chart whose next drawing sizes them anew, or that does not say', () => {
    for (const prevDayStands of [undefined, () => false]) {   // (the previous day's lines still to come, or a chart that does not say)
      expect(no(H60, rep(without(H60, 400), { prevDayStands })), String(prevDayStands)).toBe('levels')
      expect(no(H60, rep(H60.map((b) => ({ ...b })), { prevDayStands })), 'every row equal').toBe('levels')
    }
    for (const panesStand of [undefined, () => false, () => null]) {
      expect(no(H60, rep(without(H60, 400), { panesStand })), String(panesStand)).toBe('panes')
      expect(no(DAY, repD(without(DAY, 900), { panesStand }))).toBe('panes')
      expect(no(H60, rep(H60.map((b) => ({ ...b })), { panesStand })), 'every row equal').toBe('panes')
    }
    expect(no(H60, rep(at(H60, 20, { c: 1 }), { panesStand: () => false })), 'asked last').toBe('price')
  })

  it('W8 the oracle: the library\'s choice of labels', () => {
    let seed = 20261230
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    const all = days(420), iso = (b) => new Date(toChartTime(b.t) * 1000).toISOString()
    const tally = { yes: 0, no: 0, moved: 0, hours: 0, regularYes: 0, regularMoved: 0 }
    for (let r = 0; r < 900; r++) {
      // a third of them: the regular-hours view of 15-minute rows, the ones outside it in the arrays and not on the chart
      const regular = r % 3 === 2, daily = !regular && rnd(3) === 0, perDay = 3 + rnd(14), end = regular ? 40 + rnd(60) : 200 + rnd(220)
      const rowsOf = (list) => list.flatMap((d) => (regular ? Array.from({ length: 32 }, (_, k) => ({ t: etUnix(d, 525 + k * 15) })).filter(() => rnd(12) > 0)
        : daily ? [{ t: d }] : Array.from({ length: Math.max(1, perDay - rnd(perDay)) }, (_, k) => ({ t: etUnix(d, 240 + k * 60) }))))
      const list = all.slice(0, end), cut = Math.max(1, end - 6 - rnd(regular ? 30 : 80))
      const shown = (x) => (regular ? x.filter((b) => isRthBar(b.t)) : x)
      const same = rowsOf(list.slice(cut)), n = shown(same).length, view = 3 + rnd(n), wide = regular && rnd(2) ? 24 + rnd(30) : 2 + rnd(28)
      const sides = [0, 1, 2].map(() => [...rowsOf(list.slice(rnd(cut), cut).filter(() => rnd(8) > 0)), ...same])
      const seenOn = sides.map(shown).map((x) => JSON.stringify(kept(x.map((b) => (daily ? b.t : iso(b))), wide).map((i) => x.length - i).filter((back) => back <= view)))
      const alike = seenOn.every((x) => x === seenOn[0])
      const yes = labelsStand(sides[0], n, view, wide, !regular)
      if (regular) { if (yes) tally.regularYes += 1; if (!alike) tally.regularMoved += 1; if (yes && wide <= 4) tally.hours += 1 }
      if (!alike) tally.moved += 1
      tally[yes ? 'yes' : 'no'] += 1
      if (yes) expect(alike, `round ${r}: the labels moved (${regular ? 'regular' : daily ? 'D' : perDay}, view ${view} of ${n}, wide ${wide})`).toBe(true)
    }
    expect(tally.yes, 'NON-VACUITY').toBeGreaterThan(100)
    expect(tally.moved, 'NON-VACUITY: labels that do move').toBeGreaterThan(20)
    expect(tally.regularYes, 'NON-VACUITY: of the regular hours').toBeGreaterThan(40)
    expect(tally.regularMoved, 'NON-VACUITY: that do move there').toBeGreaterThan(10)
    expect(tally.hours, 'NON-VACUITY: narrow labels').toBeGreaterThan(5)
  })

  it('W8c the oracle on the rows the library is handed: a long series from its window\'s start on', () => {
    // 30 minutes of both sessions, 32 bars a day, labels 37 wide: a month's start names what follows it, and it may stand left
    // of the window. Two histories of one stock, one with more older rows: their windows start at different rows
    const half = days(170).flatMap((d) => Array.from({ length: 32 }, (_, i) => ({ t: etUnix(d, 240 + i * 30) })))
    const wide = 37, view = 194, equal = 942, rows = renderWindowRows(190, 0), tally = { yes: 0, blind: 0 }
    const shown = (x) => {
      const from = renderWindowStartFor(x.map((b) => ({ time: toChartTime(b.t) })), rows), held = x.slice(from)
      return JSON.stringify(kept(held.map((b) => new Date(toChartTime(b.t) * 1000).toISOString()), wide).map((i) => held.length - i).filter((back) => back <= view))
    }
    for (let skip = 0; skip < 60; skip++) {
      const now = half.slice(0, half.length - skip * 32)
      for (const older of [900, 1010, 1130]) {
        const a = now.slice(-(equal + older)), b = now.slice(-(equal + 2400)), alike = shown(a) === shown(b)
        if (labelsStand(a, equal, view, wide) && !alike) tally.blind += 1
        if (!labelsStand(a, Math.min(equal, rows), view, wide)) continue
        tally.yes += 1
        expect(alike, `the labels moved (newest day ${skip} back, ${older} older rows)`).toBe(true)
      }
    }
    expect(tally.yes, 'NON-VACUITY').toBeGreaterThan(20)
    expect(tally.blind, 'NON-VACUITY: a start the library does not hold').toBeGreaterThan(0)
  })

  it('W8b one array, asked as both views draw it: two answers', () => {
    // 16 rows a day, 6 or 7 of them in regular hours: an hour's start every row, a day's every 16 or every 6
    const rows = Object.freeze(H60.slice(-160)), n = rows.filter((b) => isRthBar(b.t)).length
    expect(n).toBeGreaterThan(40)
    expect([labelsStand(rows, n, 30, 12), labelsStand(rows, n, 30, 12, false), labelsStand(rows, n, 30, 12)]).toEqual([true, false, true])
  })

  it('W9 the oldest date a D / W / M drawing stands on', () => {
    const line = (a, b, x = {}) => ({ type: 'trend', points: [{ time: a, price: 1 }, { time: b, price: 2 }], ...x })
    for (const none of [null, [], [line('2026-01-02', '2026-01-05', { hidden: true })], [line(1796417700, 1796418000)], [{ type: 'horizontal', points: [{ time: '2020-01-02', price: 1 }] }]]) expect(drawingsFromDate(none)).toBe('~')
    expect(drawingsFromDate([line('2026-03-02', '2026-02-02'), line('2026-04-01', '2026-05-01')])).toBe('2026-02-02')
    expect(drawingsFromDate([line('2026-03-02', '2026-04-02', { rightBoundTime: '2026-01-15' })])).toBe('2026-01-15')
    expect(drawingsFromDate([{ type: 'text', calloutAnchorTime: '2025-07-01T00:00:00Z' }])).toBe('2025-07-01')
    for (const bad of ['soon', { year: 2026 }, true, '']) expect(drawingsFromDate([line(bad, '2026-04-02')]), String(bad)).toBe('')
    expect(drawingsFromDate([{ type: 'text', calloutAnchorTime: 1796417700 }])).toBe('')
  })
})

// (2026-12-12) A TICK RE-AGGREGATES ONLY THE LAST BUCKET (resampleBars.resampleDailyIncremental, customTfRows.deriveWmFromDaily).
// The gate: whenever it answers, the result is the full resample's, byte for byte; whenever it cannot prove that, it answers
// null and the full resample runs.
//   I1 a tick on the newest row (W and M): equal to the full resample, every closed bucket the SAME object as before
//   I2 a new row across a week boundary (W), across a month boundary (M), and several new rows at once
//   I3 a holiday week (a short week) in the reused part and in the tail
//   I4 a split / basis change (every row a new object, prices rewritten): null, the full resample
//   I5 a row replaced in the middle (a correction): null; a newest row re-dated into an EARLIER week: null
//   I6 the previous aggregation not proved clean (an unsorted or invalid row): null; the series shrank: null
//   I8 (review, L1) rows that are not frozen (the legacy cache, the bar store off): null, always the full resample
//   I7 deriveWmFromDaily through the chart's filing: a tick's W/M equal to the full resample, and a split's too
import { describe, it, expect, afterEach } from 'vitest'
import { resample, resampleDailyIncremental, dailyRowsClean } from './resampleBars'
import { deriveWmFromDaily } from '../components/chart/customTfRows'
import { __setNeighborFramesForTests } from '../components/chart/neighborFrames'

// weekdays from 2026-09-01 to 2026-11-27, skipping the listed holidays (Labor Day 09-07, Thanksgiving 11-26)
const HOLIDAYS = new Set(['2026-09-07', '2026-11-26'])
function series(until = '2026-11-25', scale = 1) {
  const out = []
  const d = new Date(Date.UTC(2026, 8, 1))
  let i = 0
  while (d.toISOString().slice(0, 10) <= until) {
    const t = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6 && !HOLIDAYS.has(t)) {
      const c = (100 + Math.sin(i / 5) * 10 + i * 0.1) * scale
      out.push(Object.freeze({ t, o: c - 0.5 * scale, h: c + 1 * scale, l: c - 1.2 * scale, c, v: 1e6 + i * 1000 }))
      i++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const tick = (rows, dc = 0.37, dv = 5000) => {
  const last = rows[rows.length - 1]
  return [...rows.slice(0, -1), Object.freeze({ ...last, c: last.c + dc, h: Math.max(last.h, last.c + dc), v: last.v + dv })]
}
const add = (rows, t) => [...rows, Object.freeze({ t, o: 50, h: 52, l: 49, c: 51, v: 777 })]
const full = (rows, tf) => resample(rows, 'D', tf)

describe('resampleDailyIncremental', () => {
  for (const tf of ['W', 'M']) {
    it(`I1 ${tf}: a tick on the newest row equals the full resample; every closed bucket is reused as it is`, () => {
      const d1 = series()
      const o1 = full(d1, tf)
      const d2 = tick(d1)
      const o2 = resampleDailyIncremental(d1, o1, d2, tf, true)
      expect(o2, 'NON-VACUITY: it answered').not.toBe(null)
      expect(o2).toEqual(full(d2, tf))
      for (let i = 0; i < o1.length - 1; i++) expect(o2[i], `closed bucket ${i}`).toBe(o1[i])
      expect(o2[o2.length - 1]).not.toEqual(o1[o1.length - 1])
    })
  }

  it('I2 a new row across a week boundary (W), a month boundary (M), and several rows at once', () => {
    const d1 = series('2026-11-20')                       // a Friday
    const w = resampleDailyIncremental(d1, full(d1, 'W'), add(d1, '2026-11-23'), 'W', true)
    expect(w).toEqual(full(add(d1, '2026-11-23'), 'W'))
    expect(w.length).toBe(full(d1, 'W').length + 1)
    const m1 = series('2026-10-30')                       // the last weekday of October
    const mNext = add(m1, '2026-11-02')
    const m = resampleDailyIncremental(m1, full(m1, 'M'), mNext, 'M', true)
    expect(m).toEqual(full(mNext, 'M'))
    expect(m.length).toBe(full(m1, 'M').length + 1)
    const many = add(add(add(d1, '2026-11-23'), '2026-11-24'), '2026-11-25')
    expect(resampleDailyIncremental(d1, full(d1, 'W'), many, 'W', true)).toEqual(full(many, 'W'))
  })

  it('I3 a holiday week, in the reused part (Labor Day) and in the tail (Thanksgiving)', () => {
    const d1 = series('2026-11-25')                       // Thanksgiving week: Mon-Wed so far
    const d2 = add(d1, '2026-11-27')                     // the Friday after the holiday
    expect(resampleDailyIncremental(d1, full(d1, 'W'), d2, 'W', true)).toEqual(full(d2, 'W'))
    expect(resampleDailyIncremental(d1, full(d1, 'W'), tick(d2), 'W', true)).toEqual(full(tick(d2), 'W'))
  })

  it('I4 a split or basis change rewrote every row: null, and the full resample is the answer', () => {
    const d1 = series()
    const split = series('2026-11-25', 0.5)              // new objects, halved prices
    expect(resampleDailyIncremental(d1, full(d1, 'W'), split, 'W', true)).toBe(null)
    expect(resampleDailyIncremental(d1, full(d1, 'M'), split, 'M', true)).toBe(null)
  })

  it('I5 a row replaced in the middle, or the newest row re-dated into an earlier week: null', () => {
    const d1 = series()
    const mid = d1.slice()
    mid[20] = Object.freeze({ ...mid[20], v: mid[20].v + 1 })    // a correction 20 rows in
    expect(resampleDailyIncremental(d1, full(d1, 'W'), mid, 'W', true)).toBe(null)
    // the newest row (Wed 11-25) corrected to the previous week's Friday: its bucket goes back
    const redated = [...d1.slice(0, -1), Object.freeze({ ...d1[d1.length - 1], t: '2026-11-20' })]
    expect(resampleDailyIncremental(d1, full(d1, 'W'), redated, 'W', true)).toBe(null)
    // a newest bucket of ONE row (Mon 11-23) re-dated to the Friday before: its tail is clean, but its bucket is the last
    // reused one's
    const mon = series('2026-11-23')
    const back = [...mon.slice(0, -1), Object.freeze({ ...mon[mon.length - 1], t: '2026-11-20' })]
    expect(resampleDailyIncremental(mon, full(mon, 'W'), back, 'W', true)).toBe(null)
  })

  it('I6 not proved clean (an unsorted or invalid row before), or a series that shrank: null', () => {
    const d1 = series()
    expect(resampleDailyIncremental(d1, full(d1, 'W'), tick(d1), 'W', false)).toBe(null)
    const bad = [...d1.slice(0, 5), { t: 'not-a-date', o: 1, h: 1, l: 1, c: 1, v: 1 }, ...d1.slice(5)]
    expect(dailyRowsClean(bad)).toBe(false)
    expect(dailyRowsClean([d1[3], d1[2]])).toBe(false)
    expect(dailyRowsClean(d1)).toBe(true)
    expect(resampleDailyIncremental(d1, full(d1, 'W'), d1.slice(0, -1), 'W', true)).toBe(null)
  })
})

describe('unfrozen rows', () => {
  it('I8 rows that are not frozen (the legacy cache, the bar store off) never take the incremental path', () => {
    const loose = series().map((b) => ({ ...b }))
    const next = [...loose.slice(0, -1), { ...loose[loose.length - 1], c: 1, v: 2 }]
    expect(resampleDailyIncremental(loose, full(loose, 'W'), next, 'W', true)).toBe(null)
    expect(resampleDailyIncremental(loose, full(loose, 'M'), next, 'M', true)).toBe(null)
    // CONTROL: the same rows frozen take it
    const ice = series(); expect(resampleDailyIncremental(ice, full(ice, 'W'), tick(ice), 'W', true)).not.toBe(null)
  })
})

describe('deriveWmFromDaily (the chart filing)', () => {
  afterEach(() => __setNeighborFramesForTests(null))
  it('I7 a tick, a new week and a split: each equal to the full resample', () => {
    __setNeighborFramesForTests(true)
    const d1 = series('2026-11-20')
    for (const tf of ['W', 'M']) {
      const o1 = deriveWmFromDaily(d1, tf)
      expect(o1).toEqual(full(d1, tf))
      const d2 = tick(d1)
      const o2 = deriveWmFromDaily(d2, tf)
      expect(o2).toEqual(full(d2, tf))
      expect(o2[0], 'NON-VACUITY: the incremental path ran (the first bucket reused)').toBe(o1[0])
      const d3 = add(d2, '2026-11-23')
      expect(deriveWmFromDaily(d3, tf)).toEqual(full(d3, tf))
      const split = series('2026-11-23', 0.5)
      const os = deriveWmFromDaily(split, tf)
      expect(os).toEqual(full(split, tf))
      expect(os[0], 'CONTROL: a split rebuilt (nothing reused)').not.toBe(o1[0])
      const mid = d3.slice(); mid[10] = Object.freeze({ ...mid[10], c: mid[10].c + 3, h: mid[10].h + 3 })
      expect(deriveWmFromDaily(mid, tf)).toEqual(full(mid, tf))
    }
  })
})

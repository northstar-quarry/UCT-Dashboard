// @vitest-environment node
// ⚡ (2026-12-10) resample.bucketColumns IS utils/resampleBars' bucketing, by arithmetic: the same labels, opens, highs, lows,
// closes and volumes, for every shape of daily columns the store hands it. One rule, two spellings, held equal here.
import { describe, it, expect } from 'vitest'
import { bucketColumns, deriveFromDaily, dayLabelOf } from './resample'
import { resampleDailyToWeekly, resampleDailyToMonthly } from '../../utils/resampleBars'

const DAY = 86400
const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
/** a small deterministic generator (no seedless randomness in a rail) */
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
function cols(times, seed = 1) {
  const r = rng(seed)
  const n = times.length
  const out = { t: Float64Array.from(times), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    const o = 20 + Math.round(r() * 4000) / 100
    const c = 20 + Math.round(r() * 4000) / 100
    out.o[i] = o; out.c[i] = c; out.h[i] = Math.max(o, c) + r(); out.l[i] = Math.min(o, c) - r(); out.v[i] = Math.floor(r() * 1e7)
  }
  return out
}
/** every day from `first` to `last` that `keep` says */
const days = (first, last, keep) => { const out = []; for (let t = unix(first); t <= unix(last); t += DAY) if (keep(t)) out.push(t); return out }
const weekday = (t) => { const d = new Date(t * 1000).getUTCDay(); return d > 0 && d < 6 }
const oracle = (c, tf) => {
  const rows = Array.from(c.t, (t, i) => ({ t: dayLabelOf(t), o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] }))
  return (tf === 'W' ? resampleDailyToWeekly(rows) : resampleDailyToMonthly(rows)).map((b) => [unix(b.t), b.o, b.h, b.l, b.c, b.v])
}
const rowsOf = (x) => Array.from(x.t, (t, i) => [t, x.o[i], x.h[i], x.l[i], x.c[i], x.v[i]])

const r = rng(7)
const CASES = {
  'sessions over twelve years': days('2014-12-29', '2026-12-08', weekday),
  'a thin name: most days missing': days('2019-01-02', '2026-12-08', (t) => weekday(t) && r() < 0.15),
  'weekend rows too (a pair)': days('2024-11-25', '2026-12-08', () => true),
  'before 1970 and after': days('1968-06-03', '1971-03-31', weekday),
  'one day': [unix('2026-12-08')],
  'one day at a week and a month edge': [unix('2025-12-31'), unix('2026-01-01'), unix('2026-01-02'), unix('2026-01-05')],
}

describe('bucketColumns is the one resample, value for value', () => {
  for (const [name, times] of Object.entries(CASES)) {
    it.each(['W', 'M'])(`${name}: %s`, (tf) => {
      const c = cols(times)
      const got = bucketColumns(c, tf)
      expect(got).not.toBeNull()
      expect(rowsOf(got)).toEqual(oracle(c, tf))
    })
  }
  it.each(['W', 'M'])('today\'s forming row, stamped in its session: %s', (tf) => {
    const c = cols([...days('2026-11-02', '2026-12-07', weekday), unix('2026-12-08') + 15 * 3600])
    expect(rowsOf(bucketColumns(c, tf))).toEqual(oracle(c, tf))
  })
  it('rows that do not ascend are not its to bucket', () => {
    expect(bucketColumns(cols([unix('2026-12-08'), unix('2026-12-07')]), 'W')).toBeNull()
    expect(bucketColumns(cols([unix('2026-12-08'), unix('2026-12-08')]), 'W')).toBeNull()
  })
  it('deriveFromDaily keeps its rules on it: the oldest bucket dropped unless whole, an unended one unless forming', () => {
    const c = cols(days('2026-09-01', '2026-12-08', weekday))            // a Tuesday; the last week is in progress
    const all = oracle(c, 'W')
    expect(rowsOf(deriveFromDaily(c, 'W', { whole: true, forming: true }))).toEqual(all)
    expect(rowsOf(deriveFromDaily(c, 'W', { forming: true }))).toEqual(all.slice(1))
    expect(rowsOf(deriveFromDaily(c, 'W', { whole: true, through: unix('2026-12-08') + DAY }))).toEqual(all.slice(0, -1))
    expect(deriveFromDaily(cols([unix('2026-12-08')]), 'W', { through: unix('2026-12-08') + DAY })).toBeNull()
  })
})

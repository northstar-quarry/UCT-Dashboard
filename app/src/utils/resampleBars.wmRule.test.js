// THE W / M RULE ACROSS LANGUAGES (api/services/wm_source.py): every client resampler of D -> W / M gives the server's
// bars for the same daily, value for value. __fixtures__/wm_rule.json is written by the server's own code
// (tools/wm_rule_make_js_fixture.py: bars_fetch._resample_weekly_iso / _resample_monthly_iso) over a daily holding a
// holiday week and half day, a week whose Friday is a holiday, an ISO week 53 across a year end, a mid-week month start
// and a session with no volume. A drift on either side is a wrong candle a W / M chart draws and then corrects.
import { describe, it, expect, afterEach } from 'vitest'
import FIX from './__fixtures__/wm_rule.json'
import { resample, resampleDailyIncremental, dailyRowsClean } from './resampleBars'
import { deriveWmFromDaily } from '../components/chart/customTfRows'
import { __setNeighborFramesForTests } from '../components/chart/neighborFrames'
import { bucketColumns } from '../data/deviceStore/resample'

const norm = (rows) => rows.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }))
const unix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
const iso = (u) => new Date(u * 1000).toISOString().slice(0, 10)

describe('the W / M rule: the client resamplers equal the server resample', () => {
  afterEach(() => __setNeighborFramesForTests(null))
  for (const tf of ['W', 'M']) {
    it(`${tf}: resample(daily, 'D', ${tf})`, () => {
      expect(norm(resample(FIX.daily, 'D', tf))).toEqual(norm(FIX[tf]))
    })
    it(`${tf}: deriveWmFromDaily, neighbour frames on and off (the chart's _aggBars)`, () => {
      for (const on of [false, true]) {
        __setNeighborFramesForTests(on)
        expect(norm(deriveWmFromDaily(FIX.daily.map((b) => ({ ...b })), tf))).toEqual(norm(FIX[tf]))
      }
    })
    it(`${tf}: the incremental twin over a tick (frozen rows: the store's, so it answers, never the full resample)`, () => {
      const rows = FIX.daily.map((b) => Object.freeze({ ...b }))
      const prev = rows.slice(0, -3)
      const out = resampleDailyIncremental(prev, resample(prev, 'D', tf), rows, tf, dailyRowsClean(prev))
      expect(out).not.toBeNull()
      expect(norm(out)).toEqual(norm(FIX[tf]))
    })
    it(`${tf}: the device's column twin (deviceStore/resample.bucketColumns)`, () => {
      const d = FIX.daily
      const cols = { t: d.map((b) => unix(b.t)), o: d.map((b) => b.o), h: d.map((b) => b.h), l: d.map((b) => b.l),
        c: d.map((b) => b.c), v: d.map((b) => b.v ?? 0) }
      const out = bucketColumns(cols, tf)
      const rows = Array.from(out.t, (t, i) => ({ t: iso(t), o: out.o[i], h: out.h[i], l: out.l[i], c: out.c[i], v: out.v[i] }))
      expect(norm(rows)).toEqual(norm(FIX[tf]))
    })
  }
  it('NEGATIVE: the fixture can tell a different rule (a Monday label, a week keyed by its first session)', () => {
    const monday = FIX.W.map((b) => ({ ...b, t: iso(unix(b.t) - 4 * 86400) }))
    expect(norm(resample(FIX.daily, 'D', 'W'))).not.toEqual(norm(monday))
    // the holiday weeks are in it: a week whose Friday is closed, and the ISO week 53 across the year end
    expect(FIX.W.map((b) => b.t)).toEqual(expect.arrayContaining(['2026-04-03', '2021-01-01', '2026-11-27', '2026-01-02']))
  })
})

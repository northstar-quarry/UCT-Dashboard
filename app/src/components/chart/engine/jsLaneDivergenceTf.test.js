// ⭐⭐ (2026-12-22, a daily divergence asked for on a 5 minute chart) `bar.ta.divergence(osc, { tf: 'D' })` THROUGH THE CHART'S OWN
// HOST: the daily bars the chart holds, placed as every daily read is. One path worked out by hand (the reference over many
// series is `jsLaneReferenceStructures.test.js`): daily lows on day 6 (90) and day 12 (85), the oscillator 20 then 30 there,
// so a regular bull divergence, confirmed when 2 more days have finished: on the first bar of day 15.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const DAYS = []
for (let d = Date.UTC(2026, 0, 5); DAYS.length < 20; d += 86400000) if (![0, 6].includes(new Date(d).getUTCDay())) DAYS.push(new Date(d).toISOString().slice(0, 10))
const LOW = [100, 99, 98, 97, 96, 95, 90, 94, 96, 97, 95, 92, 85, 90, 93, 95, 96, 97, 98, 99]
const OSC = DAYS.map((_, j) => ({ 6: 20, 12: 30 }[j] ?? 50))
const DAILY = DAYS.map((t, j) => ({ t, o: LOW[j] + 1, h: LOW[j] + 4 + j / 100, l: LOW[j], c: LOW[j] + 2, v: OSC[j] }))
// the chart: days 3 to 19, 5 minute bars at 09:00 (pre-market), 09:30 .. 09:45 and 16:30 (after hours); the day's low is made
// at 09:35, and both bars outside the regular session print under it
const FIVE = DAYS.slice(3).flatMap((d, k) => [0, 1, 2, 3, 4, 5].map((q) => { const j = k + 3, c = LOW[j] + 2
  return { t: Date.parse(`${d}T14:00:00Z`) / 1000 + [0, 1800, 2100, 2400, 2700, 27000][q], o: c, h: c + 1, l: q === 2 ? LOW[j] : q === 0 || q === 5 ? LOW[j] - 3 : c - 1, c, v: 1000 } }))
const barOf = (day, q) => (day - 3) * 6 + q
const FRAMES = (rows) => new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: rows, newestBarIsForming: false }]])
const KEYS = ['bull', 'fi', 'ti', 'fp', 'tp', 'time', 'conf', 'ci']
const source = (opts) => `indicator({ timeframes: ['D'], outputs: { ${KEYS.map((k) => `${k}: { type: 'value' }`).join(', ')} }, compute(bar) {
  bar.set('osc', bar.tf('D', 'volume')); const d = bar.ta.divergence('osc', ${opts}), p = d.low
  return { bull: d.bull ? 1 : 0, fi: p ? p.from.index : null, ti: p ? p.to.index : null, fp: p ? p.from.price : null, tp: p ? p.to.price : null,
    time: p ? p.to.time : null, conf: p ? p.to.confirmed : null, ci: p ? p.to.confirmedIndex : null } } })`
const run = (opts, bars = FIVE, rows = DAILY, tf = '5') => {
  const def = { id: 'u_divtf', name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_divtf', rev: 1, source: source(opts), timeframes: ['D'] }, outputs: KEYS.map((key) => ({ key, type: 'line' })) }
  const daily = tf === '5' ? dailyReadSupplyFor(def, FRAMES(rows), 'AAPL', '5', {}) : null
  const cols = computeFor(def, bars, {}, { tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, extended: true, ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) })
  expect(columnErrors(cols)).toEqual({})
  return Object.fromEntries(KEYS.map((k) => [k, Array.from(cols[k], (v) => (Number.isFinite(v) ? v : null))]))
}
const ONE = "{ tf: 'D', left: 2, right: 2 }"
beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe("bar.ta.divergence(osc, { tf: 'D' }) on a 5 minute chart", () => {
  it('⭐ one bull divergence, of the DAILY swings, on the first bar that knows two days after the second low', () => {
    const r = run(ONE), on = r.bull.flatMap((v, i) => (v ? [i] : []))
    expect(on).toEqual([barOf(15, 0)])
    const i = on[0]
    expect([r.fp[i], r.tp[i]]).toEqual([90, 85])                                 // the daily lows, not the 5 minute ones
    expect([r.fi[i], r.ti[i]]).toEqual([barOf(6, 2), barOf(12, 2)])                // drawn on the 09:35 bars that made them, never on a lower print outside the session
    expect([r.time[i], r.conf[i], r.ci[i]]).toEqual([Date.parse(DAYS[12]), FIVE[i].t * 1000, i])
  })
  it('a chart that opens on the day of the first low finds the same pair: the days before it are read, not waited for', () => {
    const from = barOf(6, 0), r = run(ONE, FIVE.slice(from)), on = r.bull.flatMap((v, i) => (v ? [i] : []))
    expect(on).toEqual([barOf(15, 0) - from])
    expect([r.fi[on[0]], r.fp[on[0]]]).toEqual([2, 90])
  })
  it('CONTROL: without tf the swings are the 5 minute bars\' own, and it is not that divergence', () => {
    const r = run('{ left: 2, right: 2 }'), on = r.bull.flatMap((v, i) => (v ? [i] : []))
    expect(on).not.toContain(barOf(15, 0))
    expect(r.time.every((v) => v === null)).toBe(true)                             // and no new field on its swings
  })
  it('⛔ it never repaints: every prefix of the chart answers its own bars as the whole does', () => {
    const whole = run(ONE)
    for (let n = barOf(13, 0); n <= barOf(17, 0); n += 1) {
      resetScriptColumns()
      const rows = DAILY.filter((r) => Date.parse(r.t) / 1000 <= FIVE[n - 1].t), cut = run(ONE, FIVE.slice(0, n), rows)
      for (const k of KEYS) expect(cut[k], `${k} at ${n} bars`).toEqual(whole[k].slice(0, n))
    }
  })
  it("on a daily chart tf 'D' is the chart's own bars: the same divergence on the same bar as without it", () => {
    const own = run(ONE, DAILY, DAILY, 'D'); resetScriptColumns()
    const plain = run('{ left: 2, right: 2 }', DAILY, DAILY, 'D')
    for (const k of ['bull', 'fi', 'ti', 'fp', 'tp']) expect(own[k], k).toEqual(plain[k])
    expect(own.bull.filter((v) => v).length).toBeGreaterThan(0)
  })
  it('refuses a timeframe it was not declared with, and one whose periods have no date, by name', async () => {
    const Q = await loadSandbox()
    const ask = (tf, list) => () => runScript(Q, `indicator({ timeframes: ${JSON.stringify(list)}, outputs: { a: { type: 'value' } }, compute(bar) { bar.set('o', 1); bar.ta.divergence('o', { tf: '${tf}' }); return { a: 1 } } })`, { bars: FIVE })
    expect(ask('D', [])).toThrow(/bar\.ta\.divergence reads the timeframe 'D', which is not declared/)
    expect(ask('60', ['60'])).toThrow(/tf is 'D', 'W' or 'M'/)
    expect(ask('d', ['D'])).not.toThrow()                                          // a check run reads nothing: no swing, no error
  })
})

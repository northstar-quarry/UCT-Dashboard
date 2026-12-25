// app/src/components/chart/engine/runtime/__tests__/insideVolume.test.js
//
// ─── UP AND DOWN VOLUME OUT OF THE HOURS OF A DAY, AS TRADINGVIEW'S OWN HELPERS WORK IT OUT ────────────────────────────
//
// `hist-check-635` (NYSE:RDDT 1D, read 2026-12-25) holds what `requestUpAndDownVolume("60")` and `requestVolumeDelta("60"[, "W"])` of
// TradingView's `ta` library answered on 694 bars. The helper below is written here, in the shapes that library uses: an arm of a `switch`
// for a chart of ticks, a last line `x = switch …`, and the chart's own new bar asked for inside the request. `hist-check-634`: `bid` and `ask`
// on bars that are no ticks.
// ⛔ Graded on TradingView's own hourly bars. Our intraday volume stays refused by name until the owner rules on it (the last test).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

const scope = vi.hoisted(() => ({ ours: false }))
vi.mock('../../lowerTfProven.js', async (orig) => { const m = await orig(); return { ...m, lowerTfSeriesUnproven: (t) => (scope.ours ? m.lowerTfSeriesUnproven(t) : null) } })
vi.mock('../../lowerTfServing.js', async (orig) => {
  const m = await orig()
  return { ...m, lowerTfCodeUnproven: (c) => (scope.ours ? m.lowerTfCodeUnproven(c) : null), lowerTfVolumeUnproven: () => (scope.ours ? m.lowerTfVolumeUnproven() : false) }
})
vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { scope.ours = false; vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1'); resetRuntimeSessions(); resetRuntimeLedgers() })
afterEach(() => vi.unstubAllEnvs())

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (id) => JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
const barsOf = (id) => load(id).bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const HELPER = `//@version=6
indicator("t")
side(series bool was) =>
    bool r = switch
        close > open     => true
        close < open     => false
        close > close[1] => true
        close < close[1] => false
        => was
split() =>
    var float up = 0.0
    var float down = 0.0
    var float most = 0.0
    var float least = 0.0
    var bool buys = close >= open
    bool fresh = switch
        timeframe.isticks => ta.change(request.security("", timeframe.main_period, time)) > 0
        => timeframe.change(timeframe.main_period)
    if fresh
        up := 0.0
        down := 0.0
        most := 0.0
        least := 0.0
    if timeframe.isticks
        float mid = math.avg(ask, bid)
        buys := switch
            close >= ask => true
            close <= bid => false
            => side(buys)
    else
        buys := side(buys)
    if buys
        up += volume
    else
        down -= volume
    most := math.max(most, up + down)
    least := math.min(least, up + down)
    [up, down, up + down, most, least]
delta(series string tf, series string span = "") =>
    [_, _, now, most, least] = request.security(syminfo.tickerid, tf, split())
    var float last = 0.0
    bool anew = str.length(str.trim(span)) == 0 or timeframe.change(span) or (not na(last) and na(last[1]))
    float from = anew ? 0.0 : last[1]
    last := from + now
    [from, from + most, from + least, last]
`
const PLAYED = `[u, d, x, _, _] = request.security(syminfo.tickerid, "60", split())
[o1, h1, l1, c1] = delta("60")
[o2, h2, l2, c2] = delta(tf, "W")
f = request.security_lower_tf(syminfo.tickerid, "60", timeframe.change(timeframe.main_period) ? 1 : 0)
`
// (the period picked by settings, one arm of it a period of ticks: TradingView's own Volume Delta)
const TF = `ticks = input.bool(false)
tf = switch
    ticks => "1T"
    timeframe.isdaily => "60"
    => "5"
`
const COLUMNS = { a1: 'u', a2: 'd', a3: 'x', b1: 'o1', b2: 'h1', b3: 'l1', b4: 'c1', c1: 'o2', c2: 'h2', c3: 'l2', c4: 'c2', d1: 'f.sum()', d2: 'f.first()' }
const doc = (source, n) => ({ id: 'inside', meta: { runtimeHistory: 'listing' },
  compute: { kind: 'runtime', fn: 'runtime:inside', source, outputs: Object.fromEntries(Array.from({ length: n }, (_, k) => [`p${k}`, k])) } })

const HOURS = barsOf('hist-check-253-rddt-60-2026-12-23')
const DAYS = barsOf('hist-check-635-rddt-1d-2026-12-25').filter((b) => b.t <= HOURS.at(-1).t)
/** `n` plotted columns of `source` over those days, their hours beside them. */
const run = (source, n) => {
  const out = computeRuntimeColumns(doc(source, n), DAYS, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, secondary: new Map(),
    exchangeOf: () => null, lowerTf: new Map([['60', { bars: HOURS, status: 'available' }], ['code:60', { bars: HOURS, status: 'available', sourceCode: '60' }]]) })
  return Array.from({ length: n }, (_, k) => Array.from(out[`p${k}`]))
}
/** Every column of capture `id` named in `titles`, against ours, bar by bar by its time. */
const graded = (id, titles, source) => {
  const cap = load(id)
  const out = run(source, titles.length)
  const at = new Map(DAYS.map((b, i) => [b.t, i]))
  const wrong = []
  let compared = 0
  titles.forEach((title, k) => {
    const col = cap.study.plots.findIndex((p) => p.title === title) + 1
    expect(col, title).toBeGreaterThan(0)
    for (const row of cap.plotValues.rows) {
      const i = at.get(row[0])
      if (i === undefined) continue
      compared += 1
      const ours = out[k][i]
      if (row[col] === null ? !Number.isNaN(ours) : !(Math.abs(ours - row[col]) <= 1e-9 * Math.max(1, Math.abs(row[col])))) wrong.push([title, i, row[col], ours])
    }
  })
  expect(wrong.slice(0, 5)).toEqual([])
  expect(DAYS.length).toBeGreaterThan(690)
  expect(compared).toBe(titles.length * DAYS.length)
}

describe('up and down volume of the hours in a day', () => {
  it('hist-check-635: thirteen columns on every day the committed hourly bars reach', () => {
    const titles = Object.keys(COLUMNS)
    graded('hist-check-635-rddt-1d-2026-12-25', titles, `${HELPER}${TF}${PLAYED}${titles.map((t) => `plot(${COLUMNS[t]}, "${t}")`).join('\n')}\n`)
  })
  it('⛔ on our own bars: the volume inside a day is refused by name, until the owner rules on it', () => {
    scope.ours = true
    const b = buildRuntimeIr(`${HELPER}${TF}${PLAYED}plot(u)\n`, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: SYMBOL })
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('lower-tf:volume-definition')
  })
})

describe('what is no number, out of the hours of a day', () => {
  it.each([
    ['636', 22, 'a list, a record, a text, a colour; and lists of records, texts and colours'],
    ['637', 12, 'a list that grows by the hour and is changed on the chart, a map, a matrix, a list in a record; the first hour of a day'],
  ])('hist-check-%s: %i columns on every day: %s', (id, n) => {
    const { text } = load(`hist-check-${id}-rddt-1d-2026-12-25`).source
    const titles = [...text.matchAll(/^plot\(.*"([a-z]\d)"\)$/gm)].map((m) => m[1])
    expect(titles.length).toBe(n)
    graded(`hist-check-${id}-rddt-1d-2026-12-25`, titles, text)
  })
  it('a record of the list is that hour\'s: changing it is seen through the same list, and by no other day', () => {
    const src = `//@version=6
indicator("t")
type One
    float c
f() => One.new(close)
xs = request.security_lower_tf(syminfo.tickerid, "60", f())
was = xs.first().c
head = xs.first()
head.c := -5
plot(was)
plot(xs.first().c)
plot(na(xs[1]) ? 0 : xs[1].first().c)
`
    const [was, now, before] = run(src, 3)
    const first = DAYS.map((d) => HOURS.find((h) => h.t >= d.t).c)
    expect(was).toEqual(first)
    expect(now).toEqual(DAYS.map(() => -5))
    expect(before.slice(1)).toEqual(DAYS.slice(1).map(() => -5))
  })
})

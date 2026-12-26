// app/src/components/chart/engine/runtime/__tests__/requestInsideRequest.test.js
//
// ─── A REQUEST INSIDE THE VALUE OF ANOTHER ─────────────────────────────────────────────────────────────────────────────
//
// `hist-check-642` and `-643` (NYSE:RDDT 1D, read 2026-12-25): the bars of the request around it stand where the chart's do. Every column of
// both is replayed on its own, on every bar the committed hourly series reaches. `hist-check-644`, read beside them: built-ins, periods and
// sessions worked out on requested bars (`ta.pvt` there, and what the run already kept: `ta.tsi`, `ta.sar`, `ta.mfi`, `ta.cmo` of a running value).
// ⚰️ On a daily chart `security(…, "W", security(…, "D", x))` took the inner period for the chart's own and worked `x` out on WEEKS in the run,
// and drew nothing in the page lane, unsaid.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTradingDay } from '../../../../../lib/marketClock/sessionCalendar.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

vi.mock('../../lowerTfProven.js', async (orig) => ({ ...(await orig()), lowerTfSeriesUnproven: () => null }))
vi.mock('../../lowerTfServing.js', async (orig) => ({ ...(await orig()), lowerTfCodeUnproven: () => null, lowerTfVolumeUnproven: () => false }))
vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1'); resetRuntimeSessions(); resetRuntimeLedgers() })
afterEach(() => vi.unstubAllEnvs())

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (id) => JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const HOURS = barsOf(load('hist-check-253-rddt-60-2026-12-23'))
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const same = (g, w) => (w === null ? Number.isNaN(g) : Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))
const run = (source, rows, over = {}) => computeRuntimeColumns({ id: 't', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:t', source, outputs: { p0: 0 } } }, rows,
  { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, secondary: new Map(), exchangeOf: () => null,
    lowerTf: new Map([['60', { bars: HOURS, status: 'available' }], ['code:60', { bars: HOURS, status: 'available', sourceCode: '60' }]]), ...over })
const DOOR = { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: SYMBOL }

/** The script of a reading with one of its plots: the lines that make the others are left out. */
const items = (id) => {
  const cap = load(id)
  const lines = cap.source.text.replace(/\r/g, '').split('\n')
  return lines.filter((l) => l.startsWith('plot(')).map((line) => {
    const title = line.match(/"([a-z]\d)"\)/)[1]
    const src = lines.filter((l) => { const m = l.match(/^(\w+) = request/); return l === line || (!l.startsWith('plot(') && !(m && !new RegExp(`\\b${m[1]}\\b`).test(line))) }).join('\n')
    return [title, src, cap]
  })
}

// (`i1` counts back from the newest hour, and the committed hours end a day before the reading does)
const UNREAD = { 'hist-check-644-rddt-1d-2026-12-25': ['c1', 'c2', 'c3', 'd1', 's2'] }
const NEWER = { 'hist-check-644-rddt-1d-2026-12-25': ['i1'] }
describe.each([['hist-check-642-rddt-1d-2026-12-25', 19], ['hist-check-643-rddt-1d-2026-12-25', 8], ['hist-check-644-rddt-1d-2026-12-25', 17]])('%s', (id, count) => {
  const every = items(id)
  const not = UNREAD[id] || []
  const all = every.filter(([t]) => !not.includes(t) && !(NEWER[id] || []).includes(t))
  it.each(every.filter(([t]) => not.includes(t)))('⛔ %s is refused by name', (_, src) => { expect(buildRuntimeIr(src, DOOR).ok).toBe(false) })
  it('holds what this file reads of it', () => { expect(every).toHaveLength(count); expect(all[0][2].bars.rows).toHaveLength(694) })
  it.each(all)('%s, on every bar', (title, src, cap) => {
    const built = buildRuntimeIr(src, DOOR)
    expect(built.ok, built.ok ? '' : built.refusal.message).toBe(true)
    const days = barsOf(cap).filter((b) => b.t <= HOURS.at(-1).t)
    const got = run(src, days).p0 || run(src, days)[0]
    const col = cap.study.plots.findIndex((p) => p.title === title) + 1
    const at = new Map(days.map((b, i) => [b.t, i]))
    const rows = cap.plotValues.rows.filter((r) => at.has(r[0]))
    expect(rows.length).toBeGreaterThan(680)
    expect(rows.map((r) => [at.get(r[0]), r[col], got[at.get(r[0])]]).filter(([, w, g]) => !same(g, w)).slice(0, 3)).toEqual([])
  })
})

describe('at the member door', () => {
  beforeEach(openDoor)
  afterEach(closeDoor)
  const bars = walk(7, 420).filter((b) => isTradingDay(b.t))
  const week = (t) => Math.floor((Date.parse(`${t}T00:00:00Z`) / 86400000 + 3) / 7)
  const ends = bars.map((b, i) => i === bars.length - 1 || week(bars[i + 1].t) !== week(b.t))
  // the last day of the last week over by day `i`
  const lastDay = (i) => { let k = i; while (k >= 0 && !ends[k]) k -= 1; return k }
  const S = 'request.security(syminfo.tickerid, '
  const avg = (k) => (bars[k].c + bars[k - 1].c + bars[k - 2].c) / 3
  const sums = (k) => { let s = 0; for (let j = 2; j <= k; j += 1) if (ends[j]) s += avg(j); return s }
  it.each([
    ['an average of days', 6, `plot(${S}"W", ${S}"D", ta.sma(close, 3))))`, avg],
    ['the day before the last', 6, `plot(${S}"W", ${S}"D", close[1])))`, (k) => bars[k - 1].c],
    ['the high of a day, not of the week', 6, `plot(${S}"W", ${S}"D", high)))`, (k) => bars[k].h],
    ['asked for by a function', 6, `f() => ${S}"D", high)\nplot(${S}"W", f()))`, (k) => bars[k].h],
    ['asked for by a function that keeps it', 6, `f() =>\n    var float m = 0.0\n    m := ${S}"D", high)\n    m\nplot(${S}"W", f()))`, (k) => bars[k].h],
    ['asked for on a line of its own', 6, `x = ${S}"D", high)\nplot(${S}"W", x))`, (k) => bars[k].h],
    ['in version 5', 5, `plot(${S}"W", ${S}"D", ta.sma(close, 3))))`, avg],
    ['a running total of the weeks, a line above the request', 6, `x = ${S}"D", ta.sma(close, 3))\nvar float m = 0.0\nm := m + nz(x)\nplot(${S}"W", m))`, sums],
    ['one function, one day in the week and one on the chart', 6, `f(t) => ${S}t, high)\nplot(${S}"W", f("D")) - f("D"))`, (k, i) => bars[k].h - bars[i].h],
    ['a line of its own in version 4', 4, 'x = security(syminfo.tickerid, "D", sma(close, 3))\nplot(security(syminfo.tickerid, "W", x))', avg],
    ['in version 4', 4, 'plot(security(syminfo.tickerid, "W", security(syminfo.tickerid, "D", sma(close, 3))))', avg],
  ])('%s', (_, v, body, want) => {
    const r = paste(`//@version=${v}\n${v >= 5 ? 'indicator' : 'study'}("t")\n${body}\n`, { bars })
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const got = r.plots.find((p) => p.some(Number.isFinite))
    const wrong = []
    for (let i = 12; i < bars.length - 1; i += 1) if (!same(got[i], want(lastDay(i), i))) wrong.push([i, got[i], want(lastDay(i), i)])
    expect(wrong.slice(0, 3)).toEqual([])
  })
  it('the period of the request around it is the same bars, written out or not', () => {
    const say = (tf) => paste(`//@version=6\nindicator("t")\nplot(${S}"W", ${S}${tf}, ta.sma(close, 3))))\n`, { bars }).plots.map((p) => p.slice(0, -1))
    const plain = paste(`//@version=6\nindicator("t")\nplot(${S}"W", ta.sma(close, 3)))\n`, { bars }).plots.map((p) => p.slice(0, -1))
    expect(say('"W"')).toEqual(plain)
    expect(say('""')).toEqual(plain)
    expect(say('timeframe.period')).toEqual(plain)
  })
  it.each([
    ['gaps', `plot(${S}"W", ${S}"M", close, barmerge.gaps_on)))`, 'this one asks for gaps'],
    ['another symbol inside', `plot(${S}"W", request.security("NASDAQ:MSFT", "M", close)))`, 'this one does not'],
    ['another symbol around', `plot(request.security("NASDAQ:MSFT", "W", ${S}"M", close)))`, 'the one around it does not'],
  ])('⛔ %s is refused by name', (_, body, why) => {
    const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${body}\n`, DOOR)
    expect(b.ok).toBe(false)
    expect(b.refusal.message).toContain(why)
  })
  // (a function that cannot be written out on the requested bars would be called there with the lines it has on the chart)
  it.each(['D', 'M'])('⛔ a function kept from tick to tick that asks for "%s" is not called inside a week', (tf) => {
    const src = `//@version=6\nindicator("t")\nf() =>\n    varip int n = 0\n    n += 1\n    ${S}"${tf}", high) + n * 0\nplot(${S}"W", f()))\n`
    const b = buildRuntimeIr(src, DOOR)
    if (b.ok) expect(() => run(src, barsOf(load('hist-check-642-rddt-1d-2026-12-25')))).toThrow(/requested|na/)
    else expect(b.refusal.message).toMatch(/`f`/)
  })
  it('⛔ bars whose sessions are not known are refused by name, never lined up by a guess', () => {
    const r = paste(`//@version=6\nindicator("t")\nplot(${S}"W", ${S}"D", high)))\n`, { bars: walk(7, 260) })
    expect(JSON.stringify(r.errors)).toContain('reads the time of the bars it asks for')
  })
})

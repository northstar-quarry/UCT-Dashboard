// app/src/components/chart/engine/runtime/__tests__/clockAndRecords.test.js
//
// ENGINE 139: SESSION CLOCKS (`time` / `time_close` with a window, days, a zone, a length) AND THE PAST OF A RECORD'S FIELD.
//
// Every plotted column of nineteen TradingView readings (`hist-check-51` to `-59`, `-70`, `-72`, `-73`, `-76`), one at a time: the
// script cut down to that plot, pasted at the member door, computed as the chart computes it and compared bar by bar. Twice:
// as pasted, and with a loop above it, which sends the whole script to the bar-by-bar engine. The clock columns a third time, with the
// window a text only known while the script runs (`clockFns.js::sessionInstant`).
// A column we do not draw is NAMED here with the bars it leaves out; none of them may hold a number that differs.
// The BTCUSD charts' clock is UTC. Their bars are moved so that New York reads the same wall time, so two things are not asked
// there: the night New York changes its clocks (2026-11-01, an hour UTC does not have twice) and the column that names a zone (`a8`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const wall = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
const nyOff = (t) => {
  const p = Object.fromEntries(wall.formatToParts(new Date(t * 1000)).map((x) => [x.type, +x.value]))
  return t - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 1000
}
/** Each reading, its chart, how many columns, and the ones that are not whole: refused by name, or `[bars that differ, bars left blank]`. */
// (c2 to c4, `bars_back` below zero, a bar still to come: refused by name until engine 149)
// (a timeframe that is not the chart's own, on a chart that trades around the clock: TradingView's day is its exchange's, UTC; this test moves
// the bars to New York's hours to read the windows on every hour of the week, and the product withholds these by `time-day:exchange-zone`)
const CLOCK_ROUND = { a9: 'withheld', a10: 'withheld', a11: 'withheld' }
const READINGS = [
  ['51-rddt-1d-2026-12-23', 'D', 30, {}],
  // b12: `time_close("W")` below a day; c1: `bars_back = 2` on the first two bars, where TradingView knows the bars before the first loaded one
  ['51-rddt-15-2026-12-23', '15', 30, { b12: [0, 1272], c1: [2, 0] }],
  ['57-rddt-15-2026-12-23', '15', 34, {}], ['57-rddt-15-ext-2026-12-23', '15', 34, {}],
  ['57-rddt-60-2026-12-23', '60', 34, {}],
  ['52-btcusd-60-2026-12-23', '60', 13, CLOCK_ROUND], ['53-btcusd-60-2026-12-23', '60', 12, CLOCK_ROUND], ['54-btcusd-60-2026-12-23', '60', 13, CLOCK_ROUND],
  ['55-btcusd-60-2026-12-23', '60', 13, CLOCK_ROUND], ['58-btcusd-60-2026-12-23', '60', 12, CLOCK_ROUND], ['59-btcusd-60-2026-12-23', '60', 12, CLOCK_ROUND],
  ['56-rddt-1d-2026-12-23', 'D', 6, {}], ['70-rddt-1d-2026-12-22', 'D', 16, {}], ['73-rddt-1d-2026-12-22', 'D', 6, {}],
  ['76-rddt-1d-2026-12-22', 'D', 18, {}], ['72-rddt-1d-2026-12-22', 'D', 16, {}],
  // t14, t15: `bars_back = 1` on the first bar, as above; t13: `time("W")` with the extended session on
  ['72-rddt-15-2026-12-22', '15', 16, { t14: [1, 0], t15: [1, 0] }],
  ['72-rddt-15-ext-2026-12-22', '15', 16, { t13: [0, 1322], t14: [1, 0], t15: [1, 0] }],
  // (engine 157) a zone where the session goes, a session on weeks and months, a timeframe and a session held by a record; and any number of months, weeks or days
  ['685-rddt-1d-2026-12-25', 'D', 18, {}], ['687-rddt-60-2026-12-25', '60', 11, {}], ['686-rddt-1d-2026-12-25', 'D', 18, {}],
  // (p19: `time("3D", "0930-1600")`, days that are not sessions counted in threes)
  ['688-rddt-1d-2026-12-25', 'D', 21, { p19: 'refused' }], ['688-rddt-60-2026-12-25', '60', 21, { p19: 'refused' }],
]
const LOOP = ['k__ = 0.0', 'for i__ = 0 to 1', '    k__ := k__ + i__']
/** A window written out, `"0930-1600"`, chosen by what the loop above counted. */
const WINDOW = /"(\d{4}-\d{4}[^"]*)"/
/** …and a timeframe written out, the only thing its clock is asked. */
const FRAME = /\b(time|time_close|timeframe\.change)\("([^"]*)"\)/g
const lateFrame = (l) => l.replace(FRAME, '$1(k__ > 0 ? "$2" : "7")')
const LATE = { window: (l) => l.replace(WINDOW, '(k__ > 0 ? "$1" : "0000-0001")'), frame: lateFrame }
const gradeAll = (f, tf, forced, late = null) => {
  const cap = JSON.parse(fs.readFileSync(`${DIR}/hist-check-${f}.json`, 'utf8'))
  const btc = f.includes('btc')
  const raw = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const rows = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const bars = btc ? raw.map((b) => ({ ...b, t: b.t + nyOff(b.t) })) : raw
  // (TradingView's chart held bars before the capture's first one: `bar_index` counts from there, and what a script wrote on those bars is not in the
  // capture. 687 is 685's script: its columns that read such a name are asked on the daily chart only)
  const EARLIER = /\b(r\.htf|r\.ses|s)\b(?=[,)])/
  const counted = cap.study.plots.findIndex((p, k) => new RegExp(`^plot\\(bar_index, "${p.title}"\\)`, 'm').test(cap.source.text) && k >= 0)
  const before = counted < 0 ? 0 : cap.plotValues.rows[0][cap.plotValues.fields.indexOf(`plot_${counted}`)]
  const lines = cap.source.text.replace(/\r/g, '').split('\n').map((l) => (before > 0 ? l.replace(/\bbar_index\b/g, `(bar_index + ${before})`) : l))
  let asked = 0
  const rest = {}
  cap.study.plots.forEach((p, k) => {
    if (btc && p.title === 'a8') return
    if (before > 0 && lines.some((l) => l.includes(`"${p.title}"`) && EARLIER.test(l))) return
    if (late && !lines.some((l) => l.includes(`"${p.title}"`) && LATE[late](l) !== l)) return
    asked += 1
    let src = lines.filter((l) => !/^plot\(/.test(l) || l.includes(`"${p.title}"`))
    if (forced) {
      const at = src.findIndex((l) => /^(indicator|study)\(/.test(l))
      src = [...src.slice(0, at + 1), ...LOOP, ...src.slice(at + 1).map((l) => (/^plot\(/.test(l) ? l.replace(/^plot\((.*), ("[^"]*")\)$/, 'plot(k__ > 0 ? ($1) : 0, $2)') : l))]
    }
    if (late) src = src.map((l) => (/^plot\(/.test(l) ? LATE[late](l) : l))
    const r = paste(src.join('\n'), { bars, tf })
    if (!r.ok) { rest[p.title] = btc && /exchange-zone/.test(r.reason) ? 'withheld' : 'refused'; return }
    // (`on()` answers 0 or 1 on every bar: a column with neither is one the chart's clock rule withheld)
    if (btc && Array.from(r.plots[0] || []).every((v) => !Number.isFinite(v))) { rest[p.title] = 'withheld'; return }
    const at = cap.plotValues.fields.indexOf(`plot_${k}`)
    let differs = 0
    let blank = 0
    raw.forEach((b, i) => {
      if (btc && new Date(b.t * 1000).toISOString().startsWith('2026-11-01')) return
      const w = (rows.get(b.t) || [])[at] ?? NaN
      const g = r.plots[0] ? r.plots[0][i] : NaN
      if (Number.isNaN(w) ? !Number.isFinite(g) : Math.abs(g - w) <= 1e-6 * Math.max(1, Math.abs(w))) return
      if (Number.isFinite(g)) differs += 1; else blank += 1
    })
    if (differs || blank) rest[p.title] = [differs, blank]
  })
  return { asked, rest }
}
beforeAll(openDoor)
afterAll(closeDoor)
describe.each([['as pasted', false], ['bar by bar', true]])('%s', (_n, forced) => {
  it.each(READINGS)('hist-check-%s', (f, tf, asked, rest) => {
    expect(gradeAll(f, tf, forced)).toEqual({ asked, rest })
  }, 120000)
})
describe('a chart of whole days', () => {
  // `hist-check-72` t5, t7, t9 on 1D: there every length answers the window itself. Those columns name a zone with daylight saving, so the
  // bar-by-bar engine answers them; the fast engine is held to the same rule here, on a window whose start is no whole hour before the bar.
  it('a shorter length answers the window itself, on the fast engine as in the run', () => {
    const bars = JSON.parse(fs.readFileSync(`${DIR}/hist-check-72-rddt-1d-2026-12-22.json`, 'utf8')).bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const src = (loop) => ['//@version=6', 'indicator("t")', ...(loop ? LOOP : []),
      ...['time("60", "0815-1600")', 'time_close("60", "0815-1600")'].map((c) => `plot(${loop ? 'k__ > 0 ? ' : ''}(${c} - time) / 60000${loop ? ' : 0' : ''})`)].join('\n')
    const fast = paste(src(false), { bars, tf: 'D' })
    const run = paste(src(true), { bars, tf: 'D' })
    expect([fast.def.compute.kind, run.def.compute.kind]).toEqual(['ast', 'runtime'])
    for (const r of [fast, run]) expect(r.plots.map((p) => [...new Set(p)])).toEqual([[-75], [390]])
  })
})
describe('the window known only while the script runs', () => {
  // (Pine v1, `-59`, keeps its refusal)
  it.each([['51-rddt-1d-2026-12-23', 'D', 12], ['51-rddt-15-2026-12-23', '15', 12], ['57-rddt-15-2026-12-23', '15', 20],
    ['57-rddt-15-ext-2026-12-23', '15', 20], ['57-rddt-60-2026-12-23', '60', 20], ['52-btcusd-60-2026-12-23', '60', 11],
    ['53-btcusd-60-2026-12-23', '60', 10], ['54-btcusd-60-2026-12-23', '60', 11], ['55-btcusd-60-2026-12-23', '60', 11],
    ['58-btcusd-60-2026-12-23', '60', 10], ['72-rddt-1d-2026-12-22', 'D', 8], ['72-rddt-15-2026-12-22', '15', 8],
    ['72-rddt-15-ext-2026-12-22', '15', 8], ['688-rddt-1d-2026-12-25', 'D', 20], ['688-rddt-60-2026-12-25', '60', 20]])('hist-check-%s', (f, tf, asked) => {
    const week = f.includes('btc') ? CLOCK_ROUND : f.startsWith('688') ? { p19: 'refused' } : {}
    expect(gradeAll(f, tf, true, 'window')).toEqual({ asked, rest: week })
  }, 120000)
})
describe('the timeframe known only while the script runs', () => {
  it.each([['51-rddt-1d-2026-12-23', 'D', 12], ['51-rddt-15-2026-12-23', '15', 12], ['57-rddt-15-2026-12-23', '15', 13],
    ['57-rddt-15-ext-2026-12-23', '15', 13], ['57-rddt-60-2026-12-23', '60', 13],
    ['686-rddt-1d-2026-12-25', 'D', 17]])('hist-check-%s', (f, tf, asked) => {
    expect(gradeAll(f, tf, true, 'frame')).toEqual({ asked, rest: f.startsWith('51-rddt-15') ? { b12: [0, 1272] } : {} })
  }, 120000)
  const bars = JSON.parse(fs.readFileSync(`${DIR}/hist-check-57-rddt-15-2026-12-23.json`, 'utf8')).bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const run = (body) => paste(`//@version=6\nindicator("t")\n${body}`, { bars, tf: '15' })
  it('a function handed its timeframe, twice in one script, reads each as if it were written out', () => {
    const r = run('fresh(string tf) =>\n    var int n = 0\n    if timeframe.change(tf)\n        n += 1\n    n\nplot(fresh("60"))\nplot(fresh("D"))\n')
    expect(r.ok, r.reason).toBe(true)
    const w = run('var int a = 0\nvar int b = 0\nif timeframe.change("60")\n    a += 1\nif timeframe.change("D")\n    b += 1\nplot(a)\nplot(b)\n')
    expect(r.plots.map((p) => Array.from(p))).toEqual(w.plots.map((p) => Array.from(p)))
    expect(r.plots[0].at(-1)).toBeGreaterThan(r.plots[1].at(-1))
  })
  it('⛔ a timeframe no reading covers stops the script by its name, and only where it is asked for', () => {
    const src = (n) => `var float k = 0.0\nk += 1\nplot(time(k > ${n} ? "7" : "60"))\n`
    expect(run(src(bars.length)).ok).toBe(true)
    const r = run(src(5))
    expect(r.ok && r.plots[0] && Array.from(r.plots[0]).some(Number.isFinite)).toBeFalsy()
    expect(JSON.stringify(r.errors)).toMatch(/time\(.*7.*not one of the timeframes read here/)
  })
})

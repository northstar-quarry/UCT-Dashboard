// app/src/components/chart/engine/runtime/__tests__/dateText.test.js
//
// `str.format_time` against what TradingView printed (`hist-check-86`, `-87`, RDDT 1D, 2026-12-23): 54 patterns, three instants,
// seven zones. The scripts are run as a member pastes them and every label's text is compared, so nothing here restates a rule.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'
import { timeText, compileTimeFormat, timeFormatWhy } from '../dateText.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..', '..')
const capture = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
const script = (n) => fs.readFileSync(path.join(ROOT, `tools/visual_conformance/probes/hist-check-${n}.pine`), 'utf8')
const textsOf = (o, out = []) => {
  for (const [k, v] of Object.entries(o || {})) {
    if (typeof v === 'string') { if ((k === 't' || k === 'text') && v.includes('|')) out.push(v) } else if (v && typeof v === 'object') textsOf(v, out)
  }
  return out
}
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const head = '//@version=6\nindicator("a", overlay = true)\n'

beforeAll(openDoor)
afterAll(closeDoor)

describe('every text TradingView printed is the text drawn here', () => {
  // (86 also reads the visible window, which this engine refuses by name: taken off its last label; its plots are the next test's)
  const src86 = script(86).replace(/ \+ "\|" \+ str\.format_time\(chart\.left_visible_bar_time[^)]*\)/g, '').replace(/^plot\(.*\n/gm, '')
  it.each([[86, src86, 25], [87, script(87), 9]])('hist-check-%s', (n, source, count) => {
    const cap = capture(n)
    const r = paste(source, { bars: barsOf(cap) })
    expect(r.ok, r.reason).toBe(true)
    const theirs = textsOf(cap.objects).map((t) => (t.startsWith('bar|') ? t.split('|').slice(0, 4).join('|') : t))
    const ours = textsOf(r.objects)
    expect(ours).toHaveLength(count)
    expect([...ours].sort()).toEqual([...theirs].sort())
  })
})

describe('time_tradingday is midnight UTC of the day the bar closes on', () => {
  it('hist-check-86, every bar of 1D', () => {
    const cap = capture(86)
    const f = cap.plotValues.fields.indexOf('plot_0')
    const r = paste(`${head}plot(time_tradingday)`, { bars: barsOf(cap) })
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots[0]).toEqual(cap.plotValues.rows.map((row) => row[f]))
  })
  it('a week is its last session\'s day, the holiday week too, and a bar of an extended session its own (read on RDDT)', () => {
    const at = (tf, bars) => paste(`${head}plot(time_tradingday)`, { bars, tf }).plots[0].map((v) => (Number.isFinite(v) ? new Date(v).toISOString().slice(0, 16) : v))
    const row = (t) => ({ t, o: 1, h: 2, l: 1, c: 2, v: 10 })
    expect(at('W', ['2026-12-07', '2026-12-14', '2026-12-21'].map(row))).toEqual(['2026-12-11T00:00', '2026-12-18T00:00', '2026-12-24T00:00'])
    expect(at('M', ['2026-11-02', '2026-12-01'].map(row))).toEqual(['2026-11-30T00:00', '2026-12-31T00:00'])
    const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/vendor/harness/hist-check-72-rddt-15-ext-2026-12-22.json'), 'utf8'))
    const bars = barsOf(cap)
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
    expect(at('15', bars)).toEqual(bars.map((b) => `${day.format(new Date(b.t * 1000))}T00:00`))
  })
})

describe('a bar of the extended session closes one bar length after it opens, a month on its last session', () => {
  const read = (suffix) => JSON.parse(fs.readFileSync(path.join(ROOT, `tests/fixtures/vendor/harness/hist-check-88-${suffix}-2026-12-23.json`), 'utf8'))
  it.each([['rddt-15-ext', '15'], ['rddt-30-ext', '30'], ['rddt-60-ext', '60'], ['spy-1m', 'M']])('hist-check-88-%s: time_close and time_tradingday', (suffix, tf) => {
    const cap = read(suffix)
    const bars = barsOf(cap)
    const col = (i) => cap.plotValues.rows.map((row) => row[cap.plotValues.fields.indexOf(`plot_${i}`)])
    const r = paste(`${head}plot(time_close, "c")\nplot(time_tradingday, "d")`, { bars, tf })
    expect(r.ok, r.reason).toBe(true)
    // before 2000 the calendar of the months (their first and last sessions) is not asserted
    const from = tf === 'M' ? bars.findIndex((b) => b.t > 946684800) : 0
    for (const [ours, theirs] of [[r.plots[0], col(0)], [r.plots[1], col(4)]]) {
      const off = ours.map((v, i) => (i >= from && v !== theirs[i] ? [new Date(bars[i].t * 1000).toISOString(), v, theirs[i]] : null)).filter(Boolean)
      expect(off).toEqual([])
    }
  })
  it('on our own hourly grid the 09:00 bar ends where the 09:30 one opens', () => {
    const at = (list) => paste(`${head}plot(time_close)`, { bars: list.map((x) => ({ t: Date.parse(`2026-12-22T${x}:00-05:00`) / 1000, o: 1, h: 2, l: 1, c: 2, v: 9 })), tf: '60' })
      .plots[0].map((v) => (Number.isFinite(v) ? new Date(v - 5 * 3600000).toISOString().slice(11, 16) : null))
    expect(at(['08:00', '09:00', '09:30', '10:00', '11:00', '16:00'])).toEqual(['09:00', '09:30', '10:00', '11:00', '12:00', '17:00'])
    expect(at(['08:00', '09:00', '10:00', '11:00'])).toEqual(['09:00', '10:00', '11:00', '12:00'])
    expect(at(['08:00', '09:00'])).toEqual(['09:00', null])
  })
})

describe('the pattern and the zone', () => {
  const bars = walk(3, 5)
  const drawn = (body) => {
    const r = paste(`${head}${body}`, { bars })
    return r.ok ? textsOf(r.objects) : { reason: r.reason, guard: r.guard }
  }
  it('may be chosen while the script runs, by a function too', () => {
    expect(drawn(`zone(i) => i == 1 ? "Asia/Kolkata" : i == 2 ? "UTC-3" : "America/New_York"
pat(b) => b ? "EEE HH:mm" : "yyyy"
if barstate.islast
    for i = 0 to 2
        label.new(bar_index, close, str.tostring(i) + "|" + str.format_time(1767622029000, pat(true), zone(i)) + "|" + str.format_time(1767622029000, pat(false), zone(i)))`))
      .toEqual(['0|Mon 09:07|2026', '1|Mon 19:37|2026', '2|Mon 11:07|2026'])
  })
  it('⛔ a letter or a zone nobody answers is refused by name before anything is drawn', () => {
    for (const [args, says] of [['time, "yyyy x"', /yyyy x/], ['time, "\'open"', /'open/], ['time, "HH:mm", "Mars/Base"', /Mars\/Base/],
      ['time, "HH:mm z", "Asia/Tokyo"', /Asia\/Tokyo/], ['time, 3', /not proved to be a text/], ['format = "yyyy"', /needs a time/]]) {
      const r = drawn(`if barstate.islast\n    label.new(bar_index, close, "a|" + str.format_time(${args}))`)
      expect(Array.isArray(r), args).toBe(false)
      expect(JSON.stringify(r), args).toMatch(says)
    }
  })
})

describe('the printer alone', () => {
  const at = Date.UTC(2026, 0, 5, 14, 7, 9)
  it('a missing time is the instant 0, and a time before 1970 counts its milliseconds up', () => {
    expect(timeText(NaN, 'yyyy-MM-dd HH:mm', 'UTC')).toEqual({ text: '1970-01-01 00:00' })
    expect(timeText(-1, 'ss.SSS', 'UTC')).toEqual({ text: '59.999' })
  })
  it('the week that holds 1 January is week 1, from its Sunday on', () => {
    const weeks = (y, m, d) => timeText(Date.UTC(y, m - 1, d), 'YYYY w W', 'UTC').text
    expect([weeks(2024, 12, 28), weeks(2024, 12, 29), weeks(2025, 1, 4), weeks(2025, 1, 5), weeks(2022, 12, 31), weeks(2023, 1, 1)])
      .toEqual(['2024 52 4', '2025 1 5', '2025 1 1', '2025 2 2', '2022 53 5', '2023 1 1'])
  })
  it('quotes, a zone named two ways, and what is not a pattern', () => {
    expect(timeText(at, "yyyy''''", 'GMT+0530')).toEqual({ text: "2026''" })
    expect(timeText(at, "h 'o''clock' a", 'Asia/Kolkata')).toEqual({ text: "7 o'clock PM" })
    for (const bad of ['x', 'Q', 'XXXX', "'a", 'yyyy T']) expect(compileTimeFormat(bad), bad).toBe(null)
    expect(timeFormatWhy('z', 'iana:Asia/Tokyo')).toMatch(/Asia\/Tokyo/)
    expect(timeFormatWhy('Z', 'iana:Asia/Tokyo')).toBe(null)
    expect(timeText(at, 'HH', '')).toHaveProperty('why')
  })
})

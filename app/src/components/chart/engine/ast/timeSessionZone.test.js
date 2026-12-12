// app/src/components/chart/engine/ast/timeSessionZone.test.js
//
// ENGINE NUMBER PENDING (time-zone): `time(tf, session, zone)` with a zone that keeps ONE offset.
// Bare "UTC" / "GMT" / "Etc/UTC" is the zero offset; an IANA name the time-zone database holds at
// one offset from 1970 to 2100 ("Asia/Tokyo", "Asia/Kolkata") is that fixed offset, read by the
// arithmetic measured on "GMT-4" / "GMT-5". A zone with daylight saving, or one that changed its
// offset since 1970, or a name the database does not hold, stays refused by name.
//
// WITNESS for the zero offset: BITSTAMP:BTCUSD's exchange zone on TradingView is Etc/UTC
// (asserted per capture), so every session row of `vw-w4-session-overnight-btcusd-60-2026-11-16`
// is TradingView's answer in "Etc/UTC"; each row is asked here with the zone spelled "UTC",
// "Etc/UTC" and "GMT" and must match on every bar.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './pine.js'
import { interpret } from './interpret.js'
import { parseFormula } from './parse.js'
import { constantZoneOffsetMin } from '../runtime/clockFns.js'

const REPO = path.resolve(process.cwd(), '..')
const HARNESS = path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness')
const V6 = '//@version=6\nindicator("p")\n'
const tr = (src, basePeriod = 'D') => translatePine(src, { strict: true, basePeriod })
const outputsOf = (src, basePeriod) => {
  const t = tr(src, basePeriod)
  expect(t.ok, t.ok ? '' : `${t.refusal && t.refusal.guard}: ${t.refusal && t.refusal.message}`).toBe(true)
  for (const o of t.outputs) expect(o.refusal, o.refusal && o.refusal.message).toBeFalsy()
  return t.outputs
}
const refusalOf = (src, basePeriod) => {
  const t = tr(src, basePeriod)
  const r = t.ok ? (t.outputs || []).map((o) => o.refusal).find(Boolean) : t.refusal
  expect(r, 'expected a refusal').toBeTruthy()
  return r
}
const sessIn = (zone, spec = '0930-1000:1234567') => `${V6}plot(na(time(timeframe.period, "${spec}", "${zone}")) ? 0 : 1)`
const formulaOf = (zone) => outputsOf(sessIn(zone))[0].formula

const OVERNIGHT = 'vw-w4-session-overnight-btcusd-60-2026-11-16'
const ROWS = {
  O1_na_wrap_all_days: '1800-0200:1234567',
  O2_na_wrap_weekdays: '1800-0200:23456',
  O3_na_to_midnight: '2000-0000:1234567',
  O4_na_whole_day: '0000-0000:1234567',
}

describe(`a zero-offset zone is TradingView's Etc/UTC answer: ${OVERNIGHT}`, () => {
  const d = JSON.parse(fs.readFileSync(path.join(HARNESS, `${OVERNIGHT}.json`), 'utf8'))
  const titles = d.study.plots.map((p) => p.title)
  const bars = d.bars.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
  const index = new Map(d.bars.rows.map((r, i) => [r[0], i]))
  it('the capture is on an Etc/UTC exchange', () => {
    expect(d.symbol.timezone).toBe('Etc/UTC')
  })
  for (const zone of ['UTC', 'Etc/UTC', 'GMT']) {
    it(`"${zone}" matches O1-O4 on every bar`, () => {
      for (const [title, spec] of Object.entries(ROWS)) {
        const col = 1 + titles.indexOf(title)
        expect(col, title).toBeGreaterThan(0)
        const [o] = outputsOf(`${V6}plot(na(time(timeframe.period, "${spec}", "${zone}")) ? 1 : 0)`, '60')
        const ours = interpret(parseFormula(o.formula).ast, bars, {}, undefined, undefined, { tf: '60' })
        let n = 0
        let bad = 0
        let ones = 0
        for (const r of d.plotValues.rows) {
          const want = r[col]
          if (want === null || want === undefined) continue
          n += 1
          if (want === 1) ones += 1
          if (ours[index.get(r[0])] !== want) bad += 1
        }
        expect(n, title).toBeGreaterThanOrEqual(20000)
        expect(bad, `${zone} ${title}`).toBe(0)
        if (title !== 'O4_na_whole_day') expect(ones, `${title} discriminates`).toBeGreaterThan(0)
      }
    })
  }
  it('CONTROL: the same rows asked in "GMT+1" disagree with the capture', () => {
    const col = 1 + titles.indexOf('O3_na_to_midnight')
    const [o] = outputsOf(`${V6}plot(na(time(timeframe.period, "2000-0000:1234567", "GMT+1")) ? 1 : 0)`, '60')
    const ours = interpret(parseFormula(o.formula).ast, bars, {}, undefined, undefined, { tf: '60' })
    const bad = d.plotValues.rows.filter((r) => r[col] !== null && ours[index.get(r[0])] !== r[col]).length
    expect(bad).toBeGreaterThan(1000)
  })
})

describe('an IANA zone with one offset is that fixed offset', () => {
  it('the time-zone database: Tokyo +540, Kolkata +330, UTC-linked Etc names 0', () => {
    expect(constantZoneOffsetMin('Asia/Tokyo')).toBe(540)
    expect(constantZoneOffsetMin('Asia/Kolkata')).toBe(330)
  })
  it('"Asia/Tokyo" is "GMT+9"; "Asia/Kolkata" is "UTC+05:30"; "UTC" is "GMT+0"', () => {
    expect(formulaOf('Asia/Tokyo')).toBe(formulaOf('GMT+9'))
    expect(formulaOf('Asia/Kolkata')).toBe(formulaOf('UTC+05:30'))
    expect(formulaOf('UTC')).toBe(formulaOf('GMT+0'))
    expect(formulaOf('Etc/UTC')).toBe(formulaOf('GMT+0'))
  })
  it('CONTROL: a daylight-saving zone, a zone that changed offset since 1970, and an unknown name refuse by name', () => {
    expect(constantZoneOffsetMin('Europe/London')).toBeNull()
    expect(constantZoneOffsetMin('Asia/Manila')).toBeNull()
    expect(constantZoneOffsetMin('Mars/Olympus')).toBeNull()
    for (const zone of ['Europe/London', 'Australia/Sydney', 'America/Chicago', 'Asia/Manila', 'Mars/Olympus']) {
      expect(refusalOf(sessIn(zone)).message, zone).toMatch(/keeps more than one offset .*or is not one the time-zone database holds/)
    }
    for (const zone of ['EST', 'CET', 'UTC+530']) {
      expect(refusalOf(sessIn(zone)).message, zone).toMatch(/is not one this engine reads/)
    }
  })
})

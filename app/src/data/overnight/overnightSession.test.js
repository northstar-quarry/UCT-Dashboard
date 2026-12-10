// The client's overnight-session rule against the case list it shares with the server
// (tests/fixtures/overnight_session_cases.json, also read by tests/test_overnight_session.py), and the two helpers
// that lay the overnight series into a chart's bars.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { etUnix } from '../barStore/__fixtures__/seededSeries'
import {
  inOvernightSession, overnightTradeDate, mergeOvernight, resampleOvernight, TRADING_DAY_SHIFT_SEC,
} from './overnightSession'
import { inExtendedSession } from '../barStore/extendedSession'
import { toChartTime } from '../../components/chart/barTime'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CASES = JSON.parse(readFileSync(path.resolve(HERE, '../../../../tests/fixtures/overnight_session_cases.json'), 'utf8'))
const at = (iso) => etUnix(iso.slice(0, 10), Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)))
const bar = (wall, c = 10, v = 100) => ({ t: at(wall), o: c, h: c + 1, l: c - 1, c, v })

describe('the overnight session rule (shared case list)', () => {
  it('holds both answers and both sides of the 20:00 roll', () => {
    expect(CASES.inside.length).toBeGreaterThanOrEqual(10)
    expect(CASES.outside.length).toBeGreaterThanOrEqual(10)
    expect(CASES.inside.some(([w, d]) => w.slice(0, 10) !== d)).toBe(true)
    expect(CASES.inside.some(([w, d]) => w.slice(0, 10) === d)).toBe(true)
  })
  it.each(CASES.inside)('%s is inside, trading day %s', (wall, day) => {
    expect(inOvernightSession(at(wall))).toBe(true)
    expect(overnightTradeDate(at(wall))).toBe(day)
  })
  it.each(CASES.outside)('%s is outside', (wall) => {
    expect(inOvernightSession(at(wall))).toBe(false)
    expect(overnightTradeDate(at(wall))).toBe(null)
  })
  it('never overlaps the extended session', () => {
    for (const [wall] of CASES.inside) expect(inExtendedSession(at(wall))).toBe(false)
  })
})

describe('the trading-day shift', () => {
  const day = (wall) => Math.floor((toChartTime(at(wall)) + TRADING_DAY_SHIFT_SEC) / 86400)
  it('rolls the day at 20:00 ET, and names the same day for every bar inside 04:00 to 20:00', () => {
    expect(day('2026-12-08T21:00')).toBe(day('2026-12-09T10:00'))      // Tuesday night is Wednesday's day
    expect(day('2026-12-09T03:55')).toBe(day('2026-12-09T19:55'))
    expect(day('2026-12-09T19:55')).not.toBe(day('2026-12-09T20:00'))
    const plain = (wall) => Math.floor(toChartTime(at(wall)) / 86400)
    expect(day('2026-12-09T04:00') - day('2026-12-08T19:55')).toBe(plain('2026-12-09T04:00') - plain('2026-12-08T19:55'))
  })
})

describe('mergeOvernight', () => {
  const base = [bar('2026-12-08T19:50'), bar('2026-12-08T19:55'), bar('2026-12-09T04:00'), bar('2026-12-09T04:05')]
  it('returns the same array when there is nothing to lay in', () => {
    expect(mergeOvernight(base, [])).toBe(base)
    expect(mergeOvernight(base, null)).toBe(base)
    expect(mergeOvernight(base, [bar('2026-12-07T21:00')])).toBe(base)   // older than the loaded history
    expect(mergeOvernight(null, [bar('2026-12-08T21:00')])).toBe(null)
  })
  it('lays overnight rows between the extended sessions, in time order', () => {
    const ov = [bar('2026-12-08T21:00', 11), bar('2026-12-09T03:55', 12), bar('2026-12-09T21:00', 13)]
    const out = mergeOvernight(base, ov)
    expect(out.map((b) => b.t)).toEqual([...base.slice(0, 2), ov[0], ov[1], ...base.slice(2), ov[2]].map((b) => b.t))
    for (let i = 1; i < out.length; i++) expect(out[i].t).toBeGreaterThan(out[i - 1].t)
    expect(base).toHaveLength(4)                                          // the store's rows are not touched
  })
  it('keeps the store row when both hold the same time', () => {
    const clash = { ...bar('2026-12-09T04:00', 99) }
    const out = mergeOvernight(base, [bar('2026-12-08T21:00', 11), clash])
    expect(out.filter((b) => b.t === clash.t)).toEqual([base[2]])
  })
})

describe('resampleOvernight', () => {
  const five = []
  for (let m = 0; m < 7 * 60; m += 5) {                                   // 21:00 to 03:55, every 5 minutes
    const t = at('2026-12-08T21:00') + m * 60
    five.push({ t, o: 10, h: 11 + (m === 60 ? 5 : 0), l: 9, c: 10 + m / 1000, v: 10 })
  }
  it('is the same array at the source timeframe', () => {
    expect(resampleOvernight(five, 5, 5)).toBe(five)
  })
  it('buckets on clock hours anchored at 20:00, across midnight', () => {
    const h = resampleOvernight(five, 60, 5)
    expect(h.map((b) => b.t)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => at('2026-12-08T21:00') + i * 3600))
    expect(h[1].h).toBe(16)
    expect(h.reduce((s, b) => s + b.v, 0)).toBe(five.length * 10)
  })
  it('a four-hour chart gets 20:00 and 00:00, and a three-hour bucket never starts at 19:00', () => {
    expect(resampleOvernight(five, 240, 5).map((b) => b.t)).toEqual([at('2026-12-08T20:00'), at('2026-12-09T00:00')])
    const three = resampleOvernight(five, 180, 5).map((b) => b.t)
    expect(three[0]).toBe(at('2026-12-08T20:00'))                         // anchored at 04:00 it would be 19:00
    for (const t of three) expect(inExtendedSession(t)).toBe(false)       // never the time of an extended bar
  })
  it.each([2, 3, 10, 15, 30, 45, 60, 65, 120, 195, 240])('%s-minute buckets run from 20:00 straight across midnight', (m) => {
    const open = at('2026-12-08T20:00')
    const src = m % 5 ? 1 : 5
    const rows = []
    for (let t = at('2026-12-08T21:00'); t < at('2026-12-09T04:00'); t += src * 60) rows.push({ t, o: 10, h: 11, l: 9, c: 10, v: 1 })
    const want = [...new Set(rows.map((r) => open + Math.floor((r.t - open) / (m * 60)) * m * 60))]
    const got = resampleOvernight(rows, m, src)
    expect(got.map((b) => b.t)).toEqual(want)
    expect(got.reduce((s, b) => s + b.v, 0)).toBe(rows.length)
  })
})

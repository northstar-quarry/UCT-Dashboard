/* global process */
import { afterEach, expect, it } from 'vitest'
import { lastTradeDay, todayET } from './tradingDay'

const home = process.env.TZ
afterEach(() => { if (home === undefined) delete process.env.TZ; else process.env.TZ = home })
const next = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)

it.each([
  ['Australia/Sydney', '2027-01-05T00:30:00Z', '2027-01-05'],      // Tuesday morning there, Monday evening in New York
  ['Asia/Tokyo', '2027-01-04T16:00:00Z', '2027-01-05'],            // Tuesday 1 AM there; in London and New York it is Monday
  ['Europe/London', '2027-01-05T00:20:00Z', '2027-01-05'],
  ['America/New_York', '2027-01-04T20:00:00Z', '2027-01-04'],
  ['America/New_York', '2027-01-05T00:30:00Z', '2027-01-05'],      // 7:30 PM: a coin's daily candle of Tuesday has begun
  ['Pacific/Honolulu', '2027-01-05T05:30:00Z', '2027-01-05'],      // Monday evening there, past midnight in New York
])('the last day a trade can stand on, in %s at %s', (zone, at, day) => {
  process.env.TZ = zone
  expect(lastTradeDay(new Date(at))).toBe(day)
})

it('is New York\'s today or the day after, all over the world and all year: what the server takes (timeutil.not_come_yet)', () => {
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Auckland', 'Asia/Calcutta', 'Europe/Berlin', 'America/Los_Angeles', 'Pacific/Pago_Pago']) {
    process.env.TZ = zone
    for (let t = Date.parse('2027-01-01T00:10:00Z'); t < Date.parse('2028-01-02T00:00:00Z'); t += 7 * 3600000) {
      const at = new Date(t), here = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`, day = lastTradeDay(at)
      if (day < here || ![todayET(at), next(todayET(at))].includes(day)) throw new Error(`${zone} ${at.toISOString()}: ${day}`)
    }
  }
})

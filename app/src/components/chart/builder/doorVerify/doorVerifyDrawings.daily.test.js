// ⭐⭐ (2026-12-12, fix lane G) A FORMULA THAT READS A DAILY VALUE ON AN INTRADAY CHART IS CHECKED ON THE SYMBOL'S DAILY BARS, as the
// member's chart draws it: each chart bar shows the last FINISHED day. Without them it is not run, and the symbols it needs are
// named to the server. Synthetic bars.
import { describe, expect, it } from 'vitest'
import { answer } from './doorVerifyDrawings.js'

const num = (value) => ({ type: 'num', value })
const close = { type: 'series', name: 'close' }
const envelope = (tree) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'r',
  ops: [{ op: 'create', name: 'x', placement: 'price', primary: 'a', outputs: [{ key: 'a', label: 'A', tree }] }] })
const daily = (tree) => ({ type: 'tf', value: 'D', args: [tree] })

// three New York sessions of 5-minute bars (2026-12-01 .. 12-03), and daily bars whose close IS the day's number
const FIVE = []
for (const day of [1, 2, 3]) {
  for (let i = 0; i < 78; i += 1) FIVE.push({ t: Date.UTC(2026, 11, day, 14, 30) / 1000 + i * 300, o: 50, h: 51, l: 49, c: 50, v: 1000 })
}
const DAYS = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 8, 5 + i)))
  .filter((d) => d.getUTCDay() % 6 !== 0).map((d) => ({ t: d.toISOString().slice(0, 10), o: 1, h: 1, l: 1, c: (d.getUTCMonth() + 1) * 100 + d.getUTCDate(), v: 1 }))
  .filter((b) => b.t !== '2026-09-07' && b.t !== '2026-11-26' && b.t <= '2026-12-03')
const ask = (tree, extra = {}) => answer({ lane: 'formula', envelope: envelope(tree), bars: FIVE, sym: 'SPY', tf: '5', cut: 0, ...extra })

describe('a daily read on an intraday chart', () => {
  it('without the daily bars: not run, and the symbol is named', () => {
    const a = ask(daily(close))
    expect([a.ok, a.skip, a.dailyNeeds]).toEqual([false, 'daily-read:no-daily-bars', ['SPY']])
  })
  it('with them: every bar shows the last finished day', () => {
    const a = ask(daily(close), { dailyBars: { SPY: DAYS }, dailyNewestFinal: false })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect([a.columns.a[0], a.columns.a[78], a.columns.a[233]]).toEqual([1130, 1201, 1202])
  })
  it('CONTROL: a formula with no daily read names none and is run as before', () => {
    const a = ask({ type: 'call', name: 'sma', args: [close, num(5)] })
    expect([a.ok, a.dailyNeeds]).toEqual([true, undefined])
  })
  it('CONTROL: on a daily chart nothing is named: the read is refused there by its own rule', () => {
    const a = ask(daily(close), { bars: DAYS, tf: 'D' })
    expect([a.ok, a.dailyNeeds]).toEqual([false, undefined])
  })
})

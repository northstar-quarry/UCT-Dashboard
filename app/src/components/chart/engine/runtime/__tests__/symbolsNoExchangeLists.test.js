// app/src/components/chart/engine/runtime/__tests__/symbolsNoExchangeLists.test.js
//
// ─── A REQUEST FOR A SYMBOL THAT DOES NOT EXIST, IGNORED AS THE SCRIPT ASKS ──────────────────────────────────────────
//
// `"BINANCE:" + syminfo.basecurrency + "USDT.P_OI"` on a stock's chart: a stock has no base currency, so the name is a pair with no coin in it.
// With `ignore_invalid_symbol = true` TradingView answers "missing" and the script goes on. `hist-check-661`, `-662`, `-663` (NYSE:RDDT 1D,
// 694 days, read 2026-12-25) are which names those are and what each kind of value becomes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'
import '../../lowerTfGate.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)

const load = (n) => {
  const cap = JSON.parse(readFileSync(resolve(__dirname, `../../../../../../../tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const k = new Map(cap.study.plots.map((p, i) => [p.title, i + 1]))
  return { text: cap.source.text, bars, titles: [...k.keys()], col: (t) => bars.map((b) => at.get(b.t)[k.get(t)]) }
}
const [names, kinds, more] = [661, 662, 663].map(load)
const { bars } = names
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' }
// one bar in each hour of a day, enough for the lists of `-662`
const hours = bars.flatMap((b) => Array.from({ length: 7 }, (_, j) => ({ t: b.t + j * 3600, o: b.o, h: b.h, l: b.l, c: j === 6 ? b.c : b.o, v: 1 })))
const lowerTf = new Map([['code:60', { bars: hours, status: 'available', sourceCode: '60' }]])
const run = (src) => paste(src, { bars, symbol: RDDT, lowerTf })
const V6 = '//@version=6\nindicator("t")\n'
const same = (r, cap, titles) => titles.forEach((t, i) => {
  const wrong = cap.col(t).map((w, j) => [j, r.plots[i][j], w]).filter(([, g, w]) => (w === null ? !Number.isNaN(g) : g !== w))
  expect(wrong.slice(0, 3), t).toEqual([])
})
const asked = (src) => [...src.matchAll(/plot\(.*"(\w+)"\)/g)].map((m) => m[1])
const without = (cap, titles) => cap.text.split('\n').filter((l) => !titles.some((t) => l.includes(`"${t}")`))).join('\n')

describe('names no exchange lists', () => {
  it('a pair with no coin, on every venue read, and the stock’s own listing with a derivative’s ending', () => {
    // (left out: names that do exist, or are written without their exchange)
    for (const [cap, skip] of [[names, ['len', 'empty', 'o3', 'o5', 'o6', 'o7', 'o8']], [more, ['o4', 'o5', 'o6', 'o8', 'o13', 'o14', 'o15', 'o16']]]) {
      const src = without(cap, skip)
      const titles = asked(src)
      expect(titles.length).toBe(30 + (cap === names ? 2 : 0))
      const r = run(src)
      expect(r.ok, r.reason).toBe(true)
      expect(r.errors).toEqual({})
      same(r, cap, titles)
    }
  })
  it.each([
    ['a listing that may exist', '"BINANCE:" + syminfo.ticker + "USDT.P"'],
    ['no exchange written', 'syminfo.ticker + ".P"'],
    ['the market of a coin', 'syminfo.basecurrency + "USDT"'],
    ['a coin written out', '"BINANCE:BTC" + syminfo.basecurrency + "USDT.P"'],
    ['a venue nobody read', '"NSE:" + syminfo.basecurrency + "USD"'],
  ])('%s is still refused', (_, symbol) => {
    expect(run(`${V6}plot(request.security(${symbol}, timeframe.period, close, ignore_invalid_symbol = true))`).ok).toBe(false)
  })
  it('and so is one the script does not ask to be ignored: TradingView stops there', () => {
    for (const how of ['', ', ignore_invalid_symbol = false']) {
      expect(run(`${V6}plot(request.security(syminfo.tickerid + "_OI", timeframe.period, close${how}))`).ok).toBe(false)
    }
  })
})

describe('what is asked of one', () => {
  it('every kind of value, inside the value of another request too', () => {
    // (c6 is an hour's close: `anotherSymbolIntraday` and `lowerTfOwnBars` read those; the early days of this chart have fewer hours)
    const src = without(kinds, ['c1', 'c4', 'c5', 'c6'])
    const r = run(src)
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    same(r, kinds, asked(src))
    // (a v6 yes or no is never missing: `false`, so `== false` holds)
    const no = run(`${V6}plot(request.security(syminfo.tickerid + "_OI", timeframe.period, close > open, ignore_invalid_symbol = true) == false ? 1 : 0)`)
    expect([...new Set(no.plots[0])]).toEqual([1])
  })
  it('a list that is none stops the script when asked for its size', () => {
    const r = run(`${V6}l = request.security_lower_tf(syminfo.tickerid + "_OI", "60", close, ignore_invalid_symbol = true)\nplot(l.size())`)
    expect(r.ok && Object.keys(r.errors).length === 0 && r.plots[0].some((x) => !Number.isNaN(x))).toBe(false)
  })
  it('the name put together by a function, a setting, a pattern', () => {
    const src = `${V6}venue = input.string("BYBIT", options = ["BYBIT", "OKX"])\noi(v, b, s) =>\n    [o, c] = request.security(v + ":" + b + s, timeframe.period, [open, close], ignore_invalid_symbol = true)\n    c - o
own = str.format("{0}_OI", syminfo.prefix + ":" + syminfo.ticker)\nplot(nz(oi(venue, syminfo.basecurrency, "USDT.P_OI"), 1))\nplot(nz(oi("BITMEX", syminfo.basecurrency, "USD.P_OI"), 2))
plot(na(request.security(own, "W", close, ignore_invalid_symbol = true)) ? 3 : 0)\nplot(close)`
    const r = run(src)
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots.slice(0, 3).map((c) => [...new Set(c)])).toEqual([[1], [2], [3]])
    expect(r.plots[3]).toEqual(bars.map((b) => b.c))
  })
})

it('a bar number looked back on in a function by an amount of the script’s that sizes a window too', () => {
  const r = run(`//@version=5\nindicator("t", overlay = true, max_lines_count = 500)\nvar zs = 0\nback = bar_index - zs\nhh = ta.highest(high, back + 1)[1]\nf(on) =>
    if bar_index > back and on\n        from = bar_index[back]\n        line.new(int(from), hh, bar_index, high)\nns = dayofweek < dayofweek[1]\nf(ns)\nif ns\n    zs := bar_index`)
  expect(r.ok, r.reason).toBe(true)
  const lines = r.objects.live.filter((o) => o.family === 'line').map((o) => o.props)
  expect(lines.length).toBeGreaterThan(100)
  // each from the bar the week before it began on, at the highest of the bars since
  let start = 0
  const want = []
  bars.forEach((b, i) => {
    if (!i) return
    const day = (x) => new Date(x.t * 1000).getUTCDay()
    if (day(b) >= day(bars[i - 1])) return
    want.push([start, i])
    start = i
  })
  expect(lines.slice(-20).map((l) => [l.x1, l.x2])).toEqual(want.slice(-20))
})

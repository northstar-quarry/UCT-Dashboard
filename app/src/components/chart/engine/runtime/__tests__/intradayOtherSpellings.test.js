// app/src/components/chart/engine/runtime/__tests__/intradayOtherSpellings.test.js
//
// ─── THE SAME READ OF THE BARS INSIDE A DAY, SPELLED AND USED THE OTHER WAYS REAL SCRIPTS DO ─────────────────────────
//
// The plain v5 read is graded against TradingView elsewhere (`lowerTfOwnBars`, `anotherSymbolIntraday`, `extendedIntraday`). Each script here
// says the same thing another way, and is held to the plain one's numbers on 694 days.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'
import '../../lowerTfGate.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)

const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' }
let bars, hours, spy
beforeAll(() => {
  const cap = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness/hist-check-657-rddt-1d-2026-12-25.json'), 'utf8'))
  bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const col = new Map(cap.study.plots.map((p, i) => [p.title, i + 1]))
  const byDay = cap.plotValues.rows.map((r) => [0, 1, 2, 3, 4, 5, 6].filter((i) => r[col.get(`t${i}`)] !== null)
    .map((i) => ({ t: r[col.get(`t${i}`)] / 1000, o: r[col.get(`o${i}`)], h: r[col.get(`h${i}`)], l: r[col.get(`l${i}`)], c: r[col.get(`c${i}`)], v: 1 })))
  hours = byDay.flat()
  spy = byDay.map((d, i) => ({ t: bars[i].t, o: d[0].o, h: Math.max(...d.map((b) => b.h)), l: Math.min(...d.map((b) => b.l)), c: d[d.length - 1].c, v: 1 }))
})
const run = (src, codes = ['60']) => {
  const entry = (code) => ({ bars: hours, status: 'available', sourceCode: code })
  const r = paste(src, { bars, supply: { SPY: spy }, symbol: RDDT, lowerTf: new Map(codes.flatMap((c) => [[`code:${c}`, entry(c)], [`SPY@code:${c}`, entry(c)]])) })
  expect(r.ok, r.reason).toBe(true)
  expect(r.errors).toEqual({})
  return r.plots
}
const v = (n) => (l) => `//@version=${n}\n${n < 5 ? 'study' : 'indicator'}("t")\n${l}`
/** One column for each line, the same as the plain script's, and not an empty one. */
const same = (src, plain, codes) => {
  const [got, want] = [run(src, codes), run(plain, codes)]
  expect(want[0].filter((x) => !Number.isNaN(x)).length).toBeGreaterThan(600)
  want.forEach((w, k) => expect(got[k], `plot ${k}`).toEqual(w))
}
const OWN = 'request.security(syminfo.tickerid, "60", '

describe('older versions', () => {
  it('v2 looks ahead by itself', () => {
    same(v(2)('plot(security(tickerid, "60", low))'), v(5)(`plot(${OWN}low, lookahead = barmerge.lookahead_on))`))
    // and a script with no version line is v1
    same('study("t")\nplot(security(tickerid, "60", low))', v(5)(`plot(${OWN}low, lookahead = barmerge.lookahead_on))`))
  })
  it('v4 with the look-ahead written, and with a period no table names', () => {
    same(v(4)('plot(security(syminfo.tickerid, "60", low, lookahead = barmerge.lookahead_on))'), v(5)(`plot(${OWN}low, lookahead = barmerge.lookahead_on))`))
    same(v(4)('r = input(title = "R", type = input.resolution, defval = "3")\nplot(security(syminfo.tickerid, r, close))'), v(5)('plot(request.security(syminfo.tickerid, "3", close))'), ['3', '1'])
  })
})

describe('what is made of the read', () => {
  it('its past, whatever the offset is written as', () => {
    const named = `x = ${OWN}low)\nplot(x[1])\nplot(x[2])`
    same(v(5)(`plot(${OWN}low[barstate.isrealtime ? 1 : 0])[1])\nplot(${OWN}low)[barstate.isrealtime ? 0 : 2])`), v(5)(named))
    same(v(5)(`plot(${OWN}low[barstate.isrealtime ? 1 : 0])[1])\nx = ${OWN}low)\nplot(x[barstate.isrealtime ? 0 : 2])`), v(5)(named))
  })
  it('an average of another symbol’s', () => {
    const x = 'x = request.security("AMEX:SPY", "60", low)\n'
    const plain = v(5)(`${x}var a = array.new_float()\na.push(x)\nif a.size() > 5\n    a.shift()\nplot(a.size() == 5 ? a.avg() : na)`)
    for (const src of [`${x}plot(ta.sma(x, 5))`, 'plot(ta.sma(request.security("AMEX:SPY", "60", low), 5))']) {
      const [got, want] = [run(v(5)(src))[0], run(plain)[0]]
      expect(want.filter((n) => !Number.isNaN(n)).length).toBeGreaterThan(600)
      want.forEach((w, i) => (Number.isNaN(w) ? expect(got[i]).toBeNaN() : expect(got[i]).toBeCloseTo(w, 8)))
    }
  })
  // ⚰️ what was made of the read in a script the bar-by-bar engine runs was empty on every bar, and nothing said so
  it('everything a script makes of it, where another line needs the bar-by-bar engine', () => {
    const uses = (x) => `plot(${x}[2])\nplot(ta.sma(${x}, 5))\nplot(ta.highest(${x}, 5) - ta.lowest(${x}[1], 3))\nplot(ta.valuewhen(${x} > ${x}[1], ${x}, 1))
plot(ta.barssince(${x} > ${x}[1]))\nplot(ta.ema(${x}, 5))\nplot(ta.crossover(${x}, close) ? 1 : 0)\nplot(${x}[bar_index % 3])\nvar run = 0\nrun := ${x} > ${x}[1] ? run + 1 : 0\nplot(run)`
    for (const read of [`${OWN}low)`, `${OWN}low, lookahead = barmerge.lookahead_on)`, 'request.security("AMEX:SPY", "60", low)']) {
      same(v(5)(`x = ${read}\n${uses('x')}`), v(5)(`x = ${read}\nvar float y = na\ny := x\n${uses('y')}`))
    }
  })
  // ⚰️ a v4 strategy whose order waits for a value it reads only some bars back stopped with a sentence meant for engineers
  // (`close[2] > emaSmooth2[2]`)
  it('a written-out number of bars back and nothing else, named, in what a v4 strategy waits for', () => {
    vi.stubEnv('VITE_PINE_STRATEGY_BROKER_ENABLED', '1')
    const st = (kept, k1, k2) => `//@version=4\nstrategy("t")\n${kept}a = close[2] * 6 > ${k2} and close[1] * 6 > ${k1}\nb = close[1] * 6 < ${k1}\nif a
    strategy.entry("L", true)\nif b\n    strategy.close("L")\nplot(a ? 1 : 0)\nplot(b ? 1 : 0)`
    for (const read of ['security(syminfo.tickerid, "60", ema(low, 5))', 'security("AMEX:SPY", "60", ema(low, 5))']) {
      const got = st(`e = ${read}\n`, 'e[1]', 'e[2]')
      same(got, st(`e = ${read}\nvar float k = na\nk := e\nk2 = k[2]\nk1 = k[1]\n`, 'k1', 'k2'))
      expect(run(got)[0].filter((x, i, all) => i && x !== all[i - 1]).length).toBeGreaterThan(3)   // (RDDT's price times six crosses SPY's a few times)
    }
  })
  it('a period no table names is averaged and looked back on', () => {
    same(v(5)('r = input.timeframe("360", "x")\nc = request.security(syminfo.tickerid, r, close)\nplot(ta.sma(c, 5))\nplot(c[1])'),
      v(5)('c = request.security(syminfo.tickerid, "360", close)\nvar float s = na\ns := c\nplot(ta.sma(s, 5))\nplot(s[1])'), ['360', '60', '30'])
  })
})

it('with look-ahead on a five-minute chart: the hour the bar is in', () => {
  vi.stubEnv('VITE_PINE_INTRADAY_HTF_ENABLED', '1')
  const open = bars[bars.length - 10].t
  const five = Array.from({ length: 78 }, (_, k) => ({ t: open + k * 300, o: 100 + k, h: 101 + k, l: 99 + k, c: 100 + k, v: 1 }))
  const r = paste(v(5)(`plot(${OWN}low, lookahead = barmerge.lookahead_on))`), { bars: five, tf: '5', symbol: RDDT })
  expect(r.ok, r.reason).toBe(true)
  expect([0, 11, 12, 30, 77].map((k) => r.plots[0][k])).toEqual([99, 99, 111, 123, 171])
})

describe('a timeframe setting asked whether it is missing', () => {
  // `hist-check-48` (v5) and `-49` (v6): the empty text is a missing one
  it.each([['"60"', 2], ['""', 1]])('%s', (def, want) => {
    const one = run(v(5)(`t = input.timeframe(${def}, "x")\nplot(na(t) ? 1 : 2)\nm = na(t)\nplot(m ? 1 : 2)\nplot(not na(t) ? 2 : 1)`))
    one.forEach((col) => expect(new Set(col)).toEqual(new Set([want])))
  })
  it('and in a function that reads other bars too', () => {
    const src = v(5)(`t1 = input.timeframe("60", "a")\nt2 = input.timeframe("60", "b")\nvar names = array.new_string()\nvar vals = array.new_float()\nf(tf, on) =>
    [r, m] = request.security(syminfo.tickerid, tf, [low, close])\n    if on and timeframe.in_seconds(timeframe.period) > timeframe.in_seconds(tf)
        names.push(na(tf) ? timeframe.period : tf)\n        vals.push(r)\nf(t1, true), f(t2, true)\nplot(vals.last())\nplot(names.size())\nplot(names.last() == "60" ? 1 : 0)`)
    const [last, size, name] = run(src)
    expect(last).toEqual(run(v(5)(`plot(${OWN}low))`))[0])
    expect(size[size.length - 1]).toBe(2 * bars.length)
    expect(new Set(name)).toEqual(new Set([1]))
  })
})

it('a walk over a list of lengths, with the percentage handed in beside it', () => {
  const src = v(5)('lens = array.from(5, 10)\nf(src, ls, p) =>\n    s = 0.0\n    for l in ls\n        s += nz(ta.percentile_nearest_rank(src, l, p))\n    s\nplot(f(high, lens, 75))\nplot(f(low, lens, 25))')
  same(src, src.replace('f(src, ls, p)', 'f(src, ls)').replace('l, p)', 'l, 75)').split('plot(')[0] + 'g(src, ls) =>\n    s = 0.0\n    for l in ls\n        s += nz(ta.percentile_nearest_rank(src, l, 25))\n    s\nplot(f(high, lens))\nplot(g(low, lens))')
})

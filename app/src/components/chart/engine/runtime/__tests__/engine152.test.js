// app/src/components/chart/engine/runtime/__tests__/engine152.test.js
//
// ENGINE 152 — A HELPER ROUND A REQUEST IS THE REQUEST, whatever it is handed: each row draws a published script's shape beside the
// same request written out by hand, on the same weekly and monthly bars. (`hist-check-443` is the capture of the shapes.)
import { describe, it, expect, beforeEach } from 'vitest'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

const DAYS = []
for (const d = new Date('2025-01-06T00:00:00Z'); DAYS.length < 200; d.setUTCDate(d.getUTCDate() + 1)) {
  if (d.getUTCDay() % 6) DAYS.push(d.toISOString().slice(0, 10))
}
const BARS = DAYS.map((t, i) => {
  const c = 100 + 12 * Math.sin(i / 9) + ((i * 7) % 5)
  return { t, o: c - ((i * 3) % 4) + 1.5, h: c + 3 + (i % 3), l: c - 4 - (i % 2), c, v: 1000 + ((i * 37) % 11) }
})
const CTX = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }
const HEAD = '//@version=6\nindicator("t")\nT = syminfo.tickerid\n'
const drawn = (body) => {
  const out = computeRuntimeColumns({ id: 't', meta: { runtimeHistory: 'listing' },
    compute: { kind: 'runtime', fn: 'runtime:t', outputs: { a: 0 }, source: HEAD + body } }, BARS, CTX)
  return Array.from(out.a, (v) => (Number.isFinite(v) ? v : null))
}
const refusal = (body) => {
  const b = buildRuntimeIr(HEAD + body, { bars: BARS, inputs: {}, pane: true, historyFromListing: true })
  return b.ok ? null : b.refusal.guard
}
const same = (rows) => {
  for (const [name, helper, written] of rows) {
    it(name, () => {
      const want = drawn(written)
      expect(want.filter((v) => v !== null).length).toBeGreaterThan(20)
      expect(new Set(want).size).toBeGreaterThan(3)
      expect(drawn(helper)).toEqual(want)
    })
  }
}
const Z = 'var float z = 0.0\nz := nz(z[1]) * 0.5 + close\n'
const SUM = 'total(x) =>\n    var float s = 0.0\n    s := s + x\n    s\n'
const ask = (tf, e, more = '') => `request.security(T, "${tf}", ${e}${more})`

describe('a value read outside the request too', () => {
  const BOTH = 'f(a, tf) =>\n    x = a\n    if timeframe.in_seconds("") != timeframe.in_seconds(tf)\n        x := request.security(T, tf, a)\n    x\n'
  const DIFF = 'f(a, tf) =>\n    x = request.security(T, tf, a)\n    x - a\n'
  same([
    ['an average, or this chart\'s own where the period is the chart\'s', `${BOTH}plot(f(ta.ema(close, 5), "W"))`, `plot(${ask('W', 'ta.ema(close, 5)')})`],
    ['a value kept from bar to bar', `${Z}${BOTH}plot(f(z, "W"))`, `${Z}plot(${ask('W', 'z')})`],
    ['and the lines outside it read what the call handed over', `${Z}${DIFF}plot(f(z, "W"))`, `${Z}q = ${ask('W', 'z')}\nplot(q - z)`],
    ['a sum with a memory is worked out once a bar, though a line under an `if` reads it', `${SUM}f(a, tf) =>\n    x = request.security(T, tf, a)\n    y = 0.0\n    if close > open\n        y := a\n    x + y\nplot(f(total(close), "W"))`,
      `${SUM}q = ${ask('W', 'total(close)')}\ne = total(close)\nplot(q + (close > open ? e : 0.0))`],
    ['two calls keep their own', `${Z}${DIFF}plot(f(z, "W") + f(high, "M"))`, `${Z}q = ${ask('W', 'z')}\nr = ${ask('M', 'high')}\nplot((q - z) + (r - high))`],
  ])
  same([['a parameter called as one of the request\'s own named arguments', `${Z}f(gaps) =>\n    x = request.security(T, "W", gaps, gaps = barmerge.gaps_off)\n    x - gaps\nplot(f(z))`,
    `${Z}q = ${ask('W', 'z')}\nplot(q - z)`]])
})

describe('two requests, the second reading what the first did not', () => {
  same([['each is asked', 'f(tf, src) =>\n    m = request.security(T, tf, low)\n    h = request.security(T, tf, src)\n    m + h\nplot(f("W", ta.sma(close, 3)))',
    `m = ${ask('W', 'low')}\nh = ${ask('W', 'ta.sma(close, 3)')}\nplot(m + h)`]])
})

describe('a wrapper round a request, called from another function', () => {
  const W = 'ask(tf, e) =>\n    x = request.security(T, tf, e[1])\n    x\n'
  same([
    ['reads the caller\'s own line', `${W}avg(tf, len) =>\n    ma = ta.sma(close, len)\n    float q = ask(tf, ma)\n    q\nplot(avg("W", 3))`, `plot(${ask('W', 'ta.sma(close, 3)[1]')})`],
    ['handed what the caller builds up line by line', `${W}avg(tf) =>\n    float m = 0.0\n    m := nz(m[1]) * 0.5 + close\n    float q = ask(tf, m)\n    q\nplot(avg("W"))`, `${Z}plot(${ask('W', 'z[1]')})`],
    ['looking ahead', 'ask(tf, e) => request.security(T, tf, e[1], lookahead = barmerge.lookahead_on)\navg(tf, len) =>\n    ma = ta.ema(close, len)\n    float q = ask(tf, ma)\n    q\nplot(avg("W", 4))',
      `plot(${ask('W', 'ta.ema(close, 4)[1]', ', lookahead = barmerge.lookahead_on')})`],
    ['handed a value worked out in the call', `${W}lvl(tf, len) =>\n    ph = ta.pivothigh(high, len, len)\n    float q = ask(tf, not na(ph) ? high[len] : 1)\n    q\nplot(lvl("W", 1))`,
      `ph = ta.pivothigh(high, 1, 1)\nplot(${ask('W', '(not na(ph) ? high[1] : 1)[1]')})`],
  ])
})

describe('a pair of requests handed back on one line', () => {
  same([['is two requests, and binds no name', 'pair(tf) => [request.security(T, tf, high[1]), request.security(T, tf, low)]\n[a, b] = pair("M")\nplot(a - b)',
    `plot(${ask('M', 'high[1]')} - ${ask('M', 'low')})`]])
})

describe('a list no line changes, a name no line writes again', () => {
  const L = 'tfs = array.from("W", "M")\n'
  const g = (e) => `f(tf) => request.security(T, tf, high)\nplot(f(${e}))`
  same([
    ['an element is the period written there', `${L}${g('tfs.get(1)')}`, `plot(${ask('M', 'high')})`],
    ['in either spelling, straight into the request', `${L}plot(request.security(T, array.get(tfs, 0), low))`, `plot(${ask('W', 'low')})`],
    ['and a list only counted is still that list', `${L}n = tfs.size()\n${g('tfs.get(0)')}\n`, `plot(${ask('W', 'high')})`],
    ['a symbol kept in a `var`, looking ahead', 'var string S = syminfo.tickerid\nplot(request.security(S, "W", close[1], lookahead = barmerge.lookahead_on))',
      `plot(${ask('W', 'close[1]', ', lookahead = barmerge.lookahead_on')})`],
  ])
  // (⚰️ refused until engine 154: the request is one for each text the list can hold, picked on the bar. `requestChoices.js`)
  it('CONTROL: a list pushed to, named twice or written again is read as it stands on the bar', () => {
    const settledBars = (body) => drawn(body).slice(0, -1)
    for (const [more, code] of [['tfs.push("D")', 'M'], ['tfs.set(1, "D")', 'D'], ['two = tfs\ntwo.set(1, "D")', 'D'], ['array.reverse(tfs)', 'W']]) {
      expect(settledBars(`${L}${more}\n${g('tfs.get(1)')}`), more).toEqual(settledBars(`plot(${ask(code, 'high')})`))
    }
    expect(() => drawn(`${L}${g('tfs.get(2)')}`)).toThrow(/index 2 is outside an array of 2/)
  })
  it('CONTROL: a symbol no reader can answer is still asked for by its name: the script draws its other lines', () => {
    expect(refusal('var string S = "US10Y"\nplot(request.security(S, timeframe.period, close))\nplot(close)')).toBeNull()
    expect(refusal('plot(request.security("US10Y", timeframe.period, close))\nplot(close)')).toBe('pine:request')
  })
  it('CONTROL: a symbol written again is not settled', () => {
    expect(refusal('var string S = syminfo.tickerid\nif close > open\n    S := "AMEX:SPY"\nplot(request.security(S, "W", close[1], lookahead = barmerge.lookahead_on))')).not.toBeNull()
  })
})

describe('the past of a request inside a helper', () => {
  same([
    ['handed a value kept from bar to bar', `${Z}f(r, e) =>\n    b = barstate.isrealtime ? 0 : 1\n    x = request.security(T, r, e)[b]\n    x\nplot(f("W", z))`, `${Z}q = ${ask('W', 'z')}\nplot(q[1])`],
    ['on the function\'s one line', `${Z}f(r, e) => request.security(T, r, e)[1]\nplot(f("W", z))`, `${Z}q = ${ask('W', 'z')}\nplot(q[1])`],
  ])
})

// (own rows made so each of these is told apart: a Heikin-Ashi bar is never this chart's)
describe('a request read by many lines is one request', () => {
  const built = (body) => buildRuntimeIr(HEAD + body, { bars: BARS, inputs: {}, pane: true, historyFromListing: true, tf: 'D', basePeriod: 'D', symbol: CTX.symbol })
  const asked = (body) => { const b = built(body); expect(b.ok, b.refusal && b.refusal.message).toBe(true); return b.ir.requests.length }
  const K = 'var float k = 0.0\nk := k + 1\n'
  const twenty = (x) => Array.from({ length: 20 }, (_, i) => `plot(${x} + k * ${i})`).join('\n')
  const HA = 'request.security(ticker.heikinashi(T), "D", close)'
  it('another symbol, a week, the transformed candles; twice a line; and through a name made of it', () => {
    for (const q of ['request.security("SPY", "D", close)', ask('W', 'close'), HA]) expect(asked(`${K}c = ${q}\n${twenty('c / open + c')}`), q).toBe(1)
    expect(asked(`${K}c = ${HA}\nd = c / close\ne = d - d[1]\n${twenty('ta.sma(e, 3)')}`)).toBe(1)
    expect(asked(`${K}plot(${ask('W', 'close')} + k)\nplot(${ask('W', 'close')} - k)`)).toBe(1)
  })
  it('⛔ and what differs is asked on its own: the value, the period, the symbol, the candles, the look-ahead, the caller', () => {
    expect(asked(`${K}plot(${ask('W', 'close')} + k)\nplot(${ask('W', 'open')} + k)`)).toBe(2)
    expect(asked(`${K}plot(${ask('W', 'close')} + k)\nplot(${ask('M', 'close')} + k)`)).toBe(2)
    expect(asked(`${K}plot(request.security("SPY", "D", close) + k)\nplot(request.security("QQQ", "D", close) + k)`)).toBe(2)
    expect(asked(`${K}plot(${HA} + k)\nplot(request.security(T, "W", close) + k)`)).toBe(2)
    expect(asked(`${K}plot(${ask('W', 'close[1]')} + k)\nplot(${ask('W', 'close[1]', ', lookahead = barmerge.lookahead_on')} + k)`)).toBe(2)
  })
  it('twenty lines draw what one line draws', () => {
    const one = drawn(`c = ${HA}\nplot(ta.sma(c, 5))`)
    expect(one.filter((v) => v !== null).length).toBeGreaterThan(150)
    expect(drawn(`${K}c = ${HA}\nplot(ta.sma(c, 5))\n${twenty('c')}`)).toEqual(one)
  })
  // (engine 155: 64, the most TradingView's own plans allow; 40 before)
  it('sixty-four different ones are allowed, as on TradingView, and the sixty-fifth stops the script by name', () => {
    const lots = (n) => `${K}${Array.from({ length: n }, (_, i) => `plot(${ask('W', `close * ${i + 1}`)} + k)`).join('\n')}`
    expect(drawn(lots(64)).some((v) => v !== null)).toBe(true)
    expect(() => drawn(lots(65))).toThrow(/other symbols or timeframes a script may request/)
  })
})

describe('a built-in over transformed candles, or over any request, is worked out bar by bar', () => {
  // Heikin-Ashi closes written by hand: the same series, held in a variable of the script
  const HAND = 'float x = na\nx := (open + high + low + close) / 4\n'
  const HA = 'c = request.security(ticker.heikinashi(T), timeframe.period, close)\n'
  same(['ta.highest(@, 5)', 'ta.lowest(@, 5)', 'ta.sma(@, 10)', 'ta.stdev(@, 10)', 'ta.wma(@, 7)', 'ta.highestbars(@, 5)', 'ta.mom(@, 3)', 'ta.roc(@, 3)',
    'ta.percentrank(@, 10)', 'ta.cci(@, 10)', 'ta.swma(@)', 'ta.percentile_linear_interpolation(@, 9, 50)', 'ta.percentile_nearest_rank(@, 9, 50)',
    'ta.tsi(@, 5, 9)', 'ta.cmo(@, 9)', 'ta.range(@, 9)', 'ta.cog(@, 9)', 'ta.sma(@ - open, 4)', 'ta.linreg(@, 10, 0)',
  ].map((f) => [f, `${HA}plot(${f.replace(/@/g, 'c')})`, `${HAND}plot(${f.replace(/@/g, 'x')})`]))
  it('and in a colour', () => {
    const b = buildRuntimeIr(`${HEAD}${HA}bgcolor(ta.highest(c > close ? 1 : 0, 2) != 0 ? color.red : na)\nplot(c)`,
      { bars: BARS, inputs: {}, pane: true, historyFromListing: true, tf: 'D', basePeriod: 'D', symbol: CTX.symbol, plotColours: true })
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
  })
})

describe('Heikin-Ashi candles of a longer period', () => {
  const HA = (sym = 'T') => `ticker.heikinashi(${sym})`
  it('are made from the periods, each from the one before it, not from the days', () => {
    // by hand: the weeks this chart closes, and the transform run once a week
    const hand = `[o, h, l, c] = request.security(T, "W", [open, high, low, close])\n`
      + 'f() =>\n    c = (open + high + low + close) / 4\n    var float o = na\n    o := na(o) ? (open + close) / 2 : (o + nz(c[1])) / 2\n    o\n'
      + 'plot(request.security(T, "W", f()))'
    const got = drawn(`plot(request.security(${HA()}, "W", open))`)
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(150)
    expect(got.map((v) => v && Number(v.toFixed(8)))).toEqual(drawn(hand).map((v) => v && Number(v.toFixed(8))))
  })
  same([['handed to a helper with its period', `f(s, r, x) => request.security(s, r, x)\nplot(f(${HA()}, "W", close))`, `plot(request.security(${HA()}, "W", close))`]])
  it('⛔ off the first bar of the history nothing is drawn: the first period is not known', () => {
    const one = (tf) => ({ id: 't', meta: {}, compute: { kind: 'runtime', fn: 'runtime:t', outputs: { a: 0 }, source: `${HEAD}plot(request.security(${HA()}, "${tf}", close))` } })
    expect(() => computeRuntimeColumns(one('W'), BARS, { ...CTX, historyFromListing: false })).toThrow(/does not reach it/)
  })
  it('⛔ a period below the chart is not read, and a script\'s own `tickerid` is its own', () => {
    expect(refusal(`plot(request.security(${HA()}, "60", close))`)).toBeTruthy()
    const own = buildRuntimeIr(`${HEAD}tickerid(a, b) => a + b\nvar k = 0.0\nk := k + 1\nplot(request.security(tickerid("AMEX", ":SPY"), "D", close) + k)`,
      { bars: BARS, inputs: {}, pane: true, historyFromListing: true, tf: 'D', basePeriod: 'D', symbol: CTX.symbol })
    expect(own.ok ? (own.ir.requests[0].target || {}).ticker || null : null).not.toBe(':SPY')
  })
})

describe('a method beside a plain function of its name (`hist-check-452`)', () => {
  const P = 'type P\n    float x\nvar P p = P.new(0)\np.x := close\n'
  const both = 'q(a, b, c) => a + b + c\nmethod q(P this, float d) => this.x * d\n'
  same([
    ['the function, by its three arguments', `${both}${P}plot(q(close, open, 1) + p.x * 0)`, 'plot(close + open + 1)'],
    ['the method, called on a record', `${both}${P}plot(p.q(2))`, 'plot(close * 2)'],
    ['the method, by its two arguments', `${both}${P}plot(q(p, 2))`, 'plot(close * 2)'],
    ['as many arguments in both: a number goes to the function', `r(a, b) => a - b\nmethod r(P this, float d) => this.x * d\n${P}plot(r(close, open) + p.x * 0)`, 'plot(close - open)'],
    ['… and a record to the method, where the function says it takes a number', `r(float a, float b) => a - b\nmethod r(P this, float d) => this.x * d\n${P}plot(r(p, 3))`, 'plot(close * 3)'],
    ['a list receiver written `P[]`', `method go(P self, float d) => self.x + d\nmethod go(P[] self, float d = 1) => self.last().go(d) * 2\n${P}var P[] ps = array.new<P>()\nif bar_index == 0\n    ps.push(p)\nplot(ps.go())`, 'plot((close + 1) * 2)'],
  ])
  it('⛔ as many arguments, and the function does not say what it takes: named, not guessed', () => {
    expect(refusal(`r(a, b) => b\nmethod r(P this, float d) => this.x * d\n${P}plot(r(p, 3))`)).toBe('runtime:udt-method')
  })
})

describe('a window length read on each run of the call (`hist-check-453`, `-455`)', () => {
  const FNS = ['ta.sma(x, N)', 'ta.stdev(x, N)', 'math.sum(x, N)', 'ta.median(x, N)', 'ta.highest(x, N)', 'ta.lowestbars(x, N)', 'ta.wma(x, N)',
    'ta.vwma(x, N)', 'ta.percentrank(x, N)', 'ta.linreg(x, N, 1)', 'ta.change(x, N)', 'ta.roc(x, N)', 'ta.dev(x, N)', 'ta.cog(x, N)', 'ta.range(x, N)',
    'ta.cci(x, N + 1)', 'ta.mfi(x, N)']
  const at = (fn, n) => fn.replace('N', n)
  // (a source with a missing value now and then)
  const X = 'x = bar_index % 11 == 5 ? na : close\n'
  it.each(FNS)('%s in a loop, a counter for its length, is each length written out', (fn) => {
    const loop = `f(x) =>\n    t = 0.0\n    for s = 2 to 4\n        t := t + nz(${at(fn, 's')}, 1000 * s)\n    t\n`
    const each = [2, 3, 4].map((n) => `g${n} = 0.0\nfor i = 0 to 0\n    g${n} := nz(${at(fn, String(n))}, ${1000 * n})\n`).join('')
    const want = drawn(`${X}${each}plot(g2 + g3 + g4)`)
    expect(new Set(want).size).toBeGreaterThan(5)
    expect(drawn(`${loop}${X}plot(f(x))`).map((v) => v === null ? v : Number(v.toFixed(7)) + 0)).toEqual(want.map((v) => v === null ? v : Number(v.toFixed(7)) + 0))
  })
  it.each(FNS)('%s in a block, a length that stays the same bar after bar, is that length', (fn) => {
    const at3 = (n) => `${X}y = 0.0\nvar k = 0\nk := close > 0 ? 3 : 4\nif close > open\n    y := ${at(fn, n)}\nplot(y)`
    const seen = (v) => v === null ? v : Number(v.toFixed(7)) + 0
    // (`ta.linreg` of a FIXED length keeps its source in cells numbered by bar, `condHistory.js::linregStep`: another reading)
    if (fn.startsWith('ta.linreg')) return expect(drawn(at3('k'))).not.toEqual(drawn(at3('3')))
    return expect(drawn(at3('k')).map(seen)).toEqual(drawn(at3('3')).map(seen))
  })
  it('`ta.rising` counts the steps up in a row, a missing value holding the count', () => {
    expect(drawn('y = 0.0\nk = 1 + bar_index % 3\nif close > 0\n    y := ta.rising(close, k) ? 1 : 0\nplot(y + bar_index * 0.001)'))
      .toEqual(drawn('var c = 0\nc := close > close[1] ? c + 1 : 0\nplot((c >= 1 + bar_index % 3 ? 1 : 0) + bar_index * 0.001)'))
    const gap = 'x = bar_index % 9 == 4 ? na : close\n'
    expect(drawn(`${gap}y = 0.0\nk = 1 + bar_index % 3\nif close > 0\n    y := ta.rising(x, k) ? 1 : 0\nplot(y + bar_index * 0.001)`))
      .toEqual(drawn(`${gap}var c = 0\nc := na(x) or na(x[1]) ? c : x > x[1] ? c + 1 : 0\nplot((c >= 1 + bar_index % 3 ? 1 : 0) + bar_index * 0.001)`))
  })
  it('⛔ a length that is missing, or below one, stops the run by name', () => {
    for (const k of ['bar_index > 50 ? na : 3', 'bar_index > 50 ? 0 : 3']) {
      for (const fn of ['ta.wma(close, k)', 'ta.stdev(close, k)', 'ta.rising(close, k) ? 1 : 0']) {
        expect(() => drawn(`y = 0.0\nk = ${k}\nif close > 0\n    y := ${fn}\nplot(y)`), `${fn} ${k}`).toThrow(/length/)
      }
    }
  })
  it('over a history longer than Pine\'s 5,000 bars twice over, still the last bars', () => {
    const N = 11000
    const rows = Array.from({ length: N }, (_, i) => { const c = 100 + 20 * Math.sin(i * 1.3) + (i % 37) * 0.1; return { t: 1000000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 10 } })
    const src = `${HEAD}k = 12 + bar_index % 9\nplot(ta.highest(close, k))\nplot(ta.highestbars(close, k))\nplot(ta.sma(close, k))\nplot(ta.wma(close, k))\n`
    // (in a loop, so that each pass is put back over the turn as well)
    const loop = 'a = 0.0\nfor i = 2 to 4\n    a := a + ta.lowest(close, i)\nplot(a)'
    const out = computeRuntimeColumns({ id: 'long', meta: { runtimeHistory: 'listing' },
      compute: { kind: 'runtime', fn: 'runtime:long', outputs: { a: 0, b: 1, c: 2, d: 3, e: 4 }, source: src + loop } }, rows, CTX)
    for (let i = 20; i < N; i += 1) {
      const k = 12 + (i % 9)
      const w = Array.from({ length: k }, (_, j) => rows[i - j].c)
      const top = Math.max(...w)
      const want = [top, -w.indexOf(top), w.reduce((t, v) => t + v, 0) / k, w.reduce((t, v, j) => t + (k - j) * v, 0) / (k * (k + 1) / 2),
        [2, 3, 4].reduce((t, n) => t + Math.min(...Array.from({ length: n }, (_, j) => rows[i - j].c)), 0)]
      ;['a', 'b', 'c', 'd', 'e'].forEach((o, j) => { if (!(Math.abs(out[o][i] - want[j]) < 1e-7)) throw new Error(`${o} at ${i}: ${out[o][i]} for ${want[j]}`) })
    }
  })
})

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
  it('CONTROL: a list pushed to, named twice or written again is a value of the run', () => {
    for (const more of ['tfs.push("D")', 'tfs.set(1, "D")', 'two = tfs\ntwo.set(1, "D")', 'array.reverse(tfs)', 'if close > open\n    tfs := array.from("D", "D")']) {
      expect(refusal(`${L}${more}\n${g('tfs.get(1)')}`), more).not.toBeNull()
    }
    expect(refusal(`${L}${g('tfs.get(2)')}`)).not.toBeNull()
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

// app/src/components/chart/engine/runtime/__tests__/handedToLists.test.js
//
// What a function of the script hands on into a list of the bars inside a day, and an arm of a `switch` that holds two lines: each beside the
// same script with the value written out (the hours there are AMEX:SPY's of `hist-check-657`, which is all a comparison of ours with ours needs), and
// every column of `hist-check-939`, `-940` and `-941` as TradingView drew it (NYSE:RDDT by day, 694 days, the hours inside each from `hist-check-253`).
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import '../../lowerTfGate.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)
const cap = JSON.parse(fs.readFileSync(path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness', 'hist-check-657-rddt-1d-2026-12-25.json'), 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const col = new Map(cap.study.plots.map((p, i) => [p.title, i + 1]))
const hours = cap.plotValues.rows.flatMap((r) => [0, 1, 2, 3, 4, 5, 6].filter((i) => r[col.get(`t${i}`)] !== null)
  .map((i) => ({ t: r[col.get(`t${i}`)] / 1000, o: r[col.get(`o${i}`)], h: r[col.get(`h${i}`)], l: r[col.get(`l${i}`)], c: r[col.get(`c${i}`)], v: 1 })))
const lowerTf = new Map([['code:60', { bars: hours, status: 'available', sourceCode: '60' }]])
const run = (body, version = 6) => {
  const p = paste(`//@version=${version}\nindicator("t")\n${body}\n`, { bars, lowerTf, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
  expect(p.ok, p.reason).toBe(true)
  expect(p.errors).toEqual({})
  expect(p.plots[0].filter(Number.isFinite).length).toBeGreaterThan(600)
  return p.plots[0]
}
const LIST = (v) => `request.security_lower_tf(syminfo.tickerid, "60", ${v})`

describe('handed on into a list of hours', () => {
  it('a whole number handed to a `float`', () => {
    expect(run(`f(float a) =>\n    x = ${LIST('close > a ? high : low')}\n    x.max()\nplot(f(500))`)).toEqual(run(`x = ${LIST('close > 500 ? high : low')}\nplot(x.max())`))
  })
  it('…and before Pine 6 a third of it keeps its fraction', () => {
    const got = run(`f(float a) =>\n    x = ${LIST('close - close + a / 3')}\n    x.max()\nplot(f(100))`, 5)
    expect(new Set(got.filter(Number.isFinite).map((v) => v.toFixed(6)))).toEqual(new Set(['33.333333']))
  })
  it('a number a helper reads out of a setting\'s text, one of several it hands back', () => {
    const got = run(`s = input.session("1130-1400")\nb(string s) =>\n    sh = int(str.tonumber(str.substring(s, 0, 2)))\n    eh = int(str.tonumber(str.substring(s, 5, 7)))\n    [sh * 60, eh * 60]
[p, q] = b(s)\ng(int a, int b) =>\n    m = hour * 60 + minute\n    m >= a and m < b ? high : 0\nf(int a, int b) =>\n    x = ${LIST('g(a, b)')}\n    x.max()\nplot(f(p, q))`)
    const want = run(`g() =>\n    m = hour * 60 + minute\n    m >= 660 and m < 840 ? high : 0\nx = ${LIST('g()')}\nplot(x.max())`)
    expect(got).toEqual(want)
    expect(got).not.toEqual(run(`x = ${LIST('high')}\nplot(x.max())`))
  })
})

describe('a session a function of the script works out', () => {
  const MADE = 's = input.session("1130-1400")\ng(string v) =>\n    int c = nz(str.pos(v, ":"), -1)\n    string r = c < 0 ? v : str.substring(v, 0, c)\n    r + ":23456"\nstring w = g(s)\n'
  const IN = (w) => `not na(time(timeframe.period, ${w}, "America/New_York")) ? high : 0`
  it('is read among the hours, by name', () => {
    const got = run(`${MADE}x = ${LIST(IN('w'))}\nplot(x.max())`)
    expect(got).toEqual(run(`x = ${LIST(IN('"1130-1400:23456"'))}\nplot(x.max())`))
    expect(got).not.toEqual(run(`x = ${LIST('high')}\nplot(x.max())`))
  })
  it('…and handed on to a function there, which keeps a name of its own spelled like one of the first\'s', () => {
    const F = 'f(ss) =>\n    var float c = 0.0\n    if not na(time(timeframe.period, ss, "America/New_York"))\n        c := high\n    c\n'
    const got = run(`${MADE}${F}x = ${LIST('f(w)')}\nplot(x.max())`)
    expect(got).toEqual(run(`${F}x = ${LIST('f("1130-1400:23456")')}\nplot(x.max())`))
    expect(got).not.toEqual(run(`${F}x = ${LIST('f("0930-1600:23456")')}\nplot(x.max())`))
  })
  it('one that asks whether these are days is answered for the hours', () => {
    expect(run(`g(string v) =>\n    string r = timeframe.isdaily ? v : "0930-1030"\n    r\nstring w = g("1130-1400")\nx = ${LIST(IN('w'))}\nplot(x.max())`))
      .toEqual(run(`x = ${LIST(IN('"0930-1030"'))}\nplot(x.max())`))
  })
  it('…and so is one that asks the period by its text', () => {
    for (const [asks, takes] of [['== "1D"', '0930-1030'], ['== "60"', '1130-1400']]) {
      expect(run(`g(string v) =>\n    int c = nz(str.pos(v, ":"), -1)\n    string r = timeframe.period ${asks} ? v : "0930-1030"\n    c < 0 ? r + ":23456" : r\nstring w = g("1130-1400")\nx = ${LIST(IN('w'))}\nplot(x.max())`))
        .toEqual(run(`x = ${LIST(IN(`"${takes}:23456"`))}\nplot(x.max())`))
    }
  })
})

it('⛔ bars shorter than a minute are named as what is missing, whatever is asked of them', () => {
  for (const v of ['close', 'f()']) {
    const p = paste(`//@version=6\nindicator("t")\nf() =>\n    var float s = 0.0\n    if timeframe.change(timeframe.main_period)\n        s := 0.0\n    s += volume\n    s\nplot(request.security(syminfo.tickerid, "15S", ${v}))\n`,
      { bars, lowerTf, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
    expect(p.ok).toBe(false)
    expect(String((p.declined && p.declined.why) || p.reason)).toMatch(/shorter than a minute/)
  }
})

describe('an arm of a `switch` that ends a function', () => {
  it('gives a name a value and reads it on the same line', () => {
    const of = (arm) => run(`k = input.string("DEMA")\nf(string t, float s, int n) =>\n    switch t\n        "EMA" => ta.ema(s, n)\n        ${arm}\n        => s\nplot(f(k, close, 9))`)
    const got = of('"DEMA" => e = ta.ema(s, n), 2 * e - ta.ema(e, n)')
    expect(got).toEqual(of('"DEMA" =>\n            e = ta.ema(s, n)\n            2 * e - ta.ema(e, n)'))
    expect(got).toEqual(run('e = ta.ema(close, 9)\nplot(2 * e - ta.ema(e, 9))'))
  })
})

// 940 (Pine 6) and 941 (Pine 5): what a script works out from `timeframe.period`, `timeframe.multiplier` and `timeframe.in_seconds()` is, inside a
// request, of the bars asked for
describe.each([939, 940, 941])('hist-check-%i, as TradingView drew it', (no) => {
  const HERE = path.resolve(process.cwd(), '..')
  const read = (f) => JSON.parse(fs.readFileSync(path.join(HERE, 'tests', 'fixtures', 'vendor', 'harness', f), 'utf8'))
  const drawn = read(`hist-check-${no}-rddt-1d-2026-12-27.json`)
  const its = read('hist-check-253-rddt-60-2026-12-23.json').bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const days = drawn.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const lines = fs.readFileSync(path.join(HERE, 'tools', 'visual_conformance', 'probes', `hist-check-${no}.pine`), 'utf8').split(/\r?\n/)
  const head = lines.filter((l) => !l.startsWith('plot(')).join('\n')
  const asked = lines.filter((l) => l.startsWith('plot('))
  // (b17 asks SPY's days, which this file does not hold; the hours end on 23 December, two days before the chart's)
  it.each(asked.map((l, k) => [`b${k + 1}`, l, k]).filter(([n]) => no !== 939 || n !== 'b17'))('%s: %s', (name, line, k) => {
    // (the count keeps the script on the lane that runs it bar by bar)
    const p = paste(`${head}\n${line}\nvar int seen = 0\nif close > open\n    seen += 1\nplot(seen)\n`, { bars: days, lowerTf: new Map([['code:60', { bars: its, status: 'available', sourceCode: '60' }]]),
      symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
    expect(p.ok, p.reason).toBe(true)
    expect(p.errors).toEqual({})
    const off = drawn.plotValues.rows.slice(0, 692).map((r, i) => [i, r[k + 1], p.plots[0][i]])
      .filter(([, w, g]) => (w === null ? Number.isFinite(g) : !Number.isFinite(g) || Math.abs(g - w) > 1e-6 * Math.max(1, Math.abs(w))))
    expect(off).toEqual([])
  })
})

describe('a text the timeframe picks, inside a request for weeks', () => {
  const W = 'w = timeframe.isweekly ? "a" : "b"\n'
  const COUNT = '\nvar int seen = 0\nif close > open\n    seen += 1\nplot(seen)'
  it('is the week\'s in a function the request calls, and the chart\'s outside it, in one script', () => {
    const at = (line) => run(`${W}f() =>\n    w == "a" ? 1 : 0\nx = request.security(syminfo.tickerid, "W", f())\ny = f()\n${line}${COUNT}`)
    expect(new Set(at('plot(x)').filter(Number.isFinite))).toEqual(new Set([1]))   // (no week has closed on the first days)
    expect(new Set(at('plot(y)'))).toEqual(new Set([0]))
    expect(new Set(at('plot(w == "a" ? 1 : 0)'))).toEqual(new Set([0]))
  })
  it('and a choice whose other arm this engine does not hold is still left out there', () => {
    const got = run(`on = input.bool(false)\nv = on ? ta.vwap(close, timeframe.change("2D")) : close\nplot(request.security(syminfo.tickerid, "W", v))${COUNT}`)
    expect(got).toEqual(run(`plot(request.security(syminfo.tickerid, "W", close))${COUNT}`))
  })
})

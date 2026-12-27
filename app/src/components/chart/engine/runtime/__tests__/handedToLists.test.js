// app/src/components/chart/engine/runtime/__tests__/handedToLists.test.js
//
// What a function of the script hands on into a list of the bars inside a day, and an arm of a `switch` that holds two lines: each beside the
// same script with the value written out. The hours are `hist-check-657`'s (NYSE:RDDT by day, 694 days).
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

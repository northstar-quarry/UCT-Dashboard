// app/src/components/chart/engine/runtime/__tests__/pastInFunctions.test.js
//
// ENGINE 154: whose past a function reads, a length that changes or is cut to nothing, a session clock some bars back, and a session input
// that holds a plain text. Read on TradingView on 2026-12-24 (NYSE:RDDT 1D, 694 bars): `hist-check-584` to `-594`. The script of `-583` stops
// there on bar 0: RE10001 "Invalid value of the 'length' argument (0) in the 'highest' function. It must be > 0."
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (n) => loadCapture(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`)).capture
const blank = (x) => x === null || x === undefined || Number.isNaN(x)
const near = (a, b) => (blank(b) ? blank(a) : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)))
const wrongBars = (mine, theirs) => theirs.map((v, i) => (near(mine[i], v) ? null : [i, v, mine[i]])).filter(Boolean).slice(0, 5)
const BARS = toProductBars(capture('585'))
const go = (body, version = 5) => {
  const p = paste(`//@version=${version}\nindicator("t")\n${body}\n`, { bars: BARS })
  if (!p.ok) throw new Error(`${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}
const why = (body, version) => { try { go(body, version) } catch (e) { return e.message } return null }

describe('the captures, every item on every bar', () => {
  it.each([584, 585, 587, 588, 590, 591, 592, 593, 594])('hist-check-%s', (n) => {
    const { verdict } = gradeCapture(capture(n), { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)

  it('hist-check-586: a session clock some bars back, day lists and a day among them (its two weeks stay refused by name)', () => {
    const cap = capture(586)
    const head = cap.source.text.split('\n').slice(2, 4)
    const lines = cap.source.text.split('\n').filter((l) => l.startsWith('plot('))
    const asked = lines.map((l, k) => [l, k + 1]).filter(([l]) => !l.includes('"W"'))
    expect(asked).toHaveLength(13)
    const mine = go([...head, ...asked.map(([l]) => l)].join('\n'))
    const bad = asked.map(([l, k], i) => [l, wrongBars(mine[i], cap.plotValues.rows.map((r) => r[k]))]).filter(([, b]) => b.length)
    expect(bad).toEqual([])
  }, 60000)
})

describe('a function in one arm of a choice', () => {
  const HEAD = '_g = close * 2\nc = bar_index % 3 == 0\n'
  it('reads a global\'s past at an offset it is handed as at one written in it, through a helper and by a name too', () => {
    const [a, b, d, e] = go(`${HEAD}q(i) => _g[i]\nw() => _g[1]\nt(i) => q(i) + 1
plot(c ? q(1) : 0)\nplot(c ? w() : 0)\nplot(c ? t(1) - 1 : 0)\nx = c ? q(1) : 0\nplot(x)`)
    expect(b.some((v) => v > 0)).toBe(true)
    expect(wrongBars(a, b)).toEqual([])
    expect(wrongBars(d.slice(3), b.slice(3))).toEqual([])
    expect(wrongBars(e, b)).toEqual([])
    // the call before, three bars ago: never the bar before
    expect(a[6]).toBeCloseTo(capture(591).bars.rows[3][4] * 2, 9)
  })
})

describe('the past of a record\'s field in a block of a function', () => {
  const HEAD = 'type hold\n    float o\nvar hold h = hold.new(na)\nh.o := close\nc = bar_index % 3 == 0\n'
  it('is the call\'s, for a global record and for one handed in', () => {
    const [a, b, d] = go(`${HEAD}f() =>\n    r = 0.0\n    if c\n        r := h.o[1]\n    r
g(hold z) =>\n    r = 0.0\n    if c\n        r := z.o[1]\n    r
plot(f())\nplot(g(h))\nplot(c ? close[1] : 0)`)
    expect(wrongBars(a, d)).toEqual([])
    expect(wrongBars(b, d)).toEqual([])
  })
  it('is refused by name where the body, or a helper it calls, writes the record', () => {
    expect(why(`${HEAD}f() =>\n    r = 0.0\n    h.o := close + 1\n    if c\n        r := h.o[1]\n    r\nplot(f())`)).toMatch(/h\.o/)
    expect(why(`${HEAD}w() =>\n    h.o := close + 1\n    1\nf() =>\n    r = 0.0\n    k = w()\n    if c\n        r := h.o[1]\n    r + k\nplot(f())`)).toMatch(/h\.o/)
  })
})

describe('a length', () => {
  it('cut to nothing stops the script with TradingView\'s words, and only where the call runs', () => {
    expect(why('n = input.int(1)\nplot(ta.highest(high, n/2))')).toMatch(/Invalid value of the 'length' argument \(0\) in the 'highest' function/)
    const [a, b, d] = go(`n = input.int(1)\nhalf = n / 2\nh(s, l) => l > 1 ? ta.sma(s, l/2) : s
plot(n > 1 ? ta.sma(close, half) : close)\nplot(h(close, n))\nplot(close)`)
    expect(wrongBars(a, d)).toEqual([])
    expect(wrongBars(b, d)).toEqual([])
  })
  it('written as a fraction is no such length', () => {
    expect(why('plot(ta.highest(high, 0.5))')).toMatch(/whole number/)
  })
  it('of a rise or a fall may change on every bar', () => {
    const [a, b] = go(`n = bar_index % 2 + 1\nplot(ta.rising(close, n) ? 1 : 0)
plot((n == 1 ? close > close[1] : close > close[1] and close[1] > close[2]) ? 1 : 0)`)
    expect(a.filter((v) => v === 1).length).toBeGreaterThan(50)
    expect(wrongBars(a, b)).toEqual([])
  })
})

describe('a session clock some bars back', () => {
  const IN = 'time("", "0930-1600:246", "America/New_York"'
  it('is that clock on the bar k back, with settings for its texts, in a function and in a block', () => {
    const [a, b, d, e] = go(`s = input.session("0930-1600:246")\nz = input.string("America/New_York")
f(k) => time("", s, z, 1) + k\nplot(${IN}, 2))\nplot((${IN}))[2])\nplot(f(0))
r = 0.0\nif bar_index > 5\n    r := ${IN}, 1)\nplot(r)\nplot((${IN}))[1])`).concat()
    expect(b.filter((v) => !blank(v)).length).toBeGreaterThan(300)
    expect(wrongBars(a, b)).toEqual([])
    const [back] = go(`plot((${IN}))[1])`)
    expect(wrongBars(d, back)).toEqual([])
    expect(wrongBars(e.slice(6), back.slice(6))).toEqual([])
  })
  it('of a zone that keeps daylight saving counts the same bars', () => {
    const [a, b] = go(`plot(time("", "0830-1500", "America/Chicago", 1))\nplot(time[1])`)
    expect(b.filter((v) => !blank(v)).length).toBeGreaterThan(600)
    expect(wrongBars(a, b)).toEqual([])
  })
  it('of a bar to come, or of a number the run works out, is refused by name', () => {
    expect(why(`plot(${IN}, -1))`)).toMatch(/time/)
    expect(why(`plot(${IN}, bar_index % 3))`)).toMatch(/time/)
  })
})

describe('a session input whose default is no session', () => {
  it('is that text, and no session is read from it', () => {
    const [a] = go('p = input.session("Middle right", "Place")\nplot(p == "Middle right" ? str.length(p) : 0)')
    expect(new Set(a)).toEqual(new Set([12]))
    expect(why('p = input.session("Middle right", "Place")\nplot(time("", p))')).toMatch(/session/)
  })
})

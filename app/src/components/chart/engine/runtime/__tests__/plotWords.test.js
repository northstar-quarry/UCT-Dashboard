// app/src/components/chart/engine/runtime/__tests__/plotWords.test.js
//
// ⭐⭐ ENGINE 152 — WORDS NOTHING COMPUTES WITH, in a script run bar by bar: a plot's style, a mark's shape and place, where a plot is shown,
// how a request is merged. A script picks one from a setting, and one such word used to refuse the whole script.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { PLOT_WORD_NAMES } from '../../ast/pineRuntimeFrontend.js'

beforeAll(openDoor)
afterAll(closeDoor)

const bars = Array.from({ length: 40 }, (_, i) => {
  const c = 100 + 9 * Math.sin(i / 3)
  return { t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), o: c - 1, h: c + 2, l: c - 2, c, v: 1000 + i }
})
// the loop is what puts a script on the lane that runs it bar by bar
const run = (body) => paste(`//@version=6\nindicator("s")\nfloat k = 0.0\nfor i = 0 to 1\n    k += i\n${body}\n`, { bars })
const drawn = (body) => { const r = run(body); expect(r.ok, r.reason).toBe(true); return r.plots }

describe('a word picked by a setting', () => {
  it.each([
    ['a style', 'pick = input.string("Cross", "S", options=["Line", "Cross"])\nst = switch pick\n    "Cross" => plot.style_cross\n    => plot.style_line\nplot(close + k, "A", style = st)'],
    ['a shape and its place', 'up = input.bool(true, "U")\nsh = up ? shape.triangleup : shape.circle\nwhere = up ? location.belowbar : location.abovebar\nplotshape(close > open, "M", style = sh, location = where)\nplot(close + k, "A")'],
    ['where it is shown', 'show = input.bool(true, "U")\nplot(close + k, "A", display = show ? display.all : display.none)'],
    ['places taken away', 'plot(close + k, "A", display = display.all - display.status_line)'],
    ['places taken away, kept under a name given again', 'd = display.all - display.status_line\nif k > 5\n    d := display.none\nplot(close + k, "A", display = d)'],
  ])('%s: the script is drawn, and its numbers are untouched', (_what, body) => {
    const plots = drawn(body)
    expect(plots.some((p) => p.length === 40 && p.every((v, i) => Math.abs(v - (bars[i].c + 1)) < 1e-9))).toBe(true)
  })
  it('a number setting that says where it is shown is still a number', () => {
    const plots = drawn('n = input.int(3, "N", display = display.none)\nplot(close + n + k, "A")')
    expect(plots[0][5]).toBeCloseTo(bars[5].c + 4, 9)
  })
  it("⛔ a script's own variable of a word's last part is its own", () => {
    expect(drawn('cross = close * 2\nplot(cross + k, "A")')[0][7]).toBeCloseTo(bars[7].c * 2 + 1, 9)
  })
  it('every word listed is one Pine has', () => {
    // the reference's own names, as the coverage list of 2026-11-02 took them down
    const reference = fs.readFileSync(path.resolve(process.cwd(), '..', 'docs/pine/language-coverage-2026-11-02.json'), 'utf8')
    expect([...PLOT_WORD_NAMES].filter((n) => !reference.includes(`"${n}"`))).toEqual([])
  })
})

describe('a request handed a timeframe', () => {
  it("the chart's own, written out as text, is the chart's own", () => {
    const plots = drawn('x = request.security(syminfo.tickerid, str.tostring(timeframe.period), close[1])\nplot(x + k, "A")')
    expect(plots[0][9]).toBeCloseTo(bars[8].c + 1, 9)
  })
  it('by a function that picks one of two bar by bar: the one it picked', () => {
    const at = (t) => `request.security(syminfo.tickerid, ${t}, close)`
    const [a, b] = drawn(`f(x) =>\n    var string t = "D"\n    if x > 100\n        t := "W"\n    t\ny = ${at('f(close)')}\nd = ${at('"D"')}\nw = ${at('"W"')}\nvar past = false\nif close > 100\n    past := true\nplot(y + k, "A")\nplot((past ? w : d) + k, "B")`)
    expect(a.map((v, i) => [i, v, b[i]]).filter(([, v, w]) => !Object.is(v, w))).toEqual([])
    expect(a.some((v) => !Number.isNaN(v))).toBe(true)
  })
  it('⛔ by a function whose text nothing lists: refused, and the function is named', () => {
    const r = run('f(x) =>\n    var string t = "D"\n    if x > 100\n        t := str.tostring(bar_index)\n    t\ny = request.security(syminfo.tickerid, f(close), close)\nplot(y + k, "A")')
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/`?f/)
  })
})

describe("a number of the symbol's compared", () => {
  it('is the number the chart has', () => {
    expect(drawn('plot((syminfo.mintick == 0.01 ? 5 : 6) + k, "A")')[0][3]).toBe(6)
  })
})

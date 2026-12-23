// app/src/components/chart/engine/runtime/__tests__/colourKinds.test.js
//
// WHICH VALUES THE BAR-BY-BAR RUN KNOWS TO BE COLOURS. A colour is a packed number in the run, so `color.new(x, 0)` is made only of an `x`
// that is shown to be one. Every script below makes one colour on a bar that closed up and another on the rest, hands it on in
// some way, and prints it as a number: compared on every bar with the two colours written here.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { paintColoursFor } from '../../binder.js'
import { bindingKey } from '../../pool.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..')
const BARS = walk(11, 60)
const asNumber = (hex) => [1, 3, 5].reduce((n, at, k) => n + parseInt(hex.slice(at, at + 2), 16) * 1000 ** k, 0)
const UP = asNumber('#112233')
const DOWN = asNumber('#445566')
const NUM = 'num(color c) => color.r(c) + 1000 * color.g(c) + 1000000 * color.b(c)'
const script = (v, lines) => [`//@version=${v}`, 'indicator("t", overlay = true)', NUM, 'up = close > open', 'mix = up ? #112233 : #445566', ...lines].join('\n')
const run = (source) => { const r = paste(source, { bars: BARS }); expect(r.ok, r.reason).toBe(true); expect(r.errors).toEqual({}); return r }

beforeAll(openDoor)
afterAll(closeDoor)

describe('a colour handed on is that colour', () => {
  it.each([
    ['a field of a record', ['type T', '    color c', 't = T.new(mix)', 'x = t.c']],
    ['a value of a map', ['m = map.new<string, color>()', 'm.put("a", mix)', 'x = m.get("a")']],
    ['what a function hands back', ['f(a) => a', 'x = f(mix)']],
    ['one value of a function\'s bracket list', ['f(a) => [close, a]', '[n, x] = f(mix)']],
    ['the same through a second function', ['f(a) => [close, a]', 'g(a) => f(a)', '[n, x] = g(mix)']],
    ['a `switch` of bracket lists', ['s = input.string("x", options = ["x", "y"])', '[a, b] = switch s', '    "x" => [#112233, #445566]', '    => [#445566, #112233]', 'x = up ? a : b']],
    ['an `if` of bracket lists', ['[a, b] = if close > 0', '    [#112233, #445566]', 'else', '    [#445566, #112233]', 'x = up ? a : b']],
    ['a bracket list a request brings', ['[x, n] = request.security(syminfo.tickerid, timeframe.period, [up ? #112233 : #445566, close])']],
    ['a setting in a record', ['type T', '    color a', '    color b', 't = T.new(input.color(#112233), color(#445566))', 'x = up ? t.a : t.b']],
    ['a parameter behind another name', ['f(a, b) =>', '    c = up ? a : b', '    color.new(c, 0)', 'x = f(#112233, #445566)']],
    ['a parameter beside one that sizes a window', ['f(a, b, n) =>', '    s = ta.sma(close, n)', '    c = up ? a : b', '    s > 0 ? color.new(c, 0) : c', 'x = f(#112233, #445566, 3)']],
    ['a name typed `color` where another function has a number of that name', ['g() =>', '    float c = close', '    c', 'f() =>', '    color c = na', '    if up', '        c := #112233', '    else', '        c := #445566', '    color.new(c, 0)', 'x = g() > 0 ? f() : na']],
    ['a setting that is a colour, through `input`', ['type T', '    color a', 't = T.new(input(#112233))', 'x = up ? t.a : #445566']],
  ])('%s', (_n, lines) => {
    for (const v of [5, 6]) {
      const r = run(script(v, [...lines, 'plot(num(color.new(x, 0)))']))
      expect(r.plots[0].length).toBe(BARS.length)
      expect(r.plots[0]).toEqual(BARS.map((b) => (b.c > b.o ? UP : DOWN)))
    }
  })
  it('a number handed on the same way is still no colour', () => {
    for (const lines of [['f(a) => [close, a]', '[n, x] = f(close)'], ['f(a) => a', 'x = f(close)'], ['type T', '    float c', 't = T.new(close)', 'x = t.c'],
      ['[a, x] = if up', '    [close, open]', 'else', '    [open, close]'], ['[a, x] = if up', '    [close, mix]', 'else', '    [open, close]']]) {
      const r = paste(script(5, [...lines, 'plot(num(color.new(x, 0)))']), { bars: BARS })
      expect(r.ok, lines.join(' | ')).toBe(false)
      expect(r.declined.code).toBe('runtime:colour')
    }
  })
})

describe('a name of the script\'s own is what the script gave it', () => {
  it('`red` as a condition and `blue` as a number, in versions where both are colours', () => {
    const r = run(['//@version=3', 'study("t")', 'k = 0', 'for i = 0 to 1', '    k := k + i', 'red = close > open', 'blue = close * 2', 'plot(red ? blue * k : 0)'].join('\n'))
    expect(r.plots[0]).toEqual(BARS.map((b) => (b.c > b.o ? b.c * 2 : 0)))
  })
  it('a v3 name born `na` that is given a number is not a colour', () => {
    // (the loop makes the script the run's; the colours themselves are compared with TradingView's in `hist-check-101`)
    const src = (value) => ['//@version=3', 'study("t")', 'k = 0', 'for i = 0 to 1', '    k := k + i', 'c = na', `c := close > open ? ${value} : c[1]`, 'barcolor(c)', 'plot(k)'].join('\n')
    const [paint] = run(src('lime')).def.paints
    const r = run(src('lime'))
    const shown = paintColoursFor(paint, 'i', new Map(Object.entries(r.cols).map(([k, v]) => [bindingKey('i', k), v])), BARS.length)
    const first = BARS.findIndex((b) => b.c > b.o)
    expect(shown.map((c) => (c === null || c.length === 9 && c.endsWith('00') ? null : c.toUpperCase().slice(0, 7)))).toEqual(BARS.map((_, i) => (i >= first ? '#00FF00' : null)))
    // a number, and a colour in one line with a number in another
    for (const other of ['close', 'lime : c[1]\nc := close < 1 ? close']) expect(paste(src(other), { bars: BARS }).ok, other).toBe(false)
  })
})

describe('`fill(a, b)` that names no colour has its version\'s own (`study.filledAreaDefaults`)', () => {
  it.each([[80, 6], [81, 4], [82, 2]])('hist-check-%i (v%i)', (n) => {
    const cap = JSON.parse(fs.readFileSync(path.join(ROOT, `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
    const source = fs.readFileSync(path.join(ROOT, `tools/visual_conformance/probes/hist-check-${n}.pine`), 'utf8')
    const theirs = Object.values(cap.study.filledAreaDefaults).map((f) => [f.color.toUpperCase(), (100 - (f.transparency || 0)) / 100])
    // (in the fast engine and, with a loop beside it, in the run)
    for (const more of ['', '\nk = 0.0\nfor i = 0 to 1\n    k := k + i\nplot(k)\n']) {
      const r = run(source + more)
      const mine = r.def.plots.filter((p) => p.fill).map((p) => [String(p.fillColor).toUpperCase(), p.fillOpacity === undefined ? 1 : p.fillOpacity])
      expect(mine.length).toBeGreaterThan(0)
      expect([...new Set(mine.map(String))].sort()).toEqual([...new Set(theirs.map(String))].sort())
    }
  })
})

// app/src/components/chart/engine/runtime/__tests__/overloadsByListKind.test.js
//
// ENGINE 154: functions and methods of one name told apart by what a list holds (`ast/pineOverloads.js`), a `var` that is a literal
// (`ast/pineFixedVars.js`), and a built-in asked of a drawing family's live list. Read on TradingView on 2026-12-25 (NYSE:RDDT 1D from its
// listing): `hist-check-610` lists and drawings, `-611` to `-613` helpers with no type written, `-614` methods, `-615` matrices and maps.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { asWritten } from '../../ast/pineOverloads.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const BARS = walk(23, 160)
const V5 = '//@version=5\nindicator("t", overlay = true, max_lines_count = 500)\n'
const drawn = (body) => {
  const r = paste(`${V5}${body}`, { bars: BARS })
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  return Array.from(r.cols[row.key], (v) => (Number.isFinite(v) ? v : null))
}
const out = (x) => `plot(${x}, title = "out")`
const refusal = (body) => {
  const r = buildRuntimeIr(`${V5}${body}`, { objectsInRun: true })
  expect(r.ok).toBe(false)
  return String(r.refusal.message)
}

describe('the captures, every item on every bar', () => {
  it.each(['610', '611', '612', '613', '614', '615'])('hist-check-%s', (id) => {
    const { verdict } = gradeCapture(loadCapture(path.join(DIR, `hist-check-${id}-rddt-1d-2026-12-25.json`)).capture, { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
})

describe('what settles a call', () => {
  it.each([
    ['a loop\'s item', 'k(float x) => 1\nk(string x) => 2\nvar a = array.from("x", "y")\nz = 0\nfor v in a\n    z += k(v)\n', 'z + k(close) * 10 + close', '14 + close'],
    ['a loop\'s place and item', 'k(float x) => 1\nk(int x) => 2\nvar a = array.from(1.5, 2.5)\nz = 0\nfor [i, v] in a\n    z += k(v) + k(i) * 10\n', 'z + close', '42 + close'],
    ['what a record\'s field holds', 'type r\n    int[] a\n    string b\nk(int[] x) => 1\nk(float[] x) => 2\nk(string x) => 3\nvar q = r.new(array.new_int(), "b")\n', 'k(q.a) + k(q.b) * 10 + close', '31 + close'],
    ['a helper that hands back the list it was handed', 'k(int[] x) => 1\nk(float[] x) => 2\nsame(x) => x\nvar a = array.new_int()\nvar b = array.new_float()\n', 'k(same(a)) + k(same(b)) * 10 + close', '21 + close'],
    ['one row of two grids, through one helper', 'k(int[] x) => 1\nk(float[] x) => 2\nrow(m) => matrix.row(m, 0)\nvar a = matrix.new<int>(2, 2, 1)\nvar b = matrix.new<float>(2, 2, 1.5)\n', 'k(row(a)) + k(row(b)) * 10 + close', '21 + close'],
    ['an item taken off a list', 'k(int x) => 1\nk(string x) => 2\nvar a = array.from(4, 5)\nvar b = array.from("p", "q")\n', 'k(a.get(0)) + k(array.get(b, 1)) * 10 + close', '21 + close'],
    ['a chain', 'k(int[] x) => 1\nk(string[] x) => 2\nvar b = array.from("p", "q")\n', 'k(b.copy().slice(0, 1)) + close', '2 + close'],
  ])('%s', (_, before, written, want) => {
    expect(drawn(`${before}${out(written)}`)).toEqual(drawn(out(want)))
  })

  it('a value of no known kind keeps the refusal, by the name the script wrote', () => {
    const say = refusal(`k(int[] x) => 1\nk(float[] x) => 2\n[a, b] = request.security(syminfo.tickerid, "W", [close, open])\n${out('k(array.from(a, b))')}`)
    expect(say).toMatch(/`k` is defined twice/)
    expect(say).not.toMatch(/__/)
    // …and where the one that is run cannot be: it is named as written too
    const own = refusal(`k(string x) => 1\nk(float x) => k(x) + 1\n${out('k(close)')}`)
    expect(own).toMatch(/`k`/)
    expect(own).not.toMatch(/__/)
  })

  it('a script\'s own method, named as a list\'s member is, on a list it does not take', () => {
    expect(drawn(`method push(array<int> a, int v) =>\n    a.unshift(v * 2)\n    0\nmethod push(array<string> a, string v) =>\n    a.unshift(v)\n    0\n`
      + `var s = array.new<int>()\nvar f = array.new<float>()\nf.push(close)\ns.push(3)\n${out('f.last() + s.first()')}`)).toEqual(drawn(out('close + 6')))
  })

  it('the page\'s own lane does not answer one definition for the other, whichever is written first', () => {
    const a = 'k(int[] x) => 1\n'
    const b = 'k(string x) => 3\n'
    for (const both of [a + b, b + a]) {
      expect(drawn(`${both}var q = array.new_int()\n${out('k(q) + k("a") * 10 + close')}`)).toEqual(drawn(out('31 + close')))
    }
  })

  it('a function no line that runs calls settles nothing and stops nothing', () => {
    expect(drawn(`k(int[] x) => 1\nk(float[] x) => 2\nspare(q) => k(q)\nvar a = array.new_int()\n${out('k(a) + close')}`)).toEqual(drawn(out('1 + close')))
  })

  it('a script\'s own method that takes as many as the built-in is still told by its receiver', () => {
    const own = 'method push(array<string> a, string v) =>\n    a.unshift(v + "z")\n    0\n'
    expect(drawn(`${own}var s = array.new<string>()\nvar f = array.new<float>()\nf.push(close)\ns.push("a")\n${out('f.get(f.size() - 1) + str.length(s.get(0))')}`)).toEqual(drawn(out('close + 2')))
  })

  it('the names given are taken off again', () => {
    expect(asWritten('`pop__kind3` and `add__for12`, `sh__whole`, `sh__wholes`, `a.push__own`, `my__own_name`')).toBe('`pop` and `add`, `sh`, `sh`, `a.push`, `my__own_name`')
  })
})

describe('a `var` that is a literal', () => {
  it('is that literal: a length, a text pattern', () => {
    expect(drawn(`f(x) =>\n    var int n = 4\n    var m = "{0}" + "-"\n    ta.sma(x, n) + str.length(str.format(m, "ab"))\n${out('f(close)')}`)).toEqual(drawn(out('ta.sma(close, 4) + 3')))
  })
  it('⛔ not where a later line writes it, nor where it begins as the bar\'s own value', () => {
    const run = 'var a = array.new_float()\na.push(close)\n'
    expect(drawn(`${run}var int c = 0\nc += 1\n${out('c + a.last()')}`)).toEqual(drawn(out('bar_index + 1 + close')))
    expect(drawn(`var c = close\n${out('close - c')}`)).toEqual(drawn(out('close - ta.valuewhen(bar_index == 0, close, 0)')))
  })
})

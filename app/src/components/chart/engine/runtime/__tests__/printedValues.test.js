// app/src/components/chart/engine/runtime/__tests__/printedValues.test.js
//
// ─── ⭐⭐ ENGINE 135: WHAT A SCRIPT PRINTS, AND THE LIBRARY SHAPES THAT STOPPED IT ─────
//
// Every timeframe, second count and list text below is read off TradingView's own labels (`hist-check-24`, `hist-check-30`,
// NYSE:RDDT 1D); `true` / `false` / `NaN` are `hist-check-25` / `-26`, which import community libraries and stay out of the repo.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 60
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + Math.sin(i), h: 103, l: 98, c: 100 + Math.cos(i * 0.9) * 2, v: 1000 + i }))
const S = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const UP = BARS.map((b) => b.c > b.o)
const HEAD = '//@version=6\nindicator("t")\n'
const build = (body, opts = {}, head = HEAD) => buildRuntimeIr(`${head}${body}\n`, { pane: true, bars: BARS, inputs: {}, ...opts })
function run(body, opts, head) {
  const r = build(body, opts, head)
  expect(r.ok, r.ok ? '' : `${body}\n${r.refusal.guard}: ${r.refusal.message}`).toBe(true)
  const program = lowerIrProgram(r.ir)
  return execute(program, { bars: N, series: S, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}
/** 1 on every bar where the script's text is exactly `text`. */
const says = (value, text, before = '', opts) => run(`${before}plot(${value} == "${text}" ? 1 : 0)`, opts)[0].every((x) => x === 1)

const reading = (n) => JSON.parse(fs.readFileSync(path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
const label = (cap, id) => cap.objects.records.labels.find((l) => l.y === id).t
const pairs = (text) => text.split(';').filter(Boolean).map((p) => p.split('='))
const C24 = reading(24)
const C30 = reading(30)

describe('⭐⭐ timeframe texts and seconds, as TradingView spells them', () => {
  const asked = [...pairs(label(C24, 1)), ...pairs(label(C24, 2)), ...pairs(label(C30, 1))]
  it(`timeframe.from_seconds: all ${asked.length} readings`, () => {
    expect(asked.length).toBe(99)
    const before = 'string all = ""\n'
      + `for x in array.from(${asked.map(([s]) => s).join(', ')})\n    all += timeframe.from_seconds(x) + ";"\n`
    expect(says('all', `${asked.map(([, tf]) => tf).join(';')};`, before)).toBe(true)
  })
  const back = pairs(label(C24, 3))
  it(`timeframe.in_seconds of a text only known while the script runs: all ${back.length} readings, and "" is the chart's own`, () => {
    expect(back.length).toBe(31)
    const before = 'string all = ""\n'
      + `for x in array.from(${back.map(([tf]) => `"${tf}"`).join(', ')})\n    all += str.tostring(timeframe.in_seconds(x)) + ";"\n`
    expect(says('all', `${back.map(([, s]) => s).join(';')};`, before)).toBe(true)
    expect(run('plot(timeframe.in_seconds(close > open ? "15" : ""))')[0]).toEqual(UP.map((u) => (u ? 900 : 86400)))
  })
})

describe('⭐⭐ array.standardize and the text of a list', () => {
  const shown = (id) => label(C24, id).split(';').filter(Boolean)
  for (const [id, list] of [[4, '1.0, 2.0, 3.0, 4.0, 7.0'], [5, '5.0, 5.0, 5.0'], [6, '1.0, na, 3.0, 8.0'], [7, '4.0']]) {
    it(`standardize of ${list}`, () => {
      const want = shown(id)
      const out = run(`a = array.standardize(array.from(${list}))\n${want.map((_, i) => `plot(a.get(${i}))`).join('\n')}\nplot(a.size())`)
      want.forEach((w, i) => {
        if (w === 'na') expect(out[i][0]).toBeNaN()
        else expect(out[i][0]).toBeCloseTo(Number(w), 10)
      })
      expect(out[want.length][0]).toBe(want.length)
    })
  }
  it('str.tostring of a list of numbers is its elements in brackets', () => {
    expect(label(C24, 8)).toMatch(/^\[-1\.\d+(, -?\d+\.\d+){4}\]$/)
    expect(says('str.tostring(array.standardize(array.from(1, 2, 3, 4, 7)))', label(C24, 8))).toBe(true)
    expect(says('str.tostring(a)', '[1, 2.5]', 'a = array.from(1, 2.5)\n', { objectsInRun: true })).toBe(true)
  })
  it('⛔ a record and a map stop by name: TradingView was not asked how it spells one', () => {
    for (const v of ['type R\n    float x\nR a = R.new(1.0)\n', 'a = map.new<string, float>()\n']) {
      const r = build(`${v}plot(str.length(str.tostring(a)))`)
      expect(r.ok, v).toBe(false)
      expect(r.refusal.message).toMatch(/was not asked how it spells one/)
    }
  })
})

describe('⭐⭐ a bool prints true / false, wherever it comes from', () => {
  const HELD = 'bool h = close > open\nvar bool m = false\nm := close > open\n'
  const T = (v) => `plot(str.length(str.tostring(${v})))`
  for (const [name, body] of [
    ['a comparison', T('close > open')],
    ['a named bool', T('h')],
    ['a var bool', T('m')],
    ['a choice', T('h ? m : false')],
    ['a function result', `f(x) => x > open\nq = f(close)\n${T('q')}`],
    ['a function that ends in a name', `f(x) =>\n    y = x > open\n    y\n${T('f(close)')}`],
    ['one of a function\'s two results', `f(x) => [x, x > open]\n[p, q] = f(close)\n${T('q')}`],
    ['a parameter', 'f(b) => str.length(str.tostring(b))\nplot(f(close > open))'],
    ['a parameter named in the call', 'f(int z, b = true) => str.length(str.tostring(b))\nplot(f(2, b = m))'],
    ['a parameter handed on', 'g(c) => str.length(str.tostring(c))\nf(b) => g(b)\nplot(f(m))'],
    ['an element of a list', `a = array.new<bool>()\na.push(m)\nb = a.get(0)\n${T('b')}`],
    ['an element of a list made from bools', `a = array.from(m, h)\n${T('array.get(a, 0)')}`],
    ['a loop over a list', 'n = 0\nfor v in array.from(m, h)\n    n := str.length(str.tostring(v))\nplot(n)'],
    ['a record\'s field', `type R\n    bool b\nR r = R.new(m)\n${T('r.b')}`],
  ]) {
    it(name, () => {
      for (const opts of [{}, { objectsInRun: true }]) expect(run(HELD + body, opts)[0], JSON.stringify(opts)).toEqual(UP.map((u) => (u ? 4 : 5)))
    })
  }
  it('the bar before, and a blank one in v5', () => {
    expect(run(`${HELD}${T('m[1]')}`)[0].slice(1)).toEqual(UP.slice(0, -1).map((u) => (u ? 4 : 5)))
    const v5 = '//@version=5\nindicator("t")\n'
    expect(run(`var bool b = na\nif close > 1000000\n    b := true\n${T('b')}`, {}, v5)[0]).toEqual(UP.map(() => 3))
  })
  it('CONTROL: a number is still a number', () => {
    for (const body of [T('h ? 1 : 0'), 'f(b) => str.length(str.tostring(b))\nplot(f(m ? 1 : 0))', `f(x) => [x > open ? 1 : 0, x > open]\n[p, q] = f(close)\n${T('p')}`]) {
      expect(run(HELD + body)[0], body).toEqual(UP.map(() => 1))
    }
  })
  it('bool(x): a bool is itself; in v6 a number is true when it is there and not zero; in v5 a blank stays blank', () => {
    expect(run(`${HELD}plot(bool(m) ? 1 : 0)`)[0]).toEqual(UP.map(Number))
    const n = 'var float n = 0.0\nn := close > open ? na : bar_index % 2\nplot(bool(n) ? 1 : 0)'
    expect(run(n)[0]).toEqual(UP.map((u, i) => (!u && i % 2 ? 1 : 0)))
    // v5: a blank number is a blank bool, so `na()` of it is true (`hist-check-34`)
    const v5 = 'var float n = 0.0\nn := close > open ? na : bar_index % 2\nplot(na(bool(n)) ? 1 : 0)'
    expect(run(v5, {}, '//@version=5\nindicator("t")\n')[0]).toEqual(UP.map(Number))
  })
})

describe('⭐⭐ library shapes', () => {
  it('an error message this lane cannot print does not stop a script that never reaches it, and stops it where it does', () => {
    const body = (at) => `if close > ${at}\n    runtime.error(str.format("{0,choice,0#a|1#b}", close))\nplot(1)`
    expect(run(body(1000))[0].every((x) => x === 1)).toBe(true)
    expect(() => run(body(0))).toThrow(/the script stopped itself here/)
  })
  it('a name used as a call is the library\'s function even where a parameter has the same name', () => {
    const source = '// This Pine Script™ code is subject to the terms of the Mozilla Public License 2.0 at https://mozilla.org/MPL/2.0/\n'
      + '//@version=6\nlibrary("shape")\nexport half(float half) => half / 2\nexport quarter(float half) => half(half) / 2\n'
    const libraries = { 'tester/shape/1': { path: 'tester/shape/1', source, sha256: createHash('sha256').update(source, 'utf8').digest('hex'), licence: 'MPL-2.0', attribution: 'shape (test fixture)' } }
    const out = run('import tester/shape/1 as s\nplot(s.quarter(close))', { libraries })[0]
    out.forEach((x, i) => expect(x).toBeCloseTo(BARS[i].c / 4, 12))
  })
})

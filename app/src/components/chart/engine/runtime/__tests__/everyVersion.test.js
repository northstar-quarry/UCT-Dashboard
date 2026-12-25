// app/src/components/chart/engine/runtime/__tests__/everyVersion.test.js
//
// ENGINE 154: built-ins over a running value in every version of Pine, random numbers, and `ta.sar` where the settings choose.
// Read on TradingView on 2026-12-25 (NYSE:RDDT 1D from its listing): `hist-check-623` to `-633`.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { randomNotesFor } from '../../ast/pineBuiltinSources.js'
import { lexPine } from '../../ast/pine.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const BARS = walk(31, 120)
const V6 = '//@version=6\nindicator("t")\n'
const S = 'ta.sar(0.02, 0.02, 0.2)'
const column = (r, label = 'out') => Array.from(r.cols[r.built.definition.plots.find((p) => p.label === label).key], (v) => (Number.isFinite(v) ? v : null))
const out = (src, label) => {
  const r = paste(src, { bars: BARS })
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  return column(r, label)
}
const stops = (src) => { const r = paste(src, { bars: BARS }); expect(r.ok).toBe(false); return r }
const plot = (x) => `plot(${x}, title = "out")\n`

describe('the captures, every item on every bar', () => {
  it.each([
    ['623', 'version 3: 28 built-ins over a running value, six more in a function'], ['624', 'version 2: the same'],
    ['625', 'version 3: twelve calls in an `if`, in an arm and in a loop'], ['626', 'dates written with the month\'s name, and random numbers from a seed'],
    ['627', 'random numbers in blocks, loops and functions; `ta.sar` where a setting chooses'], ['628', 'version 3: old names, `sar` in a function and in a block'],
    ['629', 'version 3: candles and bars'], ['630', 'version 3: what stands right of an `and` / `or`'], ['631', 'version 5: the same'],
    ['633', 'version 1: the same, and fourteen built-ins over a running value'],
  ])('hist-check-%s, %s', (id) => {
    const { verdict } = gradeCapture(loadCapture(path.join(DIR, `hist-check-${id}-rddt-1d-2026-12-25.json`)).capture, { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
})

/** `java.util.Random` as its documentation writes it, in whole numbers. */
function* java(seed) {
  const M = 0x5DEECE66Dn
  const MASK = (1n << 48n) - 1n
  let s = (BigInt.asUintN(64, BigInt(seed)) ^ M) & MASK
  const next = (bits) => { s = (s * M + 0xBn) & MASK; return s >> BigInt(48 - bits) }
  for (;;) yield Number((next(26) << 27n) + next(27)) / 2 ** 53
}
const from = (seed, n) => { const g = java(seed); return Array.from({ length: n }, () => g.next().value) }

describe('a random number with a seed', () => {
  it.each([1, 2, 16777215, 16777216, 987654321, 2147483647, 40000000000001, -1, -16777216, -2147483648])('seed %i', (seed) => {
    expect(out(`${V6}${plot(`math.random(0, 1, ${seed})`)}`)).toEqual(from(seed, BARS.length))
  })
  it('one sequence a call and a seed: two calls do not share one, and neither do two seeds of one call', () => {
    const a = from(5, BARS.length)
    expect(out(`${V6}x = math.random(0, 1, 5)\ny = math.random(0, 1, 5)\n${plot('x == y ? x : -1')}`)).toEqual(a)
    const turn = out(`${V6}${plot('math.random(0, 1, 5 + bar_index % 2)')}`)
    expect(turn.filter((_, i) => i % 2 === 0)).toEqual(a.slice(0, 60))
    expect(turn.filter((_, i) => i % 2 === 1)).toEqual(from(6, 60))
  })
  it('version 5, and named arguments in another order', () => {
    expect(out(`//@version=5\nindicator("t")\n${plot('math.random(seed = 5, max = 3, min = 1)')}`)).toEqual(from(5, BARS.length).map((x) => 1 + 2 * x))
  })
  it('says nothing under the chart', () => { expect(randomNotesFor(`${V6}plot(math.random(0, 1, 5))`, { lexPine })).toEqual([]) })
})

describe('a random number with no seed', () => {
  const src = `${V6}a = math.random()\nb = math.random(0, 1, 0)\n${plot('a')}plot(b, title = "b")\n`
  it('stays in its limits, moves from bar to bar, is the same on every load, and no two calls agree', () => {
    const a = out(src)
    expect(out(src)).toEqual(a)
    const b = out(src, 'b')
    expect(a.every((x) => x >= 0 && x < 1)).toBe(true)
    expect(new Set([...a, ...b]).size).toBe(2 * BARS.length)
    const mean = a.reduce((s, x) => s + x, 0) / a.length
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.12)
  })
  it('the member is told, on the document the chart draws', () => {
    const notes = paste(src, { bars: BARS }).built.definition.meta.disclosures
    expect(notes.filter((n) => /gives them no seed/.test(n.note))).toHaveLength(1)
  })
  it.each([
    ['no arguments', 'math.random()'], ['a written 0', 'math.random(0, 1, 0)'], ['named', 'math.random(max = 5)'], ['one of two', 'math.random(0, 1, 7) + math.random(0, 1)'],
    ['a setting that is 0', 'math.random(0, 1, seed)'],
  ])('told of %s', (_, call) => { expect(randomNotesFor(`${V6}seed = input.int(0, "Seed")\nplot(${call})`, { lexPine })).toHaveLength(1) })
  it('a setting that is not 0 gives a seed', () => { expect(randomNotesFor(`${V6}seed = input.int(42, "Seed")\nplot(math.random(0, 1, seed))`, { lexPine })).toEqual([]) })
})

describe('`ta.sar` where the settings choose, and only there', () => {
  const ON = 'on = input.bool(true, "On")\noff = input.bool(false, "Off")\nkind = input.string("SAR", "Kind", options = ["SAR", "ATR"])\nfloat p = na\n'
  const plain = () => out(`${V6}${plot(S)}`)
  it.each([
    ['an `if`', `if on\n    p := ${S}\n`], ['its `else`', `if off\n    p := close\nelse\n    p := ${S}\n`], ['an `else if`', `if off\n    p := close\nelse if kind == "SAR"\n    p := ${S}\n`],
    ['a block in a block', `if on\n    if not off\n        p := ${S}\n`], ['a `switch`', `p := switch kind\n    "ATR" => ta.atr(14)\n    => ${S}\n`],
    ['a `switch` of tests', `p := switch\n    off => close\n    on => ${S}\n`], ['an arm', `p := on ? ${S} : na\n`], ['the other arm', `p := off ? close : on ? ${S} : na\n`],
    ['a written word', `word = "SAR"\nif word == "SAR"\n    p := ${S}\n`],
    ['a block of a function each call hands a setting', `f(k) =>\n    float o = na\n    if k == "SAR"\n        o := ${S}\n    o\np := f(kind)\n`],
  ])('%s', (_, body) => { expect(out(`${V6}${ON}${body}${plot('p')}`)).toEqual(plain()) })
  it.each([
    ['a test of the bar beside the setting', `up = close > open\nif on and up\n    p := ${S}\n`], ['a bar\'s block round the setting\'s', `if close > open\n    if on\n        p := ${S}\n`],
    ['an `else` after a bar\'s test', `if close > open\n    p := close\nelse\n    p := ${S}\n`], ['a `switch` of a bar\'s value', `p := switch int(close) % 2\n    0 => close\n    => ${S}\n`],
    ['a name the script writes again', `up = true\nif close > open\n    up := false\nif up\n    p := ${S}\n`],
    ['a function one of whose calls hands it a bar\'s value', `f(k) =>\n    float o = na\n    if k\n        o := ${S}\n    o\np := f(on) + f(close > open)\n`],
    ['a setting of the same name hidden in the block', `[on2, q] = [close > open, 1]\nif on2\n    p := ${S}\n`],
    ['an arm of a bar\'s test under a setting', `if on\n    p := close > open ? ${S} : na\n`], ['right of an `and` in version 6', `p := on and ${S} > close ? 1 : 0\n`],
  ])('⛔ %s stops by name', (_, body) => { stops(`${V6}${ON}${body}${plot('p')}`) })
})

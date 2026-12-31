// (2026-12-30) Three things a builder writes that the program lane got wrong: chance that changed on every run, a pivot in
// Pine's order, and an async compute that drew nothing without a word.
import { it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const wave = (i) => 100 + 10 * Math.sin(i / 3) + 3 * Math.sin(i / 1.3)
const BARS = Array.from({ length: 80 }, (_, i) => ({ t: 1700000000 + i * 86400, o: wave(i), h: wave(i) + 1, l: wave(i) - 1, c: wave(i), v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (body, bars = BARS, inputs = '{}') => runScript(Q, `indicator({ inputs: ${inputs}, outputs: { x: {} }, compute(bar) { ${body} } })`, { bars }).columns.x
const CHANCE = 'let s = 0; for (let k = 0; k < 3; k++) s = Math.random(); return { x: s }'

it('CF1 chance is the same on every run', () => {
  expect(run(CHANCE)).toEqual(run(CHANCE))
})
it('CF2 a bar keeps its numbers however many bars are loaded before or after it', () => {
  const all = run(CHANCE)
  expect(run(CHANCE, BARS.slice(20))).toEqual(all.slice(20))
  expect(run(CHANCE, BARS.slice(0, 50))).toEqual(all.slice(0, 50))
})
it('CF3 and it is still chance: spread over 0 to 1, different on each bar and each call', () => {
  const v = run('return { x: Math.random() }')
  expect(new Set(v).size).toBe(BARS.length)
  expect(Math.min(...v)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...v)).toBeLessThan(1)
  const mean = v.reduce((a, b) => a + b, 0) / v.length
  expect(mean).toBeGreaterThan(0.35)
  expect(mean).toBeLessThan(0.65)
  expect(run('return { x: Math.random() - Math.random() }').some((d) => d === 0)).toBe(false)
})
it('CF4 the numbers themselves (the server runs the same: tests/test_script_chance_and_forms.py)', () => {
  expect(Array.from(run('return { x: Math.random() }').slice(0, 2), (x) => +x.toFixed(12))).toEqual(FIRST_TWO)
})
const FIRST_TWO = [0.634592087008, 0.547726689838]

const OWN = "bar.set('m', bar.close - bar.open + bar.ta.sma('close', 3)); "
it('CF5 a pivot in Pine’s order is the pivot in ours: a name, a field, a value', () => {
  const name = run('return { x: bar.ta.pivothigh(4, 3, \'close\') }')
  expect(name.filter((x) => x !== null).length).toBeGreaterThan(2)
  expect(run("return { x: bar.ta.pivothigh('close', 4, 3) }")).toEqual(name)
  expect(run('return { x: bar.ta.pivothigh(bar.close, 4, 3) }')).toEqual(name)
  const own = run(`${OWN}return { x: bar.ta.pivotlow(4, 3, 'm') }`)
  expect(own.filter((x) => x !== null).length).toBeGreaterThan(2)
  expect(run(`${OWN}return { x: bar.ta.pivotlow('m', 4, 3) }`)).toEqual(own)
  expect(run("const m = bar.ta.sma('close', 3); return { x: bar.ta.pivotlow(m, 4, 3) }")).toEqual(own)
})
it('CF6 with its counts as settings, in either order', () => {
  const ins = "{ l: { type: 'int', default: 4 }, r: { type: 'int', default: 3 } }"
  const name = run("return { x: bar.ta.pivothigh(4, 3, 'close') }")
  expect(run('return { x: bar.ta.pivothigh(bar.close, bar.input.l, bar.input.r) }', BARS, ins)).toEqual(name)
  expect(run('return { x: bar.ta.pivothigh(bar.input.l, bar.input.r, bar.close) }', BARS, ins)).toEqual(name)
  expect(run('return { x: bar.ta.pivothigh(4, 3, bar.close) }')).toEqual(name)
})
it('CF7 an async compute says so', () => {
  const go = () => runScript(Q, 'indicator({ outputs: { x: {} }, async compute(bar) { return { x: 1 } } })', { bars: BARS })
  expect(go).toThrow(/compute\(bar\) is async/)
})

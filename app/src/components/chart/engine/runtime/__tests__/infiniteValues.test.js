// ⭐⭐⭐ (2026-12-27) DIVIDING BY ZERO. In Pine `x / 0`, `math.log(0)` and `math.exp(1000)` are infinite until they are drawn: a hand-written
// RSI with no down moves reads `100 - 100 / (1 + up / 0)` = 100, where we drew a gap. Read off TradingView (NYSE:RDDT 1D, `hist-check-961`
// v5, `-962` v5, `-963` v4), every plot on every bar, on the page's lane and on the bar-by-bar run; the server's lane reads the same trees
// (`tests/fixtures/ast/infinite_values_parity.json`, `tests/test_ast_infinite_parity.py`).
import { it, expect, beforeAll, afterAll, describe } from 'vitest'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { interpret } from '../../ast/interpret.js'

const at = (...p) => path.resolve(process.cwd(), '..', 'tests', 'fixtures', ...p)
const FIXTURE = at('ast', 'infinite_values_parity.json')
const files = readdirSync(at('vendor', 'harness'))
const capture = (n) => JSON.parse(readFileSync(at('vendor', 'harness', files.find((f) => f.startsWith(`hist-check-${n}-`))), 'utf8'))
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const RUN = '\nvar int seen = 0\nif close > open\n    seen += 1\nplot(seen)\n'
const PINE = { pineCompare: true, historyFromListing: true, naConditionFalse: true }
// `x ? 1 : 0` with an infinite `x` is 0 on TradingView and 1 here: a number read as a yes/no is written `x != 0` in both lanes
const KNOWN = new Set(['962 d28'])

const barsOf = (d) => d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const same = (g, w) => (w === null ? !Number.isFinite(g) : Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))
const wrongIn = (n, more) => {
  const d = capture(n)
  const bars = barsOf(d)
  const seen = new Map(d.plotValues.rows.map((r) => [r[0], r]))
  const r = paste(d.source.text + more, { bars, symbol: SYMBOL, exchangeOf: () => 'NYSE' })
  expect(r.ok, String(r.reason)).toBe(true)
  const wrong = d.study.plots.filter((p, i) => !KNOWN.has(`${n} ${p.title}`) && bars.some((b, k) => seen.has(b.t) && !same(r.plots[i][k], seen.get(b.t)[i + 1])))
  return { kind: r.built.definition.compute.kind, wrong: wrong.map((p) => p.title), of: d.study.plots.length, r, d, bars, seen }
}

beforeAll(openDoor)
afterAll(closeDoor)

describe('dividing by zero, as TradingView goes on with it', () => {
  it.each([961, 962, 963])('capture %i on the bar-by-bar run', (n) => {
    const { kind, wrong, of } = wrongIn(n, RUN)
    expect(kind).toBe('runtime')
    expect(of).toBeGreaterThan(3)
    expect(wrong).toEqual([])
  }, 60000)

  it.each([962, 963])('capture %i on the page', (n) => {
    const { kind, wrong } = wrongIn(n, '')
    expect(kind).toBe('ast')
    expect(wrong).toEqual([])
  }, 60000)

  it('an average, a sum or an extreme of a value the run keeps passes an infinite one over, as of a plain one', () => {
    const bars = barsOf(capture(963)).slice(0, 120)
    const read = (q) => paste(`//@version=5\nindicator("t")\nz = close - close\n${q}\n${['ta.sma(q, 3)', 'ta.ema(q, 3)', 'ta.highest(q, 4)', 'ta.lowest(q, 4)', 'ta.cum(q)', 'ta.rma(q, 5)', 'ta.stdev(q, 4)'].map((c) => `plot(${c})`).join('\n')}\n`, { bars, symbol: SYMBOL, exchangeOf: () => 'NYSE' })
    const kept = read('var int seen = 0\nif close > open\n    seen += 1\nvar float q = 1.0\nif seen >= 0\n    q := close > open * 1.01 ? close / z : close')
    const plain = read('q = close > open * 1.01 ? close / z : close')
    expect(kept.ok && plain.ok, `${kept.reason} ${plain.reason}`).toBe(true)
    expect(kept.built.definition.compute.kind).toBe('runtime')
    const shown = (p) => Array.from(p, (v) => (Number.isFinite(v) ? Number(v.toFixed(8)) : null))
    kept.plots.forEach((p, i) => { expect(shown(p), `plot ${i}`).toEqual(shown(plain.plots[i])); expect(shown(p).filter((v) => v !== null).length, `plot ${i}`).toBeGreaterThan(20) })
  })

  it('the trees the server reads are the ones the page writes, and answer what TradingView drew', () => {
    const { r, d, bars, seen } = wrongIn(963, '')
    const { trees, ast } = r.built.definition.compute
    const n = 290   // (the server's lane says a running value from its 250th bar)
    const cases = Object.values(trees || { value: ast }).map((tree, i) => ({ plot: d.study.plots[i].title, ast: tree, expected: bars.slice(0, n).map((b) => (seen.has(b.t) ? seen.get(b.t)[i + 1] : 'unseen')) }))
    const doc = { about: 'Captures 963 (NYSE:RDDT 1D, v4): the page lane’s trees, their bars and what TradingView drew. Written by infiniteValues.test.js with INFINITE_WRITE_FIXTURE=1.', opts: PINE, bars: bars.slice(0, n), cases }
    if (process.env.INFINITE_WRITE_FIXTURE === '1') writeFileSync(FIXTURE, JSON.stringify(doc) + '\n')
    const kept = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    expect(kept.cases).toEqual(JSON.parse(JSON.stringify(cases)))
    for (const c of kept.cases) interpret(c.ast, kept.bars, {}, undefined, undefined, kept.opts).forEach((v, i) => { if (c.expected[i] !== 'unseen') expect(same(v, c.expected[i]), `${c.plot} bar ${i}`).toBe(true) })
  }, 60000)

  it('a formula of our own keeps its rule: an infinite value is no value', () => {
    const bars = barsOf(capture(963)).slice(0, 5)
    const close = { type: 'series', name: 'close' }
    const inf = { type: 'op', name: '/', args: [close, { type: 'op', name: '-', args: [close, close] }] }
    const capped = { type: 'call', name: 'min', args: [{ type: 'num', value: 5 }, inf] }
    expect([...interpret(capped, bars, {})].every(Number.isNaN)).toBe(true)
    expect([...interpret(capped, bars, {}, undefined, undefined, PINE)]).toEqual([5, 5, 5, 5, 5])
  })
})

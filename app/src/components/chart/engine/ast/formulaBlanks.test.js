// ⭐⭐ (2026-12-12) FOUR FORMULAS THAT DREW NOTHING WHERE THEIR VALUES ARE KNOWN (canaries stats_table-008, multi_timeframe-008 and
// -029). Expected values are worked out here by hand, bar by bar, over synthetic bars. THE SHARED FIXTURE
// `tests/fixtures/ast/formula_blanks.json` is written here (FORMULA_BLANKS_WRITE=1) and read by tests/test_formula_blanks.py: the
// Python lane must answer the same.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { interpret } from './interpret'
import { dailyReadSupplyFor } from '../dailyReadSupply'
import { frameKey } from '../mtfProjection'
import { SOURCE_STATUS } from '../secondaryBars'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/ast/formula_blanks.json')
const N = (value) => ({ type: 'num', value })
const S = (name) => ({ type: 'series', name })
const op = (name, ...args) => ({ type: 'op', name, args })
const call = (name, ...args) => ({ type: 'call', name, args })
const BARS = Array.from({ length: 160 }, (_, i) => {
  const c = Math.round((100 + 10 * Math.sin(i / 7) + i / 10) * 100) / 100
  return { t: new Date(Date.UTC(2023, 0, 6) + i * 7 * 86400000).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const NEWHIGH = op('>=', S('high'), call('highest', S('high'), N(10)))
// the close of the last bar at a 10-bar high, else the lowest close since: 30 bars of memory
const LOW = call('accum', S('close'), op('?:', NEWHIGH, S('close'), call('min', S('self'), S('close'))), N(30))
const SINCE_HIGH = call('cumSince', N(1), NEWHIGH)
const high10 = (i) => i >= 9 && BARS[i].h >= Math.max(...BARS.slice(i - 9, i + 1).map((b) => b.h))
const since = (event) => { let n = null; return BARS.map((_, i) => { if (event(i)) n = 1; else if (n !== null) n += 1; return n }) }
const lowAt = (i) => {
  if (i < 30) return null
  let s = BARS[i - 30].c
  for (let j = i - 29; j <= i; j++) s = j >= 9 && high10(j) ? BARS[j].c : j < 9 ? NaN : Math.min(s, BARS[j].c)
  return s
}
const CASES = [
  { name: 'days since a condition that holds a running value', tf: 'W', tree: call('cumSince', N(1), op('<=', S('close'), LOW)),
    want: since((i) => i >= 30 && !Number.isNaN(lowAt(i)) && BARS[i].c <= lowAt(i)) },
  { name: 'the longest wait so far', tf: 'W', tree: call('cummax', op('-', SINCE_HIGH, N(1))),
    want: (() => { let m = null; return since(high10).map((v) => { if (v !== null) m = Math.max(m ?? -Infinity, v - 1); return m }) })() },
  { name: 'the chart\'s own week is the bar before', tf: 'W', tree: { type: 'tf', value: 'W', args: [op('*', S('close'), N(2))] },
    want: BARS.map((_, i) => (i ? BARS[i - 1].c * 2 : null)) },
]
const run = ({ tree, tf }, over = {}) => Array.from(interpret(tree, BARS, {}, undefined, undefined, { tf, newestBarIsForming: false, ...over }), (v) => (Number.isNaN(v) ? null : v))
const TEXT = `${JSON.stringify({ _about: 'WRITTEN by app/src/components/chart/engine/ast/formulaBlanks.test.js (FORMULA_BLANKS_WRITE=1).', bars: BARS, cases: CASES }, null, 1)}\n`
if (process.env.FORMULA_BLANKS_WRITE === '1') fs.writeFileSync(FILE, TEXT)

describe('a formula whose values are known draws them', () => {
  it('the shared fixture is this file\'s', () => { expect(fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(TEXT) })
  it.each(CASES)('⭐ $name', (c) => {
    const got = run(c)
    const first = c.want.findIndex((v) => v !== null)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(60)
    for (let i = 0; i < BARS.length; i++) if (got[i] !== null) expect(got[i], `bar ${i}`).toBeCloseTo(c.want[i], 9)
    // known from its first event on, but for the bars a condition's own window still has to fill
    const drawn = got.findIndex((v) => v !== null)
    expect(drawn).toBeGreaterThanOrEqual(first)
    expect(drawn).toBeLessThan(first + 45)
    expect(got.slice(drawn).every((v) => v !== null)).toBe(true)
  })
  it('⛔ CONTROL: a running TOTAL over the same count keeps what it missed, and stays blank', () => {
    expect(run({ tree: call('cum', SINCE_HIGH), tf: 'W' }).every((v) => v === null)).toBe(true)
  })
  it('⛔ CONTROL: a day read on a weekly chart, and a week inside a month chart, are still refused', () => {
    expect(() => run({ tree: { type: 'tf', value: 'W', args: [S('close')] }, tf: 'M' })).toThrow(/not above/)
    expect(() => run({ tree: { type: 'tf_live', value: 'W', args: [S('close')] }, tf: 'W' })).toThrow(/not above/)
  })
})

describe('a daily read of the chart\'s own symbol, named', () => {
  const tf = (x) => ({ type: 'tf', value: 'D', args: [x] })
  const sym = (t) => ({ type: 'sym', value: t, args: [S('close')] })
  const defOf = (tree) => ({ id: 'u_x', compute: { kind: 'ast', fn: 'x', trees: { v: tree } }, plots: [{ key: 'v' }] })
  const days = ['2026-12-07', '2026-12-08', '2026-12-09'].map((t, i) => ({ t, o: 1, h: 2, l: 0, c: 10 + i, v: 1 }))
  const entry = { status: SOURCE_STATUS.AVAILABLE, bars: days, newestBarIsForming: false }
  const given = (tree) => dailyReadSupplyFor(defOf(tree), new Map([[frameKey('D', 'SPY'), entry]]), 'SPY', '5', {}).frame.symbols
  it('⭐ "SPY" on a SPY chart is handed the daily bars in hand', () => {
    expect(given(tf(sym('SPY')))).toEqual({ SPY: days })
  })
  it('CONTROL: a daily read that names nobody is handed none', () => { expect(given(tf(S('close')))).toEqual({}) })
})

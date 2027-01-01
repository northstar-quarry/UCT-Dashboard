// ⭐⭐ (2026-12-31) ANOTHER SYMBOL, k CLOSED PERIODS BACK: `bar.symbol(ticker, src, tf, k)`, as `bar.tf(code, src, k)` reads the
// chart's own. Equal to the formula lane's own read on every bar; with no timeframe, k of the chart's bars back.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree } from './jsLane/scriptReads.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs) => ({ id: 'u_symback', name: 'js', version: 1, outputs: outputs.map((key) => ({ key, type: 'line' })),
  compute: { kind: 'script', fn: 'script:u_symback', rev: 1, source, symbols: ['SPY'], timeframes: ['D'] } })
const formula = (tree, id) => ({ schemaVersion: 1, id, version: 1, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree },
  meta: { name: id }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [], plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] })

const DAYS = []
for (let d = Date.UTC(2025, 0, 2); DAYS.length < 303; d += 86400000) if (![0, 6].includes(new Date(d).getUTCDay())) DAYS.push(new Date(d).toISOString().slice(0, 10))
const daily = (base) => DAYS.map((t, j) => ({ t, o: base + j, h: base + 3 + j, l: base - 2 + j, c: base + 1 + j, v: 5000 + j }))
const SPY = daily(500)
const five = (base) => DAYS.slice(-3).flatMap((d, q) => Array.from({ length: 60 }, (_, k) => {
  const c = base + (q * 60 + k) / 100
  return { t: Date.parse(`${d}T15:00:00Z`) / 1000 + k * 300, o: c, h: c + 0.5, l: c - 0.5, c, v: 1000 }
}))
const FIVE = five(200), SPY5 = five(700)
const FRAMES = new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: daily(100), newestBarIsForming: false }],
  [frameKey('D', 'SPY'), { status: SOURCE_STATUS.AVAILABLE, bars: SPY, newestBarIsForming: false }]])
const ctxOf = (def) => {
  const supply = dailyReadSupplyFor(def, FRAMES, 'AAPL', '5', {})
  return { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => 'NYSE', extended: true,
    secondary: new Map([['SPY', { status: 'available', bars: SPY5 }]]), ...(supply && supply.frame ? { dailyFrame: supply.frame } : {}) }
}
const run = (body, outs) => { const d = script(`indicator({ symbols: ['SPY'], timeframes: ['D'], outputs: { ${outs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })`, outs); return computeFor(d, FIVE, {}, ctxOf(d)) }

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.symbol(ticker, src, tf, k)', () => {
  it('⭐⭐ a year back on a 5 minute chart, equal to the formula lane bar for bar', () => {
    const cols = run("return { a: bar.symbol('SPY', 'close', 'D'), b: bar.symbol('SPY', 'close', 'D', 1), y: bar.symbol('SPY', 'close', 'D', 251) }", ['a', 'b', 'y'])
    expect(columnErrors(cols)).toEqual({})
    for (const [key, k] of [['a', 0], ['b', 1], ['y', 251]]) {
      const f = formula(readTree('SPY', 'D', 'close', k), `u_sb${k}`)
      const ref = vals(computeFor(f, FIVE, {}, ctxOf(f)).v)
      expect(ref.every((v) => v !== null), key).toBe(true)
      expect(vals(cols[key]), key).toEqual(ref)
    }
    expect(vals(cols.a)[0]).toBe(SPY[299].c)
    expect(vals(cols.y)[0]).toBe(SPY[48].c)
  })
  it('with no timeframe, k counts this chart\'s bars, and nothing before the first', () => {
    const cols = run("return { a: bar.symbol('SPY', 'close'), b: bar.symbol('SPY', 'close', undefined, 3) }", ['a', 'b'])
    expect(columnErrors(cols)).toEqual({})
    const a = vals(cols.a), b = vals(cols.b)
    expect(a[0]).toBe(SPY5[0].c)
    expect(b).toEqual([null, null, null, ...a.slice(0, -3)])
  })
  it('⛔ a count that is not a whole number from 0 to the bound is refused by name', () => {
    for (const k of ['-1', '1.5', String(CROSS.scriptReadBackMax + 1), "'2'"]) {
      resetScriptColumns()
      expect(columnErrors(run(`return { a: bar.symbol('SPY', 'close', 'D', ${k}) }`, ['a'])).a).toMatchObject({ guard: 'script:tf-back' })
    }
  })
})

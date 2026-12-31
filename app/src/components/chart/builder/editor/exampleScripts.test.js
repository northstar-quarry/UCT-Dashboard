// (2026-12-30) Every example program runs in the real sandbox and shows what its line says it shows. The numbers are
// worked out a second time here, from the bars.
import { describe, it, expect, beforeAll } from 'vitest'
import { EXAMPLE_SCRIPTS } from './exampleScripts'
import { unknownFieldNotes } from './jsUnknownFields'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import '../../engine/jsLane/install.js'

let seed = 7
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const BARS = []
for (let i = 0, c = 100; i < 420; i++) {
  const o = c
  c = Math.max(5, c * (1 + (rnd() - 0.49) * 0.05))
  BARS.push({ t: 1700000000 + i * 86400, o, h: Math.max(o, c) * 1.004, l: Math.min(o, c) * 0.996, c, v: Math.round(1e6 * (0.5 + rnd() * (i % 40 === 0 ? 6 : 1))) })
}
const C = BARS.map((b) => b.c)
const OTHER = BARS.map((_, i) => 300 + i * 0.1)
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length
const last = (a) => a[a.length - 1]
let Q
beforeAll(async () => { Q = await loadSandbox() })
const ran = {}
const asked = new Set()      // every other-symbol read the programs made
const run = (id, inputs, ticker = 'AAPL') => {
  if (!inputs && ran[id]) return ran[id]
  const r = runScript(Q, EXAMPLE_SCRIPTS.find((x) => x.id === id).source, { bars: BARS, inputs, ticker,
    reads: { symbols: ['SPY', 'QQQ'], timeframes: [], read: (key) => { asked.add(String(key)); return { v: ticker !== 'SPY' ? OTHER : /SPY/.test(String(key)) ? C : OTHER.map(() => 600) } } } })
  if (!inputs) ran[id] = r
  return r
}
const kinds = (r, kind) => r.drawings.filter((d) => d.kind === kind)
const cellsOf = (r) => { const m = {}; for (const c of kinds(r, 'table')[0].cells) (m[c.row] || (m[c.row] = {}))[c.col] = c.props; return m }

describe('every example', () => {
  it('EX1 has a name, a line on what it shows, and an id of its own', () => {
    expect(EXAMPLE_SCRIPTS.length).toBeGreaterThanOrEqual(10)
    expect(new Set(EXAMPLE_SCRIPTS.map((x) => x.id)).size).toBe(EXAMPLE_SCRIPTS.length)
    for (const x of EXAMPLE_SCRIPTS) { expect(x.name).toBeTruthy(); expect(x.shows).toMatch(/\.$/) }
  })
  it.each(EXAMPLE_SCRIPTS.map((x) => [x.id, x]))('EX2 %s runs, draws something, and reads no field that is not there', (id, x) => {
    const r = run(id)
    const drew = r.drawings.length > 0 || Object.values(r.columns).some((col) => Array.from(col).some((v) => v !== null && v !== 0))
    expect(drew).toBe(true)
    expect(unknownFieldNotes(x.source)).toEqual([])
  })
  it('EX3 a dashboard’s, a results table’s and a label’s words are all real values', () => {
    for (const { id } of EXAMPLE_SCRIPTS) expect(JSON.stringify(run(id).drawings)).not.toMatch(/undefined|NaN/)
  })
})

describe('what each shows', () => {
  it('EX4 dashboard: the change over the bars it says, beside the same bars drawn small', () => {
    const rows = cellsOf(run('dashboard'))
    expect(rows[0][0].text).toBe('Last 40 bars')
    const own = C.slice(-40), pct = (last(own) / own[0] - 1) * 100
    expect(rows[1][2].text).toBe(`${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`)
    expect(rows[1][1].spark.values.map((v) => +v.toFixed(6))).toEqual(own.map((v) => +v.toFixed(6)))
    const hi = Math.max(...BARS.slice(-252).map((b) => b.h)), lo = Math.min(...BARS.slice(-252).map((b) => b.l))
    expect(rows[4][1].meter.at).toBeCloseTo((last(C) - lo) / (hi - lo), 6)
  })
  it('EX5 heatmap: a row is green exactly where price is at or above that row’s average', () => {
    const r = run('heatmap')
    let e = null, seen = 0
    const k = 2 / 11, green = 0x9aa626, red = 0x5053ef   // a colour column holds blue, green, red
    for (let i = 0; i < C.length; i++) {
      if (i === 9) e = mean(C.slice(0, 10)); else if (i > 9) e = C[i] * k + e * (1 - k)
      const colour = r.columns.row0__color[i]
      if (i < 9) { expect(Number.isFinite(colour)).toBe(false); continue }
      expect(colour % 16777216).toBe(C[i] >= e ? green : red)
      seen += 1
    }
    expect(seen).toBe(C.length - 9)
  })
  it('EX6 projection: the band starts at the last close, runs the bars asked for, and holds the middle path', () => {
    const band = kinds(run('projection'), 'polyline').find((d) => d.props.points.length > 21).props.points
    const mid = kinds(run('projection'), 'polyline').find((d) => d.props.points.length === 21).props.points
    const xy = (p) => (Array.isArray(p) ? p : [p.x ?? p.index, p.y ?? p.price])
    expect(xy(mid[0])[1]).toBeCloseTo(last(C), 6)
    expect(xy(last(mid))[0]).toBe(BARS.length - 1 + 20)
    const high = band.slice(0, 21).map(xy), low = band.slice(21).reverse().map(xy)
    mid.map(xy).forEach(([, y], i) => { expect(y).toBeLessThanOrEqual(high[i][1] + 1e-9); expect(y).toBeGreaterThanOrEqual(low[i][1] - 1e-9) })
  })
  it('EX7 levels: no line still open has a later close beyond it', () => {
    const r = run('levels')
    const open = kinds(r, 'line').filter((d) => d.at === BARS.length - 1 && d.props.style !== 'dotted')
    expect(open.length).toBe(last(Array.from(r.columns.open)))
    expect(open.length).toBeGreaterThan(0)
    for (const d of open) {
      const price = d.props.y1, up = String(d.id).startsWith('high')
      for (let i = d.born; i < BARS.length; i++) expect(up ? C[i] <= price : C[i] >= price).toBe(true)
    }
  })
  it('EX8 against another symbol: the ratio and its average', () => {
    const r = run('relative'), ratio = C.map((c, i) => c / OTHER[i])
    expect(last(Array.from(r.columns.ratio))).toBeCloseTo(last(ratio), 9)
    expect(last(Array.from(r.columns.average))).toBeCloseTo(mean(ratio.slice(-50)), 9)
  })
  it('EX11 on the symbol it compares with, neither example compares it with itself', () => {
    const r = run('relative', {}, 'SPY'), ratio = Array.from(r.columns.ratio)
    expect(last(ratio)).toBeCloseTo(last(C) / 600, 9)
    expect([...asked].some((k) => /SPY/.test(k)) && [...asked].some((k) => /QQQ/.test(k)), 'the reads name their symbol').toBe(true)
    expect(Object.values(cellsOf(run('dashboard', {}, 'SPY'))).map((row) => row[0].text).filter((t) => t === 'SPY' || t === 'QQQ')).toEqual(['SPY', 'QQQ'])
    expect(Object.values(cellsOf(run('dashboard'))).map((row) => row[0].text).slice(-2)).toEqual(['SPY', 'QQQ'])
  })
  it('EX12 set by clicking: the average starts at the day set, and the target is nothing until it has a price', () => {
    const dayOf = (i) => new Date(BARS[i].t * 1000).toISOString().slice(0, 10)
    const from = (k) => {
      let v = 0, pv = 0, sq = 0
      for (const b of BARS.slice(k)) { const p = (b.h + b.l + b.c) / 3; v += b.v; pv += p * b.v; sq += p * p * b.v }
      const at = pv / v
      return [at, at + Math.sqrt(sq / v - at * at)]
    }
    const all = run('placed').columns, target = (Math.max(...C.slice(300)) + Math.min(...C.slice(300))) / 2
    expect(last(Array.from(all.vwap))).toBeCloseTo(from(0)[0], 6)
    expect(Array.from(all.target).some(Number.isFinite), 'no target before it is placed').toBe(false)
    const set = run('placed', { start: dayOf(300), target }).columns
    expect(Array.from(set.vwap).findIndex(Number.isFinite)).toBe(300)
    expect(last(Array.from(set.vwap))).toBeCloseTo(from(300)[0], 6)
    expect(last(Array.from(set.upper))).toBeCloseTo(from(300)[1], 6)
    const first = BARS.findIndex((b, i) => i >= 300 && b.l <= target && b.h >= target)
    expect(Array.from(set.reached).flatMap((v, i) => (v ? [i] : []))).toEqual([first])
    expect(last(Array.from(set.left))).toBeCloseTo((target / last(C) - 1) * 100, 6)
  })
  it('EX13 the trade planner: shares from the risk and capped by the largest position, reward in risks, long or short', () => {
    const table = (inputs) => Object.values(cellsOf(run('trade-plan', inputs))).map((r) => Object.values(r).map((c) => c.text))
    expect(table()).toEqual([['Set Entry and Stop on the chart']])
    expect(table({ entry: 100, target: 110 }), 'no stop, no size').toEqual([['Set Entry and Stop on the chart']])
    // 1% of 100,000 over 5 a share is 200 shares: 20,000, inside the 25% cap
    expect(table({ entry: 100, stop: 95, target: 110 })).toEqual([['Shares', '200'], ['Cost', '$20,000'], ['Risk', '$1,000 (5.0%)'], ['Reward', '2.0 R']])
    // 1 a share asks for 1,000 shares: the cap leaves 250
    expect(table({ entry: 100, stop: 99 })).toEqual([['Shares', '250'], ['Cost', '$25,000'], ['Risk', '$250 (1.0%)']])
    expect(table({ entry: 100, stop: 105, target: 90 })[3]).toEqual(['Reward', '2.0 R'])
    expect(table({ entry: 100, stop: 95, target: 90 })[3]).toEqual(['Reward', '-2.0 R'])
    expect(table({ entry: 100, stop: 100 })).toEqual([['Set Entry and Stop on the chart']])
  })
  it('EX9 a rule, tested: the table counts the sells marked on the chart', () => {
    const r = run('tested-rule', { fast: 5, slow: 12 }), rows = cellsOf(r)
    const results = Array.from(r.columns.result).filter((v) => Number.isFinite(v))
    expect(results.length).toBeGreaterThan(5)
    expect(rows[0][1].text).toBe(String(results.length))
    expect(rows[1][1].text).toBe(`${(100 * results.filter((v) => v > 0).length / results.length).toFixed(0)}%`)
    expect(rows[2][1].text).toBe(`${mean(results).toFixed(2)}%`)
    expect(rows[3][1].spark.values.map((v) => +v.toFixed(6))).toEqual(results.slice(-40).map((v) => +v.toFixed(6)))
  })
  it('EX10 volume: marked on the bars at twice the average, and each mark says so in its alert', () => {
    const r = run('message-alert'), v = BARS.map((b) => b.v)
    const want = v.map((x, i) => (i >= 49 && x / mean(v.slice(i - 49, i + 1)) >= 2 ? 1 : 0))
    expect(Array.from(r.columns.big)).toEqual(want)
    expect(want.filter(Boolean).length).toBeGreaterThan(2)
  })
})

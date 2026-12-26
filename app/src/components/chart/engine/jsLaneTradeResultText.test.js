// ⭐⭐ (2026-12-21, capability N535, 7 of 12 gradings) A TRADE'S RESULT READS AS A SIGNED PERCENT. On an exit marker it was
// the bare value ("0", "0.17", "-0.54": no % sign, no + on a win, a small result read as 0), and a stats table showed max
// drawdown with a plus sign. One house format: `bar.fmt(v, 'signedPct')` for a label, `format: 'signedPercent'` on the
// value output a marker's text names, and a drawdown row that never takes a plus.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { markersFor, percentText } from './markerPrimitive'
import { chipValueText } from './readout'
import TABLE from './jsLane/helperTable.json'
import './jsLane/install.js'

const BARS = Array.from({ length: 12 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100 + i, v: 1000 + i }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (src) => runScript(Q, src, { bars: BARS })
const cells = (r) => {
  const rows = []
  for (const c of r.drawings[0].cells) (rows[c.row] = rows[c.row] || [])[c.col] = c.props
  return rows
}

describe('bar.fmt writes a number as the table would', () => {
  const said = (list) => cells(run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
    if (bar.isLast) bar.table('t', null, ${list}.map(([v, f]) => [String(v), bar.fmt(v, f)]))
    return { x: 1 } } })`)).map((r) => r[1].text)
  it('THE CASE: a result is a signed percent, and one that rounds to nothing is 0.00%', () => {
    expect(said(`[[0.17, 'signedPct'], [-0.54, 'signedPct'], [0.004, 'signedPct'], [-0.004, 'signedPct'], [0, 'signedPct'], [12, 'signedPct']]`))
      .toEqual(['+0.17%', '-0.54%', '0.00%', '0.00%', '0.00%', '+12.00%'])
  })
  it('the other formats are the table\'s own, and a value there is none of reads n/a', () => {
    expect(said(`[[4.031, 'pct'], [-0.004, 'pct'], [1234.5, 'price'], [1234567, 'big'], [41.6, 'shares'], [null, 'signedPct'], [NaN, 'pct']]`))
      .toEqual(['4.03%', '0.00%', '1,234.50', '1.23M', '42', 'n/a', 'n/a'])
  })
  it('⭐ (2026-12-25) money: whole dollars from 1,000 up, cents below, the sign before the $', () => {
    expect(said(`[[32010.4, 'money'], [-1250, 'money'], [1000, 'money'], [999.996, 'money'], [999.99, 'money'], [12.5, 'money'], [-0.5, 'money'], [-0.004, 'money'], [0, 'money'], [1234567, 'money'], [null, 'money'], [NaN, 'money']]`))
      .toEqual(['$32,010', '-$1,250', '$1,000', '$1,000', '$999.99', '$12.50', '-$0.50', '$0.00', '$0.00', '$1,234,567', 'n/a', 'n/a'])
  })
  it('CONTROL: an unknown format is refused by name, and a script\'s own `fmt` keeps its own', () => {
    let code = null
    try { run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) { bar.fmt(1, 'dollars'); return { x: 1 } } })`) } catch (e) { code = e instanceof ScriptLaneError ? e.code : String(e) }
    expect(code).toBe('script:object')
    const own = run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) { bar.fmt = (v) => v * 2; return { x: bar.fmt(4) } } })`)
    expect(own.columns.x[0]).toBe(8)
    expect(Object.keys(TABLE.gated)).toContain('fmt')
    expect(TABLE.gated.fmt.say).toContain("format: 'signedPercent'")
    expect(TABLE.gated.fmt.when).toBe(TABLE.gated['trade.enter'].when)   // told with bar.trade, to no other ask
  })
})

describe('a drawdown row never takes a plus sign', () => {
  const rowsOf = (list) => cells(run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
    if (bar.isLast) bar.rows('s', null, ${list})
    return { x: 1 } } })`))
  it('THE CASE: Max drawdown under signedPct reads as a size, in the value colour', () => {
    const [dd, ret] = rowsOf(`[['Max drawdown', 0.62, 'signedPct'], ['Total return', 0.62, 'signedPct']]`)
    expect(dd[1].text).toBe('0.62%')
    expect(ret[1].text).toBe('+0.62%')
    expect(dd[1].text_color).not.toBe(ret[1].text_color)      // the win colour is the result's alone
    expect(rowsOf(`[['Max draw-down %', 3, 'signedPct'], ['Draw down', 3, 'signedPct']]`).map((r) => r[1].text)).toEqual(['3.00%', '3.00%'])
  })
  it('CONTROL: every other signedPct row keeps its sign, and a drawdown under pct is as it was', () => {
    expect(rowsOf(`[['Avg trade', 0.09, 'signedPct'], ['Avg loss', -0.2, 'signedPct'], ['Max drawdown', 2.44, 'pct']]`).map((r) => r[1].text))
      .toEqual(['+0.09%', '-0.20%', '2.44%'])
  })
})

describe('a marker\'s text from a percent output', () => {
  const markerOf = (res, id) => {
    const src = `indicator({ name: 'M', outputs: { out: { type: 'marker', position: 'above', shape: 'circle', text: 'res' }, res: ${res} },
      compute(bar) { return { out: bar.index % 3 === 0, res: bar.index % 3 === 0 ? 0.17 : null } } })`
    const def = definitionFromScript({ source: src }, run(src).meta, { id })
    expect(validateDefinition(def).errors || []).toEqual([])
    return def.plots.find((p) => p.key === 'out').marker
  }
  const texts = (marker) => markersFor({ column: [1, 1, 1, 1, 1], times: [1, 2, 3, 4, 5], color: '#fff', marker,
    textColumn: [0.17, -0.54, 0.004, -0.004, 12.5] }).map((m) => m.text)
  it('THE CASE: a result output (format signedPercent) is written with its sign and its %', () => {
    const m = markerOf(`{ type: 'value', label: 'Result', format: 'signedPercent' }`, 'u_jstr000001')
    expect(m).toMatchObject({ textFrom: 'res', textFormat: 'signedPct' })
    expect(texts(m)).toEqual(['+0.17%', '-0.54%', '0.00%', '0.00%', '+12.50%'])
  })
  it('a percent output, declared or only labelled as one, is written with its %', () => {
    const declared = markerOf(`{ type: 'value', label: 'Gap', format: 'percent' }`, 'u_jstr000002')
    const labelled = markerOf(`{ type: 'value', label: 'Result %' }`, 'u_jstr000003')
    expect(declared.textFormat).toBe('pct')
    expect(labelled.textFormat).toBe('pct')
    expect(texts(labelled)).toEqual(['0.17%', '-0.54%', '0.00%', '0.00%', '12.50%'])
  })
  // (2026-12-22) the contract's sentence "A percent output holds 25 for 25%, never 0.25": the chart writes the number it is
  // handed, on a marker and in the legend alike, so a fraction reads as a fraction of one percent
  it('a percent output HOLDS the percent number: 25 is written 25.00%, and 0.25 is written 0.25%', () => {
    const m = markerOf(`{ type: 'value', label: 'Gap', format: 'percent' }`, 'u_jstr000007')
    const said = (v) => markersFor({ column: [1], times: [1], color: '#fff', marker: m, textColumn: [v] })[0].text
    expect([said(25), said(0.25)]).toEqual(['25.00%', '0.25%'])
    expect([25, 0.25].map((value) => chipValueText({ value, percent: true }))).toEqual(['25.00%', '0.25%'])
  })
  it('CONTROL: any other output is written compactly as before, fixed text first', () => {
    const plain = markerOf(`{ type: 'value', label: 'Volume' }`, 'u_jstr000004')
    expect(plain.textFormat).toBeUndefined()
    expect(texts(plain)).toEqual(['0.17', '-0.54', '0', '0', '12.5'])
    expect(markerOf(`{ type: 'value', label: 'Volume', format: 'volume' }`, 'u_jstr000005').textFormat).toBeUndefined()
    expect(markerOf(`{ type: 'value', label: 'Stoch %K' }`, 'u_jstr000006').textFormat).toBeUndefined()
    expect(texts({ shape: 'circle', text: 'Out', textFormat: 'signedPct' })[0]).toBe('Out +0.17%')
    expect(texts({ shape: 'circle', textFormat: 'nonsense' })[0]).toBe('0.17')
    expect([percentText(NaN), percentText(-3, true), percentText(3)]).toEqual(['', '-3.00%', '3.00%'])
  })
  it('the sign travels from the sandbox: the output is a percent, marked signed', () => {
    const src = `indicator({ outputs: { r: { type: 'value', format: 'signedPercent' }, p: { type: 'value', format: 'percent' } }, compute() { return { r: 1, p: 1 } } })`
    const meta = run(src).meta.outputs
    expect(meta.r).toMatchObject({ format: 'percent', signed: true })
    expect(meta.p.format).toBe('percent')
    expect(meta.p.signed).toBeUndefined()
  })
})

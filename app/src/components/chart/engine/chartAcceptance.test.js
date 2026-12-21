// ⭐⭐ (2026-12-20, plan Pillar 7b C4) the chart acceptance check, one finding at a time, each with a clean CONTROL.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { chartAcceptance, acceptanceViews, FINDING } from './chartAcceptance.js'
import './jsLane/install.js'

// 400 daily bars of a gently rising, wiggling price (100 .. ~180)
const BARS = Array.from({ length: 400 }, (_, i) => {
  const c = 100 + i * 0.2 + 3 * Math.sin(i / 5)
  return { t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const D0 = Date.UTC(2025, 0, 1)
const CTX = { tf: 'D', sym: 'TEST', symbol: { ticker: 'TEST', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null }

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

let n = 0
async function def(source, checkBars = BARS) {
  const ok = await checkJs(source, { bars: checkBars })
  expect(ok.ok, JSON.stringify(ok).slice(0, 400)).toBe(true)
  n += 1
  return definitionFromScript({ source }, ok.meta, { id: `u_acc${n}` })
}
const run = (d, views, o = {}) => chartAcceptance(d, BARS, views, { computeFor, ctx: CTX, ...o })
const codes = (r) => r.findings.map((f) => `${f.code}${f.plot ? `:${f.plot}` : ''}`).sort()

describe('the chart acceptance check', () => {
  it('CONTROL: an ordinary moving average on price is clean at every view', async () => {
    const d = await def("indicator({ pane: 'price', outputs: { m: {} }, compute(bar) { return { m: bar.ta.sma('close', 20) } } })")
    const r = run(d)
    expect(r.byView).toHaveLength(3)
    expect(codes(r)).toEqual([])
  })

  it('scale:clipped: a price-pane series the scale does not fit, drawn far from the candles, read on its own pane', async () => {
    const far = await def("indicator({ pane: 'price', outputs: { m: {} }, compute(bar) { return { m: bar.close * 3 } } })")
    const r = run(far, acceptanceViews(BARS)[0])
    // (whether a script on price joins the autoscale is placement.js's one rule: when it does, nothing is clipped)
    const joins = (await import('./placement.js')).joinsPriceScaleOf(far)
    expect(codes(r)).toEqual(joins ? [] : [`${FINDING.CLIPPED}:m`])
    // CONTROL: the same values on a pane of their own are autoscaled there, never clipped
    const own = await def("indicator({ pane: 'own', outputs: { m: {} }, compute(bar) { return { m: bar.close * 3 } } })")
    expect(codes(run(own, acceptanceViews(BARS)[0]))).toEqual([])
  })

  it('empty:stretch: a series that goes blank for a long run inside the view', async () => {
    const d = await def("indicator({ pane: 'own', outputs: { m: {} }, compute(bar) { const d = (bar.time - D0) / 864e5; return { m: d > 300 && d < 370 ? null : bar.close } } })".replaceAll('D0', String(D0)))
    const r = run(d, { from: 200, to: 399, height: 600 })
    expect(r.findings).toEqual([expect.objectContaining({ code: FINDING.EMPTY, plot: 'm', count: 69 })])
    // CONTROL: a series that has not started yet is not blank (its warm-up), and a short gap is a gap
    const late = await def("indicator({ pane: 'own', outputs: { m: {} }, compute(bar) { const d = Math.round((bar.time - D0) / 864e5); return { m: d < 250 || d % 50 === 0 ? null : bar.close } } })".replaceAll('D0', String(D0)))
    expect(codes(run(late, { from: 200, to: 399, height: 600 }))).toEqual([])
  })

  it('value:history: newest values that change when older bars load (a running total), never a moving average', async () => {
    const d = await def("indicator({ pane: 'own', outputs: { t: {} }, compute(bar) { const s = (bar.past('t', 1) || 0) + bar.close; bar.set('t', s); return { t: s } } })")
    const r = run(d, acceptanceViews(BARS)[0])
    expect(r.findings).toEqual([expect.objectContaining({ code: FINDING.HISTORY, plot: 't' })])
    // CONTROL (the first test): an SMA's newest values are the same whatever history is loaded
  })

  it('label:overlap: two labels at one bar and one price print on top of each other; labels above a bar are spread by the chart', async () => {
    const d = await def("indicator({ pane: 'price', outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.label('e', bar.index, bar.close, 'Entry 100.00', { style: 'none' }); bar.label('s', bar.index, bar.close, 'Stop 99.90', { style: 'none' }) } return { c: null } } })")
    const r = run(d, acceptanceViews(BARS)[0])
    expect(r.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: FINDING.OVERLAP, count: 1 })]))
    // CONTROL: the same two labels above the bar (label_down) are moved apart by the chart's own spreading
    const spread = await def("indicator({ pane: 'price', outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.label('a', bar.index, bar.high, 'A', { style: 'down', color: '#2962FF' }); bar.label('b', bar.index, bar.high, 'B', { style: 'down', color: '#2962FF' }) } return { c: null } } })")
    expect(codes(run(spread, acceptanceViews(BARS)[0])).filter((c) => c.startsWith(FINDING.OVERLAP))).toEqual([])
  })

  it('label:overlap reads the chart\'s own label geometry: text-only lines stacked a text step apart are clean (Deepvue 23)', async () => {
    const stack = (gap) => def(`indicator({ pane: 'price', outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.label('p', bar.index, bar.high, '$208.93', { style: 'none', color: '#00000000', size: 9, offsetY: ${-2 * gap} }); bar.label('q', bar.index, bar.high, '-11.0%', { style: 'none', color: '#00000000', size: 9, offsetY: ${-gap} }) } return { c: null } } })`)
    const v = acceptanceViews(BARS)[0]
    expect(codes(run(await stack(16), v)).filter((c) => c.startsWith(FINDING.OVERLAP))).toEqual([])
    expect(codes(run(await stack(4), v)).filter((c) => c.startsWith(FINDING.OVERLAP))).toEqual([FINDING.OVERLAP])
    // touching rows (one pixel into each other, as a tight stack of text lines reads) are not on top of each other
    expect(codes(run(await stack(11), v)).filter((c) => c.startsWith(FINDING.OVERLAP))).toEqual([])
  })

  it('paint:slow: a compute over the first-paint budget is named with its time', async () => {
    const d = await def("indicator({ pane: 'own', outputs: { m: {} }, compute(bar) { return { m: bar.close } } })")
    let t = 0
    const r = run(d, acceptanceViews(BARS)[0], { budgetMs: 100, now: () => (t += 150) })
    expect(r.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: FINDING.SLOW, count: 150 })]))
  })

  it('compute:error: a definition that does not compute is one named finding, at every view', async () => {
    const d = await def("indicator({ pane: 'own', outputs: { m: {} }, compute(bar) { if (bar.index > 200) throw new Error('boom'); return { m: 1 } } })", BARS.slice(0, 100))
    const r = run(d)
    expect(r.findings).toEqual([expect.objectContaining({ code: FINDING.ERROR })])
    expect(r.findings[0].detail).toMatch(/boom/)
    expect(r.byView.every((v) => v.length === 1)).toBe(true)
  })

  it('a series switched off by its setting is not checked (a hidden output is no fault)', async () => {
    const d = await def("indicator({ pane: 'own', inputs: { s: { type: 'bool', default: false } }, outputs: { m: { showWhen: 's' } }, compute(bar) { return { m: (bar.time - D0) / 864e5 > 300 ? null : bar.close } } })".replaceAll('D0', String(D0)))
    expect(codes(run(d, { from: 200, to: 399, height: 600 }))).toEqual([])
    expect(codes(run(d, { from: 200, to: 399, height: 600 }, { inputs: { s: true } }))).toEqual([`${FINDING.EMPTY}:m`])
  })
})

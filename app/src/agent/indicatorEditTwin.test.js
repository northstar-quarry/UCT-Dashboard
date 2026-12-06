// RC-B (owner (i), 12-05 live test; CHARTS-FULFILMENT-AUDIT 12-06): the turn context lists every chart TWICE for its
// indicators — `indicators` (read only: names, ids) and `indicatorEdits` (the only target an edit takes). A model that read the
// instance id off a chart's `indicators` row and aimed the edit at THAT row's ref was refused "That target is not on the
// workspace". translateRefs now resolves such an edit to the SAME chart's `indicatorEdits` twin — and only then:
//   • only a capability whose target is `indicatorEdits` (an edit), only from an `indicators` ref;
//   • only when exactly one published `indicatorEdits` ref is that chart's (missing / two / another chart's → as sent).
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { translateRefs } from './useAgent'
import { refusalSentence } from './capabilities/indicatorEdits'
import { reSymbolledLabel } from './executor'
import { REASONS } from '../components/chart/builder/agentMutations'
registerBuiltins()

const MAP = {
  c1: { kind: 'chart', ref: 'c0' }, c2: { kind: 'chart', ref: 'c1' },
  i1: { kind: 'indicators', ref: 'ind:c0' }, i2: { kind: 'indicators', ref: 'ind:c1' },
  i3: { kind: 'indicatorEdits', ref: 'ixe:c0' }, i4: { kind: 'indicatorEdits', ref: 'ixe:c1' },
}
const drop = (map, ...keys) => Object.fromEntries(Object.entries(map).filter(([k]) => !keys.includes(k)))
const one = (action, target, args = { instance: 'ovl:3' }, map = MAP) => translateRefs([{ action, target, args }], map)[0].target

describe('RC-B: an edit aimed at a chart\'s read-only indicators ref lands on that chart\'s indicatorEdits ref', () => {
  it.each([
    ['indicator.remove', { instance: 'ovl:3' }],
    ['indicator.update', { instance: 'inst:rsi:1', inputs: [{ key: 'period', value: 28 }] }],
    ['indicatorStyle.set', { instance: 'ovl:0', property: 'color', value: '#FFFF00', output: null }],
    ['indicator.add', { defId: 'rsi', inputs: null }],
  ])('%s on i2 (the second chart\'s indicators row) → ixe:c1', (action, args) => {
    expect(one(action, 'i2', args)).toBe('ixe:c1')
    expect(one(action, 'i1', args)).toBe('ixe:c0')
  })
  it('the twin ref itself is unchanged', () => {
    expect(one('indicator.remove', 'i4')).toBe('ixe:c1')
  })
})

describe('RC-B guardrails: never another chart, never a missing or ambiguous twin, never a non-edit capability', () => {
  it('a capability of the indicators kind itself keeps the indicators ref', () => {
    expect(one('indicator.openCreate', 'i2', { defId: null, seed: null })).toBe('ind:c1')
  })
  it('a capability of another kind (chart.setTimeframe) aimed at the indicators ref is NOT redirected', () => {
    expect(one('chart.setTimeframe', 'i2', { timeframe: 'W' })).toBe('ind:c1')
  })
  it('no published twin → as sent (refused as today)', () => {
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, drop(MAP, 'i3', 'i4'))).toBe('ind:c1')
  })
  it('only ANOTHER chart\'s twin published → as sent, never that other chart', () => {
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, drop(MAP, 'i4'))).toBe('ind:c1')
  })
  it('two published twins for the same chart (ambiguous) → as sent', () => {
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, { ...MAP, i9: { kind: 'indicatorEdits', ref: 'ixe:c1' } })).toBe('ind:c1')
  })
  it('a twin of another KIND with the right chart ref is not a twin', () => {
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, { ...drop(MAP, 'i4'), z1: { kind: 'chart', ref: 'ixe:c1' } })).toBe('ind:c1')
  })
  it('a ref of another kind is never redirected, even one spelled like an indicators ref', () => {
    expect(one('indicator.remove', 'z2', { instance: 'ovl:3' }, { ...MAP, z2: { kind: 'drawings', ref: 'ind:c1' } })).toBe('ind:c1')
  })
  it('an unknown short ref stays as sent', () => {
    expect(one('indicator.remove', 'i7')).toBe('i7')
  })
  it('a mixed plan: the redirected op and an op aimed at the twin itself both end on the twin', () => {
    const ops = translateRefs([{ action: 'indicator.remove', target: 'i2', args: { instance: 'ovl:3' } }, { action: 'indicator.remove', target: 'i4', args: { instance: 'ovl:2' } }], MAP)
    expect(ops.map(o => o.target)).toEqual(['ixe:c1', 'ixe:c1'])
  })
})

describe('Q-1: a plan-time NOT_FOUND never says "any more" about an indicator that was never there', () => {
  it('plan time (default): "That indicator isn\'t on Chart (XLK)."', () => {
    expect(refusalSentence({ reason: REASONS.NOT_FOUND }, { chart: 'Chart (XLK)' })).toBe("That indicator isn't on Chart (XLK).")
  })
  it('commit time (`gone`: it was there when planned): "… any more."', () => {
    expect(refusalSentence({ reason: REASONS.NOT_FOUND }, { chart: 'Chart (XLK)', gone: true })).toBe("That indicator isn't on Chart (XLK) any more.")
  })
})

describe('Q-2: reSymbolledLabel — only a chart this request re-symbols is named by its new ticker', () => {
  const grid = { ref: 'board', kind: 'board', virtual: false, snap: { label: 'Board' }, after: { grid: { reuse: [
    { id: 'w0', ref: 'c0', symbol: 'ZQA', from: { symbol: 'ZQOLD' } },
    { id: 'w1', ref: 'c1', symbol: null, from: { symbol: 'ZQKEEP' } },
    { id: 'w2', ref: 'c2', symbol: 'zqsame', from: { symbol: 'ZQSAME' } },
  ] } } }
  const chart = (ref, label, extra = {}) => ({ ref, kind: 'chart', virtual: false, snap: { label }, ...extra })
  const of = (p, plans = [grid, p]) => reSymbolledLabel(plans)(p)
  it('the reused chart that gets a new ticker', () => {
    expect(of(chart('c0', 'Top-left chart (ZQOLD)'))).toBe('Top-left chart (ZQA)')
  })
  it('its indicatorEdits plan (by chartRef) too', () => {
    expect(of({ ref: 'ixe:c0', kind: 'indicatorEdits', virtual: false, snap: { label: 'Chart (ZQOLD)', chartRef: 'c0' } })).toBe('Chart (ZQA)')
  })
  it('a reused chart that keeps its ticker, or gets the same one back, is unchanged', () => {
    expect(of(chart('c1', 'Chart (ZQKEEP)'))).toBe('Chart (ZQKEEP)')
    expect(of(chart('c2', 'Chart (ZQSAME)'))).toBe('Chart (ZQSAME)')
  })
  it('another chart is unchanged', () => {
    expect(of(chart('c9', 'Chart (ZQOLD)'))).toBe('Chart (ZQOLD)')
  })
  it('a chart-kind plan is matched by its own ref, never by a chartRef field', () => {
    expect(of(chart('c9', 'Chart (ZQOLD)', { snap: { label: 'Chart (ZQOLD)', chartRef: 'c0' } }))).toBe('Chart (ZQOLD)')
  })
  it('a label that does not end in the old ticker is left as it is', () => {
    expect(of(chart('c0', 'My chart'))).toBe('My chart')
  })
  it('a new (virtual) chart is unchanged; no chartGrid.set in the plan → every label is the snapshot label', () => {
    expect(of({ ...chart('new1', 'New chart 1'), virtual: true, snap: { label: 'New chart 1', chartRef: 'c0' } })).toBe('New chart 1')
    expect(reSymbolledLabel([chart('c0', 'Chart (ZQOLD)')])(chart('c0', 'Chart (ZQOLD)'))).toBe('Chart (ZQOLD)')
  })
  it('a VIRTUAL plan keeps its snapshot label even when its ref / chartRef is a re-symbolled chart and the label ends in the old ticker', () => {
    // everything else here would rename it (the same keys and labels as the reused-chart cases above): only `virtual` stops it
    expect(of({ ...chart('c0', 'Chart (ZQOLD)'), virtual: true })).toBe('Chart (ZQOLD)')
    expect(of({ ref: 'ixe:c0', kind: 'indicatorEdits', virtual: true, snap: { label: 'Chart (ZQOLD)', chartRef: 'c0' } })).toBe('Chart (ZQOLD)')
  })
})

// AUDIT-2 (T3, REF-SHIFT family): the four directions, each against master's own translation ({ ...op, target: map[t].ref })
const masterForm = (ops, map) => ops.map(o => ({ ...o, target: map[o.target]?.ref || o.target }))
describe('RC-B directions (a)-(d)', () => {
  const rm = (t) => ({ action: 'indicator.remove', target: t, args: { instance: 'ovl:3' } })
  it("(a) the rewrite lands only on the SAME chart's indicatorEdits ref: every chart of a 4-chart board", () => {
    const map = {}
    ;['c0', 'c1', 'c2', 'c3'].forEach((c, i) => { map[`i${i + 1}`] = { kind: 'indicators', ref: `ind:${c}` }; map[`i${i + 5}`] = { kind: 'indicatorEdits', ref: `ixe:${c}` } })
    expect(translateRefs(['i1', 'i2', 'i3', 'i4'].map(rm), map).map(o => o.target)).toEqual(['ixe:c0', 'ixe:c1', 'ixe:c2', 'ixe:c3'])
  })
  it("(b) only when exactly one such ref exists: one → rewritten; two → master's translation", () => {
    expect(translateRefs([rm('i2')], MAP)[0].target).toBe('ixe:c1')
    const two = { ...MAP, i9: { kind: 'indicatorEdits', ref: 'ixe:c1' } }
    expect(translateRefs([rm('i2')], two)).toEqual(masterForm([rm('i2')], two))
  })
  it.each([
    ['0 twins', drop(MAP, 'i3', 'i4')],
    ['2+ twins', { ...MAP, i9: { kind: 'indicatorEdits', ref: 'ixe:c1' } }],
    ["only another chart's twin", drop(MAP, 'i4')],
  ])('(c) %s → the op is translated exactly as on master (and so refused as on master)', (_n, map) => {
    expect(translateRefs([rm('i2')], map)).toEqual(masterForm([rm('i2')], map))
  })
  it('(d) a SHIFTED numbering (the two tables in different orders and lengths) never rewrites onto another chart', () => {
    // as after a renumbering between turns: indicators lists c0, c1, c2; indicatorEdits publishes c2, c1 only, in that order
    const shifted = {
      i1: { kind: 'indicators', ref: 'ind:c0' }, i2: { kind: 'indicators', ref: 'ind:c1' }, i3: { kind: 'indicators', ref: 'ind:c2' },
      i4: { kind: 'indicatorEdits', ref: 'ixe:c2' }, i5: { kind: 'indicatorEdits', ref: 'ixe:c1' },
    }
    expect(translateRefs([rm('i2')], shifted)[0].target).toBe('ixe:c1')
    expect(translateRefs([rm('i3')], shifted)[0].target).toBe('ixe:c2')
    expect(translateRefs([rm('i1')], shifted)).toEqual(masterForm([rm('i1')], shifted))       // c0 has no twin: as on master
  })
  it('(d) a stale ref this turn did not publish stays as sent (refused as on master), never resolved to a chart', () => {
    expect(translateRefs([rm('i7')], MAP)).toEqual(masterForm([rm('i7')], MAP))
  })
})

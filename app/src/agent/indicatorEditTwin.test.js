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
import { REASONS } from '../components/chart/builder/agentMutations'
registerBuiltins()

const MAP = {
  c1: { kind: 'chart', ref: 'c0' }, c2: { kind: 'chart', ref: 'c1' },
  i1: { kind: 'indicators', ref: 'ind:c0' }, i2: { kind: 'indicators', ref: 'ind:c1' },
  i3: { kind: 'indicatorEdits', ref: 'ixe:c0' }, i4: { kind: 'indicatorEdits', ref: 'ixe:c1' },
}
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
    const { i3, i4, ...noTwins } = MAP
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, noTwins)).toBe('ind:c1')
  })
  it('only ANOTHER chart\'s twin published → as sent, never that other chart', () => {
    const { i4, ...onlyC0 } = MAP
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, onlyC0)).toBe('ind:c1')
  })
  it('two published twins for the same chart (ambiguous) → as sent', () => {
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, { ...MAP, i9: { kind: 'indicatorEdits', ref: 'ixe:c1' } })).toBe('ind:c1')
  })
  it('a twin of another KIND with the right chart ref is not a twin', () => {
    const { i4, ...rest } = MAP
    expect(one('indicator.remove', 'i2', { instance: 'ovl:3' }, { ...rest, z1: { kind: 'chart', ref: 'ixe:c1' } })).toBe('ind:c1')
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

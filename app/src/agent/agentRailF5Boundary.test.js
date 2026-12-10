// AUDIT-2 / AUDIT-1 hold (12-09) F1/F2: F5's "the plural is the plan's OTHER changes" (indicatorAuthoring.pluralIsOthers) has
// exact boundaries. The add-identified reader is stubbed in THIS file (useAgent is not loaded here): `ident` decides it, so each
// row isolates ONE clause — the other-chart count (≥2, never ≥1), EVERY add off those charts (never some), and the reader itself.
import { describe, it, expect, beforeEach } from 'vitest'
import { screenModelOps, setAddsIdentifiedReader } from './capabilities/indicatorAuthoring'

let ident = true
setAddsIdentifiedReader(() => ident)
beforeEach(() => { ident = true })
const host = { charts: { list: () => [['c1', 'SPY', 'top-left'], ['c2', 'QQQ', 'top-right'], ['c3', 'NVDA', 'bottom-left'], ['c4', 'TSLA', 'bottom-right']]
  .map(([ref, symbol, position]) => ({ ref, symbol, position, label: `Chart (${symbol})` })) } }
const TF = (c) => ({ action: 'chart.setTimeframe', target: c, args: { timeframe: 'W' } })
const RSI = (c) => ({ action: 'indicator.add', target: `ixe:${c}`, args: { defId: 'rsi', inputs: null } })
const ASK = 'Which two charts should it go on?'
const W = 'make both charts weekly and add an RSI to the other one'

describe('F5 boundaries (pluralIsOthers)', () => {
  it('other changes on TWO charts, the add elsewhere, identified → not asked (the plural is theirs)', () => {
    const r = screenModelOps(host, [TF('c1'), TF('c2'), RSI('c4')], W)
    expect(r.ask).toBeUndefined()
    expect(r.ops.length).toBe(3)
  })
  it('F1: other changes on ONE chart only → asked (≥2 is the boundary: ≥1 / >0 would excuse it)', () => {
    const r = screenModelOps(host, [TF('c1'), RSI('c4')], W)
    expect(r.ask?.text).toBe(ASK)
    expect(r.ops).toEqual([])
  })
  it('F2: one add OFF the other charts and one ON them → asked (EVERY add must be off them: some would excuse it)', () => {
    const r = screenModelOps(host, [TF('c1'), TF('c2'), RSI('c4'), RSI('c1')], W)
    expect(r.ask?.text).toBe(ASK)
    expect(r.ops).toEqual([])
  })
  it('the reader: the same plan with the add NOT identified by the words → asked', () => {
    ident = false
    const r = screenModelOps(host, [TF('c1'), TF('c2'), RSI('c4')], W)
    expect(r.ask?.text).toBe(ASK)
    expect(r.ops).toEqual([])
  })
})

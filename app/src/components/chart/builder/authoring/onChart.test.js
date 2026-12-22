// (2026-12-19) what the member's chart already draws, by name, for the door
import { describe, it, expect } from 'vitest'
import { onChartNames, withOnChart, ON_CHART_MAX } from './onChart'
import { converseBody } from './converseClient'

const registry = { getDefinition: (id) => ({ rsi: { id: 'rsi', meta: { shortName: 'RSI', name: 'RSI' }, inputs: [] },
  mine: { id: 'mine', meta: { name: 'Mine', category: 'Custom' } } }[id] || null) }
const chart = (cs, more = {}) => ({ ctx: { cs, registry, ...more } })

describe('onChartNames', () => {
  it('names the averages the chart draws and its built-in indicators, never the member\'s own', () => {
    const cs = { overlays: [{ enabled: true, type: 'SMA', period: 50 }, { enabled: false, type: 'EMA', period: 9 }, { enabled: true, type: 'SMA', period: 200 }],
      indicatorInstances: [{ instanceId: 'a', defId: 'rsi' }, { instanceId: 'b', defId: 'u_0000000000d1' }, { instanceId: 'c', defId: 'mine' },
        { instanceId: 'd', defId: 'rsi', hidden: true }] }
    const names = onChartNames(chart(cs))
    expect(names.slice(0, 2)).toEqual(['SMA 50', 'SMA 200'])
    expect(names.length).toBe(3)
    expect(names[2]).toMatch(/^RSI/)
  })
  it('says nothing when it cannot tell, when indicators are hidden, and never more than the bound', () => {
    expect(onChartNames(null)).toEqual([])
    expect(onChartNames({ ctx: {} })).toEqual([])
    expect(onChartNames(chart({ overlays: [{ enabled: true, type: 'SMA', period: 50 }] }, { indicatorsHidden: true }))).toEqual([])
    const many = { overlays: Array.from({ length: 30 }, (_, i) => ({ enabled: true, type: 'SMA', period: i + 2 })) }
    expect(onChartNames(chart(many)).length).toBe(ON_CHART_MAX)
    expect(onChartNames(chart({ overlays: [{ enabled: true, type: '<b>x</b>', period: 5 }] }))).toEqual([])
  })
})

describe('converseBody carries them in chart.on', () => {
  const state = { working: null, lineage: null }
  it('only when there are some', () => {
    const base = { message: 'x', state, gateCtx: { symbol: 'AAPL', tf: 'D' } }
    expect(converseBody(base).chart).toEqual({ sym: 'AAPL', tf: 'D' })
    expect(converseBody({ ...base, gateCtx: { ...base.gateCtx, onChart: ['SMA 50', 'SMA 200'] } }).chart)
      .toEqual({ sym: 'AAPL', tf: 'D', on: ['SMA 50', 'SMA 200'] })
  })
})

describe('withOnChart', () => {
  it('adds the names when the chart draws some, and hands the same context back when it does not', () => {
    const ctx = { symbol: 'AAPL', tf: 'D' }
    expect(withOnChart(ctx, () => chart({ overlays: [{ enabled: true, type: 'SMA', period: 50 }] }))).toEqual({ ...ctx, onChart: ['SMA 50'] })
    expect(withOnChart(ctx, () => null)).toBe(ctx)
    expect(withOnChart(ctx, null)).toBe(ctx)
  })
})

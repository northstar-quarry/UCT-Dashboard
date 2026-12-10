// EVAL9 S' scorer fairness: the bench records each planned MACRO op's expansion as the PANEL computes it (the capability's
// own `expand`), never a hand-typed table. Pinned against compose.expandOps (the path v1 and v2 apply): same primitive ops,
// targets and args; every capability that declares `expand` is recorded; a non-macro op records nothing.
// tests/test_agent_bench_batch8n.py holds the scorer half (a wrong symbol / timeframe / chart is never credited).
import { it, expect } from 'vitest'
import { registerBuiltins } from '../../builtins'
import { getCapability, allCapabilityNames } from '../../capabilities'
import { expandOps } from '../../compose'
import { macroExpansionsOf } from './workspace'

registerBuiltins()
const plain = (ops) => ops.map(o => ({ action: o.action, target: o.target ?? null, args: o.args || {} }))

it('the recorded expansion IS the panel expansion (actions, targets, args)', () => {
  const op = { action: 'widget.addCharts', target: '$workspace', args: { symbols: ['AAPL', 'MSFT'], timeframe: 'W', chart_type: 'line', exact: null } }
  const [rec] = macroExpansionsOf([op])
  const panel = expandOps([op])
  expect(panel.ok).toBe(true)
  expect(rec.macro).toBe('widget.addCharts')
  expect(rec.ops).toEqual(plain(panel.ops))
  expect(rec.ops.map(o => o.action)).toEqual(['widget.add', 'widget.add', 'chart.setSymbol', 'chart.setSymbol',
    'chart.setTimeframe', 'chart.setTimeframe', 'chart.setType', 'chart.setType'])
  expect(rec.ops.filter(o => o.action === 'chart.setSymbol').map(o => o.args.symbol)).toEqual(['AAPL', 'MSFT'])
})

it('every macro capability is recorded; a non-macro op is not', () => {
  const macros = allCapabilityNames().filter(n => typeof getCapability(n)?.expand === 'function')
  expect(macros).toContain('widget.addCharts')
  for (const name of macros) {
    const rec = macroExpansionsOf([{ action: name, target: '$workspace', args: {} }])
    expect(rec.map(r => r.macro)).toEqual([name])
  }
  expect(macroExpansionsOf([{ action: 'chart.setSymbol', target: '$c1', args: { symbol: 'AAPL' } }])).toEqual([])
})

it('a macro the panel refuses records the refusal, not ops', () => {
  const [rec] = macroExpansionsOf([{ action: 'widget.addCharts', target: '$workspace', args: { symbols: 'AAPL' } }])
  expect(rec.error).toBeTruthy()
  expect(rec.ops).toBeUndefined()
})

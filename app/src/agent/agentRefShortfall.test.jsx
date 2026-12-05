// B4 (2026-12-05, DEPENDENT-STEPS): a reference that asks for the top N of a result that holds FEWER says so, in ONE shared
// sentence, on every consumer's receipt — "Asked for 5; only 3 matched, so I used those 3" — never a smaller result reported
// as if it were the request. (exact: true still refuses, unchanged.) Generated over every consumer the registry holds
// (capability.inputs), plus the two real member paths through the panel: charts (widget.addCharts) and a watchlist
// (watchlist.add). Synthetic universe T01..T18 (adr_pct 2+i); made-up values only.
import { describe, it, expect, afterEach } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'
import { receiptsNow } from './qa/capabilityRegression/testing/harness'
import { registerBuiltins } from './builtins'
import { allCapabilityNames, getCapability, registerOutputSource, SYMBOLS } from './capabilities'
import { resolveRefs, shortfallLine } from './compose'

registerBuiltins()

const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...args } })
const CHARTS = (top, exact = null) => ({ action: 'widget.addCharts', target: '$workspace', args: { symbols: { from: 'screen1', top }, timeframe: null, chart_type: null, exact } })
// adr_pct > 16 → T16, T17, T18 (the SCAN board's universe): three matches
const THREE = RUN({ filters: [F('adr_pct', 'gt', 16)], as: 'screen1' })
const seed = { screens: [], sortRows: true }
const lastReceipt = () => receiptsNow().at(-1)?.textContent || ''

describe('the shortfall sentence', () => {
  it('is one fixed sentence: the number asked, the number matched, the number used', () => {
    expect(shortfallLine(5, 3)).toBe('Asked for 5; only 3 matched, so I used those 3')
  })
})

describe('generated: every consumer in the registry says the shortfall (resolveRefs)', () => {
  let off = null
  afterEach(() => { if (off) off(); off = null })
  const consumers = () => allCapabilityNames().map(getCapability).flatMap(c => Object.entries(c.inputs || {}).map(([arg, type]) => [c.name, arg, type]))
  it('the registry has consumers to check', () => { expect(consumers().length).toBeGreaterThanOrEqual(2) })
  it.each(consumers())('%s.%s (%s): top 5 of 3 → the line; top 3 of 3 and "all" → no line', async (name, arg, type) => {
    expect(type).toBe(SYMBOLS)
    off = registerOutputSource({ ref: 'shortTest', type: SYMBOLS, available: () => true, summary: () => 'the test source',
      resolve: async () => ({ symbols: ['ZQA', 'ZQB', 'ZQC'], count: 3, summary: 'The test source: 3 stocks' }) })
    const op = (top) => ({ action: name, target: 'x', args: { [arg]: { from: 'shortTest', top } } })
    const short = await resolveRefs([op(5)], null)
    expect(short.ok).toBe(true)
    expect(short.ops[0].args[arg]).toEqual(['ZQA', 'ZQB', 'ZQC'])
    expect(short.lines).toContain(shortfallLine(5, 3))
    for (const top of [3, 2, null]) {
      const r = await resolveRefs([op(top)], null)
      expect(r.lines.some(l => /^Asked for/.test(l)), `top ${top}`).toBe(false)
    }
  })
  it('two consumers of the same short result: said once', async () => {
    off = registerOutputSource({ ref: 'shortTest', type: SYMBOLS, available: () => true, summary: () => 'the test source',
      resolve: async () => ({ symbols: ['ZQA', 'ZQB'], count: 2, summary: 'The test source: 2 stocks' }) })
    const r = await resolveRefs([
      { action: 'widget.addCharts', target: 'x', args: { symbols: { from: 'shortTest', top: 4 }, timeframe: null, chart_type: null, exact: null } },
      { action: 'watchlist.add', target: 'y', args: { symbols: { from: 'shortTest', top: 4 } } },
    ], null)
    expect(r.lines.filter(l => l === shortfallLine(4, 2))).toHaveLength(1)
  })
})

describe('the member paths (real panel, scripted plan)', () => {
  it('charts: "the top 5" of a screen with 3 matches makes 3 charts and the receipt says 5 were asked for', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'scan for ADR above 16% and chart the top 5',
      model: { disposition: 'propose', ops: [THREE, CHARTS(5)] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { receipt: true, charts: { count: 4, symbols: ['NVDA', 'T16', 'T17', 'T18'] } },
    }] }, 'charts short')
    expect(lastReceipt()).toContain(shortfallLine(5, 3))
  }, 40000)

  it('a watchlist: "the top 10" of a screen with 3 matches adds 3 and the receipt says 10 were asked for', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'put the top 10 stocks with ADR above 16% in a new watchlist called Wide',
      model: { disposition: 'propose', ops: [THREE,
        { action: 'watchlist.create', target: '$watchlistLibrary', args: { name: 'Wide', as: 'new1' } },
        { action: 'watchlist.add', target: 'new1', args: { symbols: { from: 'screen1', top: 10 } } }] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { receipt: true, watchlistOrder: { name: 'Wide', symbols: ['T16', 'T17', 'T18'] } },
    }] }, 'watchlist short')
    expect(lastReceipt()).toContain(shortfallLine(10, 3))
  }, 40000)

  it('control: enough matches → no shortfall sentence', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'scan for ADR above 16% and chart the top 2',
      model: { disposition: 'propose', ops: [THREE, CHARTS(2)] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { receipt: true },
    }] }, 'charts enough')
    expect(lastReceipt()).not.toMatch(/Asked for/)
  }, 40000)

  it('exact: true still refuses (unchanged): nothing created', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart exactly the top 5 with ADR above 16%',
      model: { disposition: 'propose', ops: [THREE, CHARTS(5, true)] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { refusal: true, unchanged: true },
    }] }, 'exact short')
  }, 40000)
})

// AUDIT-2 (12-04, #3882): an Undo of a chart added to a FULL board (re-tiled, owner D2; the chart grid's write) takes back
// the ticker the add wrote under the new chart's id (groupSyms "N:<id>") as well as the widget and the cells: the widgets
// AND groupSyms JSON-identical to before. The writer (forgetChartTickers) and the ordinary add's Undo are pinned in
// agentUndoAddTickers.test.jsx and pages/charts/ChartsWorkspace.thisChart.test.jsx.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, FOUR } from './testing/panelHarness'
import { _resetAgentConfig } from './agentClient'
import { registerBuiltins } from './builtins'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { replay } from './qa/capabilityRegression/testing/run'
import { exactState, chartsOf } from './qa/capabilityRegression/testing/harness'

pinClock()
registerBuiltins()

const addPlan = { ops: [{ action: 'widget.add', target: '$workspace', args: { type: 'chart', as: 'new1' } }, { action: 'chart.setSymbol', target: 'new1', args: { symbol: 'AMD' } }] }
const CASES = [
  ['the instant reader', { say: 'open AMD on a new chart' }],
  ['the model\'s plan', { say: 'could you squeeze one more chart in for AMD', model: addPlan }],
]

describe('Undo of a chart added to a full board (re-tiled) puts the tickers back too (groupSyms JSON-identical)', () => {
  for (const [name, step] of CASES) {
    it(name, async () => {
      const m = await replay({ board: 'FOUR_DEFAULT', steps: [] }, `${name} · start`)
      const start = exactState(m.board)
      expect(JSON.stringify(m.board.state.groupSyms)).not.toMatch(/AMD/)
      document.body.innerHTML = ''
      const m2 = await replay({ board: 'FOUR_DEFAULT', steps: [{ ...step, expect: { receipt: true, charts: { count: 5 } } }] }, `${name} · added`)
      expect(JSON.stringify(m2.board.state.groupSyms), 'the add wrote the new chart\'s own ticker').toMatch(/"N:w-chart-\d+":"AMD"/)
      document.body.innerHTML = ''
      const m3 = await replay({ board: 'FOUR_DEFAULT', steps: [{ ...step, expect: { receipt: true, charts: { count: 5 } } }, { say: 'undo', expect: { charts: { count: 4 } } }] }, name)
      expect(chartsOf(m3.board).length).toBe(4)
      expect(JSON.parse(exactState(m3.board)).groupSyms, `${name}: no ticker left under the removed chart's id`).toEqual(JSON.parse(start).groupSyms)
      expect(exactState(m3.board)).toBe(start)
    }, 60000)
  }
})

// The Undo's read-back (gridUndone) checks the tickers too: when the board's ticker writer does nothing, the Undo is not
// reported as done (never "Undid" over an orphan left behind).
describe('an Undo whose tickers did not go is not reported as done', () => {
  let p
  beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
  afterEach(() => cleanup())
  it('the ticker writer is a no-op: no success receipt for the Undo', async () => {
    const { board, h, say } = p.mount(...FOUR())
    await say('open AMD on a new chart')
    expect(board.state.widgets.length).toBe(5)
    h.widgets.forgetTickers = () => {}
    const out = await say('undo')
    expect(Object.values(board.state.groupSyms)).toContain('AMD')
    expect(out).not.toMatch(/Undid/)
    expect(out).toMatch(/did not return|didn.t|could not|couldn.t/i)
  }, 60000)
})

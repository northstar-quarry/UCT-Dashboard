// AUDIT-2 (12-04): an Undo of a chart the Agent ADDED must take back the ticker the add wrote under the new chart's id
// (groupSyms "N:<id>") as well as the widget. A ticker left under a removed chart's id is a wrong-chart risk: a chart that
// ever comes back under that id shows the old ticker. Exact Undo = the widgets AND groupSyms JSON-identical to before.
// Here: the ordinary add (into empty space, workspace kind), the other direction (an Undo that RESTORES a removed chart
// brings its ticker back with it), and a failed save of the Undo said, never silent. The workspace's own writer
// (forgetChartTickers: exact keys only, every other key untouched, the member's own close unchanged) is pinned on the real
// ChartsWorkspace in pages/charts/ChartsWorkspace.thisChart.test.jsx.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { replay } from './qa/capabilityRegression/testing/run'
import { exactState, chartsOf } from './qa/capabilityRegression/testing/harness'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { _resetAgentConfig } from './agentClient'

pinClock()
registerBuiltins()

const addPlan = { ops: [{ action: 'widget.add', target: '$workspace', args: { type: 'chart', as: 'new1' } }, { action: 'chart.setSymbol', target: 'new1', args: { symbol: 'AMD' } }] }
const CASES = [
  ['the instant reader', { say: 'open AMD on a new chart' }],
  ['the model\'s plan', { say: 'could you squeeze one more chart in for AMD', model: addPlan }],
]
const tickersOf = (board) => JSON.stringify(board.state.groupSyms)

describe('Undo of a chart added into empty space puts the tickers back too (groupSyms JSON-identical)', () => {
  for (const [name, step] of CASES) {
    it(name, async () => {
      const m = await replay({ board: 'HALF', steps: [] }, `${name} · start`)
      const start = exactState(m.board)
      expect(tickersOf(m.board)).not.toMatch(/AMD/)
      document.body.innerHTML = ''
      const m2 = await replay({ board: 'HALF', steps: [{ ...step, expect: { receipt: true, charts: { count: 2 } } }] }, `${name} · added`)
      expect(tickersOf(m2.board), 'the add wrote the new chart\'s own ticker').toMatch(/"N:w-chart-\d+":"AMD"/)
      document.body.innerHTML = ''
      const m3 = await replay({ board: 'HALF', steps: [{ ...step, expect: { receipt: true, charts: { count: 2 } } }, { say: 'undo', expect: { charts: { count: 1 } } }] }, name)
      expect(chartsOf(m3.board).length).toBe(1)
      expect(JSON.parse(exactState(m3.board)).groupSyms, `${name}: no ticker left under the removed chart's id`).toEqual(JSON.parse(start).groupSyms)
      expect(exactState(m3.board)).toBe(start)
    }, 60000)
  }
})

// AUDIT-1 (12-05, #3915): TWO charts added in ONE turn, one Undo — both new charts' `N:<id>` keys go (the forget takes every
// id the Undo removes, never only the first or the last)
const addTwoPlan = { ops: [
  { action: 'widget.add', target: '$workspace', args: { type: 'chart', as: 'new1' } }, { action: 'chart.setSymbol', target: 'new1', args: { symbol: 'AMD' } },
  { action: 'widget.add', target: '$workspace', args: { type: 'chart', as: 'new2' } }, { action: 'chart.setSymbol', target: 'new2', args: { symbol: 'TSLA' } },
] }
describe('Undo of TWO charts added in one turn puts both tickers back (groupSyms JSON-identical)', () => {
  const step = { say: 'open AMD and TSLA on two new charts', model: addTwoPlan }
  it('"open AMD and TSLA on two new charts", then undo', async () => {
    const m = await replay({ board: 'HALF', steps: [] }, 'two adds · start')
    const start = exactState(m.board)
    document.body.innerHTML = ''
    const m2 = await replay({ board: 'HALF', steps: [{ ...step, expect: { receipt: true, charts: { count: 3 } } }] }, 'two adds · added')
    // NON-VACUITY: the turn wrote BOTH new charts' own tickers, under two different ids
    const added = Object.keys(m2.board.state.groupSyms).filter(k => /^N:w-chart-\d+$/.test(k))
    expect(added.length, tickersOf(m2.board)).toBe(2)
    expect(added.map(k => m2.board.state.groupSyms[k]).sort()).toEqual(['AMD', 'TSLA'])
    document.body.innerHTML = ''
    const m3 = await replay({ board: 'HALF', steps: [{ ...step, expect: { receipt: true, charts: { count: 3 } } }, { say: 'undo', expect: { charts: { count: 1 } } }] }, 'two adds')
    expect(chartsOf(m3.board).length).toBe(1)
    for (const k of added) expect(Object.keys(m3.board.state.groupSyms), `${k} is gone`).not.toContain(k)
    expect(JSON.parse(exactState(m3.board)).groupSyms).toEqual(JSON.parse(start).groupSyms)
    expect(exactState(m3.board)).toBe(start)
  }, 60000)
})

// The only Agent Undo that RESTORES a removed chart is the board writer's `restore` (widget.remove's Undo; a replaced grid's
// Undo uses the same writer). Neither a removal nor its restore touches the tickers, so the removed chart's `N:<id>` is still
// there when it comes back: exactness holds in that direction too.
describe('the other direction: an Undo that RESTORES a chart the Agent closed', () => {
  const closeC2 = { ops: [{ action: 'widget.remove', target: '$board', args: { widget: 'c2' } }] }
  for (const [name, step] of [['"close the AMD chart"', { say: 'close the AMD chart', model: closeC2 }], ['"remove the chart on the right"', { say: 'remove the chart on the right', model: closeC2 }]]) {
    it(`${name}: the chart comes back with its own ticker, groupSyms JSON-identical`, async () => {
      const m = await replay({ board: 'TWO', steps: [] }, `${name} · start`)
      const start = exactState(m.board)
      document.body.innerHTML = ''
      const m2 = await replay({ board: 'TWO', steps: [{ ...step, expect: { receipt: true, charts: { count: 1 } } }, { say: 'undo', expect: { charts: { count: 2 } } }] }, name)
      expect(m2.board.state.groupSyms['N:c2']).toBe('AMD')
      expect(exactState(m2.board)).toBe(start)
    }, 60000)
  }
})

describe('a failed save of the Undo', () => {
  let p
  beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
  afterEach(() => cleanup())

  it('the Undo of an added chart whose save fails says so: not saved, never a silent success', async () => {
    const [[cl], syms] = TWO()
    // on a saved layout (the board epoch), so the Undo is saved and its answer read, as on the member's board
    const { board, say } = p.mount([cl], { 'N:cl': syms['N:cl'] }, { layouts: { entries: [{ id: 1, name: 'Main', kind: 'yours', scope: 'user' }], active: 1, boards: { 1: [cl] } } })
    await say('open TSLA on a new chart')
    expect(board.state.widgets.length).toBe(2)
    const added = board.state.widgets.find(w => w.id !== 'cl').id
    expect(board.state.groupSyms[`N:${added}`]).toBe('TSLA')
    p.st.persist = async () => ({ ok: false, reason: 'not-saved' })
    const out = await say('undo')
    expect(board.state.widgets.length).toBe(1)
    expect(board.state.groupSyms[`N:${added}`], 'the ticker is gone on screen').toBeUndefined()
    expect(out).toMatch(/not saved|not confirmed/i)
    await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toMatch(/save was not confirmed/i))
  }, 60000)
})

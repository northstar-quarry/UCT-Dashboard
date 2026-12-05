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
import { replay, checkExpect } from './qa/capabilityRegression/testing/run'
import { exactState, chartsOf } from './qa/capabilityRegression/testing/harness'
import { corpus, phrasingsOf } from './qa/capabilityRegression/testing/corpus'

pinClock()
registerBuiltins()

// AUDIT-2 12-04 (#3882 NO-GO, G3): a grid change that ADDS SEVERAL charts — its Undo forgets EVERY added chart's tickers,
// not only the first's. The corpus's own grid intents, with their own phrasing and canonical plan.
const addedTickers = (board) => Object.keys(board.state.groupSyms).filter(k => /^N:w-chart-\d+(~|$)/.test(k))
describe('Undo of a grid change that added several charts forgets every one\'s tickers (groupSyms JSON-identical)', () => {
  for (const [id, adds] of [['grid.add-new.adds', 2], ['grid.four.named', 3]]) {
    it(`${id}: ${adds} charts added, all their N:<id> keys go on Undo`, async () => {
      const intent = corpus.intents.find(x => x.id === id)
      const say = phrasingsOf(intent)[0].text
      const m = await replay({ board: intent.board, seed: intent.seed, kinds: intent.kinds, steps: [] }, `${id} · start`)
      const start = exactState(m.board)
      expect(addedTickers(m.board)).toEqual([])
      document.body.innerHTML = ''
      const m2 = await replay({ board: intent.board, seed: intent.seed, kinds: intent.kinds, steps: [{ say, model: intent.model, expect: intent.expect }] }, `${id} · added`)
      expect(addedTickers(m2.board).length, `NON-VACUITY: each of the ${adds} added charts wrote its own ticker`).toBe(adds)
      document.body.innerHTML = ''
      const m3 = await replay({ board: intent.board, seed: intent.seed, kinds: intent.kinds, steps: [{ say, model: intent.model, expect: intent.expect }, { say: 'undo' }] }, `${id} · undo`)
      expect(addedTickers(m3.board), 'no added chart\'s ticker is left').toEqual([])
      expect(exactState(m3.board)).toBe(start)
    }, 60000)
  }
})

// AUDIT-2 12-04 (G4): the capreg harness's exact-Undo check (`exactlyRestored`, BASELINE property 4) compares the TICKERS as
// well as the widgets: same widgets with a ticker left behind, a null left in its place, or the map reordered all fail it.
describe('the capreg exact-Undo check compares groupSyms too', () => {
  const W = [{ id: 'c1', type: 'chart', color: 'N', x: 0, y: 0, w: 12, h: 20, opts: {} }]
  const boardOf = (groupSyms) => ({ state: { widgets: JSON.parse(JSON.stringify(W)), groupSyms } })
  const ctxOf = (board, startBoard) => ({ board, p: { st: { calls: [] }, transcript: () => '' }, since: { calls: 0, turns: 0, receipts: 0, refusals: 0 }, startExact: exactState(startBoard) })
  const START = { A: 'SPY', 'N:c1': 'NVDA' }
  it('CONTROL: the same widgets and tickers pass', () => {
    expect(() => checkExpect(ctxOf(boardOf({ ...START }), boardOf({ ...START })), { exactlyRestored: true }, 'same')).not.toThrow()
  })
  for (const [why, after] of [
    ['a ticker left under an added chart\'s id', { ...START, 'N:w-chart-1': 'AMD' }],
    ['a null left where the key was', { ...START, 'N:w-chart-1': null }],
    ['the map reordered', { 'N:c1': 'NVDA', A: 'SPY' }],
  ]) {
    it(`${why}: the same widgets do not pass`, () => {
      expect(() => checkExpect(ctxOf(boardOf(after), boardOf({ ...START })), { exactlyRestored: true }, why)).toThrow(/widgets and tickers are byte-identical/)
    })
  }
})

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

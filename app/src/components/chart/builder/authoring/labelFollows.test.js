// (2026-12-12, canary breadth-004, 5 of 5 runs) "Nasdaq" switched the line from NYSE:NETHL to NASDAQ:NETHL and the legend
// still read "NYSE net new highs". A text the DOOR wrote follows the thing it names; a member's own words never move.
import { describe, expect, it } from 'vitest'
import { applyTurn, newAuthoringState, openAuthoringState, undo } from './authoringState'
import { nameFromAssistant, renameTurn } from './authoringSession'
import { keepAssistantLabel, keepAssistantName } from './readableName'
import { movedWords, withWordsMoved } from './labelFollows'

const CLOSE = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const sym = (value, child = CLOSE) => ({ type: 'sym', value, args: [child] })
const call = (name, ...args) => ({ type: 'call', name, args })
const gateCtx = { symbol: 'AAPL', tf: 'D' }
const patch = (state, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: state.revision, disposition: 'change', ops, assumptions: [] })
function turn(state, words, ops, { door = true } = {}) {
  let env = patch(state, ops)
  if (!state.working) env = nameFromAssistant(state, env, words, gateCtx, keepAssistantName, keepAssistantLabel)
  const out = applyTurn(state, env, { gateCtx, memberWords: words, ...(door ? { doorWords: words } : {}) })
  expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
  return out.state
}
const labels = (s) => Object.fromEntries(s.working.plots.map((p) => [p.key, p.label]))
const breadth = (market, extra = []) => [{ op: 'create', name: 'NYSE Net New Highs-Lows', placement: 'pane', primary: 'net', outputs: [
  { key: 'net', label: 'NYSE net new highs', tree: sym(`${market}:NETHL`) },
  { key: 'ma', label: '10-day SMA', tree: call('sma', sym(`${market}:NETHL`), num(10)) }, ...extra] }]
const toNasdaq = [{ op: 'set_output_tree', output: 'net', tree: sym('NASDAQ:NETHL') },
  { op: 'set_output_tree', output: 'ma', tree: call('sma', sym('NASDAQ:NETHL'), num(10)) }]
const ASK = 'Net new highs minus new lows on the NYSE with a 10 day MA'

describe('a text the door wrote follows what it names', () => {
  it('THE FINDING: the market in a label, and in the kept name', () => {
    const s = turn(turn(newAuthoringState(), ASK, breadth('NYSE')), 'Nasdaq', toNasdaq)
    expect(labels(s)).toMatchObject({ net: 'Nasdaq net new highs', ma: '10-day SMA' })
    expect(s.working.meta.name).toBe('Nasdaq Net New Highs-Lows')
    const back = turn(s, 'back to NYSE', breadth('NYSE')[0].outputs.map((o) => ({ op: 'set_output_tree', output: o.key, tree: o.tree })))
    expect(labels(back).net).toBe('NYSE net new highs')          // a moved text is still the door's
    expect(labels(undo(s)).net).toBe('NYSE net new highs')
  })
  it('a ticker, a timeframe and a bracketed source', () => {
    const of = (a, b, label) => withWordsMoved(label, movedWords(a, b))
    expect(of({ type: 'op', name: '/', args: [CLOSE, sym('SPY')] }, { type: 'op', name: '/', args: [CLOSE, sym('QQQ')] }, 'RS vs SPY')).toBe('RS vs QQQ')
    const tf = (value) => ({ type: 'tf', value, args: [call('ema', CLOSE, num(10))] })
    expect(of(tf('W'), tf('M'), 'Weekly EMA')).toBe('Monthly EMA')
    expect(of(call('ema', { type: 'series', name: 'high' }, num(20)), call('ema', { type: 'series', name: 'low' }, num(20)), 'EMA 20 (High)')).toBe('EMA 20 (Low)')
  })
  it('a table header and a setting that name the same thing', () => {
    const table = { op: 'set_table', position: 'top_right', cells: [{ row: 0, col: 0, text: 'NYSE' }, { row: 0, col: 1, output: 'net' }, { row: 1, col: 0, text: 'Trend' }] }
    const input = { op: 'set_input', input: { key: 'lim', label: 'NYSE limit', default: 5 } }
    const flag = { key: 'hot', label: 'Above limit', tree: { type: 'op', name: '>', args: [sym('NYSE:NETHL'), { type: 'series', name: 'lim' }] } }
    const create = breadth('NYSE', [flag]); create[0].inputs = [input.input]
    const s = turn(turn(newAuthoringState(), ASK, [...create, table]), 'Nasdaq', [...toNasdaq,
      { op: 'set_output_tree', output: 'hot', tree: { type: 'op', name: '>', args: [sym('NASDAQ:NETHL'), { type: 'series', name: 'lim' }] } }])
    expect(JSON.stringify(s.working)).not.toContain('"NYSE')
    expect(JSON.stringify(s.working)).toContain('"Nasdaq"')
    // (2026-12-19) a flag that compares the chart's series with a setting is not a calculator, so the table's header
    // cell no longer names the indicator "Nasdaq": it keeps the name it was built with, with the market moved
    expect(s.working.meta.name).toBe('Nasdaq Net New Highs-Lows')
    expect(s.working.inputs.find((x) => x.key === 'lim').label).toBe('Nasdaq limit')
  })
})

describe('⛔ what never moves', () => {
  it('a label the member gave in their own words', () => {
    const s = turn(turn(newAuthoringState(), `${ASK}, label it "NYSE net new highs"`, breadth('NYSE')), 'Nasdaq', toNasdaq)
    expect(labels(s).net).toBe('NYSE net new highs')
  })
  it('a name the member typed', () => {
    const made = turn(newAuthoringState(), ASK, breadth('NYSE'))
    const named = renameTurn(made, 'My NYSE board', { gateCtx }).state
    expect(turn(named, 'Nasdaq', toNasdaq).working.meta.name).toBe('My NYSE board')
  })
  it('an indicator opened from the store: nobody can say who wrote its labels', () => {
    const made = turn(newAuthoringState(), ASK, breadth('NYSE'))
    expect(labels(turn(openAuthoringState(made.working), 'Nasdaq', toNasdaq)).net).toBe('NYSE net new highs')
  })
  it('a label the assistant renamed itself in the same patch', () => {
    const s = turn(turn(newAuthoringState(), ASK, breadth('NYSE')), 'Nasdaq', [...toNasdaq, { op: 'rename_output', output: 'net', label: 'NYSE-style net highs' }])
    expect(labels(s).net).toBe('NYSE-style net highs')
  })
  it('a line whose own reads did not change, and a shared name while another line still reads the old market', () => {
    const s = turn(turn(newAuthoringState(), ASK, breadth('NYSE')), 'the average on Nasdaq', [toNasdaq[1]])
    expect(labels(s).net).toBe('NYSE net new highs')
    expect(s.working.meta.name).toBe('NYSE Net New Highs-Lows')
  })
  it('words that only contain the old one, an everyday word, or two things moving at once', () => {
    expect(withWordsMoved('SPYDER, SPY2 and SPY', [['SPY', 'QQQ']])).toBe('SPYDER, SPY2 and QQQ')
    const high = (name) => ({ type: 'op', name: '>', args: [{ type: 'series', name: 'volume' }, { type: 'series', name }] })
    expect(withWordsMoved('High Volume', movedWords(high('high'), high('low')))).toBe('High Volume')
    const two = (a, b) => ({ type: 'op', name: '/', args: [sym(a), sym(b)] })
    expect(movedWords(two('SPY', 'IWM'), two('QQQ', 'DIA'))).toEqual([])
  })
})

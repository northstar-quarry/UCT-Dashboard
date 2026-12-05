// Request coverage, plan-independent (owner directive 2026-12-05): a clause the member asked for that the turn never acted on
// is said even when the model declared nothing for it. Failing-first on the owner's own shape.
import { describe, it, expect } from 'vitest'
import { requestClauses, contentWords, vocabFromCatalogRows } from './requestClauses'
import { uncoveredClauses, unfulfilledLines, SKIPPED } from './fulfilment'

// a small local fixture of the catalog's row shape (the real vocabulary is the indicator catalog's rows)
const VOCAB = vocabFromCatalogRows([
  { id: 'rsi', name: 'Relative Strength Index', shortName: 'RSI' },
  { id: 'macd', name: 'MACD', shortName: 'MACD' },
  { id: 'atr', name: 'Average True Range', shortName: 'ATR' },
  { id: 'movingAverage', name: 'Moving Average', shortName: 'MA',
    inputs: [{ key: 'maType', options: [{ value: 'sma', label: 'SMA' }, { value: 'ema', label: 'EMA' }, { value: 'close', label: 'Close' }] }] },
])
const BOARD = new Set(['SPY', 'QQQ', 'AAPL', 'NVDA', 'TSLA', 'AMD'])
const isSymbol = (s) => BOARD.has(s)
const ran = (said, actions = []) => ({ kind: 'ok', actions, said })

const OWNER = 'add RSI to the top chart, remove the SMA 200 from QQQ and make the bottom two weekly'

describe('requestClauses — structural split', () => {
  it('the owner\'s shape is three clauses', () => {
    expect(requestClauses(OWNER, VOCAB).map(c => c.text)).toEqual([
      'add RSI to the top chart', 'remove the SMA 200 from QQQ', 'make the bottom two weekly'])
  })
  it('"RSI and MACD on AAPL" splits (both sides carry content words)', () => {
    expect(requestClauses('add RSI and MACD on AAPL', VOCAB).map(c => c.text)).toEqual(['add RSI', 'MACD on AAPL'])
  })
  it('"buy and hold" carries no content words: no clause', () => {
    expect(requestClauses('buy and hold', VOCAB)).toEqual([])
  })
  it('"RSI 14 on AAPL": 14 belongs to RSI', () => {
    const [c] = requestClauses('RSI 14 on AAPL', VOCAB)
    expect(c.words.map(w => [w.kind, w.word])).toEqual([['indicator', 'RSI'], ['symbol', 'AAPL']])
  })
  it('"200-day SMA" and "15 min" absorb their numbers; "bottom two" is one target', () => {
    expect(contentWords('remove the 200-day SMA', VOCAB).map(w => w.kind)).toEqual(['indicator'])
    expect(contentWords('set it to 15 min', VOCAB).map(w => [w.kind, w.canon])).toEqual([['timeframe', '15']])
    expect(contentWords('make the bottom two weekly', VOCAB).map(w => [w.type, w.kind])).toEqual([['target', 'position'], ['object', 'timeframe']])
  })
  it('chit-chat, questions and a lone "I" are not request clauses', () => {
    expect(requestClauses('thanks, that looks great!', VOCAB)).toEqual([])
    expect(requestClauses('what is the RSI on AAPL', VOCAB)).toEqual([])
    expect(requestClauses('I think so', VOCAB)).toEqual([])
  })
  it('a number with a comma inside is not cut', () => {
    expect(requestClauses('set an alert on AAPL at 1,000', VOCAB)).toHaveLength(1)
  })
})

describe('uncoveredClauses — the turn against the request', () => {
  // the plan silently drops the remove: two ops, two declared items, nothing about the SMA
  const ops = [
    { action: 'indicator.add', target: 'i1', args: { defId: 'rsi' } },
    { action: 'chart.setTimeframe', target: 'c2', args: { timeframe: 'W' } },
    { action: 'chart.setTimeframe', target: 'c3', args: { timeframe: 'W' } },
  ]
  const items = [
    { id: 's1', quote: 'add RSI to the top chart', kind: 'new', change: true, ops: [0], targets: [], depends_on: [] },
    { id: 's2', quote: 'make the bottom two weekly', kind: 'new', change: true, ops: [1, 2], targets: [], depends_on: [] },
  ]
  const outcomes = [ran('Added RSI', ['indicator.add']), ran('Timeframe → Weekly', ['chart.setTimeframe'])]

  it('FAILING-FIRST: the declared-items check alone says nothing (the model never declared the remove)', () => {
    expect(unfulfilledLines(OWNER, { items, ops, outcomes })).toEqual([])
  })
  it('the owner\'s shape: says exactly the clause that was not done', () => {
    const got = uncoveredClauses(OWNER, { vocab: VOCAB, ops, outcomes, items, isSymbol })
    expect(got.map(g => g.line)).toEqual([SKIPPED('remove the SMA 200 from QQQ')])
    expect(got[0].line).toBe('Not done: “remove the SMA 200 from QQQ” — I didn’t act on it.')
  })
  it('with no items at all (the model declared nothing) the same clause is said', () => {
    expect(uncoveredClauses(OWNER, { vocab: VOCAB, ops, outcomes, isSymbol }).map(g => g.clause)).toEqual(['remove the SMA 200 from QQQ'])
  })
  it('control — everything done: the remove ran by instance id and its receipt names it → nothing said', () => {
    const all = [...ops, { action: 'indicator.remove', target: 'i2', args: { instance: 'x7' } }]
    const outs = [...outcomes, ran('Removed SMA 200', ['indicator.remove'])]
    expect(uncoveredClauses(OWNER, { vocab: VOCAB, ops: all, outcomes: outs, isSymbol })).toEqual([])
  })
  it('control — the remove is covered by the context entry its op names (no receipt words needed)', () => {
    const all = [...ops, { action: 'indicator.remove', target: 'i2', args: { instance: 'x7' } }]
    expect(uncoveredClauses(OWNER, { vocab: VOCAB, ops: all, outcomes, isSymbol, refDesc: { x7: ['SMA 200'] } })).toEqual([])
  })
  it('"RSI and MACD on AAPL" with only RSI added → the MACD clause is not done', () => {
    const got = uncoveredClauses('add RSI and MACD on AAPL', { vocab: VOCAB, ops: [ops[0]], outcomes: [outcomes[0]], isSymbol })
    expect(got.map(g => g.line)).toEqual(['Not done: “MACD on AAPL” — I didn’t act on it.'])
  })
  it('a change item quoting both indicators covers nothing by its quote: MACD is still not done', () => {
    const its = [{ id: 's1', quote: 'add RSI with MACD to AAPL', kind: 'new', change: true, ops: [0], targets: [], depends_on: [] }]
    const got = uncoveredClauses('add RSI with MACD to AAPL', { vocab: VOCAB, ops: [ops[0]], outcomes: [outcomes[0]], items: its, isSymbol })
    expect(got.map(g => g.line)).toEqual(['Not done: MACD in “add RSI with MACD to AAPL” — I didn’t act on it.'])
  })
  it('control — "RSI 14 on AAPL" done with its length: nothing said', () => {
    const op = { action: 'indicator.add', target: 'i1', args: { defId: 'rsi', inputs: { period: 14 } } }
    expect(uncoveredClauses('RSI 14 on AAPL', { vocab: VOCAB, ops: [op], outcomes: [ran('Added RSI 14')], isSymbol })).toEqual([])
  })
  it('control — "buy and hold" and politeness: nothing said, whatever ran', () => {
    expect(uncoveredClauses('buy and hold, thanks!', { vocab: VOCAB, ops: [], outcomes: [], isSymbol })).toEqual([])
  })
  it('a target-only clause ("…and QQQ too") is said only when the symbol is known and nothing produced names it', () => {
    const one = [{ action: 'indicator.add', target: 'i1', args: { defId: 'rsi' } }]
    const msg = 'add RSI to SPY and QQQ too'
    expect(uncoveredClauses(msg, { vocab: VOCAB, ops: one, outcomes: [ran('Added RSI')], isSymbol, refDesc: { i1: ['SPY'] } }).map(g => g.clause)).toEqual(['QQQ too'])
    const two = [...one, { action: 'indicator.add', target: 'i2', args: { defId: 'rsi' } }]
    expect(uncoveredClauses(msg, { vocab: VOCAB, ops: two, outcomes: [ran('Added RSI')], isSymbol, refDesc: { i1: ['SPY'], i2: ['QQQ'] } })).toEqual([])
    // "OK" is not a symbol the board or the plan knows → never said
    expect(uncoveredClauses('add RSI to SPY, OK', { vocab: VOCAB, ops: one, outcomes: [], isSymbol, refDesc: { i1: ['SPY'] } })).toEqual([])
  })
  it('a clause answered by a verified non-change item is not said', () => {
    const its = [{ id: 's1', quote: 'show me the ATR on NVDA', kind: 'question', change: false, ops: [], targets: [], depends_on: [] }]
    expect(uncoveredClauses('show me the ATR on NVDA', { vocab: VOCAB, ops: [], outcomes: [], items: its, isSymbol })).toEqual([])
  })
  it('an invented quote does not count: the clause is still said', () => {
    const its = [{ id: 's1', quote: 'show me the ATR on NVDA please', kind: 'question', change: false, ops: [], targets: [], depends_on: [] }]
    expect(uncoveredClauses('show me the ATR on NVDA', { vocab: VOCAB, ops: [], outcomes: [], items: its, isSymbol })).toHaveLength(1)
  })
  it('a clause already said by the declared-items check is never said twice', () => {
    expect(uncoveredClauses(OWNER, { vocab: VOCAB, ops, outcomes, isSymbol, skipQuotes: ['remove the SMA 200 from QQQ'] })).toEqual([])
  })
})

describe('already in place (AUDIT A6): a timeframe that already holds is done', () => {
  const W = 'make SPY weekly'
  it('every chart the clause means already shows it → nothing said', () => {
    expect(uncoveredClauses(W, { vocab: VOCAB, ops: [], outcomes: [], isSymbol, charts: [{ symbol: 'SPY', timeframe: 'W' }, { symbol: 'QQQ', timeframe: 'D' }] })).toEqual([])
  })
  it('not every chart the clause means shows it → said', () => {
    expect(uncoveredClauses(W, { vocab: VOCAB, ops: [], outcomes: [], isSymbol, charts: [{ symbol: 'SPY', timeframe: 'W' }, { symbol: 'SPY', timeframe: 'D' }] })).toHaveLength(1)
  })
  it('positions only: held only when EVERY chart holds it', () => {
    const msg = 'make the bottom two weekly'
    expect(uncoveredClauses(msg, { vocab: VOCAB, ops: [], outcomes: [], isSymbol, charts: [{ symbol: 'SPY', timeframe: 'W' }, { symbol: 'QQQ', timeframe: 'W' }] })).toEqual([])
    expect(uncoveredClauses(msg, { vocab: VOCAB, ops: [], outcomes: [], isSymbol, charts: [{ symbol: 'SPY', timeframe: 'D' }, { symbol: 'QQQ', timeframe: 'W' }] })).toHaveLength(1)
  })
  it('an indicator is never read as held (its presence cannot say add or remove)', () => {
    expect(uncoveredClauses('remove the SMA 200 from QQQ', { vocab: VOCAB, ops: [], outcomes: [], isSymbol, charts: [{ symbol: 'QQQ', timeframe: 'D' }] })).toHaveLength(1)
  })
})

describe('log plumbing: every uncovered clause carries a reason code', () => {
  it('object-missing (an object word not produced) vs target-missing (a known symbol nothing produced)', () => {
    const got = uncoveredClauses('add RSI to SPY and MACD to QQQ, and AMD too', { vocab: VOCAB, ops: [{ action: 'indicator.add', target: 'i1', args: { defId: 'rsi' } }], outcomes: [], isSymbol, refDesc: { i1: ['SPY'] } })
    expect(got.map(g => [g.clause, g.reason])).toEqual([['MACD to QQQ', 'object-missing'], ['AMD too', 'target-missing']])
  })
})

// AUDIT C6 (#3979): the soft "and" rule — split only when BOTH sides carry content words
describe('softSplit: "and" splits only between two sides with content words', () => {
  it('one side without content words: the clause stays WHOLE ("…buy and hold")', () => {
    expect(requestClauses('set SPY to buy and hold', VOCAB).map(c => c.text)).toEqual(['set SPY to buy and hold'])
  })
  it('both sides with content words: two clauses', () => {
    expect(requestClauses('add RSI to SPY and MACD to QQQ', VOCAB).map(c => c.text)).toEqual(['add RSI to SPY', 'MACD to QQQ'])
  })
  it('"&" follows the same rule', () => {
    expect(requestClauses('add RSI to SPY & MACD to QQQ', VOCAB).map(c => c.text)).toEqual(['add RSI to SPY', 'MACD to QQQ'])
    expect(requestClauses('set SPY to buy & hold', VOCAB).map(c => c.text)).toEqual(['set SPY to buy & hold'])
  })
})

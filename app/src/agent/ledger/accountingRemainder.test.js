// M1 PR3 — the remainder of a model plan with no items (accountingRun.remainderSpans; S3: report-only, 0 false lines on
// ideal plans). The panel's own step reader is stood in by a table: clause words → the ops it reads them as.
import { describe, it, expect } from 'vitest'
import { remainderSpans } from './accountingRun.js'
import { CLAUSE_SEP } from '../compound'

// table: words → [action] or [[action, args]]
const reader = (table) => (t) => (t in table ? { ops: table[t].map(a => (Array.isArray(a) ? { action: a[0], args: a[1] } : { action: a })) } : { say: 'no reader' })
const words = (w, span) => w.slice(span.start, span.end)

describe('remainderSpans', () => {
  it('a clause the plan left out, when the plan carries every other clause in the readers\' own actions, is named', () => {
    const w = 'make the qqq chart weekly, then add rsi'
    const read = reader({ 'make the qqq chart weekly': [['chart.setTimeframe', { timeframe: 'W' }]], 'add rsi': [['indicator.add', { defId: 'rsi' }]] })
    const got = remainderSpans(w, { ops: [{ action: 'chart.setTimeframe', args: { timeframe: 'W' } }], read, sep: CLAUSE_SEP })
    expect(got.map(s => words(w, s))).toEqual(['add rsi'])
  })
  it('the ideal plan: nothing', () => {
    const w = 'make the qqq chart weekly, then add rsi'
    const read = reader({ 'make the qqq chart weekly': ['chart.setTimeframe'], 'add rsi': ['indicator.add'] })
    expect(remainderSpans(w, { ops: [{ action: 'chart.setTimeframe' }, { action: 'indicator.add' }], read, sep: CLAUSE_SEP })).toEqual([])
  })
  it('S3: ONE composite op that carries several clauses (a grid with its timeframe; one column op) is never a dropped clause', () => {
    const w = 'Create four charts in a grid, all on the daily timeframe'
    const read = reader({ 'Create four charts in a grid': ['chartGrid.set'], 'all on the daily timeframe': [['chart.setTimeframe', { timeframe: 'D' }]] })
    expect(remainderSpans(w, { ops: [{ action: 'chartGrid.set', args: { n: 4, tf: 'D' } }], read, sep: CLAUSE_SEP })).toEqual([])
    const w2 = 'show RVOL and hide Volume on this watchlist'
    const read2 = reader({ 'show RVOL': [['list.showColumn', { column: 'rvol' }]], 'hide Volume on this watchlist': [['list.hideColumn', { column: 'volume' }]] })
    expect(remainderSpans(w2, { ops: [{ action: 'watchlist.setColumns', args: { add: ['RVOL'], remove: ['volume'] } }], read: read2, sep: CLAUSE_SEP })).toEqual([])
    const w3 = 'open AAPL and MSFT in new charts'
    const read3 = reader({ 'open AAPL': [['chart.setSymbol', { symbol: 'AAPL' }]], 'MSFT in new charts': [['widget.addCharts', { symbols: ['MSFT'] }]] })
    expect(remainderSpans(w3, { ops: [{ action: 'widget.addCharts', args: { symbols: ['AAPL', 'MSFT'] } }], read: read3, sep: CLAUSE_SEP })).toEqual([])
  })
  it('S3: a clause no reader takes means nothing is said about any clause', () => {
    const w = 'Show SPY, QQQ, NVDA and TSLA in four equal panels'
    const read = reader({ 'Show SPY': ['chart.setSymbol'] })
    expect(remainderSpans(w, { ops: [{ action: 'chartGrid.set' }], read, sep: CLAUSE_SEP })).toEqual([])
  })
  it('one clause, no plan, no reader: nothing (never a guess)', () => {
    expect(remainderSpans('add rsi', { ops: [{ action: 'x' }], read: reader({ 'add rsi': ['indicator.add'] }), sep: CLAUSE_SEP })).toEqual([])
    expect(remainderSpans('a and b', { ops: [], read: reader({}), sep: CLAUSE_SEP })).toEqual([])
  })
})

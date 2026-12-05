// Merge of #3819 into #3779 (2026-12-04): the shown table now carries formatted CELLS ("Aug 24, 2015", "+3.00 pp"), and
// study.js's tableOf shows them. The KEPT result a later write reads ({from: <as>}: study.openCharts rows, the symbols of
// widget.addCharts / watchlist.add) must keep the RAW identity keys: an ISO `date` and a ticker `symbol`. A formatted date
// would not parse as YYYY-MM-DD, so a chart opened from the result would lose its date. Made-up symbols and figures.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../marketdata/client', () => ({ readData: vi.fn() }))
vi.mock('../trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't1' }))
import { readData } from '../marketdata/client'
import { answerStudy } from './study'
import { registerStudyResults, studyRowsOf } from './studyResults'

const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'find', in: { x: { ds: 'price.daily', key: { symbol: 'ZQA' }, field: 'day_pct' } }, args: {} }], show: { tables: ['$n1'], summary: 'tables.v1' } })

const ENV = {
  status: 'ok', isolated: true,
  data: {
    nodes: [{ id: 'n1', status: 'ok', handle: { type: 'events', ref: 'rs:t1:n1' } }],
    answer: {
      header: 'Dates: today is 2026-11-25.', text: ['2 events.'], notes: [], template: 'tables.v1',
      tables: [{
        id: 'n1', ref: 'rs:t1:n1', type: 'events', model: 'none', lineage: ['uct/price'],
        columns: [{ key: 'symbol', type: 'text', label: 'Symbol' }, { key: 'date', type: 'date', label: 'Event date' },
          { key: 'day_pct', type: 'percent', label: 'Day change' }],
        rows: [{ symbol: 'ZQA', date: '2015-08-24', day_pct: -3.5 }, { symbol: 'ZQB', date: '2020-03-09', day_pct: -7.25 }],
        cells: [['ZQA', 'Aug 24, 2015', '-3.50%'], ['ZQB', 'Mar 9, 2020', '-7.25%']],
        page: { rows: 2, of: 2 },
      }],
    },
  },
}

let off
beforeEach(() => { readData.mockReset(); readData.mockResolvedValue(ENV); off = registerStudyResults(() => true) })
afterEach(() => off?.())

describe('a kept study result keeps the raw identity keys, whatever the member is shown', () => {
  it('⛔ the kept rows carry ISO dates and tickers, not the formatted cells', async () => {
    const a = await answerStudy({ plan: PLAN, as: 'drops' })
    // the member is shown the formatted cells (#3819)
    expect(a.table.rows[0].date).toBe('Aug 24, 2015')
    // the kept result, what a later write reads, keeps the raw keys (#3779)
    expect(studyRowsOf('drops')).toEqual([{ symbol: 'ZQA', date: '2015-08-24' }, { symbol: 'ZQB', date: '2020-03-09' }])
    expect(studyRowsOf('lastStudy')).toEqual([{ symbol: 'ZQA', date: '2015-08-24' }, { symbol: 'ZQB', date: '2020-03-09' }])
  })

  it('⭐ CONTROL: an older answer without cells keeps the same rows', async () => {
    const { cells: _c, ...t } = ENV.data.answer.tables[0]
    readData.mockResolvedValue({ ...ENV, data: { ...ENV.data, answer: { ...ENV.data.answer, tables: [t] } } })
    await answerStudy({ plan: PLAN, as: 'drops' })
    expect(studyRowsOf('drops')).toEqual([{ symbol: 'ZQA', date: '2015-08-24' }, { symbol: 'ZQB', date: '2020-03-09' }])
  })
})

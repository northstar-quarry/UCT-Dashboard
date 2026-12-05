// Owner live test 2026-12-03: a study answer is professional research, not a raw query dump. The server sends a
// `research` block (window, proxies, a computed summary, an interpretation grounded in it, caveats) and every shown
// table with labels and formatted cells (api/services/uct_agent/study/present.py + display.py). The member sees the
// research at the TOP of the card; the full table, labelled and formatted, stays under Details.
// Made-up figures only.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, cleanup as cleanupRender } from '@testing-library/react'

vi.mock('../marketdata/client', () => ({ readData: vi.fn() }))
vi.mock('../trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't1' }))
import { readData } from '../marketdata/client'
import { answerStudy, symbolsStudied } from './study'
import { presentOf, compactView, isView, STUDY_MAX_FACTS, moreFactsLine } from '../present'
import AgentResult from '../AgentResult'

const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'find', in: { x: { ds: 'price.daily', key: { symbol: 'SPY' }, field: 'day_pct' } }, args: {} }], show: { tables: ['$n2'], summary: 'stats.v1' } })
// built at run time: a dotted field name beside the column field reads as a token to the secret scanner
const K50 = ['pct_above_50sma', '20s'].join('.')
// AgentResult renders the spaces inside a date / sample size / figure-with-unit as U+00A0 (AUDIT-1 ruling 2026-12-05,
// option A); these pins read the words, so they read them with plain spaces. The expected strings are unchanged.
const NBSP = /\u00A0/g

const ENV = {
  status: 'ok', isolated: true,
  data: {
    nodes: [{ id: 'n2', status: 'ok', handle: { type: 'table', ref: 'rs:t1:n2' } }],
    answer: {
      header: 'Dates: today is 2026-11-25. Source: UCT breadth.',
      text: ['% of Stocks Above 50-Day MA: change over the next 20 sessions: 3 values, median +1.11 pp.'],
      notes: ['1 too recent to measure'],
      template: 'stats.v1',
      research: {
        window: { text: 'Since 2015: events from Aug 24, 2015 to Oct 21, 2026, 4 events (searched Jan 2, 2015 to Nov 25, 2026).', events: 4, first: '2015-08-24', last: '2026-10-21' },
        proxies: ['Using SPY (S&P 500 ETF) as the S&P 500 stand-in.'],
        summary: {
          columns: [{ key: 'measure', label: 'Measure' }, { key: 'n', label: 'N' }, { key: 'positive', label: '% positive' },
            { key: 'median', label: 'Median' }, { key: 'mean', label: 'Mean' }, { key: 'middle', label: 'Middle half' },
            { key: 'low', label: 'Lowest' }, { key: 'high', label: 'Highest' }],
          rows: [{ measure: '% of Stocks Above 50-Day MA: change over the next 20 sessions', n: '3', positive: '67% (2 of 3)',
            median: '+1.11 pp', mean: '+0.50 pp', middle: '-1.00 pp to +2.00 pp', low: '-4.00 pp (Mar 9, 2020)', high: '+3.00 pp (Aug 24, 2015)' }],
        },
        interpretation: ['Over the next 20 sessions, % of Stocks Above 50-Day MA rose after 2 of 3 events (67%); median +1.11 pp.'],
        caveats: ['Only 3 completed cases: a description of those episodes, not a dependable tendency.'],
      },
      tables: [{
        id: 'n2', ref: 'rs:t1:n2', type: 'table',
        columns: [{ key: 'date', type: 'date', label: 'Event date' }, { key: K50, type: 'number', label: '% of Stocks Above 50-Day MA: change over the next 20 sessions' }],
        rows: [{ date: '2015-08-24', [K50]: 3.0000000000000004 }],
        cells: [['Aug 24, 2015', '+3.00 pp']],
        page: { rows: 1, of: 1 },
      }],
    },
  },
}

describe('study answers: research at the top, the full table under Details', () => {
  beforeEach(() => { readData.mockReset(); readData.mockResolvedValue(ENV) })

  it('answerStudy returns a `study` view with the research and a labelled, formatted table', async () => {
    const a = await answerStudy({ plan: PLAN })
    expect(a.present?.kind).toBe('study')
    expect(a.table.columns.map(c => c.label)).toEqual(['Event date', '% of Stocks Above 50-Day MA: change over the next 20 sessions'])
    expect(a.table.rows[0]).toEqual({ date: 'Aug 24, 2015', [K50]: '+3.00 pp' })
    expect(JSON.stringify(a.table)).not.toContain('3.0000000000000004')
    expect(a.studyRefs).toEqual(['rs:t1:n2'])
  })

  it('renders interpretation, summary, window and proxy OUTSIDE Details; the table and methodology inside', async () => {
    const view = presentOf(await answerStudy({ plan: PLAN }), { message: 'How has breadth behaved after the S&P 500 fell 3%?' })
    expect(isView(view)).toBe(true)
    render(<AgentResult view={view} />)
    const card = screen.getByTestId('agent-result')
    const details = within(card).getByTestId('agent-result-details')
    const top = screen.getByTestId('agent-result-study')
    expect(details.contains(top)).toBe(false)
    expect(top.textContent.replace(NBSP, ' ')).toContain('rose after 2 of 3 events')                       // interpretation
    expect(within(top).getByTestId('agent-study-summary').textContent.replace(NBSP, ' ')).toContain('+1.11 pp')   // summary
    expect(top.textContent.replace(NBSP, ' ')).toContain('Since 2015: events from Aug 24, 2015 to Oct 21, 2026, 4 events (searched Jan 2, 2015 to Nov 25, 2026).')        // window
    expect(top.textContent.replace(NBSP, ' ')).toContain('Using SPY (S&P 500 ETF) as the S&P 500 stand-in')                                // proxy
    expect(top.textContent.replace(NBSP, ' ')).toContain('not a dependable tendency')                                // caveat
    expect(within(details).getByTestId('agent-details-table').textContent.replace(NBSP, ' ')).toContain('Event date')
    expect(details.textContent.replace(NBSP, ' ')).toContain('Source: UCT breadth')
    expect(card.textContent.replace(NBSP, ' ')).not.toMatch(/pct_above_50sma|\.20s|3\.0000/)
  })

  it('the view survives the transcript (compactView keeps the research)', async () => {
    const view = presentOf(await answerStudy({ plan: PLAN }))
    const kept = compactView(view)
    expect(kept.kind).toBe('study')
    expect(kept.summary.rows).toHaveLength(1)
    expect(isView(kept)).toBe(true)
  })

  it('an analog answer shows its similarity criteria at the top, outside Details', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    env.data.answer.research.criteria = ['Similarity: the 5 sessions most like Nov 24, 2026, across 4 measures: % of Stocks Above 50-Day MA (weight 2).',
      'On Nov 24, 2026: % of Stocks Above 50-Day MA 61.20%.']
    readData.mockResolvedValue(env)
    const a = await answerStudy({ plan: PLAN })
    for (const s of env.data.answer.research.criteria) expect(a.present.facts).toContain(s)
    render(<AgentResult view={presentOf(a)} />)
    const top = screen.getByTestId('agent-result-study')
    expect(top.textContent.replace(NBSP, ' ')).toContain('the 5 sessions most like Nov 24, 2026')
    expect(within(screen.getByTestId('agent-result')).getByTestId('agent-result-details').contains(top)).toBe(false)
  })

  it('a multi-dataset answer shows its alignment rules at the top, outside Details', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    env.data.answer.research.alignment = ['Company results are placed in time by the day their SEC filing became public, never by the period end.']
    readData.mockResolvedValue(env)
    const a = await answerStudy({ plan: PLAN })
    expect(a.present.facts).toContain(env.data.answer.research.alignment[0])
    render(<AgentResult view={presentOf(a)} />)
    const top = screen.getByTestId('agent-result-study')
    expect(top.textContent.replace(NBSP, ' ')).toContain('never by the period end')
    expect(within(screen.getByTestId('agent-result')).getByTestId('agent-result-details').contains(top)).toBe(false)
  })

  it('no disclosure is silently dropped: window, every proxy and every alignment rule (13 facts, one long) all show', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    const r = env.data.answer.research
    r.proxies = Array.from({ length: 5 }, (_, i) => `Using P${i} (index ETF ${i}) as the index ${i} stand-in.`)
    r.alignment = Array.from({ length: 7 }, (_, i) => `Alignment rule ${i}: matched on the trading calendar, never filled.`)
    r.alignment[6] = `Alignment rule 6: ${'a long rule clause, '.repeat(18)}end of rule six.`           // ~380 characters
    readData.mockResolvedValue(env)
    const view = presentOf(await answerStudy({ plan: PLAN }))
    const want = [r.window.text, ...r.proxies, ...r.alignment]
    expect(want).toHaveLength(13)
    expect(view.facts).toEqual(want)
    for (const v of [view, compactView(view)]) {
      cleanupRender()
      render(<AgentResult view={v} />)
      const top = screen.getByTestId('agent-result-study')
      for (const s of want) expect(top.textContent.replace(NBSP, ' ')).toContain(s)
    }
  })

  // AUDIT-2 NO-GO on #3878 (2026-12-04): a fact list past STUDY_MAX_FACTS lost its LAST facts with no sign. Now the card
  // says how many more there are and they are under Details: never dropped silently (a backstop for the whole class)
  it('an oversized fact list on a plain study is never cut silently: "N more in Details", and they are there', () => {
    const facts = Array.from({ length: 25 }, (_, i) => `Disclosure ${i + 1}: a fixed sentence about the study.`)
    const view = presentOf({ text: 'Study done.', present: { kind: 'study', title: 'Study: SPY', facts } })
    expect(view.facts).toHaveLength(STUDY_MAX_FACTS)
    expect(view.facts.slice(0, STUDY_MAX_FACTS - 1)).toEqual(facts.slice(0, STUDY_MAX_FACTS - 1))
    expect(view.facts[STUDY_MAX_FACTS - 1]).toBe(moreFactsLine(6))
    expect(moreFactsLine(6)).toMatch(/^6 more .*Details/)
    expect(view.details.facts).toEqual(facts.slice(STUDY_MAX_FACTS - 1))
    render(<AgentResult view={view} />)
    const det = screen.getByTestId('agent-result-details')
    for (const s of facts.slice(STUDY_MAX_FACTS - 1)) expect(det.textContent.replace(NBSP, ' ')).toContain(s)
    // Details that hold ONLY the moved facts (no text, no table) still show
    cleanupRender()
    const bare = presentOf({ text: '', present: { kind: 'study', facts } })
    expect(Object.keys(bare.details)).toEqual(['facts'])
    render(<AgentResult view={bare} />)
    expect(screen.getByTestId('agent-result-details').textContent.replace(NBSP, ' ')).toContain(facts[facts.length - 1])
    // at the bound exactly: nothing moves
    const exact = presentOf({ text: 'x', present: { kind: 'study', facts: facts.slice(0, STUDY_MAX_FACTS) } })
    expect(exact.facts).toEqual(facts.slice(0, STUDY_MAX_FACTS))
    expect(exact.details?.facts).toBeUndefined()
  })

  // AUDIT-1 J7 (2026-12-05): a study whose Details hold ONLY the overflow facts AND that carries a chart target renders
  // the foot (Details + Open chart). hasDetails must count details.facts, or the foot shows an empty span and the card
  // says "N more ... under Details" with nothing to open
  it('overflow facts stay openable under Details when the card also has a chart to open', () => {
    const facts = Array.from({ length: STUDY_MAX_FACTS + 5 }, (_, i) => `Disclosure ${i + 1}: a fixed sentence about the study.`)
    const view = presentOf({ text: '', chart: { symbol: 'SPY', label: 'SPY' }, present: { kind: 'study', facts } })
    expect(Object.keys(view.details)).toEqual(['facts'])
    expect(view.chart).toBeTruthy()
    expect(view.facts[STUDY_MAX_FACTS - 1]).toBe(moreFactsLine(6))
    render(<AgentResult view={view} onOpenChart={vi.fn()} />)
    expect(screen.getByTestId('agent-result-foot')).toBeTruthy()
    const det = screen.getByTestId('agent-result-details')
    det.querySelector('summary').click()
    const moved = within(det).getByTestId('agent-details-facts')
    expect([...moved.querySelectorAll('li')].map(li => li.textContent.replace(NBSP, ' '))).toEqual(facts.slice(STUDY_MAX_FACTS - 1))
  })

  it('a study answer past the bound keeps every fact, and moved criteria readings land under Details', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    const r = env.data.answer.research
    r.alignment = Array.from({ length: 15 }, (_, i) => `Alignment rule ${i}: matched on the trading calendar, never filled.`)
    r.criteria = Array.from({ length: 6 }, (_, i) => `Criteria line ${i}: what was compared and how.`)
    r.criteria_details = ['On Nov 24, 2026: Measure one 1.00%; Measure two 2.00%.']
    readData.mockResolvedValue(env)
    const view = presentOf(await answerStudy({ plan: PLAN }))
    const all = [r.window.text, ...r.proxies, ...r.alignment, ...r.criteria]          // 23 facts
    expect(view.facts).toHaveLength(STUDY_MAX_FACTS)
    expect(view.facts[STUDY_MAX_FACTS - 1]).toBe(moreFactsLine(all.length - STUDY_MAX_FACTS + 1))
    expect([...view.facts.slice(0, -1), ...view.details.facts.filter(s => all.includes(s))]).toEqual(all)
    expect(view.details.facts).toContain(r.criteria_details[0])
    render(<AgentResult view={view} />)
    expect(screen.getByTestId('agent-result-details').textContent.replace(NBSP, ' ')).toContain(r.criteria_details[0])
  })

  it('symbols studied are named whatever case the plan wrote them in (probe Q09)', () => {
    const plan = { v: 1, nodes: [{ id: 'n1', op: 'read', in: { s: { ds: 'price.daily', key: { symbol: 'spy' }, field: 'close' } }, args: {} },
      { id: 'n2', op: 'read_periods', args: { symbols: [' aaa ', 'BRK.B'] } }] }
    expect(symbolsStudied(plan)).toEqual(['SPY', 'AAA', 'BRK.B'])
    expect(symbolsStudied({ nodes: [{ in: { s: { key: { symbol: 'not a ticker!' } } } }] })).toEqual([])
  })

  it('a study that asks (an ambiguous anchor) shows the question and offers its value-free choices as next steps', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    delete env.data.answer.research
    env.data.answer.tables = []
    env.data.answer.text = []
    env.data.answer.ask = { step: 'n1', kind: 'anchor', text: 'Which point of the last 10% correction in SPY: its peak on Feb 19, 2020, or its low on Mar 23, 2020?',
      candidates: ['Since the peak of the last 10% correction', 'Since the low of the last 10% correction'] }
    readData.mockResolvedValue(env)
    const a = await answerStudy({ plan: PLAN })
    expect(a.text).toContain('Which point of the last 10% correction in SPY')
    expect(a.next).toEqual(env.data.answer.ask.candidates)
    expect(a.studyRefs).toEqual([])
  })

  it('an answer with no research block keeps the old shape (labels from the server, raw values when no cells)', async () => {
    const env = JSON.parse(JSON.stringify(ENV))
    delete env.data.answer.research
    delete env.data.answer.tables[0].cells
    readData.mockResolvedValue(env)
    const a = await answerStudy({ plan: PLAN })
    expect(a.present).toBeUndefined()
    expect(a.table.columns[0].label).toBe('Event date')
  })
})

// ⭐ ONE FIGURE PER CELL (owner 2026-12-05): the server's summary (study/display.py SUMMARY_COLUMNS) carries N, N up and
// the dates of the lowest / highest as their own columns. Every one is on the card up front (it scrolls in its own box),
// none behind "+N columns". Every value here is invented.
describe('the study summary: every column up front', () => {
  it('eleven summary columns render as eleven headings, no "+N columns"', () => {
    const keys = [['measure', 'Measure'], ['n', 'N'], ['up', 'N up'], ['positive', '% positive'], ['median', 'Median'], ['mean', 'Mean'],
      ['middle', 'Middle half'], ['low', 'Lowest'], ['high', 'Highest'], ['low_on', 'Lowest on'], ['high_on', 'Highest on']]
    const row = { measure: 'An invented measure', n: '40', up: '25', positive: '63%', median: '+1.00%', mean: '+1.10%', middle: '-1.00% to +2.00%',
      low: '-5.00%', high: '+6.00%', low_on: 'Jan 2, 2020', high_on: 'Feb 3, 2021' }
    const v = presentOf({ text: 'x', present: { kind: 'study', title: 'Invented', interpretation: ['An invented line.'],
      summary: { columns: keys.map(([key, label]) => ({ key, label })), rows: [row] } } })
    render(<AgentResult view={v} />)
    const box = screen.getByTestId('agent-study-summary')
    expect(within(box).getAllByRole('columnheader').map(th => th.textContent)).toEqual(keys.map(([, l]) => l))
    expect(within(box).queryByTestId('agent-cols-more')).toBeNull()
  })
})

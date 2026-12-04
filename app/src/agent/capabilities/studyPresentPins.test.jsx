// AUDIT-2 NO-GO pins for #3819 (J8, J9, J10): the study card through the REAL path, answerStudy -> presentOf.
//  J8  isView must accept a `study` view, or presentOf falls back to plain text and the card vanishes;
//  J9  a study's Details table keeps every column (up to 16), not the generic 8;
//  J10 a study view never copies the full answer text into the card, even when the member asks for depth:
//      the full text sits only under Details.
// Made-up figures only.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../marketdata/client', () => ({ readData: vi.fn() }))
vi.mock('../trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't1' }))
import { readData } from '../marketdata/client'
import { answerStudy } from './study'
import { presentOf, isView } from '../present'

const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'find', in: { x: { ds: 'price.daily', key: { symbol: 'SPY' }, field: 'day_pct' } }, args: {} }], show: { tables: ['$n2'], summary: 'stats.v1' } })
const HEADER = 'Dates: today is Nov 25, 2026. Source: UCT breadth.'
const TEMPLATE_LINE = 'Measure A over the next 20 sessions: 3 values, median +1.11 pp.'
const NOTE = '1 too recent to measure'
const COLS = 10

function env() {
  const columns = Array.from({ length: COLS }, (_, i) => ({ key: `c${i}`, type: 'number', label: `Column ${i}` }))
  const row = Object.fromEntries(columns.map((c, i) => [c.key, i + 0.123456]))
  return {
    status: 'ok', isolated: true,
    data: {
      nodes: [{ id: 'n2', status: 'ok', handle: { type: 'table', ref: 'rs:t1:n2' } }],
      answer: {
        header: HEADER, text: [TEMPLATE_LINE], notes: [NOTE], template: 'stats.v1',
        research: {
          window: { text: 'Events from Aug 24, 2015 to Oct 21, 2026, 4 events.', events: 4 },
          proxies: ['Using SPY (S&P 500 ETF) as the S&P 500 stand-in.'],
          summary: { columns: [{ key: 'measure', label: 'Measure' }, { key: 'n', label: 'N' }, { key: 'median', label: 'Median' }],
            rows: [{ measure: 'Measure A: change over the next 20 sessions', n: '3', median: '+1.11 pp' }] },
          interpretation: ['Over the next 20 sessions, Measure A rose more often than not: up in 2 of 3 cases (67%).'],
          caveats: ['Small sample: only 3 completed cases.'],
        },
        tables: [{ id: 'n2', ref: 'rs:t1:n2', type: 'table', columns, rows: [row],
          cells: [columns.map((_, i) => `${i}.12`)], page: { rows: 1, of: 1 } }],
      },
    },
  }
}

describe('#3819 AUDIT-2 pins: the study view through answerStudy -> presentOf', () => {
  beforeEach(() => { readData.mockReset(); readData.mockResolvedValue(env()) })

  it('J8: presentOf gives a `study` view carrying the interpretation and the summary', async () => {
    const view = presentOf(await answerStudy({ plan: PLAN }), { message: 'How has breadth behaved after the S&P 500 fell 3%?' })
    expect(view.kind).toBe('study')
    expect(isView(view)).toBe(true)
    expect(view.interpretation).toEqual(['Over the next 20 sessions, Measure A rose more often than not: up in 2 of 3 cases (67%).'])
    expect(view.summary.rows).toHaveLength(1)
    expect(view.summary.rows[0].median).toBe('+1.11 pp')
  })

  it(`J9: a study table of ${COLS} columns keeps every column under details.table`, async () => {
    const view = presentOf(await answerStudy({ plan: PLAN }))
    expect(view.kind).toBe('study')
    expect(view.details.table.columns.map(c => c.label)).toEqual(Array.from({ length: COLS }, (_, i) => `Column ${i}`))
    expect(view.details.table.rows[0].c9).toBe('9.12')
  })

  it('J10: asked for depth, the full text is only under Details, never copied into the card', async () => {
    for (const message of ['explain in detail how breadth behaved', 'how has breadth behaved?']) {
      const view = presentOf(await answerStudy({ plan: PLAN }), { message })
      expect(view.kind, message).toBe('study')
      expect(view.text, message).toBeUndefined()
      for (const s of [HEADER, TEMPLATE_LINE, NOTE]) expect(view.details.text, message).toContain(s)
    }
  })
})

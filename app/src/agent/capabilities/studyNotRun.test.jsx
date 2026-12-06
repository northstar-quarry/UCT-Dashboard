// SO-1 (2026-12-06 research fulfilment audit; the owner's "silent omission = failure"): a study step that did not run
// is SAID, first on the card, in the server's own words (study/present.py not_run_lines: answer.refused and
// research.not_run). Before this, a refused step simply vanished from the answer. Made-up figures only.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

vi.mock('../marketdata/client', () => ({ readData: vi.fn() }))
vi.mock('../trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't1' }))
import { readData } from '../marketdata/client'
import { answerStudy } from './study'
import { presentOf, isView } from '../present'
import AgentResult from '../AgentResult'

const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'find', in: { x: { ds: 'price.daily', key: { symbol: 'SPY' }, field: 'day_pct' } }, args: {} }], show: { tables: ['$n2'], summary: 'stats.v1' } })
const SPLIT = "Not run: a split can only use what was known on each event's own session; this condition uses a value measured after the event (an outcome), so the groups would look ahead."
const AFTER = '1 later step(s) that needed it did not run either.'

const SUMMARY = {
  columns: [{ key: 'measure', label: 'Measure' }, { key: 'n', label: 'N' }, { key: 'median', label: 'Median' }],
  rows: [{ measure: 'SPY: return over the next 20 sessions', n: '6', median: '+1.10%' }],
}

function env({ notRun = [SPLIT, AFTER], summary = SUMMARY, interpretation = ['Over the next 20 sessions, SPY rose after 4 of 6 events (67%).'] } = {}) {
  return {
    status: notRun.length ? 'partial' : 'ok', isolated: true,
    data: {
      nodes: [{ id: 'n2', status: 'ok', handle: { type: 'table', ref: 'rs:t1:n2' } }, { id: 'n3', status: 'refused' }],
      answer: {
        header: 'Dates: today is 2026-11-25. Source: UCT breadth.',
        text: ['SPY: return over the next 20 sessions: 6 values, median +1.10%.'],
        notes: [],
        ...(notRun.length ? { refused: notRun } : {}),
        research: { window: null, proxies: [], alignment: [], criteria: [], criteria_details: [], summary, interpretation, caveats: [],
          ...(notRun.length ? { not_run: notRun } : {}) },
        tables: [],
      },
    },
  }
}

describe('SO-1: a step that did not run is said first, never left out', () => {
  beforeEach(() => { readData.mockReset() })

  it('the answer text starts with every Not-run line, before the header', async () => {
    readData.mockResolvedValue(env())
    const a = await answerStudy({ plan: PLAN })
    expect(a.text.split('\n').slice(0, 3)).toEqual([SPLIT, AFTER, 'Dates: today is 2026-11-25. Source: UCT breadth.'])
  })

  it('the card shows the Not-run lines FIRST, outside Details, above the interpretation and summary', async () => {
    readData.mockResolvedValue(env())
    const view = presentOf(await answerStudy({ plan: PLAN }), { message: 'split by whether SPY was up 20 sessions later' })
    expect(view.notRun).toEqual([SPLIT, AFTER])
    render(<AgentResult view={view} />)
    const top = screen.getByTestId('agent-result-study')
    const notRun = within(top).getByTestId('agent-study-not-run')
    expect([...notRun.querySelectorAll('li')].map(li => li.textContent)).toEqual([SPLIT, AFTER])
    const first = top.querySelector('[data-testid^="agent-study-"]')
    expect(first.getAttribute('data-testid')).toBe('agent-study-not-run')
    const details = screen.queryByTestId('agent-result-details')
    expect(details?.contains(notRun) ?? false).toBe(false)
  })

  it('a study where NOTHING ran still shows a card that says so (no summary, no interpretation)', async () => {
    readData.mockResolvedValue(env({ notRun: ['Not run: 2 step(s), because an earlier step did not run.'], summary: null, interpretation: [] }))
    const view = presentOf(await answerStudy({ plan: PLAN }), { message: 'x' })
    expect(isView(view)).toBe(true)
    render(<AgentResult view={view} />)
    expect(screen.getByTestId('agent-study-not-run').textContent).toContain('because an earlier step did not run')
  })

  it('a study that ran whole has no Not-run section', async () => {
    readData.mockResolvedValue(env({ notRun: [] }))
    const view = presentOf(await answerStudy({ plan: PLAN }), { message: 'x' })
    expect(view.notRun).toBeUndefined()
    render(<AgentResult view={view} />)
    expect(screen.queryByTestId('agent-study-not-run')).toBeNull()
  })

  it('a plan the route refused before running is said in its own words, with no figure', async () => {
    readData.mockResolvedValue({ status: 'refused', notes: [`step n3: ${SPLIT.slice('Not run: '.length, -1)}`] })
    expect(await answerStudy({ plan: PLAN })).toBe(`step n3: ${SPLIT.slice('Not run: '.length, -1)}. No figure is stated.`)
  })
})

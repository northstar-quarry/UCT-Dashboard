// Wave 13 lane 13A — the discipline record. R3's sample wording is asserted by RENDERED TEXT:
// under 10 "Too few to judge" (the rate behind a reveal), 10-24 "Thin sample" with a range,
// 25+ shown plainly.
//
// CONTRACT: every record here is the one the SERVER really sends
// (`__fixtures__/contract`, written by tools/notebook_contract_fixtures.py). The sampled record
// is thirty closed trades, twelve of them planned, so all three bands appear in one answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import DisciplineRecord, { RateCell } from './DisciplineRecord'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { contractBody, contractResponse } from '../../__fixtures__/contract'

const sampled = () => contractBody('plan-grades.discipline.sampled')
const windowOf = (size) => sampled().windows.find((w) => w.size === size)

let answer
beforeEach(() => {
  answer = () => contractResponse('plan-grades.discipline.sampled')
  globalThis.fetch = vi.fn(async () => answer())
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

const renderIt = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><DisciplineRecord accountId="acct-1" /></SWRConfig>,
)
const opened = async () => {
  latchNotebookFlags({ notebook_plan_grading_enabled: true })
  renderIt()
  await screen.findByTestId('discipline-record')
}
const rate = (check) => screen.getByRole('rowheader', { name: check }).closest('tr').querySelector('td').textContent
const last60 = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Trades counted: Last 20 trades' }))
  fireEvent.click(screen.getByRole('option', { name: 'Last 60 trades' }))
}

describe('DisciplineRecord', () => {
  it('renders nothing and fetches nothing while the gate is off', () => {
    const { container } = renderIt()
    expect(container.textContent).toBe('')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('the recorded answer carries all three sample bands (non-vacuity)', () => {
    const bands = new Set()
    for (const w of sampled().windows) for (const k of ['planRate', 'entry', 'stop', 'size_', 'followedPlan']) bands.add(w[k].band)
    expect([...bands].sort()).toEqual(['normal', 'thin', 'too_few'])
  })

  it('words each rate by its sample size (R3)', async () => {
    await opened()
    expect(screen.getByRole('heading', { name: 'Discipline record' })).toBeTruthy()
    // Last 20: six planned of twenty. The plan rate is a thin sample with its range; every
    // check has six graded trades, which is too few to judge.
    expect(screen.getByText('20 closed trades: 6 planned, 14 not')).toBeTruthy()
    expect(windowOf(20).planRate).toMatchObject({ band: 'thin', k: 6, n: 20, range: [0.145, 0.519] })
    // 0.145 is 14.4999… as a float, so it reads 14%, in the client and in Python alike.
    expect(rate('Trades with a plan')).toBe('30% (6 of 20)Thin sample, likely 14% to 52%')
    expect(screen.getAllByText('Too few to judge').length).toBeGreaterThanOrEqual(4)
    expect(String(globalThis.fetch.mock.calls[0][0])).toBe('/api/j2/plan-grades/discipline?accountId=acct-1')
  })

  it('switches between the last 20 and the last 60', async () => {
    await opened()
    last60()
    // Last 60 holds all thirty: the plan rate is a normal sample and is shown plainly.
    expect(screen.getByText('30 closed trades: 12 planned, 18 not')).toBeTruthy()
    expect(windowOf(60).planRate).toMatchObject({ band: 'normal', k: 12, n: 30, rate: 0.4 })
    expect(rate('Trades with a plan')).toBe('40% (12 of 30)')
    // Entry: eight of twelve, a thin sample with the server's range.
    expect(windowOf(60).entry).toMatchObject({ band: 'thin', k: 8, n: 12, range: [0.391, 0.862] })
    expect(rate('Entry kept')).toBe('67% (8 of 12)Thin sample, likely 39% to 86%')
    expect(screen.getByRole('button', { name: 'Trades counted: Last 60 trades' })).toBeTruthy()
  })

  it('says how often price reached the target without the exit taking it', async () => {
    await opened()
    expect(windowOf(20).target.reachedNotTaken).toBe(0)
    expect(screen.queryByText(/reached your target/)).toBeNull()
    last60()
    expect(windowOf(60).target.reachedNotTaken).toBe(3)
    expect(screen.getByText(/Price reached your target 3 times without the exit taking it\./)).toBeTruthy()
  })

  it('a member with no closed trades is told how to start, not shown a table of zeros', async () => {
    answer = () => contractResponse('plan-grades.discipline.empty')
    await opened()
    expect(screen.getByText('Close a trade to start your record. Each one is checked against the plan you wrote before it.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/Couldn't load/)).toBeNull()
  })

  const withoutPlan = (over) => () => {
    const record = sampled()
    record.windows = record.windows.map((w) => ({ ...w, planned: 0, unplanned: w.trades, planRate: { ...w.planRate, k: 0, rate: 0 }, ...over?.(w) }))
    return { ok: true, status: 200, json: async () => record }
  }
  const all = () => screen.getByTestId('discipline-record').textContent

  // Until 2026-12-31 it was said four times: in the counts, in the sentence, in a row "0% (0 of 20)" and as a thin sample.
  it('trades without one plan: one sentence that says how to start, and no table', async () => {
    answer = withoutPlan()
    await opened()
    expect(screen.getByText(/^None of these trades had a plan\. Write one before you enter/)).toBeTruthy()
    expect(screen.getByText('20 closed trades')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(all()).not.toMatch(/0 planned|0%|thin sample|likely/i)
  })

  it('beside option trades it counts the share trades alone: the counts add up without the note under them', async () => {
    answer = withoutPlan(() => ({ options: 8, unplanned: 12 }))
    await opened()
    expect(screen.getByText('12 share trades')).toBeTruthy()
    expect(screen.getByText('8 option trades are not graded.')).toBeTruthy()
    expect(all()).not.toMatch(/20 (closed|share)/)
  })

  it('with a plan too: the parts are those of the share trades, and what waits for its plan is one of them', async () => {
    answer = () => {
      const record = sampled()
      Object.assign(record.windows[0], { options: 4, planned: 6, unplanned: 8, needsPick: 2 })
      return { ok: true, status: 200, json: async () => record }
    }
    await opened()
    expect(screen.getByText('16 share trades: 6 planned, 8 not, 2 waiting')).toBeTruthy()
    expect(screen.getByText('2 trades wait for you to pick their plan. 4 option trades are not graded.')).toBeTruthy()
  })

  it('a trade that waits for its plan may have had one: nobody is told that none did', async () => {
    answer = withoutPlan(() => ({ unplanned: 19, needsPick: 1 }))
    await opened()
    expect(screen.getByText('20 closed trades: 0 planned, 19 not, 1 waiting')).toBeTruthy()
    expect(screen.getByText('1 trade waits for you to pick its plan.')).toBeTruthy()
    expect(all()).not.toMatch(/None of these/)
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('a failed read says so and offers Try again; it is never the empty state', async () => {
    latchNotebookFlags({ notebook_plan_grading_enabled: true })
    answer = () => contractResponse('plan-grades.discipline.signed-out')
    renderIt()
    const said = await screen.findByText(/Couldn't load your discipline record/)
    expect(screen.queryByText(/Close a trade to start your record/)).toBeNull()
    answer = () => contractResponse('plan-grades.discipline.sampled')
    fireEvent.click(within(said.closest('[role="status"]')).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/6 planned/)).toBeTruthy()
  })

  it('counts options the server says it did not grade', async () => {
    // The recorded member holds no option trade. One scalar is overridden on the real record.
    answer = () => {
      const record = sampled()
      record.windows[0].options = 1
      return { ok: true, status: 200, json: async () => record }
    }
    await opened()
    expect(screen.getByText(/1 option trade is not graded\./)).toBeTruthy()
  })

  it('a member who trades options only is not told to write a plan that is never checked', async () => {
    answer = () => {
      const record = sampled()
      record.windows = record.windows.map((w) => ({ ...w, options: w.trades, planned: 0, unplanned: 0 }))
      return { ok: true, status: 200, json: async () => record }
    }
    await opened()
    expect(screen.getByText('A plan is checked against share trades, and all of these are option trades.')).toBeTruthy()
    expect(screen.getByText('20 option trades')).toBeTruthy()
    expect(screen.queryByText(/Write one before you enter|not graded|planned/)).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('button', { name: /^Trades counted/ })).toBeTruthy()      // a longer look back may hold share trades
  })

  it('keeps a too-few rate behind a reveal', () => {
    const stat = windowOf(20).entry                             // four of six: too few to judge
    expect(stat).toMatchObject({ band: 'too_few', k: 4, n: 6 })
    render(<RateCell stat={stat} />)
    const box = screen.getByText('Too few to judge').closest('details')
    expect(box).toBeTruthy()
    expect(box.open).toBe(false)
    expect(within(box).getByText('67% (4 of 6)')).toBeTruthy()
  })

  it('a check with no graded trade says so instead of printing a rate', () => {
    const stat = windowOf(20).target.hitRate                    // n is 0: the overnight job has not run
    expect(stat).toMatchObject({ n: 0, rate: null })
    render(<RateCell stat={stat} />)
    expect(screen.getByText('No graded trades')).toBeTruthy()
  })
})

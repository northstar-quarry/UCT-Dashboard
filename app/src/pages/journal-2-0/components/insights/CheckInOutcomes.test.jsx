import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, within, act } from '@testing-library/react'

import CheckInOutcomes, { EMPTY_TEXT } from './CheckInOutcomes'
import PsychologySection from './PsychologySection'
import { TIER3_FLAG } from '../../lib/tier3Flag'
import { rateStat, wordStat } from '../../lib/sampleSize'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

// The payload shape `analytics._checkin_section` builds (tests/test_analytics_checkins.py).
const level = (lv, word, days, tradeCount, avgPnl, winRate, decisiveCount) =>
  ({ level: lv, word, days, tradeCount, decisiveCount, avgPnl, winRate })
const checkIns = {
  checkInDays: 9,
  joinedTrades: 31,
  unjoined: 2,
  mood: [
    level(1, 'Rough', 1, 3, -42.5, 0.0, 3),
    level(2, 'Low', 0, 0, null, null, 0),
    level(3, 'Okay', 2, 9, 12.0, 0.5, 8),
    level(4, 'Good', 4, 12, 88.25, 0.75, 12),
    level(5, 'Great', 2, 7, 130.0, 1.0, 7),
  ],
  focus: [
    level(1, 'Scattered', 0, 0, null, null, 0),
    level(2, 'Distracted', 1, 2, -10.0, 0.0, 2),
    level(3, 'Steady', 3, 10, 5.0, 0.4, 10),
    level(4, 'Focused', 4, 19, 64.0, 0.7, 10),
    level(5, 'Locked in', 1, 0, null, null, 0),
  ],
}
const TITLE = 'Days with a check-in'
const TOO_FEW = 'Too few to judge'

const rowFor = (word) => screen.queryByRole('rowheader', { name: new RegExp(`^${word}`) })?.closest('tr') ?? null
const cell = (row, label) => [...row.querySelectorAll('td')].find((td) => td.dataset.label === label).textContent
const words = () => screen.getAllByRole('rowheader').map((h) => h.firstChild.textContent)
const by = (from, to) => {
  fireEvent.click(screen.getByRole('button', { name: `Check-in: ${from}` }))
  fireEvent.click(screen.getByRole('option', { name: to }))
}

beforeEach(() => {
  localStorage.clear()
  // No account is passed, so the section mounts nothing that fetches; a stray request fails loudly.
  globalThis.fetch = vi.fn(() => Promise.reject(new Error('unexpected fetch')))
})
afterEach(() => { __resetNotebookFlags() })

// Let the lazy leaf resolve and Suspense retry, inside act. The module is already imported above,
// so its dynamic import resolves from the module cache.
const settleLazy = () => act(async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0))
})

describe('CheckInOutcomes — the Tier 3 switch', () => {
  const psychology = { taggedTradeCount: 0, checkIns }

  it('with the switch off, the view is absent from the psychology section', async () => {
    render(<PsychologySection analytics={{ psychology }} />)
    // Something else in the section rendered, so an absent view is the gate and not a blank page.
    expect(screen.getByRole('heading', { name: 'Feelings and mistakes' })).toBeInTheDocument()
    // The same settle the switch-on test proves is enough for the lazy view to mount.
    await settleLazy()
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('with the switch on, the view mounts in the section, even on an untagged book', async () => {
    latchNotebookFlags({ [TIER3_FLAG]: true })
    render(<PsychologySection analytics={{ psychology }} />)
    await settleLazy()
    // getBy, not findBy: this is the control that the off test's settle is long enough.
    expect(screen.getByRole('heading', { name: TITLE })).toBeInTheDocument()
    // The check-ins need no tags: what asks for tags is the part about feelings and mistakes, and only that.
    expect(screen.getByRole('button', { name: 'Tag my last 20 trades' }).closest('section')).toContainElement(screen.getByRole('heading', { name: 'Feelings and mistakes' }))
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

describe('CheckInOutcomes — the table', () => {
  it('has one row for each level the member has had, mood first', () => {
    render(<CheckInOutcomes checkIns={checkIns} />)
    expect(screen.getByRole('table', { name: 'Results by mood' })).toBeInTheDocument()
    expect(words()).toEqual(['Rough', 'Okay', 'Good', 'Great'])        // no day was "Low"
    const good = rowFor('Good')
    expect(cell(good, 'Days')).toBe('4')
    expect(cell(good, 'Trades')).toBe('12')
    expect(cell(good, 'Win rate')).toContain('75% (9 of 12)')
    expect(cell(good, 'Expectancy')).toBe('+$88.25')
    expect(good.querySelector('td[data-main]')).toHaveAttribute('data-said')      // an average: it keeps its name on a narrow card
    expect(within(good).getByText('+$88.25').closest('[data-private]')).not.toBeNull()
    expect(cell(rowFor('Rough'), 'Expectancy')).toBe('-$42.50')
    expect(screen.getByText('9 days, 31 trades')).toBeInTheDocument()
  })

  it('a row under 10 wins and losses says so and has a count instead of a rate; a 10+ row does not', () => {
    render(<CheckInOutcomes checkIns={checkIns} />)
    for (const w of ['Rough', 'Okay', 'Great']) {                      // 3, 8, 7 decided trades
      expect(within(rowFor(w)).getByText(TOO_FEW)).toBeInTheDocument()
      expect(rowFor(w)).toHaveAttribute('data-few')
      expect(cell(rowFor(w), 'Win rate')).not.toContain('%')
    }
    expect(cell(rowFor('Great'), 'Win rate')).toBe('7 of 7')
    const good = rowFor('Good')                                        // 12: the edge above 10
    expect(within(good).queryByText(TOO_FEW)).not.toBeInTheDocument()
    expect(good).not.toHaveAttribute('data-few')
  })

  it('bands on the decisive count, not the trade count: 12 trades of 11 break-evens + 1 win are too few', () => {
    const lopsided = { ...checkIns, mood: checkIns.mood.map((r) => (r.level === 3 ? level(3, 'Okay', 1, 12, 3.33, 1.0, 1) : r)) }
    render(<CheckInOutcomes checkIns={lopsided} />)
    const okay = rowFor('Okay')
    expect(within(okay).getByText(TOO_FEW)).toBeInTheDocument()
    expect(cell(okay, 'Trades')).toBe('12')                            // the trades column is still tradeCount
    expect(cell(okay, 'Win rate')).toBe('1 of 1')
  })

  it('a thin row (10-24 decided) shows its 95% range from sampleSize.js', () => {
    render(<CheckInOutcomes checkIns={checkIns} />)
    const expected = wordStat(rateStat(9, 12), (v) => `${(v * 100).toFixed(0)}%`).rangeText   // 9 wins of 12
    expect(expected).toBe('47% to 91%')                                // Wilson 9/12: [0.468, 0.911]
    expect(cell(rowFor('Good'), 'Win rate')).toContain(`likely ${expected}`)
    // A too-few row carries no range.
    expect(cell(rowFor('Great'), 'Win rate')).not.toContain('likely')
  })

  it('a day with a check-in and no trades has dashes, never 0% or $0, and is not called too few', () => {
    render(<CheckInOutcomes checkIns={checkIns} />)
    by('By mood', 'By focus')
    const locked = rowFor('Locked in')
    expect(cell(locked, 'Expectancy')).toBe('—')
    expect(cell(locked, 'Win rate')).toBe('—')
    expect(cell(locked, 'Days')).toBe('1')
    expect(within(locked).queryByText(TOO_FEW)).toBeNull()
  })

  it('the menu shows the focus instead, and the mood again', () => {
    render(<CheckInOutcomes checkIns={checkIns} />)
    by('By mood', 'By focus')
    expect(screen.getByRole('table', { name: 'Results by focus' })).toBeInTheDocument()
    expect(words()).toEqual(['Distracted', 'Steady', 'Focused', 'Locked in'])
    // Steady stands on 10 decided trades: 10 is not under 10.
    expect(within(rowFor('Steady')).queryByText(TOO_FEW)).not.toBeInTheDocument()
    by('By focus', 'By mood')
    expect(rowFor('Good')).toBeInTheDocument()
  })

  it('says how many trades have no trading day', () => {
    const { rerender } = render(<CheckInOutcomes checkIns={checkIns} />)
    expect(screen.getByText('2 trades have no trading day, so they are left out.')).toBeInTheDocument()
    rerender(<CheckInOutcomes checkIns={{ ...checkIns, unjoined: 0 }} />)
    expect(screen.queryByText(/no trading day/)).toBeNull()
  })

  it('renders no emoji', () => {
    const { container } = render(<CheckInOutcomes checkIns={checkIns} />)
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})

describe('CheckInOutcomes — the empty state', () => {
  it.each([['no check-in yet', { ...checkIns, checkInDays: 0 }], ['the part is missing', undefined]])('%s: one sentence that says how to start, no table and no menu', (_, data) => {
    render(<CheckInOutcomes checkIns={data} />)
    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument()
    expect(EMPTY_TEXT).toBe('Add a check-in block to your daily note to see how mood and focus line up with your trading.')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Check-in/ })).not.toBeInTheDocument()
  })
})

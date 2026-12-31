// P2 Tier 3, Task 9 — the "By check-in" view reads the server's REAL answer.
//
// The payload is the `psychology.checkIns` slice of GET /api/j2/analytics, recorded by
// tools/notebook_contract_fixtures.py (`analytics.check-ins`, `analytics.check-ins.empty`) and held
// current by tests/test_notebook_contract_fixtures.py. The hand-typed shape in CheckInOutcomes.test.jsx
// says what the view does; this file says the view understands what the server actually sends.
// Everything is asserted as rendered text.
//
// The recorded book: six check-in days. Mood 2 ("Low") and focus 1 ("Scattered") hold twelve trades,
// eleven of them breakevens, so their win rate rests on ONE trade (`decisiveCount` 1, `tradeCount` 12):
// the view must say that it is too few to judge, never "thin sample" (ruling R-T3-T5-R4). No level of this book stands on ten
// decided trades, so it is said once, under the table (parts.jsx StatTable), and each row is quiet.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

import CheckInOutcomes, { EMPTY_TEXT } from './CheckInOutcomes'
import { contractBody } from '../../__fixtures__/contract'

const checkIns = (name) => contractBody(name).psychology.checkIns
const TOO_FEW = 'Too few trades in each to judge yet.'
const row = (word) => screen.getByRole('rowheader', { name: new RegExp(`^${word}`) }).closest('tr')
const words = () => screen.getAllByRole('rowheader').map((th) => th.firstChild.textContent)
/** [average result, days, trades, win rate] */
const cells = (tr) => within(tr).getAllByRole('cell').map((td) => td.textContent)

describe('CheckInOutcomes reads the recorded analytics.psychology.checkIns', () => {
  it('says how many days and trades it read, and the trade with no trading day', () => {
    render(<CheckInOutcomes checkIns={checkIns('analytics.check-ins')} />)
    expect(screen.getByText('6 days, 19 trades')).toBeInTheDocument()
    expect(screen.getByText('1 trade has no trading day, so it is left out.')).toBeInTheDocument()
  })

  it('lists every mood level 1..5 the server sent, by its word, with days, trades, win rate and P&L', () => {
    render(<CheckInOutcomes checkIns={checkIns('analytics.check-ins')} />)
    expect(words()).toEqual(['Rough', 'Low', 'Okay', 'Good', 'Great'])
    expect(cells(row('Rough'))).toEqual(['-$200.00', '1', '1', '0 of 1'])
    expect(cells(row('Good'))).toEqual(['+$112.50', '2', '4', '2 of 3'])
    // Break-evens only: no win rate (null, never 0%), and an average of exactly zero.
    expect(cells(row('Okay'))).toEqual(['$0', '1', '2', '—'])
    // A check-in day with no trades: both numbers are absent, never a measured 0.
    expect(cells(row('Great'))).toEqual(['—', '1', '0', '—'])
  })

  it('a level of twelve trades with one decisive is too few to judge, not a thin sample', () => {
    render(<CheckInOutcomes checkIns={checkIns('analytics.check-ins')} />)
    const low = row('Low')
    expect(cells(low)).toEqual(['+$8.33', '1', '12', '1 of 1'])
    expect(low).toHaveAttribute('data-few')
    expect(screen.getAllByText(/^Too few/).map((el) => el.textContent)).toEqual([TOO_FEW])
    expect(document.body.textContent).not.toMatch(/likely|thin sample/i)
  })

  it('by focus it reads the focus levels', () => {
    render(<CheckInOutcomes checkIns={checkIns('analytics.check-ins')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Check-in: By mood' }))
    fireEvent.click(screen.getByRole('option', { name: 'By focus' }))
    expect(words()).toEqual(['Scattered', 'Distracted', 'Steady', 'Focused', 'Locked in'])
    expect(cells(row('Steady'))).toEqual(['+$300.00', '1', '1', '1 of 1'])
    expect(cells(row('Focused'))).toEqual(['+$50.00', '1', '3', '1 of 2'])
    expect(cells(row('Locked in'))).toEqual(['$0', '1', '2', '—'])
    expect(row('Scattered')).toHaveAttribute('data-few')
    expect(screen.getByText(TOO_FEW)).toBeInTheDocument()
  })

  it('a member with no check-in gets the empty sentence, though every level is in the payload', () => {
    const empty = checkIns('analytics.check-ins.empty')
    expect(empty.mood.map((r) => r.level)).toEqual([1, 2, 3, 4, 5])          // non-vacuity: the levels are there
    render(<CheckInOutcomes checkIns={empty} />)
    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

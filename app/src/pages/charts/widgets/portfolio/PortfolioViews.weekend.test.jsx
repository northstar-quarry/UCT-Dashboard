// The Portfolio widget on a Saturday: it shows Friday, and says so where it names the day.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { buildBook, viewOf } from './portfolioModel'
import { writer } from './portfolioText'
import { Calendar, Overview, Positions, PositionsPicture } from './PortfolioViews'

const FRIDAY = '2026-12-18'
const account = { id: 'm', name: 'Swing', balanceSource: 'manual', startingBalance: 10000 }
const positions = [{ id: 'p1', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 100, stopPrice: 90, entryDate: FRIDAY, source: 'manual' }]
const trades = [{ id: 't1', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, entryDate: '2026-12-01', exitDate: FRIDAY, pnlDollar: 100, pnlDollarNet: 98 }]
const prices = { AAA: { price: 102, prev_close: 95, change_pct: 7.37 }, BBB: { price: 61, prev_close: 58 } }
const nothing = () => {}

function at(View, today, more) {
  const book = buildBook({ accounts: [account], positions, trades, options: [], prices, marks: null, perf: {}, today: FRIDAY, sessionClosed: true, lastClosedSessionET: FRIDAY })
  const view = viewOf({})
  return render(
    <MemoryRouter>
      <View {...{ book, view, today, session: FRIDAY, f: writer(), set: nothing, open: nothing, menu: nothing, add: nothing, edit: nothing, setBalance: nothing, setMonth: nothing, setDay: nothing, month: null, day: null, linked: null, ...more }} />
    </MemoryRouter>,
  ).container
}

describe('on Saturday', () => {
  it('the overview counts Friday: what was bought from its fill, what was sold from the close before', () => {
    const el = at(Overview, '2026-12-19')
    // bought at 100 and now at 102: +20. Sold at 60, the day before it had closed at 58: +20
    expect(el.querySelector('em').textContent).toMatch(/^\+\$40\.00 .*today$/)
    expect(screen.getByText('Closed Dec 18')).toBeTruthy()
    expect(screen.queryByText('Closed today')).toBe(null)
  })
  it.each([['the list', Positions], ['its picture', PositionsPicture]])('%s names the day the trades were closed', (_, View) => {
    const el = at(View, '2026-12-19')
    expect(within(el).getByText('Closed Dec 18')).toBeTruthy()
    expect(el.textContent).toContain('BBB')
  })
  it('the calendar stands on Friday’s month and has its day', () => {
    expect(at(Calendar, '2026-12-19').textContent).toMatch(/December 2026/)
  })
  it('on Friday itself it is "Closed today"', () => {
    at(Overview, FRIDAY)
    expect(screen.getByText('Closed today')).toBeTruthy()
  })
})

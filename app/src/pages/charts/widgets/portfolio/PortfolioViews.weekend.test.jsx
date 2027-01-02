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

function at(View, today, { session = FRIDAY, sold = trades, range, quotes = prices, ...more } = {}) {
  const book = buildBook({ accounts: [account], positions, trades: sold, options: [], prices: quotes, marks: null, perf: {}, today: session, sessionClosed: true, lastClosedSessionET: session })
  const view = viewOf({ range })
  return render(
    <MemoryRouter>
      <View {...{ book, view, today, session, f: writer(), set: nothing, open: nothing, menu: nothing, add: nothing, edit: nothing, setBalance: nothing, setMonth: nothing, setDay: nothing, month: null, day: null, linked: null, ...more }} />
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
  it('without a price for what is open the day is a dash, and no percent of nothing stands beside it', () => {
    expect(at(Overview, '2026-12-19', { quotes: {}, sold: [] }).querySelector('em').textContent).toBe('— today')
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

const points = (el) => el.querySelector('path[fill="none"]').getAttribute('d').split('L').length
it('over New Year "YTD" draws the year the tile beside it counts, not the whole history', () => {
  const sold = ['2025-06-10', '2025-11-12', '2026-03-10', '2026-08-20'].map((exitDate, i) => ({ ...trades[0], id: `t${i}`, entryDate: '2025-05-01', exitDate }))
  for (const day of ['2026-12-31', '2027-01-01', '2027-01-02']) {
    const drawn = (range) => points(at(Overview, day, { session: '2026-12-31', sold, range }))
    expect([day, drawn('YTD'), drawn('ALL')]).toEqual([day, 4, 5])      // from the last day of 2025 that is known
  }
})

it('a history that starts late says since when, without the year of its own session', () => {
  const late = [{ ...trades[0], id: 't9', entryDate: '2026-11-02', exitDate: '2026-11-10' }]
  const label = (today, session) => [...at(Overview, today, { session, sold: late }).querySelectorAll('small[data-since=""]')].map((e) => e.textContent)
  expect(label('2027-01-02', '2026-12-31')).toEqual(label('2026-12-31', '2026-12-31'))
})

describe('a linked account’s day in the calendar', () => {
  const linked = { id: 'b', name: 'Broker', balanceSource: 'broker', brokerTotalEquity: 21000, brokerCash: 21000 }
  const perf = { b: { equitySeries: [{ date: '2026-12-15', value: 20000 }, { date: '2026-12-16', value: 20200 }, { date: '2026-12-17', value: 21000 }], flows: [] } }
  const sold = (more) => ({ id: 's', accountId: 'b', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 350, pnlDollar: 3000, pnlDollarNet: 3000, source: 'broker', entryDate: '2026-12-16', exitDate: '2026-12-16', ...more })
  function day(trade, more = {}) {
    const book = buildBook({ accounts: [linked], positions: [], trades: [trade], options: [], prices, marks: null, perf, today: FRIDAY, sessionClosed: true, lastClosedSessionET: FRIDAY })
    return render(<MemoryRouter><Calendar {...{ book, view: viewOf({}), today: FRIDAY, session: FRIDAY, f: writer(), set: nothing, open: nothing, setMonth: nothing, setDay: nothing, month: null, day: '2026-12-16', ...more }} /></MemoryRouter>).container
  }
  it('bought and sold that day: what the rest of the account did is the difference', () => {
    expect(day(sold({ pnlDollar: 150, pnlDollarNet: 150 })).textContent).toMatch(/Everything else that day\+\$50\.00/)
  })
  it('held for longer: the difference is nobody’s result, and it says so (2027-01-02: "Everything else that day -$2,800.00")', () => {
    const el = day(sold({ entryDate: '2026-11-02' }))
    expect(el.textContent).toContain('A trade shows all it made. The day counts only what it did that day.')
    expect(el.textContent).not.toContain('Everything else')
  })
  it.each([
    ['held for longer, on the session shown: only that day is in the day', FRIDAY, {}, true],
    ['bought and sold that day', FRIDAY, { entryDate: FRIDAY }, false],
    ['held for longer, on a day that is over: that day has all it made', '2026-12-17', { exitDate: '2026-12-17' }, false],
  ])('a sale typed in by hand, beside a linked account and alone: %s', (_, on, more, says) => {
    const typed = { ...trades[0], entryDate: '2026-11-02', exitPrice: 350, pnlDollar: 3000, pnlDollarNet: 3000, ...more }
    for (const accounts of [[account, linked], [account]]) {
      const book = buildBook({ accounts, positions: [], trades: [typed], options: [], prices, marks: null, perf, today: FRIDAY, sessionClosed: true, lastClosedSessionET: FRIDAY })
      const el = render(<MemoryRouter><Calendar {...{ book, view: viewOf({}), today: FRIDAY, session: FRIDAY, f: writer(), set: nothing, open: nothing, setMonth: nothing, setDay: nothing, month: null, day: on }} /></MemoryRouter>).container
      expect(el.textContent.includes('The day counts only what it did that day.')).toBe(says)
      if (says) expect(el.textContent).not.toContain('Everything else')      // "-$2,800.00" until 2027-01-02
    }
  })
  it('in percent it is of what the account was worth without it, as on the overview', () => {
    const el = day(sold(), { view: viewOf({ unit: 'pct' }) })
    const cell = [...el.querySelectorAll('button')].find((b) => b.querySelector('small')?.textContent === '16')
    expect(cell.querySelector('b').textContent).toBe('+1.00%')        // 200 of 20,000
  })
})

it('after midnight a day’s list has the trades its sum has, also one dated the new day', () => {
  const el = at(Calendar, FRIDAY, { session: '2026-12-17', day: '2026-12-17' })
  expect(el.textContent).toContain('Sold 10 at 60.00')
  expect(el.textContent).not.toContain('No trades closed that day')
})

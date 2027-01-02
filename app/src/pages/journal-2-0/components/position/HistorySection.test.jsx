import { render as draw, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect } from 'vitest'
import { standAt } from '../../../../testing/clock'
import HistorySection from './HistorySection'

standAt('2026-12-28T15:00:00Z')

// Seam 11 (Position <-> Related Trades, 2026-09-06): the list is this member's trades in the symbol, in this account, for
// every trade source (manual/broker/CSV): it matches on an already account-scoped `trades` list and never reads
// position_id, which is a structurally random, inert sentinel for broker/CSV rows (trades.py::bulk_insert_trades). This
// file pins that, and that its name never implies more.

const render = (ui) => draw(<MemoryRouter>{ui}</MemoryRouter>)
const OPEN = { id: 'p1', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-01' }
const closed = (id, over = {}) => ({
  id, symbol: 'AAPL', side: 'Long', shares: 5, entryPrice: 90, exitPrice: 95, entryDate: '2026-05-01', exitDate: '2026-05-10', pnlDollar: 25, ...over,
})

describe('HistorySection -- honest labeling (Seam 11)', () => {
  it('its name says whose trades and in what, never that they made this position', () => {
    const { container } = render(<HistorySection sym="AAPL" trades={[]} positions={[OPEN]} />)
    expect(screen.getByRole('heading', { name: 'Your trades in AAPL' })).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/this position|created|opened by/i)
  })
})

describe('HistorySection -- symbol-scoped, never position_id-scoped (Seam 11)', () => {
  it('renders a closed trade whose position_id is a broker-sync sentinel that matches NO real position -- proving the view is symbol-scoped, not linked via the broken position_id', () => {
    render(<HistorySection sym="AAPL" trades={[closed('t-broker-1', { positionId: 'manual-9f3a2b7c-broker-sentinel-does-not-match-anything' })]} positions={[]} />)
    expect(screen.getByText(/90\.00.*95\.00/)).toBeInTheDocument()
  })

  it('renders trades from BOTH a still-open lifecycle and a fully-closed-and-reopened prior lifecycle of the same symbol together', () => {
    const prior = closed('t-old-cycle', { shares: 3, entryPrice: 80, exitPrice: 85, entryDate: '2026-03-01', exitDate: '2026-03-05', pnlDollar: 15 })
    render(<HistorySection sym="AAPL" trades={[prior]} positions={[{ ...OPEN, id: 'p-current' }]} />)
    expect(screen.getByText('Open')).toBeInTheDocument()
    expect(screen.getByText(/80\.00.*85\.00/)).toBeInTheDocument()
  })
})

describe('HistorySection -- its rows', () => {
  it('returns null when there is nothing to show', () => {
    const { container } = render(<HistorySection sym="AAPL" trades={[]} positions={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('names no day for a position the broker had before it was connected: its day is the day of the first sync', () => {
    render(<HistorySection sym="AAPL" trades={[]} positions={[OPEN, { ...OPEN, id: 'p2', entryDate: '2026-12-22', entryEstimated: true }]} choicesFor={() => [{ label: 'Close', onSelect() {} }]} />)
    expect(screen.getAllByRole('listitem').map((row) => /Jun 1|Dec 22|Day not known/.exec(row.textContent)?.[0])).toEqual(['Jun 1', 'Day not known'])
    expect(screen.queryByRole('button', { name: /Dec 22/ })).toBeNull()
  })

  it('a closed trade is a link to its own page, the open one is not', () => {
    render(<HistorySection sym="AAPL" trades={[closed('t1')]} positions={[OPEN]} />)
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/journal-2-0/trade/t1'])
  })

  it('the result is the net one, as on the trade\u2019s own page', () => {
    render(<HistorySection sym="AAPL" trades={[closed('t1', { pnlDollarNet: 23.5 })]} positions={[]} />)
    expect(screen.getByRole('link').textContent).toContain('+$23.50')
    expect(screen.getByRole('link').textContent).not.toContain('25.00')
  })

  it('an option says whether it was bought or sold, as shares do', () => {
    const option = (id, side, symbol) => closed(id, { isOption: true, symbol, side, shares: 2 })
    render(<HistorySection sym="AAPL" trades={[option('o1', 'Long call', 'AAPL Jan 15 $190C'), option('o2', 'Short put', 'AAPL Jan 15 $170P'), option('o3', 'Short', 'AAPL Jan 15 put credit spread')]} positions={[]} />)
    expect(screen.getAllByRole('button').map((b) => b.textContent.split(' ×')[0]).sort()).toEqual(['Long AAPL Jan 15 $190C', 'Short AAPL Jan 15 $170P', 'Short AAPL Jan 15 put credit spread'])
  })

  it('a day trade names its day once', () => {
    render(<HistorySection sym="AAPL" trades={[closed('t1', { exitDate: '2026-05-01' }), closed('t2')]} positions={[]} />)
    const [first, second] = screen.getAllByRole('link').map((a) => a.textContent)
    expect(first).toContain('May 1 – May 10')     // newest exit first
    expect(second).toMatch(/May 1(?! –)/)
  })

  it('trades of one day stand as they do in the trade log: by the moment, then the one opened later', () => {
    render(<HistorySection sym="AAPL" trades={[
      closed('early', { exitDate: '2026-05-10T14:30:00Z' }), closed('late', { exitDate: '2026-05-10T12:00:00-04:00' }), closed('later-opened', { exitDate: '2026-05-10T16:00:00Z', entryDate: '2026-05-02' }),
    ]} positions={[]} />)
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href').split('/').pop())).toEqual(['later-opened', 'late', 'early'])
  })

  it('shows the newest five, and the rest on request', () => {
    const many = Array.from({ length: 12 }, (_, i) => closed(`t${i}`, { exitDate: `2026-05-${String(10 + i)}` }))
    render(<HistorySection sym="AAPL" trades={many} positions={[OPEN]} />)
    const list = within(screen.getByRole('list'))
    expect(list.getAllByRole('listitem')).toHaveLength(5)
    expect(list.getAllByRole('link')[0].getAttribute('href')).toBe('/journal-2-0/trade/t11')
    fireEvent.click(screen.getByRole('button', { name: 'Show 8 more' }))
    expect(list.getAllByRole('listitem')).toHaveLength(13)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

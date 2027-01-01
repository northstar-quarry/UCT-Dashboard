/** Tax center: the file, what is shown of the report, and what it says it leaves out. */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { buildTaxCsv } from '../../lib/taxCsv'

let answer
const asked = []
vi.mock('../../../../hooks/useMobileSWR', () => ({ default: (url) => { asked.push(url); return answer } }))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'acc-1' }) }))
vi.mock('../../lib/calendar', async (importOriginal) => ({ ...(await importOriginal()), todayET: () => '2026-08-14' }))
const saved = vi.hoisted(() => ({ blob: null, name: null }))
vi.mock('../../../../components/chart/chartScreenshot', () => ({ downloadBlob: (blob, name) => { saved.blob = blob; saved.name = name } }))
import TaxCenterSection from './TaxCenterSection'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const REPORT = {
  lines: [
    { symbol: 'NVDA', description: '100 sh NVDA', acquired: '2026-03-01', sold: '2026-03-10',
      proceeds: 9000, basis: 10000, gain: -1000, term: 'short', fees: 1.2,
      washSale: { disallowedEstimate: 1000, replacements: [{ date: '2026-03-25', shares: 100 }] } },
    { symbol: 'AMD', description: '50 sh AMD', acquired: '2026-01-05', sold: '2026-02-01',
      proceeds: 5500, basis: 5000, gain: 500, term: 'short', fees: 0, washSale: null },
  ],
  totals: { shortTermGain: -500, longTermGain: 0, washDisallowedEstimate: 1000, feesTotal: 1.2 },
  coverage: { eligible: 3, reported: 2, notComputable: 1, optionsExcluded: 4 },
  disclaimer: 'Estimate for review — not tax advice.',
}
const NOTHING = { lines: [], totals: { shortTermGain: 0, longTermGain: 0, washDisallowedEstimate: 0, feesTotal: 0 }, coverage: { eligible: 0, reported: 0, notComputable: 0, optionsExcluded: 0 }, disclaimer: 'Estimate for review — not tax advice.' }
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd')]))

beforeEach(() => {
  asked.length = 0
  saved.blob = saved.name = null
  answer = { data: REPORT, error: null, isLoading: false, mutate: vi.fn() }
})
afterEach(() => { document.documentElement.removeAttribute('data-privacy') })

describe('buildTaxCsv', () => {
  it('one row per line with the 8949 columns + wash amount', () => {
    const csv = buildTaxCsv(REPORT)
    const rows = csv.split('\n')
    expect(rows[0]).toContain('Proceeds,Cost Basis,Gain/Loss,Term')
    expect(rows[1]).toContain('100 sh NVDA,2026-03-01,2026-03-10,9000,10000,-1000,short,1.2,1000')
    expect(rows[2]).toContain('50 sh AMD')
    expect(rows[2].endsWith(',')).toBe(true)  // no wash => empty last cell
  })

  it('carries the totals + the disclaimer verbatim', () => {
    const csv = buildTaxCsv(REPORT)
    expect(csv).toContain('Wash-sale disallowed (estimate),1000')
    expect(csv).toContain('Estimate for review — not tax advice.')
  })

  it('null/empty report yields just the header + footer, never a throw', () => {
    const csv = buildTaxCsv(null)
    expect(csv).toContain('Description,Acquired')
  })
})

describe('TaxCenterSection', () => {
  it('shows the gains by term, what is not allowed and the fees, each masked in privacy mode', () => {
    render(<TaxCenterSection />)
    const f = figures()
    expect(Object.fromEntries(Object.entries(f).map(([k, dd]) => [k, dd.textContent]))).toEqual({
      'Short-term gain': '-$500.00', 'Long-term gain': '$0', 'Losses not allowed': '$1,000.00', Fees: '$1.20',
    })
    for (const dd of Object.values(f)) expect(dd).toHaveAttribute('data-private')
    expect(asked.at(-1)).toBe('/api/j2/tax-report?year=2026&account_id=acc-1')
  })

  it('says what is in it and what is not, and shows the server’s disclaimer word for word', () => {
    render(<TaxCenterSection />)
    expect(screen.getByText('2 of 3 closed share trades are in it. 1 trade has no entry or exit price. 4 closed option trades are not in it.')).toBeInTheDocument()
    expect(screen.getByText('Estimate for review — not tax advice.')).toBeInTheDocument()
  })

  it('lists the losses that look like wash sales with what was bought again', () => {
    render(<TaxCenterSection />)
    const table = screen.getByRole('table', { name: 'Losses that look like wash sales' })
    expect(within(table).getAllByRole('rowheader')).toHaveLength(1)
    const row = within(table).getByRole('rowheader', { name: /^NVDA/ }).closest('tr')
    // a purchase is not torn over two lines
    expect(row.textContent).toContain('Bought again: 100\u00a0shares\u00a0on\u00a0Mar\u00a025')
    // how many is hidden in privacy mode, as in every table of trades
    expect([...row.querySelectorAll('th [data-private]')].map((el) => el.textContent)).toEqual(['100\u00a0shares'])
    expect([...row.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['-$1,000.00', 'Mar 10', '$1,000.00'])
  })

  it('a long list shows eight, and all of them when asked', () => {
    answer.data = { ...REPORT, lines: Array.from({ length: 12 }, (_, i) => ({ ...REPORT.lines[0], symbol: `S${i}` })) }
    render(<TaxCenterSection />)
    expect(screen.getAllByRole('rowheader')).toHaveLength(8)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }))
    expect(screen.getAllByRole('rowheader')).toHaveLength(12)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getAllByRole('rowheader')).toHaveLength(8)
  })

  it('another year is asked for, and the file carries the year on screen', async () => {
    render(<TaxCenterSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Tax year: 2026' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent.slice(0, 4))).toEqual(['2026', '2025', '2024'])
    fireEvent.click(screen.getByRole('option', { name: '2025' }))
    expect(asked.at(-1)).toBe('/api/j2/tax-report?year=2025&account_id=acc-1')
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(saved.name).toBe('tax-book-2025.csv')
    expect(saved.blob).toBeInstanceOf(Blob)
  })

  it('privacy mode holds the file back and says why', () => {
    document.documentElement.setAttribute('data-privacy', 'on')
    render(<TaxCenterSection />)
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull()
    expect(document.body.textContent).toMatch(/privacy/i)
  })

  it('a year with nothing in it says so, with no row of zeros and no file', () => {
    answer.data = NOTHING
    render(<TaxCenterSection />)
    expect(screen.getByText('No closed trades in 2026.')).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull()
  })

  it('a year of options only does not look like a quiet one', () => {
    answer.data = { ...NOTHING, coverage: { ...NOTHING.coverage, optionsExcluded: 9 } }
    render(<TaxCenterSection />)
    expect(screen.queryByText(/^No closed trades/)).toBeNull()
    expect(screen.getByText(/^No closed share trades in \d{4}\. 9 closed option trades are not in it\.$/)).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()      // no "$0.00 of gains" over nine trades that made something
  })

  it('while it loads and when it did not load there is no figure and no "none"', () => {
    answer = { data: undefined, error: null, isLoading: true, mutate: vi.fn() }
    const { unmount } = render(<TaxCenterSection />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.body.textContent).not.toMatch(/\$|No closed trades/)
    unmount()
    answer = { data: undefined, error: new Error('500'), isLoading: false, mutate: vi.fn() }
    render(<TaxCenterSection />)
    expect(screen.getByText("Couldn't load the tax report.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\$|No closed trades|500/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(answer.mutate).toHaveBeenCalledTimes(1)
  })
})

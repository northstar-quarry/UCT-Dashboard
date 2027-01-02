// Which column of a CSV file holds what.
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CsvColumnMapper from './CsvColumnMapper'
import { badRows, columnProblem, columnsMissing, guessColumns, listed, rowReport, whyNothing } from './importWords'

const HEADERS = ['Ticker', 'Direction', 'Count', 'Buy', 'BuyDate', 'Sell', 'SellDate']
const ROWS = [['', 'Long', '100', '500', '2026-04-01', '520', '2026-04-02'], ['NVDA', 'Long', '50', '500', '2026-04-01', '520', '2026-04-02']]

function Held({ start = {}, onChange, ...rest }) {
  const [columns, setColumns] = useState(start)
  return <CsvColumnMapper headers={HEADERS} rawRows={ROWS} {...rest} columns={columns} onChange={(key, v) => { onChange?.(key, v); setColumns((now) => ({ ...now, [key]: v })) }} />
}

describe('CsvColumnMapper', () => {
  it('has a choice for each part of a trade; what a file need not have says so', () => {
    render(<Held />)
    for (const label of ['Symbol', 'Side', 'Entry date', 'Exit date', 'Entry price', 'Exit price', 'Shares']) expect(screen.getByRole('button', { name: `${label}: Choose a column` })).toBeInTheDocument()
    for (const label of ['Stop', 'Setup', 'Notes']) expect(screen.getByRole('button', { name: `${label}: Not in the file` })).toBeInTheDocument()
  })

  it('names a column by its header and the first value it holds', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Held onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: /^Symbol:/ }))
    await user.click(screen.getByRole('option', { name: 'Ticker (NVDA)' }))   // the first row leaves it empty
    expect(onChange).toHaveBeenCalledWith('symbol', 'Ticker')
    expect(screen.getByRole('button', { name: 'Symbol: Ticker (NVDA)' })).toBeInTheDocument()
  })

  it('says under a column what will not be read in it', () => {
    render(<Held start={{ side: 'Ticker', entry_date: 'Buy', shares: 'Count' }} />)
    expect(screen.getByText('Says “NVDA”. It has to say Long or Short.')).toBeInTheDocument()
    expect(screen.getByText('Says “500”. A date has to look like 2026-12-24 or 12/24/2026.')).toBeInTheDocument()
    expect(screen.queryByText(/Says “100”/)).toBeNull()
  })

  it('marks what is still to be chosen once it was asked to go on', () => {
    const { rerender } = render(<Held start={{ symbol: 'Ticker' }} />)
    expect(screen.queryByText('Choose a column.')).toBeNull()
    rerender(<Held asked />)
    expect(screen.getAllByText('Choose a column.')).toHaveLength(6)
  })
})

describe('the words about a file', () => {
  it('guesses the columns, the longer likeness first', () => {
    expect(guessColumns(HEADERS)).toEqual({ symbol: 'Ticker', side: 'Direction', shares: 'Count', entry_price: 'Buy', entry_date: 'BuyDate', exit_price: 'Sell', exit_date: 'SellDate' })
    expect(guessColumns(['Ticker', 'B/S', 'Qty', 'Open Px', 'Open Date', 'Close Px', 'Close Date'])).toEqual({ symbol: 'Ticker', side: 'B/S', shares: 'Qty', entry_price: 'Open Px', entry_date: 'Open Date', exit_price: 'Close Px', exit_date: 'Close Date' })
    expect(guessColumns(['Account', 'Buy/Sell'])).toEqual({ side: 'Buy/Sell' })   // no "count", and no price
    expect(guessColumns(['col1', '', 'col2'])).toEqual({})
  })

  it('knows what is missing', () => {
    expect(columnsMissing({ symbol: 'A', side: 'B', shares: 'C', entry_price: 'D' }).map((x) => x.label)).toEqual(['Entry date', 'Exit date', 'Exit price'])
    expect(listed(['Side'])).toBe('Side')
    expect(listed(['Side', 'Shares'])).toBe('Side and Shares')
    expect(listed(['Side', 'Shares', 'Entry price'])).toBe('Side, Shares and Entry price')
  })

  it.each([
    ['side', 'short', null], ['side', 'Calls', 'Says “Calls”. It has to say Long or Short.'],
    ['shares', '1,200', null], ['entry_price', '$12.40', null], ['shares', 'ten', 'Says “ten”. It has to be a number.'],
    ['symbol', 'anything', null], ['notes', '', null],
  ])('%s %s', (key, value, words) => { expect(columnProblem(key, value)).toBe(words) })

  // as api/services/journal_two/test_csv_import.py has it: the window never refuses what the server reads
  it('takes the dates and the sides the server takes, and no others', () => {
    for (const day of ['2026-12-24', '12/24/2026', '4/1/26', '2026-04-01 09:45', '3/15/2026 9:45 AM', '2026-12-24T14:30:00Z']) expect(columnProblem('entry_date', day)).toBeNull()
    for (const day of ['31/12/2026', '2026-02-30', '12/2026', 'Q1', 'Thursday']) expect(columnProblem('exit_date', day)).toBe(`Says “${day}”. A date has to look like 2026-12-24 or 12/24/2026.`)
    for (const side of ['Buy', 'B', 'buy to open', 'LONG', 'Sell', 'S', 'Sell Short', 'sto']) expect(columnProblem('side', side)).toBeNull()
  })

  // the sentences of api/services/journal_two/csv_import.py and fifo.py
  it.each([
    ["shares must be a number (got 'x')", 'Shares is not a number, it says “x”'],
    ["entry_price must be a number (got '')", 'Entry price is not a number'],
    ["exit_date must be ISO date YYYY-MM-DD (got '')", 'Exit date is missing'],
    ["exit_date must be ISO date YYYY-MM-DD (got '31/12/2026')", 'Exit date has to look like 2026-12-24 or 12/24/2026, it says “31/12/2026”'],
    ["exit_date is in the future (got '2072-12-30')", 'Exit date has not come yet, it says “2072-12-30”'],
    ['entry price must be > 0', 'Entry price has to be more than zero'],
    ['original_stop must be >= 0', 'Stop cannot be less than zero'],
    ['exit_date cannot be before entry_date', 'The exit date is before the entry date'],
    ['symbol missing on Buy/Sell row', 'Symbol is missing'],
    ["open/entry date unparseable (got 'soon')", 'The entry date cannot be read'],
    ['Schwab row needs numeric quantity + price and MM/DD/YYYY date', 'The number of shares, the price or the date cannot be read'],
    ['NVDA sell with no prior buy — short-sell not supported in broker imports this phase (use manual Add Trade).', 'NVDA is sold, but this file does not hold its buy. Log a short sale by hand'],
    ['NVDA sell of 150.0 exceeds held 100.0 shares — short-sell not supported in broker imports this phase.', 'More NVDA is sold than this file buys. Log a short sale by hand'],
    ['something new.', 'Something new'],
    [undefined, 'It cannot be read'],
  ])('says "%s" for a trader', (message, words) => { expect(rowReport(message)).toBe(words) })

  it('puts the reports of one row on one line', () => {
    expect(badRows([{ row: 2, message: 'symbol is required' }, { row: 2, message: 'shares must be > 0' }, { row: 4, message: 'symbol is required' }])).toEqual([
      { row: 2, words: 'Symbol is missing. Shares has to be more than zero.' }, { row: 4, words: 'Symbol is missing.' },
    ])
  })

  it('says why nothing came in', () => {
    expect(whyNothing({ trades: 24, bad: 0, already: 24 })).toBe('All 24 trades in this file are in your Journal already.')
    expect(whyNothing({ trades: 0, bad: 3, already: 0 })).toBe('3 rows could not be read, and there is no other closed trade in the file.')
    expect(whyNothing({ trades: 0, bad: 0, already: 0 })).toMatch(/no closed trade/)
  })
})

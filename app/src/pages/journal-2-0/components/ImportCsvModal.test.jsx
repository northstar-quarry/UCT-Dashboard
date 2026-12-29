// Import trades from a CSV file: choose it, say which column is which when it is not recognized, look at what was read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const ACCOUNT = { accountId: 'a1', accounts: [{ id: 'a1', name: 'Default' }] }
let account
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => account }))
vi.mock('../lib/csvTemplates', () => ({ downloadPreMatchedTemplate: vi.fn(), downloadRawExecutionsTemplate: vi.fn() }))

import ImportCsvModal from './ImportCsvModal'
import { downloadPreMatchedTemplate, downloadRawExecutionsTemplate } from '../lib/csvTemplates'

const trade = (symbol = 'NVDA', more = {}) => ({ symbol, side: 'Long', shares: 100, entryPrice: 500, exitPrice: 520, entryDate: '2026-04-01T00:00:00Z', exitDate: '2026-04-02T00:00:00Z', ...more })
const read = (more) => ({ format: 'pre_matched', trades: [trade()], errors: [], warnings: [], headers: [], raw_rows: [], duplicates: 0, ...more })
const UNKNOWN = read({ format: 'unknown', trades: [], warnings: ['Unrecognized format — use the column mapper to match your columns.'],
  headers: ['Ticker', 'Long or not', 'Qty', 'Buy', 'BuyDate', 'Sell', 'SellDate'], raw_rows: [['NVDA', 'Long', '100', '500', '2026-04-01', '520', '2026-04-02']] })

const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const refused = (status, detail) => ({ ok: false, status, json: async () => { if (detail === undefined) throw new Error('not json'); return { detail } } })
let answers
beforeEach(() => {
  account = ACCOUNT
  answers = { preview: ok(read()), 'preview-mapped': ok(read({ format: 'mapped' })), confirm: ok({ imported: 1, skipped: 0 }), telemetry: ok({ ok: true }) }
  globalThis.fetch = vi.fn(async (url) => answers[String(url).split('/').pop()])
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

const calls = (end) => globalThis.fetch.mock.calls.filter(([url]) => String(url).endsWith(end))
const sent = (end) => JSON.parse(calls(end)[0][1].body)
function show(props = {}) {
  const onConfirmed = vi.fn()
  const onClose = vi.fn()
  render(<ImportCsvModal onConfirmed={onConfirmed} onClose={onClose} {...props} />)
  return { onConfirmed, onClose, user: userEvent.setup({ applyAccept: false }) }
}
const csv = (name = 'trades.csv') => new File(['symbol\nNVDA'], name, { type: 'text/csv' })
const choose = (user, file = csv()) => user.upload(screen.getByLabelText('Choose a CSV file'), file)

describe('choose a file', () => {
  it('is a named window with one thing to do in it', () => {
    show()
    expect(screen.getByRole('dialog', { name: 'Import trades from a CSV file' })).toBeInTheDocument()
    expect(screen.getByLabelText('Choose a CSV file')).toHaveAttribute('type', 'file')
    expect(screen.queryByRole('button', { name: /^Import|^Continue/ })).toBeNull()
  })

  it('names every file it knows once', () => {
    show()
    const words = screen.getByRole('dialog').textContent
    for (const name of ['TradeZella', 'Tradervue', 'TraderSync', 'Schwab', 'IBKR', 'E*TRADE']) expect(words.split(name)).toHaveLength(2)
    expect(words).toContain('Any other file works too: you say which column is which.')
    expect(words).not.toMatch(/Journal 2|UTF-8|pre-matched/i)
  })

  it('hands out both templates', async () => {
    const { user } = show()
    await user.click(screen.getByRole('button', { name: 'One row per trade' }))
    expect(downloadPreMatchedTemplate).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'One row per fill' }))
    expect(downloadRawExecutionsTemplate).toHaveBeenCalledTimes(1)
  })

  it('Escape and Cancel close it', async () => {
    const { user, onClose } = show()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('takes a file that is dropped on it', async () => {
    show()
    fireEvent.drop(screen.getByLabelText('Choose a CSV file').closest('label'), { dataTransfer: { files: [csv()] } })
    expect(await screen.findByRole('button', { name: 'Import 1 trade' })).toBeInTheDocument()
  })

  it('refuses a file over 10 MB without sending it', async () => {
    const { user } = show()
    const big = csv('big.csv')
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 })
    await choose(user, big)
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was imported. This file is larger than 10 MB: split it into smaller ones.')
    expect(calls('/import/preview')).toHaveLength(0)
  })
})

describe('what was read', () => {
  it('says how many trades come in, from which file, and lists them', async () => {
    answers.preview = ok(read({ format: 'tradezella', trades: [trade('NVDA'), trade('AAPL')] }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByText(/from trades\.csv, read as a TradeZella file/)).toHaveTextContent('2 trades from trades.csv')
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('NVDA')
    expect(rows[1]).toHaveTextContent('$500.00')
    expect(rows[1]).toHaveTextContent('Apr 1')
    expect(screen.getByRole('button', { name: 'Import 2 trades' })).toBeEnabled()
  })

  it('counts only what is new: a trade that is here already stays out', async () => {
    answers.preview = ok(read({ trades: [trade('NVDA'), trade('AAPL'), trade('PLTR')], duplicates: 1 }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('button', { name: 'Import 2 trades' })).toBeInTheDocument()
    expect(screen.getByText('1 more trade is in your Journal already and stays out.')).toBeInTheDocument()
  })

  it('shows the first twenty and says how many more there are', async () => {
    answers.preview = ok(read({ trades: Array.from({ length: 23 }, (_, i) => trade(`T${i}`)) }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByText('and 3 more trades')).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(21)
  })

  it('the rows it could not read are one line that opens, in plain words', async () => {
    answers.preview = ok(read({ errors: [{ row: 3, message: 'symbol is required' }, { row: 5, message: 'entry_price must be > 0' }, { row: 5, message: "exit_date must be ISO date YYYY-MM-DD (got '31/12/2026')" }], warnings: ['2 option trades were left out'] }))
    const { user } = show()
    await choose(user)
    const line = await screen.findByText('2 rows could not be read')
    expect(line.closest('details').open).toBe(false)
    await user.click(line)
    expect(line.closest('details').open).toBe(true)
    expect(screen.getByText('Row 3').closest('li')).toHaveTextContent('Symbol is missing.')
    expect(screen.getByText('Row 5').closest('li')).toHaveTextContent('Entry price has to be more than zero. Exit date has to look like 2026-12-24 or 12/24/2026, it says “31/12/2026”.')
    expect(screen.getByText('2 option trades were left out.')).toBeInTheDocument()
  })

  it('leads back to choosing a file', async () => {
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Another file' }))
    expect(screen.getByLabelText('Choose a CSV file')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('the account the trades go to', () => {
  it('is not asked with one account', async () => {
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    expect(screen.queryByRole('button', { name: /^Add them to/ })).toBeNull()
    expect(sent('/import/confirm').accountId).toBe('a1')
  })

  it('is said with several, and can be another one', async () => {
    account = { accountId: null, accounts: [{ id: 'a1', name: 'Default' }, { id: 'a2', name: 'Swing' }] }   // All accounts
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Add them to: Default' }))
    await user.click(screen.getByRole('option', { name: 'Swing' }))
    await user.click(screen.getByRole('button', { name: 'Import 1 trade' }))
    await waitFor(() => expect(calls('/import/confirm')).toHaveLength(1))
    expect(sent('/import/confirm').accountId).toBe('a2')
  })

  it('starts from the first that shows shares: in one that shows only options they would be hidden at once', async () => {
    account = { accountId: null, accounts: [{ id: 'a1', name: 'Default', tradingMode: 'options' }, { id: 'a2', name: 'Swing', tradingMode: 'both' }] }
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('button', { name: 'Add them to: Swing' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Import 1 trade' }))
    await waitFor(() => expect(sent('/import/confirm').accountId).toBe('a2'))
  })
})

describe('add them', () => {
  it('writes nothing before the button is pressed, then reports and closes', async () => {
    const { user, onConfirmed, onClose } = show()
    await choose(user)
    const button = await screen.findByRole('button', { name: 'Import 1 trade' })
    expect(calls('/import/confirm')).toHaveLength(0)
    await user.click(button)
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(1, 0))
    expect(sent('/import/confirm').trades).toEqual([trade()])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('passes on how many were left out', async () => {
    answers.preview = ok(read({ trades: [trade('NVDA'), trade('AAPL')], duplicates: 1 }))
    answers.confirm = ok({ imported: 1, skipped: 1 })
    const { user, onConfirmed } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(1, 1))
  })

  it.each([['tradersync', 1], ['pre_matched', 0]])('counts an import from another journal (%s: %i)', async (format, times) => {
    answers.preview = ok(read({ format }))
    const { user, onConfirmed } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled())
    expect(calls('/telemetry')).toHaveLength(times)
    if (times) expect(sent('/telemetry')).toEqual({ event: 'import_preset_used', props: { format } })
  })
})

describe('nothing came in', () => {
  it('because every trade is here already', async () => {
    answers.preview = ok(read({ trades: [trade('NVDA'), trade('AAPL')], duplicates: 2 }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing was importedAll 2 trades in this file are in your Journal already.')
    expect(screen.queryByRole('button', { name: /^Import/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Choose another file' })).toBeInTheDocument()
  })

  it('because no row could be read: they are listed below, without a second line that says so', async () => {
    answers.preview = ok(read({ trades: [], errors: [{ row: 2, message: "side must be Long or Short (got 'X')" }] }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing was importedOne row could not be read, and there is no other closed trade in the file.')
    expect(screen.getAllByText(/could not be read/)).toHaveLength(1)
    expect(screen.getByText('Row 2').closest('details')).toBeNull()
    expect(screen.getByText('Row 2').closest('li')).toHaveTextContent('Side has to be Long or Short, it says “X”.')
  })

  it('because the file holds no closed trade', async () => {
    answers.preview = ok(read({ format: 'schwab', trades: [] }))
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('status')).toHaveTextContent('This file has no closed trade in it. A position that is still open stays out.')
  })

  it('because the server found them all here: the window stays and says so, and no "Imported 0 trades" is reported', async () => {
    answers.confirm = ok({ imported: 0, skipped: 1 })
    const { user, onConfirmed, onClose } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing was importedThe one trade in this file is in your Journal already.')
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('a file that is not recognized', () => {
  it('asks for the columns, with a good guess and the first value of each', async () => {
    answers.preview = ok(UNKNOWN)
    const { user } = show()
    await choose(user)
    expect(await screen.findByText(/Say which column of/)).toHaveTextContent('Say which column of trades.csv is which.')
    expect(screen.getByRole('button', { name: 'Symbol: Ticker (NVDA)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Entry date: BuyDate (2026-04-01)' })).toBeInTheDocument()
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Journal 2|Unrecognized format|YYYY/)
  })

  it('says what is still to be chosen when it is asked to go on, and sends nothing', async () => {
    answers.preview = ok(UNKNOWN)
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a column for Side.')
    expect(screen.getByRole('button', { name: 'Side: Choose a column' })).toHaveFocus()
    expect(calls('/preview-mapped')).toHaveLength(0)
  })

  it('counts them when there are many: each says so itself', async () => {
    answers.preview = ok({ ...UNKNOWN, headers: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] })
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('alert')).toHaveTextContent('7 columns are still to be chosen.')
    expect(screen.getAllByText('Choose a column.')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Symbol: Choose a column' })).toHaveFocus()
  })

  it('reads the file by the chosen columns, and leads back to change them', async () => {
    answers.preview = ok(UNKNOWN)
    const { user } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: /^Side:/ }))
    await user.click(screen.getByRole('option', { name: 'Long or not (Long)' }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('button', { name: 'Import 1 trade' })).toBeInTheDocument()
    const form = calls('/preview-mapped')[0][1].body
    expect(JSON.parse(form.get('mapping'))).toEqual({ symbol: 'Ticker', side: 'Long or not', shares: 'Qty', entry_price: 'Buy', entry_date: 'BuyDate', exit_price: 'Sell', exit_date: 'SellDate' })
    expect(form.get('file').name).toBe('trades.csv')
    await user.click(screen.getByRole('button', { name: 'Change the columns' }))
    expect(screen.getByRole('button', { name: 'Side: Long or not (Long)' })).toBeInTheDocument()
  })
})

describe('what did not work', () => {
  it('a file the server refuses for its size gets the reason the server gave, not "try again"', async () => {
    answers.preview = refused(413, 'File exceeds 10 MB limit')
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('File exceeds 10 MB limit. Nothing was imported.')
    expect(screen.queryByText(/try again/i)).toBeNull()
  })

  it('so does an import that is too large', async () => {
    const sentence = 'That import is too large to send in one piece. Split it into smaller files and try again.'
    answers.confirm = refused(413, sentence)
    const { user, onClose } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(`${sentence} Nothing was added.`)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a file that is no CSV says what to do, without the raw reason', async () => {
    answers.preview = refused(400, 'File looks binary, not CSV')
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was imported. This does not look like a CSV file: in Excel or Google Sheets, save it as CSV first.')
    expect(screen.queryByText(/binary/)).toBeNull()
  })

  it('any other failure is one plain sentence, and the same file can be chosen again', async () => {
    answers.preview = refused(500)
    const { user } = show()
    await choose(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was imported. The file could not be read. Try again.')
    answers.preview = ok(read())
    await choose(user)
    expect(await screen.findByRole('button', { name: 'Import 1 trade' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a save that failed leaves everything where it was', async () => {
    answers.confirm = refused(500)
    const { user, onConfirmed } = show()
    await choose(user)
    await user.click(await screen.findByRole('button', { name: 'Import 1 trade' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was added. The trades could not be saved. Try again.')
    expect(screen.getByRole('button', { name: 'Import 1 trade' })).toBeEnabled()
    expect(onConfirmed).not.toHaveBeenCalled()
  })
})

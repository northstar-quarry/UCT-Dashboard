import { afterEach, describe, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { applyPrivacy, PRIVACY_MASK } from '../../../lib/privacyMode'
import ClosePositionModal from './ClosePositionModal'

const YSS = {
  id: 'yss-1',
  userId: 'u1',
  symbol: 'YSS',
  side: 'Long',
  entryDate: '2026-04-09T00:00:00Z',
  shares: 250,
  originalShares: 250,
  entryPrice: 29.57,
  stopPrice: 27.9,
  breakevenStop: null,
  raiseToBreakeven: false,
  setup: 'VCP',
  notes: null,
  contextAtEntry: {},
  createdAt: '2026-04-09T00:00:00Z',
  updatedAt: '2026-04-09T00:00:00Z',
  closedAt: null,
}

describe('ClosePositionModal', () => {
  it('defaults shares-to-close to remaining', () => {
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByDisplayValue('250')).toBeInTheDocument()
  })

  it('defaults exit price to the current live price', () => {
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByDisplayValue('35.53')).toBeInTheDocument()
  })

  it('submits a YSS partial-close payload', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)

    // Change shares to 100 and exit to 34.50
    const sharesInput = screen.getByDisplayValue('250')
    await user.clear(sharesInput)
    await user.type(sharesInput, '100')
    const priceInput = screen.getByDisplayValue('35.53')
    await user.clear(priceInput)
    await user.type(priceInput, '34.50')

    await user.click(screen.getByRole('button', { name: /Close Position/i }))
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.shares).toBe(100)
    expect(payload.exitPrice).toBe(34.5)
    expect(payload.exitDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('rejects closing more shares than remaining', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)

    const sharesInput = screen.getByDisplayValue('250')
    await user.clear(sharesInput)
    await user.type(sharesInput, '300')

    await user.click(screen.getByRole('button', { name: /Close Position/i }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/more than 250/)
  })

  it('rejects zero shares', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)

    const sharesInput = screen.getByDisplayValue('250')
    await user.clear(sharesInput)
    await user.type(sharesInput, '0')

    await user.click(screen.getByRole('button', { name: /Close Position/i }))
    expect(onSave).not.toHaveBeenCalled()
  })

  it('shows preview of P&L and R-multiple', async () => {
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)

    // With defaults (250 shares @ 35.53): P&L = (35.53 - 29.57) * 250 = $1,490
    expect(screen.getByText(/\+\$1,490.00/)).toBeInTheDocument()
  })

  it('preview updates for YSS partial-close scenario', async () => {
    const user = userEvent.setup()
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)

    const sharesInput = screen.getByDisplayValue('250')
    await user.clear(sharesInput)
    await user.type(sharesInput, '100')
    const priceInput = screen.getByDisplayValue('35.53')
    await user.clear(priceInput)
    await user.type(priceInput, '34.50')

    // §14.7: partial close 100 @ 34.50 → P&L $493.00, R +3.0R
    expect(screen.getByText(/\+\$493.00/)).toBeInTheDocument()
    expect(screen.getByText(/\+3.0R/)).toBeInTheDocument()
  })
})

describe('ClosePositionModal: fees', () => {
  // The save once kept the fees of an earlier render: typed last, they were sent as 0.
  it('fees typed last go along, and come off what it shows', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    await user.type(screen.getByRole('spinbutton', { name: 'Fees' }), '4.95')
    expect(screen.getByText('+$1,485.05')).toBeInTheDocument()
    expect(screen.getByText('after fees')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close position' }))
    expect(onSave.mock.calls[0][0].fees).toBe(4.95)
  })

  it('R stays on the first stop after the stop was raised to breakeven', () => {
    const raised = { ...YSS, raiseToBreakeven: true, breakevenStop: 29.57 }
    render(<ClosePositionModal position={raised} currentPrice={34.5} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('+3.0R')).toBeInTheDocument()
    expect(screen.getByTestId('position-facts').textContent).toMatch(/stop \$29\.57$/)
  })
})

// The server puts what was written at opening before the words of this form (trades.close_position): the form shows it, so nobody types it again.
describe('ClosePositionModal: what was written at opening', () => {
  it('stands over the Notes field to read, and only what is typed now is sent', async () => {
    const onSave = vi.fn().mockResolvedValue({})
    render(<ClosePositionModal position={{ ...YSS, notes: 'Breakout over 29.\nVolume was there.' }} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    const words = screen.getByRole('region', { name: 'Your notes so far, kept with the trade' })
    expect(words.textContent).toBe('Breakout over 29.\nVolume was there.')
    expect(words).toHaveAttribute('tabindex', '0')      // long ones scroll in their own place: the keyboard reaches them
    const notes = screen.getByLabelText('Notes')
    expect(words.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(words.closest('input, textarea, label, [contenteditable]')).toBeNull()
    expect(notes).toHaveValue('')
    fireEvent.change(notes, { target: { value: ' scale out ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: 'scale out' })))
  })

  it.each([[null], [''], ['  ']])('%o takes no room', (notes) => {
    render(<ClosePositionModal position={{ ...YSS, notes }} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByText(/notes so far/)).toBeNull()
  })
})

describe('ClosePositionModal: the exit day', () => {
  // Opened at 8:30 in the evening of the 9th in New York: the stored moment reads the 10th, and the form refused the 9th.
  it.each([['2026-04-09', true], ['2026-04-08', false]])('%s, for one opened in the evening of April 9', async (day, fits) => {
    const onSave = vi.fn().mockResolvedValue({})
    render(<ClosePositionModal position={{ ...YSS, entryDate: '2026-04-10T00:30:00+00:00' }} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Exit date *'), { target: { value: day } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    if (fits) await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ exitDate: day })))
    else expect(screen.getByRole('alert')).toHaveTextContent('The exit can’t be before the entry.')
    expect(onSave).toHaveBeenCalledTimes(fits ? 1 : 0)
  })
  it('a day that has not come is refused at its field (2027-01-02: a slip of the year put the result into a month to come)', () => {
    const onSave = vi.fn()
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Exit date *'), { target: { value: '2126-04-09' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    expect(screen.getByRole('alert')).toHaveTextContent('The exit can’t be after today.')
    expect(screen.getByLabelText('Exit date *')).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe('ClosePositionModal: while figures are hidden', () => {
  afterEach(() => { cleanup(); applyPrivacy(document.documentElement, false) })
  /** What can be read of the window: its words without what the mask covers, and what stands in its fields. */
  const shown = () => {
    const words = screen.getByRole('dialog').cloneNode(true)
    words.querySelectorAll('[data-private]').forEach((el) => el.remove())
    return words.textContent + [...screen.getByRole('dialog').querySelectorAll('input, textarea')].map((el) => `|${el.value}|${el.placeholder}`).join('')
  }

  it('the number of shares is given away nowhere, and left alone the form closes all of them', async () => {
    applyPrivacy(document.documentElement, true)
    const onSave = vi.fn().mockResolvedValue({})
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    expect(screen.getByLabelText('Shares to close')).toHaveAttribute('placeholder', 'All')
    expect(shown()).not.toMatch(/250|1,490/)
    fireEvent.change(screen.getByLabelText('Shares to close'), { target: { value: '300' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    expect(screen.getByRole('alert')).toHaveTextContent(`You can’t close more than ${PRIVACY_MASK} shares.`)
    expect(shown()).not.toMatch(/250/)
    fireEvent.change(screen.getByLabelText('Shares to close'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ shares: 250 })))
  })

  it('CONTROL: with figures shown the field holds the number, and cannot stay empty', () => {
    const onSave = vi.fn()
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={onSave} onClose={vi.fn()} />)
    expect(shown()).toMatch(/250/)
    fireEvent.change(screen.getByLabelText('Shares to close *'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close position' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter how many shares to close.')
    expect(onSave).not.toHaveBeenCalled()
  })
})

// ─── 🔴 THE LAST SURFACE HOLDING THE OTHER ANSWER ABOUT A $0 STOP ───────────
//
// `calculations.js` now says `realStop` is "the predicate every surface should
// ask", and this dialog was the one that made that claim false: it rendered
// `activeStop(position)` unguarded, so a manual row created without a stop
// (positions.py seeds `stop_price = 0.0`; the column is NOT NULL) showed
// **Stop: $0.00** — in the one place a member acts on the number.
describe('ClosePositionModal — a position with no real stop', () => {
  const NO_STOP = { ...YSS, id: 'nostop-1', entryPrice: 100, stopPrice: 0 }

  it('says "no stop", never "$0.00", for a stop that does not exist', () => {
    render(<ClosePositionModal position={NO_STOP} currentPrice={110} onSave={vi.fn()} onClose={vi.fn()} />)
    const facts = screen.getByTestId('position-facts')
    expect(facts.textContent).toMatch(/, no stop$/)
    expect(facts.textContent,
      'a $0.00 stop is presented as protection in the close dialog — the cockpit '
      + 'and the Positions tab both call this row unstopped').not.toMatch(/\$0\.00/)
  })

  it('a BROKER placeholder stop reads the same way', () => {
    const placeholder = { ...YSS, id: 'ph-1', entryPrice: 100, stopPrice: 100, source: 'broker' }
    render(<ClosePositionModal position={placeholder} currentPrice={110} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByTestId('position-facts').textContent).toMatch(/, no stop$/)
  })

  it('CONTROL: a REAL stop still renders its price', () => {
    // Without this, the assertions above are satisfied by a dialog that never
    // shows a stop at all.
    render(<ClosePositionModal position={YSS} currentPrice={35.53} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByTestId('position-facts').textContent).toBe('250 shares bought at $29.57, stop $27.90')
  })
})

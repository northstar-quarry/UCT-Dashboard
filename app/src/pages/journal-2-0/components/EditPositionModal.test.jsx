import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import EditPositionModal from './EditPositionModal'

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

const SETTINGS = {
  setups: ['VCP', 'Breakout', 'Pullback'],
}

describe('EditPositionModal', () => {
  it('mounts with symbol in title', () => {
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Edit YSS')).toBeInTheDocument()
  })

  it('pre-populates all fields', () => {
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByDisplayValue('250')).toBeInTheDocument()
    expect(screen.getByDisplayValue('29.57')).toBeInTheDocument()
    expect(screen.getByDisplayValue('27.9')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Setup: VCP' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Side: Long' })).toBeInTheDocument()
  })

  it('raise-to-BE toggle reveals breakeven stop input', async () => {
    const user = userEvent.setup()
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)

    // Before toggle: no "Stop now" label
    expect(screen.queryByText(/^Stop now$/)).not.toBeInTheDocument()

    await user.click(screen.getByLabelText(/I’ve moved my stop/))
    expect(screen.getByText(/^Stop now$/)).toBeInTheDocument()
    // Default BE stop defaults to entryPrice (29.57)
    const beInput = screen.getByLabelText(/Stop now/)
    expect(beInput).toHaveValue(29.57)
  })

  it('CRITICAL: saving after raise-to-BE toggle does NOT include stopPrice in the patch', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)

    await user.click(screen.getByLabelText(/I’ve moved my stop/))
    await user.click(screen.getByRole('button', { name: /Save Changes/i }))

    expect(onSave).toHaveBeenCalledTimes(1)
    const patch = onSave.mock.calls[0][0]
    expect(patch.raiseToBreakeven).toBe(true)
    expect(patch.breakevenStop).toBe(29.57)
    // The key assertion: stopPrice is NOT in the patch
    expect('stopPrice' in patch).toBe(false)
  })

  it('toggling raise-to-BE off sets breakevenStop to null', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    const raised = { ...YSS, raiseToBreakeven: true, breakevenStop: 29.57 }
    render(<EditPositionModal position={raised} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)

    await user.click(screen.getByLabelText(/I’ve moved my stop/))
    await user.click(screen.getByRole('button', { name: /Save Changes/i }))

    const patch = onSave.mock.calls[0][0]
    expect(patch.raiseToBreakeven).toBe(false)
    expect(patch.breakevenStop).toBeNull()
  })

  it('edits to stopPrice DO appear in the patch', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)

    const stopInput = screen.getByDisplayValue('27.9')
    await user.clear(stopInput)
    await user.type(stopInput, '28.5')
    await user.click(screen.getByRole('button', { name: /Save Changes/i }))

    const patch = onSave.mock.calls[0][0]
    expect(patch.stopPrice).toBe(28.5)
  })

  it('a stop typed in profit is where the stop is now; the first one is left as it was', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)

    const stopInput = screen.getByDisplayValue('27.9')
    await user.clear(stopInput)
    await user.type(stopInput, '35')  // above entry 29.57

    await user.click(screen.getByRole('button', { name: /Save Changes/i }))
    expect(onSave.mock.calls[0][0]).toEqual({ raiseToBreakeven: true, breakevenStop: 35 })
  })

  it('a setup that was taken off the list since stays the one that is chosen, and can be chosen again', async () => {
    const user = userEvent.setup()
    render(<EditPositionModal position={{ ...YSS, setup: 'Old flag' }} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Setup: Old flag' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Old flag✓', 'VCP', 'Breakout', 'Pullback', 'Something else…'])
  })
})

// A position logged without a stop is stored with a stop of 0 (the column cannot be empty), and a broker's import with the entry
// price. The form showed that number as the member's own stop, and refused every save of a short: "Stop must be above entry".
describe('EditPositionModal: a day that has not come', () => {
  const save = async (position, more = () => {}) => {
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={position} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)
    more()
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'a thought' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    return onSave
  }
  it('is refused when it is typed', async () => {
    const onSave = await save(YSS, () => fireEvent.change(screen.getByLabelText('Entry date *'), { target: { value: '2126-04-09' } }))
    expect(screen.getByRole('alert')).toHaveTextContent('The entry can’t be after today.')
    expect(onSave).not.toHaveBeenCalled()
  })
  it('on one that was stored so before, the notes can still be changed', async () => {
    const onSave = await save({ ...YSS, entryDate: '2126-04-09T00:00:00Z' })
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: 'a thought' })))
  })
})

describe('EditPositionModal: a position with no stop', () => {
  const NO_STOP = { ...YSS, side: 'Short', stopPrice: 0 }
  const save = (user) => user.click(screen.getByRole('button', { name: 'Save changes' }))

  it.each([['logged without one', NO_STOP], ['imported from a broker', { ...YSS, source: 'broker', stopPrice: 29.57 }]])('%s: the field is empty', (_, position) => {
    render(<EditPositionModal position={position} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByRole('spinbutton', { name: 'Stop price' })).toHaveValue(null)
  })

  it('a short one can be edited, and no stop is made up for it', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={NO_STOP} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)
    await user.type(screen.getByLabelText('Notes'), 'Trimmed')
    await save(user)
    expect(onSave.mock.calls[0][0]).toEqual({ notes: 'Trimmed', raiseToBreakeven: false, breakevenStop: null })
  })

  it('CONTROL: once the stop was moved, a FIRST stop in profit is refused, and its field has the focus', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<EditPositionModal position={NO_STOP} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)
    await user.click(screen.getByLabelText(/I’ve moved my stop/))
    await user.type(screen.getByRole('spinbutton', { name: 'First stop' }), '20')
    await save(user)
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('On a short position the first stop goes above the entry.')
    expect(screen.getByRole('spinbutton', { name: 'First stop' })).toHaveFocus()
  })

  it("changing the side of a broker's import sends \"no stop\", not the entry price it is stored with", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({})
    render(<EditPositionModal position={{ ...YSS, source: 'broker', stopPrice: 29.57 }} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Side: Long' }))
    await user.click(await screen.findByRole('option', { name: 'Short' }))
    await save(user)
    expect(onSave.mock.calls[0][0]).toMatchObject({ side: 'Short', stopPrice: 0 })
  })
  it('shows the New York day it was opened on: in the evening that is a day before the stored one', () => {
    const { unmount } = render(<EditPositionModal position={{ ...YSS, entryDate: '2026-04-10T01:30:00Z' }} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByLabelText(/^Entry date/)).toHaveValue('2026-04-09')
    unmount()
    render(<EditPositionModal position={YSS} settings={SETTINGS} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByLabelText(/^Entry date/), 'a day typed without a time is that day').toHaveValue('2026-04-09')
  })
  it('nor does another entry price leave the old one behind as a stop; a real stop is left alone', async () => {
    const user = userEvent.setup()
    const change = async (position) => {
      const onSave = vi.fn().mockResolvedValue({})
      const { unmount } = render(<EditPositionModal position={position} settings={SETTINGS} onSave={onSave} onClose={vi.fn()} />)
      const entry = screen.getByRole('spinbutton', { name: 'Entry price *' })
      await user.clear(entry); await user.type(entry, '30.25')
      await save(user)
      unmount()
      return onSave.mock.calls[0][0]
    }
    expect(await change({ ...YSS, source: 'broker', stopPrice: 29.57 })).toMatchObject({ entryPrice: 30.25, stopPrice: 0 })
    expect(await change(YSS)).not.toHaveProperty('stopPrice')
  })
})

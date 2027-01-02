import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AddOptionStrategyModal from './AddOptionStrategyModal'
import CloseOptionStrategyModal from './CloseOptionStrategyModal'
import { todayET } from '../../lib/calendar'

const accounts = { accounts: [{ id: 'a', name: 'Roth IRA' }], accountId: 'a' }
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => accounts }))

const YEAR = Number(todayET().slice(0, 4)) + 1
const JAN = `${YEAR}-01-15`, MAR = `${YEAR}-03-19`
const box = (name) => screen.getByLabelText(name)
const type = (name, value) => fireEvent.change(box(name), { target: { value } })
const pick = async (user, field, choice) => {
  await user.click(screen.getByRole('button', { name: new RegExp(`^${field}:`) }))
  await user.click(screen.getByRole('option', { name: new RegExp(`^${choice.replace(/[()]/g, '\\$&')}`) }))
}
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => { accounts.accounts = [{ id: 'a', name: 'Roth IRA' }]; vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ results: [] }) }))) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Log option strategy', () => {
  const open = (props) => { const onSave = vi.fn(async () => {}); const onClose = vi.fn(); render(<AddOptionStrategyModal setups={['VCP']} onSave={onSave} onClose={onClose} {...props} />); return { onSave, onClose } }

  it('a long call is six things to type, and is saved with its one leg', async () => {
    const { onSave } = open({ defaultFeePerContract: 0.65 })
    expect(screen.getByRole('dialog', { name: 'Log option strategy' })).toBeInTheDocument()
    type('Symbol', 'nvda'); type('Contracts *', '2'); type('Expiration *', JAN); type('Leg 1 strike', '550'); type('Leg 1 price', '5.10')
    expect(screen.getByText('$1,020.00', { selector: 'strong' })).toHaveAttribute('data-private')
    expect(screen.getByRole('spinbutton', { name: 'Fees' })).toHaveValue(1.3)
    press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toEqual({
      underlying: 'NVDA', strategy_type: 'long_call', direction: 'bullish', entry_date: todayET(), fees: 1.3, setup: null, notes: null, linked_playbook_id: null,
      legs: [{ side: 'buy', contract_type: 'call', strike: 550, expiration: JAN, qty: 2, entry_price: 5.1 }],
    })
  })

  it('a spread says what it brings in and the most it can lose; contracts and the day are typed once', async () => {
    const user = userEvent.setup(); const { onSave } = open()
    await pick(user, 'Strategy', 'Put credit spread (bull put)')
    expect(screen.getByText('Sell the higher strike, buy the lower one.')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Legs' })).getAllByText(/^(Sell|Buy) put$/).map((n) => n.textContent)).toEqual(['Sell put', 'Buy put'])
    type('Symbol', 'SPY'); type('Expiration *', JAN)
    type('Leg 1 strike', '500'); type('Leg 1 price', '4'); type('Leg 2 strike', '495'); type('Leg 2 price', '2.5')
    const foot = screen.getByText('$150.00', { selector: 'strong' }).parentElement
    expect(foot).toHaveTextContent('$150.00creditmax risk $350.00')
    press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].legs.map((l) => [l.side, l.contract_type, l.strike, l.expiration, l.qty])).toEqual([['sell', 'put', 500, JAN, 1], ['buy', 'put', 495, JAN, 1]])
  })

  it('an entry on a day that has not come is refused', () => {
    const { onSave } = open()
    type('Symbol', 'SPY'); type('Expiration *', '2127-01-15'); type('Leg 1 strike', '690'); type('Leg 1 price', '2'); type('Entry date *', '2126-01-15')
    press('Save strategy')
    expect(screen.getByRole('alert')).toHaveTextContent('The entry can’t be after today.')
    expect(onSave).not.toHaveBeenCalled()
  })

  it('says what is missing at its field, and stops saying it once something is typed', () => {
    const { onSave } = open()
    press('Save strategy')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a symbol.')
    expect(box('Symbol')).toHaveFocus()
    fireEvent.input(box('Symbol'), { target: { value: 'NVDA' } })
    expect(screen.queryByRole('alert')).toBeNull()
    press('Save strategy')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the expiration.')
    type('Expiration *', JAN); press('Save strategy')
    expect(box('Leg 1 strike')).toHaveFocus()
    expect(box('Leg 1 strike')).toHaveAttribute('aria-invalid', 'true')
    expect(onSave).not.toHaveBeenCalled()
  })

  // Friday's weekly, written down on Saturday: "This expiration is in the past.", and nothing else to press (until 2026-12-31).
  it('one that has run out can be logged; only an expiration before the entry is refused', async () => {
    const daysAgo = (n) => todayET(new Date(Date.now() - n * 864e5))
    const { onSave } = open()
    expect(box('Expiration *')).not.toHaveAttribute('min')       // the calendar offers past days too
    type('Symbol', 'SPY'); type('Expiration *', daysAgo(1)); type('Leg 1 strike', '690'); type('Leg 1 price', '2')
    press('Save strategy')                                       // the entry date still says today
    expect(screen.getByRole('alert')).toHaveTextContent('The expiration can’t be before the entry.')
    expect(box('Expiration *')).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
    type('Entry date *', daysAgo(3)); press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ entry_date: daysAgo(3), legs: [expect.objectContaining({ expiration: daysAgo(1) })] })))
  })

  it('every leg on its own: its side, contracts and day; a strategy of one leg has no use for it', async () => {
    const user = userEvent.setup(); const { onSave } = open()
    expect(screen.queryByRole('checkbox')).toBeNull()
    await pick(user, 'Strategy', 'Long straddle')
    type('Symbol', 'TSLA'); type('Contracts *', '3'); type('Expiration *', JAN)
    await user.click(screen.getByRole('checkbox', { name: 'Set every leg on its own' }))
    expect(screen.queryByLabelText('Contracts *')).toBeNull()
    expect([box('Leg 1 contracts').value, box('Leg 2 expiration').value]).toEqual(['3', JAN])
    await pick(user, 'Leg 1', 'Sell call'); type('Leg 2 contracts', '2'); type('Leg 2 expiration', MAR)
    for (const i of [1, 2]) { type(`Leg ${i} strike`, '250'); type(`Leg ${i} price`, '10') }
    press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].legs.map((l) => [l.side, l.contract_type, l.qty, l.expiration])).toEqual([['sell', 'call', 3, JAN], ['buy', 'put', 2, MAR]])
  })

  it('a custom one takes legs on and off, never the last', async () => {
    const user = userEvent.setup(); open()
    await pick(user, 'Strategy', 'Custom')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove leg 1' })).toBeDisabled()
    for (let n = 1; n < 8; n += 1) press('Add a leg')
    expect(screen.getAllByRole('button', { name: /^Remove leg/ })).toHaveLength(8)
    expect(screen.getByRole('button', { name: 'Add a leg' })).toBeDisabled()
    press('Remove leg 3')
    expect(screen.getAllByRole('button', { name: /^Remove leg/ })).toHaveLength(7)
  })

  it('fees follow the contracts until one is typed, and one that was cleared stays cleared', async () => {
    const { onSave } = open({ defaultFeePerContract: 1 })
    const fees = () => screen.getByRole('spinbutton', { name: 'Fees' })
    expect(screen.getByText('From your fee per contract.')).toBeInTheDocument()
    type('Contracts *', '10'); expect(fees()).toHaveValue(10)
    fireEvent.change(fees(), { target: { value: '' } })
    expect(screen.queryByText('From your fee per contract.')).toBeNull()
    type('Contracts *', '20'); expect(fees()).toHaveValue(null)
    type('Symbol', 'A'); type('Expiration *', JAN); type('Leg 1 strike', '5'); type('Leg 1 price', '1'); press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].fees).toBe(0)
  })

  it('a save that failed keeps everything that was typed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    open({ onSave: async () => { throw new Error('leg[0].strike must be > 0') } })
    type('Symbol', 'NVDA'); type('Expiration *', JAN); type('Leg 1 strike', '550'); type('Leg 1 price', '5'); press('Save strategy')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this strategy. Nothing was changed; try again.')
    expect(box('Leg 1 strike')).toHaveValue(550)
  })

  const fill = () => { type('Symbol', 'NVDA'); type('Expiration *', JAN); type('Leg 1 strike', '550'); type('Leg 1 price', '5') }
  it('a setup that is not on the list can be written, and the list is one press away', async () => {
    const user = userEvent.setup(); const { onSave } = open(); fill()
    await pick(user, 'Setup', 'Something else…')
    expect(box('Setup')).toHaveFocus()
    await user.type(box('Setup'), ' Earnings run-up ')
    press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0].setup).toBe('Earnings run-up')
    press('Choose from your setups')
    await pick(user, 'Setup', 'VCP')
    press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    expect(onSave.mock.calls[1][0].setup).toBe('VCP')
  })
  it('without a list of setups there is just the field to write one in', async () => {
    const user = userEvent.setup(); const { onSave } = open({ setups: [] }); fill()
    expect(box('Setup')).not.toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Choose from your setups' })).toBeNull()
    await user.type(box('Setup'), 'Gap fill'); press('Save strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].setup).toBe('Gap fill')
  })

  it('names the account only when there is more than one', () => {
    open({ accountName: 'Roth IRA' }); expect(screen.queryByText('in Roth IRA')).toBeNull()
  })
  it('CONTROL: with two accounts it does', () => {
    accounts.accounts = [{ id: 'a' }, { id: 'b' }]
    open({ accountName: 'Roth IRA' }); expect(screen.getByText('in Roth IRA')).toBeInTheDocument()
  })
})

describe('Close a strategy', () => {
  const spread = {
    id: 's1', underlying: 'NVDA', strategyType: 'vertical_debit_call', netEntry: 500, fees: 2, entryDate: '2026-12-03T00:00:00+00:00',
    legs: [
      { id: 'l0', legIndex: 0, side: 'buy', contractType: 'call', strike: 550, expiration: '2027-01-15', qty: 1, entryPrice: 8 },
      { id: 'l1', legIndex: 1, side: 'sell', contractType: 'call', strike: 560, expiration: '2027-01-15', qty: 1, entryPrice: 3 },
    ],
  }
  const open = (props) => { const onSave = vi.fn(async () => {}); render(<CloseOptionStrategyModal strategy={spread} onSave={onSave} onClose={() => {}} {...props} />); return onSave }

  it('says what it is, and what closing it comes to after both fees', async () => {
    const onSave = open({ defaultFeePerContract: 0.5 })
    expect(screen.getByRole('dialog', { name: 'Close NVDA 550/560 call debit spread Jan 15' })).toBeInTheDocument()
    expect(screen.getByTestId('strategy-facts')).toHaveTextContent(/^Opened Dec 3(, 2026)? for \$500\.00 debit$/)
    expect(box('Leg 1 exit price')).toHaveFocus()
    type('Leg 1 exit price', '12'); expect(screen.queryByText(/after fees/)).toBeNull()
    type('Leg 2 exit price', '4')
    // 800 back for 500 paid, less 2 to open and 1 to close
    const won = screen.getByText('+$297.00')
    expect(won).toHaveAttribute('data-tone', 'up'); expect(won.parentElement).toHaveTextContent('+0.6Rafter fees')
    press('Close strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ exitPrices: { 0: 12, 1: 4 }, exitDate: todayET(), exitFees: 1, status: 'closed' }))
  })

  it('names no opening day for a trade the broker had before it was connected', () => {
    open({ strategy: { ...spread, entryEstimated: true } })
    expect(screen.getByTestId('strategy-facts')).toHaveTextContent(/^Opened for \$500\.00 debit$/)
  })

  it('expired: a price that was not typed is 0, one that was stays; and back again it is empty', async () => {
    const user = userEvent.setup(); const onSave = open()
    type('Leg 1 exit price', '1.5')
    await pick(user, 'How it ended', 'Expired')
    expect([box('Leg 1 exit price').value, box('Leg 2 exit price').value]).toEqual(['1.5', '0'])
    await pick(user, 'How it ended', 'Closed'); expect(box('Leg 2 exit price')).toHaveValue(null)
    await pick(user, 'How it ended', 'Expired'); press('Close strategy')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ status: 'expired', exitPrices: { 0: 1.5, 1: 0 } })))
  })

  it('what was written at opening stands over Notes, to read; the number of contracts is under the mask', () => {
    open({ strategy: { ...spread, notes: 'Earnings run-up', legs: spread.legs.map((l) => ({ ...l, qty: 3 })) } })
    expect(screen.getByText('Earnings run-up').compareDocumentPosition(screen.getByLabelText('Notes')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByLabelText('Notes')).toHaveValue('')
    expect(screen.getByRole('group', { name: 'Legs' })).toHaveTextContent('Long 550 call ×3 Jan 15')
    expect(screen.getAllByText('3').map((el) => el.hasAttribute('data-private'))).toEqual([true, true])
  })

  it('a day before the opening is refused at its field, but not for one that ran out, nor when nobody knows the opening day', async () => {
    const user = userEvent.setup()
    const filled = (props) => { const onSave = open(props); type('Leg 1 exit price', '12'); type('Leg 2 exit price', '4'); return onSave }
    const first = filled()
    type('Exit date *', '2025-12-10'); press('Close strategy')
    expect(screen.getByRole('alert')).toHaveTextContent('The exit can’t be before the entry.')
    expect(box('Exit date *')).toHaveFocus(); expect(first).not.toHaveBeenCalled()
    type('Exit date *', '2026-12-03'); press('Close strategy')                    // the day itself
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    cleanup()
    const late = filled({ strategy: { ...spread, entryEstimated: true } })
    type('Exit date *', '2026-12-01'); press('Close strategy')
    await waitFor(() => expect(late).toHaveBeenCalledTimes(1))
    cleanup()
    const ranOut = filled()
    await pick(user, 'How it ended', 'Expired'); type('Exit date *', '2026-12-01'); press('Close strategy')
    await waitFor(() => expect(ranOut).toHaveBeenCalledTimes(1))
  })

  it('no ending on a day that has not come, however it ended', async () => {
    const user = userEvent.setup(), onSave = open()
    type('Leg 1 exit price', '12'); type('Leg 2 exit price', '4'); type('Exit date *', '2126-01-15')
    for (const way of ['Closed', 'Expired']) {
      await pick(user, 'How it ended', way); press('Close strategy')
      expect(screen.getByRole('alert')).toHaveTextContent('The exit can’t be after today.')
    }
    expect(onSave).not.toHaveBeenCalled()
  })

  it('a missing price is said at its field', () => {
    const onSave = open(); type('Leg 1 exit price', '12'); press('Close strategy')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the exit price.')
    expect(box('Leg 2 exit price')).toHaveFocus(); expect(onSave).not.toHaveBeenCalled()
  })
})

// Deleting one closed trade (DeleteTrade.jsx): from a share trade's own page and from the window of an option trade.
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ toasts: [], steps: [], accounts: [] }))
vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: h.accounts }) }))
vi.mock('../../../lib/appToast', () => ({ showAppToast: (...a) => { h.toasts.push(a) } }))
vi.mock('../lib/invalidateJournal', () => ({ invalidateJournal: () => h.steps.push('read again') }))
import DeleteTrade from './DeleteTrade'
import useCanDelete from '../hooks/useCanDelete'

const answer = (ok) => vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ deleted: ok }) }))
const show = (trade) => {
  const onClose = vi.fn()
  render(<DeleteTrade trade={{ id: 't 1', symbol: 'NVDA', ...trade }} onGone={() => h.steps.push('gone')} onClose={onClose} />)
  return onClose
}
beforeEach(() => { h.toasts = []; h.steps = []; h.accounts = [{ id: 'live', balanceSource: 'broker' }, { id: 'cut', balanceSource: 'manual' }]; globalThis.fetch = answer(true) })

describe('deleting one closed trade', () => {
  it('is not offered for one that the broker would bring back', () => {
    const can = (trade) => renderHook(() => useCanDelete(trade)).result.current
    expect([{ id: 1 }, { id: 1, source: 'manual' }, { id: 1, source: 'csv' }, { source: 'manual' }, null].map(can)).toEqual([true, true, true, false, false])
    // a broker's: only once its account is no longer connected; until the accounts have been read it is not offered
    const from = (accountId) => can({ id: 1, source: 'broker', accountId })
    expect([from('live'), from('cut'), from(undefined), from('gone')]).toEqual([false, true, false, false])
    h.accounts = []
    expect(from('cut')).toBe(false)
  })
  it('is offered for an option the broker only listed as held: no record of it comes back', () => {
    const can = (trade) => renderHook(() => useCanDelete({ id: 1, source: 'broker', accountId: 'live', ...trade })).result.current
    expect([{ isOption: true, entryEstimated: true }, { isOption: true, entryEstimated: false }, { isOption: true }, { entryEstimated: true }].map(can))
      .toEqual([true, false, false, false])
  })
  it('says what stays: the shares still held, for a share trade', () => {
    show()
    expect(screen.getByRole('dialog')).toHaveTextContent('Any NVDA you still hold stays as it is.')
    expect(screen.getByRole('dialog')).toHaveTextContent('with its notes and screenshots')
  })
  it('an option trade has no screenshots and no shares', () => {
    show({ isOption: true })
    expect(screen.getByRole('dialog')).toHaveTextContent('This takes the trade, with its notes, out of your journal and out of every number. It can’t be undone.')
  })
  it('asks first: Cancel is where the keyboard stands, and nothing is sent', () => {
    const onClose = show()
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Delete this NVDA trade?')
    expect(document.activeElement).toHaveTextContent('Cancel')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
  it.each([[{}, '/api/j2/trades/t%201'], [{ isOption: true }, '/api/j2/options/t%201']])('deletes a share trade and an option trade each at its own address: %j', async (kind, url) => {
    show(kind)
    fireEvent.click(screen.getByRole('button', { name: 'Delete trade' }))
    await waitFor(() => expect(h.toasts).toEqual([['Trade deleted.', 'info']]))
    expect(globalThis.fetch.mock.calls.map(([u, o]) => [u, o.method])).toEqual([[url, 'DELETE']])
    // its page is left BEFORE the numbers are read again: it would ask for a trade that is gone, and say that it is not available
    expect(h.steps).toEqual(['gone', 'read again'])
  })
  it('one that could not be deleted stays, and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    globalThis.fetch = answer(false)
    const onClose = show()
    fireEvent.click(screen.getByRole('button', { name: 'Delete trade' }))
    await waitFor(() => expect(h.toasts).toEqual([['The trade could not be deleted. Nothing was removed.']]))
    expect(h.steps).toEqual([])
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

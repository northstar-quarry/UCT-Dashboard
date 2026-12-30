// Deleting one closed trade (DeleteTrade.jsx): from a share trade's own page and from the window of an option trade.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ toasts: [], steps: [] }))
vi.mock('../../../lib/appToast', () => ({ showAppToast: (...a) => { h.toasts.push(a) } }))
vi.mock('../lib/invalidateJournal', () => ({ invalidateJournal: () => h.steps.push('read again') }))
import DeleteTrade, { canDelete } from './DeleteTrade'

const answer = (ok) => vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ deleted: ok }) }))
const show = (trade) => {
  const onClose = vi.fn()
  render(<DeleteTrade trade={{ id: 't 1', symbol: 'NVDA', ...trade }} onGone={() => h.steps.push('gone')} onClose={onClose} />)
  return onClose
}
beforeEach(() => { h.toasts = []; h.steps = []; globalThis.fetch = answer(true) })

describe('deleting one closed trade', () => {
  it('is not offered for one that the broker would bring back', () => {
    expect([{ id: 1 }, { id: 1, source: 'manual' }, { id: 1, source: 'csv' }, { id: 1, source: 'broker' }, { source: 'manual' }, null].map(canDelete)).toEqual([true, true, true, false, false, false])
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

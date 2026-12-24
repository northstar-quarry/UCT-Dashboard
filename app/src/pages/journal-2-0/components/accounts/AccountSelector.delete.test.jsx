// Lane M (top-tier audit round 2): a long-press (right-click on desktop) on an account never deletes it. It opens the
// account's menu; "Delete account…" opens the confirmation and nothing is sent until the member confirms. An account
// that still holds trades turns the confirmation into the move-or-purge choice in place (the DELETE answers 409).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import AccountSelector from './AccountSelector'

const MAIN = { id: 'a1', name: 'Main', color: 'gold', startingBalance: 1000 }
const SWING = { id: 'a2', name: 'Swing', color: 'blue', startingBalance: 500 }
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: 'a1', account: MAIN, accounts: [MAIN, SWING], setAccount: () => {} }),
}))
vi.mock('../../hooks/useJ2AccountComparison', () => ({ default: () => ({ accounts: [], error: null, refresh: () => {} }) }))
vi.mock('../../hooks/useJ2Accounts', () => ({ default: () => ({ error: null, refresh: () => {} }) }))

let calls
let reply
beforeEach(() => {
  calls = []
  reply = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`)
    return reply(url, init)
  })
})
afterEach(() => { vi.restoreAllMocks() })

const deletes = () => calls.filter((c) => c.startsWith('DELETE'))

async function openMenuOn(name) {
  render(<SWRConfig value={{ provider: () => new Map() }}><AccountSelector /></SWRConfig>)
  fireEvent.click(screen.getByRole('button', { name: /main/i }))
  const row = screen.getAllByText(name).map((n) => n.closest('button')).find((b) => b?.title)
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20 })
  return screen.findByRole('menuitem', { name: /delete account…/i })
}

describe('AccountSelector: long-press never deletes', () => {
  it('the menu item opens the confirmation, nothing is sent; Delete Account sends it', async () => {
    fireEvent.click(await openMenuOn('Swing'))
    await screen.findByText('Delete "Swing"?')
    expect(deletes()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /^delete account$/i }))
    await waitFor(() => expect(deletes()).toEqual(['DELETE /api/j2/accounts/a2']))
  })

  it('an account that still holds trades: the confirm\'s 409 turns the dialog into move-or-purge, nothing deleted', async () => {
    reply = (url, init) => (init.method === 'DELETE'
      ? new Response(JSON.stringify({ detail: { tradeCount: 3, openPositionCount: 0 } }), { status: 409, headers: { 'Content-Type': 'application/json' } })
      : new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    fireEvent.click(await openMenuOn('Swing'))
    fireEvent.click(await screen.findByRole('button', { name: /^delete account$/i }))
    expect(await screen.findByRole('button', { name: /move \+ delete/i })).toBeInTheDocument()
    expect(screen.queryByText(/couldn.t delete this account/i)).toBeNull()
    expect(deletes()).toEqual(['DELETE /api/j2/accounts/a2'])
  })

  it('the row says what the press does: it opens options, it does not delete', () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><AccountSelector /></SWRConfig>)
    fireEvent.click(screen.getByRole('button', { name: /main/i }))
    const rows = screen.getAllByText('Swing').map((n) => n.closest('button')).filter((b) => b?.title)
    expect(rows.map((b) => b.title)).toEqual(['Long-press or right-click for options'])
  })
})

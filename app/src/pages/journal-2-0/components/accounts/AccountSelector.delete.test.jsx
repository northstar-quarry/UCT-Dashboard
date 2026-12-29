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

// 2026-12-28: read out it was only "Default", its list had no keys, and the chosen account wore a bent gold hook of its own.
describe('AccountSelector: a choice like every other', () => {
  const open = () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><AccountSelector onNewAccount={() => {}} /></SWRConfig>)
    const button = screen.getByRole('button', { name: 'Account: Main' })
    button.focus()
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    return button
  }
  const at = () => document.activeElement.textContent

  it('says what it chooses, and the list holds the accounts and nothing else', () => {
    open()
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/^Main.*✓$/), expect.stringMatching(/^Swing[^✓]*$/), 'All accounts'])
    expect([...screen.getByRole('listbox', { name: 'Account' }).children]).toEqual(options)
  })

  it('opens on the chosen one, the arrows walk it down to "New account", Escape gives the button back', () => {
    const button = open()
    expect(at()).toMatch(/^Main/)
    fireEvent.keyDown(document.activeElement, { key: 'End' })
    expect(at()).toBe('New account')
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(at()).toBe('New account')
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' })
    expect(at()).toBe('All accounts')
    fireEvent.keyDown(document.activeElement, { key: 'Home' })
    expect(at()).toMatch(/^Main/)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(button)
  })
  // The list listened on the document, so the page under it heard the same key: notes that were ticked were let go of too.
  it('Escape is used up by the open list, from its rows and from its button; closed, it is the page\'s', () => {
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    const button = open()
    heard.mockClear()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    fireEvent.click(button)
    button.focus()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(heard).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(heard).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', heard)
  })
})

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
    expect(await screen.findByRole('button', { name: 'Move and delete' })).toBeInTheDocument()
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

// Lane M2: "Delete account" in an account's menu never deletes on the click. It opens the Delete account confirmation (the
// dialog the account selector's "Delete account…" opens), which names the account; the DELETE is sent only when the member
// confirms, and a failure is said in the app's toast (lib/appToast.js) as well as in the dialog. Renaming, in the same menu, is
// here too: a name that is taken or a save that failed keeps the field open.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { dismissAppToast, subscribeAppToast } from '../../../lib/appToast'
import AccountsTab from './AccountsTab'

const MAIN = { id: 'a1', name: 'Main', color: 'gold', startingBalance: 1000 }
const SWING = { id: 'a2', name: 'Swing', color: 'blue', startingBalance: 500 }
vi.mock('../hooks/useJ2Accounts', () => ({
  default: () => ({ accounts: [MAIN, SWING], isLoading: false, error: null, refresh: () => {} }),
}))
vi.mock('../hooks/useJ2AccountComparison', () => ({ default: () => ({ accounts: [], isLoading: false }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: null, account: null, setAccount: () => {} }),
}))
// The tab's other cards fetch on their own; they are not what this file is about.
vi.mock('../components/trust/SyncTrustCenter', () => ({ default: () => null }))
vi.mock('../components/accounts/ComparisonGrid', () => ({ default: () => null }))

let calls
let reply
let toasts
let unsub
beforeEach(() => {
  calls = []
  toasts = []
  unsub = subscribeAppToast((t) => { if (t) toasts.push(t.message) })
  reply = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`)
    return reply(url, init)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { unsub?.(); dismissAppToast(); vi.restoreAllMocks() })

const deletes = () => calls.filter((c) => c.startsWith('DELETE'))
const renderTab = () => render(<SWRConfig value={{ provider: () => new Map() }}><AccountsTab /></SWRConfig>)
const pick = (account, item) => {
  fireEvent.click(screen.getByRole('button', { name: `Options for ${account}` }))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}

describe('AccountsTab: the menu asks before anything is deleted', () => {
  it('Delete account opens the confirmation naming the account; nothing is sent until it is confirmed', async () => {
    renderTab()
    pick('Swing', 'Delete account')
    expect(await screen.findByText('Delete "Swing"?')).toBeInTheDocument()
    expect(screen.getByText(/This removes the account "Swing" permanently/)).toBeInTheDocument()
    expect(deletes()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /^delete account$/i }))
    await waitFor(() => expect(deletes()).toEqual(['DELETE /api/j2/accounts/a2']))
  })

  it('Cancel sends nothing', async () => {
    renderTab()
    pick('Main', 'Delete account')
    await screen.findByText('Delete "Main"?')
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
    await waitFor(() => expect(screen.queryByText('Delete "Main"?')).toBeNull())
    expect(deletes()).toEqual([])
  })

  it('an account that still holds trades: the confirm turns into move-or-purge, nothing deleted', async () => {
    reply = (url, init) => (init.method === 'DELETE'
      ? new Response(JSON.stringify({ detail: { tradeCount: 3, openPositionCount: 1 } }), { status: 409, headers: { 'Content-Type': 'application/json' } })
      : new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    renderTab()
    pick('Swing', 'Delete account')
    fireEvent.click(await screen.findByRole('button', { name: /^delete account$/i }))
    expect(await screen.findByText('This account still holds 3 trades and 1 open position.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move and delete' })).toBeInTheDocument()
    expect(toasts).toEqual([])
  })

  it('a failed delete is said in the app toast and in the dialog', async () => {
    reply = (url, init) => (init.method === 'DELETE'
      ? new Response('{}', { status: 500, headers: { 'Content-Type': 'application/json' } })
      : new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    renderTab()
    pick('Swing', 'Delete account')
    fireEvent.click(await screen.findByRole('button', { name: /^delete account$/i }))
    await waitFor(() => expect(toasts).toEqual(["Couldn't delete this account. Nothing was removed. Please try again."]))
    expect(screen.getByText("Couldn't delete this account. Nothing was removed. Please try again.")).toBeInTheDocument()
  })
})

describe('AccountsTab: Rename', () => {
  const field = () => screen.getByRole('textbox', { name: 'Rename Swing' })
  const type = (name) => { pick('Swing', 'Rename'); fireEvent.change(field(), { target: { value: name } }); fireEvent.keyDown(field(), { key: 'Enter' }) }

  it('saves the new name once', async () => {
    renderTab()
    type('Long term')
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(calls).toEqual(['PUT /api/j2/accounts/a2'])
  })

  it('a name another account has is said under the field, and nothing is sent', async () => {
    renderTab()
    type('Main')
    expect(screen.getByRole('alert')).toHaveTextContent('You already have an account with this name.')
    expect(field()).toHaveValue('Main')
    expect(calls).toEqual([])
  })

  it('a save that failed keeps the field with what was typed', async () => {
    reply = () => new Response('{}', { status: 500 })
    renderTab()
    type('Long term')
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't rename this account. Try again.")
    expect(field()).toHaveValue('Long term')
  })
})

// Which account a new trade goes to. With All accounts it was always the first one: an option trade logged there was hidden the moment
// it was saved when that account shows shares only (Account settings, "This account trades"), and so was a share in an options one.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const at = vi.hoisted(() => ({ now: null }))
vi.mock('swr', async (orig) => ({ ...(await orig()), useSWRConfig: () => ({ mutate: vi.fn() }) }))
vi.mock('./hooks/useJ2Settings', () => ({ default: () => ({ settings: { setups: [] } }) }))
vi.mock('./hooks/useJ2SelectedAccount', () => ({ default: () => at.now }))
const form = (what) => ({ default: function Form({ accountName, onSave }) {
  return <button type="button" onClick={() => onSave({ symbol: 'NVDA', underlying: 'NVDA', side: 'Long' })}>{`${what} in ${accountName}`}</button>
} })
vi.mock('./components/AddPositionModal', () => form('position'))
vi.mock('./components/AddTradeModal', () => form('trade'))
vi.mock('./components/options/AddOptionStrategyModal', () => form('strategy'))
import LogTradeButton from './LogTradeButton'

const SHARES = { id: 'a1', name: 'Long term', tradingMode: 'shares' }
const OPTIONS = { id: 'a2', name: 'Income', tradingMode: 'options' }
const all = (...accounts) => ({ accountId: null, account: null, accounts, isAllAccounts: true })
const only = (account) => ({ accountId: account.id, account, accounts: [SHARES, OPTIONS], isAllAccounts: false })

beforeEach(() => {
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'new' }) }))
})
async function log(row, named) {
  render(<MemoryRouter><LogTradeButton stay /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /log trade/i }))
  fireEvent.click(screen.getByRole('menuitem', { name: row }))
  fireEvent.click(await screen.findByRole('button', { name: named }))
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
  const [url, asked] = globalThis.fetch.mock.calls[0]
  return [url, JSON.parse(asked.body).accountId]
}

describe('the account a new trade goes to', () => {
  it.each([
    ['Log option strategy', all(SHARES, OPTIONS), 'strategy in Income', '/api/j2/options', 'a2'],
    ['Log open position', all(OPTIONS, SHARES), 'position in Long term', '/api/j2/positions', 'a1'],
    ['Log closed trade', all(OPTIONS, SHARES), 'trade in Long term', '/api/j2/trades', 'a1'],
    ['Log option strategy', only(OPTIONS), 'strategy in Income', '/api/j2/options', 'a2'],
    ['Log open position', only(SHARES), 'position in Long term', '/api/j2/positions', 'a1'],
  ])('%s: the one that shows it, and the form names it', async (row, now, named, url, id) => {
    at.now = now
    expect(await log(row, named)).toEqual([url, id])
  })
})

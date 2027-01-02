// An account that is gone takes its trades off every board and list at once, and so does one whose trades were moved.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import useSWR, { SWRConfig } from 'swr'
import { dismissAppToast } from '../../../../lib/appToast'
import DeleteAccountModal from './DeleteAccountModal'

const MAIN = { id: 'a1', name: 'Main' }, SWING = { id: 'a2', name: 'Swing' }
let asked, refused
beforeEach(() => {
  asked = []; refused = []
  vi.stubGlobal('fetch', vi.fn(async (url, { method } = {}) => {
    asked.push(`${method} ${url}`)
    return refused.includes(method) ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({}) }
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); dismissAppToast() })

// The page behind the window: the trade log, the open book and the list of accounts.
const VIEWS = ['/api/j2/trades?sort=exit', '/api/j2/positions', '/api/j2/accounts']
function show(props) {
  const read = vi.fn(async () => ({})), onClose = vi.fn()
  function View({ of }) { useSWR(of, read); return null }
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {VIEWS.map((k) => <View key={k} of={k} />)}
      <DeleteAccountModal account={MAIN} allAccounts={[MAIN, SWING]} onClose={onClose} {...props} />
    </SWRConfig>,
  )
  return { read, onClose, again: () => read.mock.calls.slice(VIEWS.length).map(([k]) => k).sort() }
}
const EVERY = [...VIEWS].sort()
const holding = { conflict: { tradeCount: 3, openPositionCount: 1 } }

describe('the pages behind it follow at once', () => {
  it('when the account is deleted', async () => {
    const { onClose, again } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(again()).toEqual(EVERY))
  })
  it('when its trades were moved first', async () => {
    const { onClose, again } = show(holding)
    fireEvent.click(screen.getByRole('button', { name: 'Move and delete' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(asked).toEqual(['POST /api/j2/accounts/a1/move-all-to/a2', 'DELETE /api/j2/accounts/a1'])
    await waitFor(() => expect(again()).toEqual(EVERY))
  })
  it('also when the trades were moved and the account then stayed, which the window says', async () => {
    refused = ['DELETE']
    const { onClose, again } = show(holding)
    fireEvent.click(screen.getByRole('button', { name: 'Move and delete' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The trades are in "Swing" now, but this account couldn\'t be deleted.')
    await waitFor(() => expect(again()).toEqual(EVERY))
    expect(onClose).not.toHaveBeenCalled()
  })
  it('and nothing is asked for again when nothing happened', async () => {
    refused = ['POST', 'DELETE']
    const { again } = show(holding)
    fireEvent.click(screen.getByRole('button', { name: 'Move and delete' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was removed.')
    expect(again()).toEqual([])
  })
})

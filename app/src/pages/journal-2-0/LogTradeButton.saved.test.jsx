// ⛔ LOGGING A TRADE CLOSES THE FORM. Real SWR, real settings hook, real refresh: the other LogTradeButton tests stub all
// three, and that is how a refresh that emptied the settings went unseen. The form is mounted only while the settings are
// known, so it closed mid-save and came back blank, as if nothing had been saved (2026-12-08 to 2026-12-24).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import useSWR, { SWRConfig } from 'swr'

vi.mock('./hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: 'a1', account: { id: 'a1', name: 'Default' }, accounts: [{ id: 'a1', name: 'Default' }] }),
}))
const mounts = { n: 0 }
vi.mock('./components/AddTradeModal', async () => {
  const { useEffect } = await import('react')
  return {
    // The real form's own rule: it closes itself after the save, unless it has been unmounted since (N-2).
    default: function Form({ onSave, onClose }) {
      let open = true
      useEffect(() => { mounts.n += 1; return () => { open = false } }, [])   // eslint-disable-line react-hooks/exhaustive-deps
      return <button type="button" onClick={async () => { await onSave({ symbol: 'NVDA', side: 'Long' }); if (open) onClose() }}>save the trade</button>
    },
  }
})

import LogTradeButton from './LogTradeButton'

const reply = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
let settingsReads
/** A widget of the board: it says what it shows, and every state it has been in. */
const seen = []
function Tile() {
  const { data } = useSWR('/api/j2/trades?limit=5', (u) => fetch(u).then((r) => r.json()))
  seen.push(data ? data.n : 'blank')
  return <output>{data ? `trades ${data.n}` : 'blank'}</output>
}

beforeEach(() => {
  mounts.n = 0; settingsReads = 0; seen.length = 0
  let logged = 1
  vi.stubGlobal('fetch', vi.fn((url, opts) => {
    if (opts?.method === 'POST') { logged += 1; return reply({ id: 't1', symbol: 'NVDA' }) }
    if (String(url).includes('/settings')) { settingsReads += 1; return new Promise((r) => setTimeout(r, 20)).then(() => reply({ setups: [] })) }
    return reply({ n: logged })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('after a trade is logged', () => {
  it('the form closes and stays closed, and what is on the board is replaced without going blank', async () => {
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter><Tile /><LogTradeButton stay /></MemoryRouter></SWRConfig>)
    await screen.findByText('trades 1')
    fireEvent.click(screen.getByRole('button', { name: /log trade/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Log closed trade' }))
    fireEvent.click(await screen.findByRole('button', { name: 'save the trade' }))
    await screen.findByText('trades 2')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'save the trade' })).toBeNull())
    await new Promise((r) => setTimeout(r, 80))                        // the settings' own reload has landed by now
    expect(settingsReads).toBeGreaterThan(1)                           // it did reload: the case the form used to fall to
    expect(screen.queryByRole('button', { name: 'save the trade' })).toBeNull()
    expect(mounts.n).toBe(1)
    expect(seen.slice(seen.indexOf(1))).not.toContain('blank')
  })
})

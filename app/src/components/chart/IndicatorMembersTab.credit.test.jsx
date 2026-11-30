// G12 on the Members tab: each entry says who it is by (the owner's own line, or unnamed), what it was remixed from
// (a listed source by name, anything else unnamed), and opens its proof, backtest and lesson only when asked:
// nothing is fetched for an entry the member has not opened.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor, within } from '@testing-library/react'

const H = vi.hoisted(() => ({ library: null, preview: null }))
vi.mock('../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  fetchDefinitionLibrary: vi.fn((...a) => H.library(...a)),
  previewSharedDefinition: vi.fn((...a) => H.preview(...a)),
}))

import IndicatorMembersTab from './IndicatorMembersTab'
import LibraryEntryProof from './proof/LibraryEntryProof'

const styles = new Proxy({}, { get: (_t, k) => String(k) })
const close = { type: 'series', name: 'close' }
const DEF = { id: 'u_x', compute: { kind: 'ast', fn: 'h', ast: { type: 'call', name: 'sma', args: [close, { type: 'num', value: 20 }] } },
  plots: [{ key: 'value', label: 'Line' }], inputs: [], meta: { name: 'Base Average' } }
const ENTRIES = [
  { token: 'sh_one', name: 'Faster Average', credit: 'Remixer', inputs: 0,
    remixed_from: [{ listed: true, name: 'Base Average', credit: 'Pat Trader' }] },
  { token: 'sh_two', name: 'Plain', credit: null, inputs: 0, remixed_from: [{ listed: false, name: null, credit: null }] },
  { token: 'sh_three', name: 'Original', credit: null, inputs: 0, remixed_from: [] },
]
const flush = async () => { await act(async () => {}) }
const rowOf = (token) => document.querySelector(`[data-token="${token}"]`)

afterEach(() => { cleanup(); H.library = null; H.preview = null })

describe('G12 members entries', () => {
  it('credit and remix lines, never a name for an unlisted source', async () => {
    H.library = async () => ({ ok: true, entries: ENTRIES, next: null })
    H.preview = vi.fn(async () => ({ ok: true, shared: { definition: DEF } }))
    render(<IndicatorMembersTab styles={styles} />)
    await flush()
    const one = within(rowOf('sh_one'))
    expect(one.getByTestId('members-entry-credit').textContent).toBe('By Remixer')
    expect(one.getByTestId('members-entry-remix').textContent).toBe('Remixed from Base Average by Pat Trader.')
    const two = within(rowOf('sh_two'))
    expect(two.getByTestId('members-entry-credit').textContent).toBe('Published unnamed by its author')
    expect(two.getByTestId('members-entry-remix').textContent).toBe("Remixed from a member's indicator that is not in the library.")
    expect(within(rowOf('sh_three')).queryByTestId('members-entry-remix')).toBeNull()
    await waitFor(() => expect(document.querySelectorAll('[data-testid="members-entry-proof"]').length).toBe(3))
    expect(H.preview).not.toHaveBeenCalled()
  })
})

describe('G12 LibraryEntryProof', () => {
  const open = (container) => {
    const d = container.querySelector('[data-testid="members-entry-proof"]')
    d.open = true
    fireEvent(d, new Event('toggle'))
  }

  it('opened: the listed version\'s proofs, what they verified, the backtest on the named history, and the lesson', async () => {
    const preview = vi.fn(async () => ({ ok: true, shared: { definition: DEF } }))
    const bars = Array.from({ length: 60 }, (_, i) => ({ t: i, o: 1, h: 1, l: 1, c: 1 + i }))
    const loadBars = vi.fn(async () => bars)
    const { container } = render(<LibraryEntryProof token="sh_one" preview={preview} loadBars={loadBars} />)
    expect(preview).not.toHaveBeenCalled()
    open(container)
    await waitFor(() => expect(screen.getByTestId('members-entry-verified')).toBeTruthy())
    expect(preview).toHaveBeenCalledWith('sh_one')
    expect(screen.getByTestId('members-entry-verified').textContent)
      .toBe('Verified, as measured: non-repainting, point-in-time. Not verified: not matched against TradingView.')
    await waitFor(() => expect(container.querySelector('[data-signal-backtest]')).toBeTruthy())
    expect(container.querySelector('[data-signal-backtest] summary').textContent).toBe('How it did on SPY daily history')
    expect(container.querySelector('[data-teach-me]')).toBeTruthy()
  })

  it('a refused preview says the server\'s sentence; no reference bars says so instead of a number', async () => {
    const { container, unmount } = render(<LibraryEntryProof token="sh_x" preview={async () => ({ ok: false, error: 'That link was turned off.' })} loadBars={async () => []} />)
    open(container)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That link was turned off.'))
    unmount()
    const again = render(<LibraryEntryProof token="sh_y" preview={async () => ({ ok: true, shared: { definition: DEF } })} loadBars={async () => []} />)
    open(again.container)
    await waitFor(() => expect(screen.getByTestId('members-entry-no-bars')).toBeTruthy())
    expect(again.container.querySelector('[data-signal-backtest]')).toBeNull()
  })
})

// What the right-click menu of a chart says (on a phone: the sheet behind the chart's "…"): plain words in named groups.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react'

const flag = vi.fn()
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, loading: false }) }))
vi.mock('./hooks/useJ2Settings', () => ({ default: function useJ2Settings() { return { settings: {} } } }))
vi.mock('./hooks/useJ2SelectedAccount', () => ({ default: function useJ2SelectedAccount() { return { accountId: 'a1', accounts: [] } } }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: function useWatchlistAlerts() { return { createAlert: vi.fn() } } }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: flag, isFlagged: () => true }) }))
vi.mock('../../hooks/useTickerTags', () => ({ default: function useTickerTags() { return { getTag: () => 'blue', setTag: vi.fn(), removeTag: vi.fn() } } }))
vi.mock('../../hooks/useTagColors', () => ({ default: function useTagColors() { return { tagColors: [{ key: 'blue', label: 'Focus', hex: '#5ea8f7' }, { key: 'red', label: 'Avoid', hex: '#df4646' }] } } }))
vi.mock('swr', () => ({ default: function useSWR() { return { data: [{ id: 7, name: 'Leaders' }], mutate: vi.fn() } }, useSWRConfig: () => ({ mutate: vi.fn() }) }))
vi.mock('./components/AddPositionModal', () => ({ default: () => null }))

import GlobalAddPositionProvider from './GlobalAddPositionProvider'

afterEach(() => { cleanup(); flag.mockClear() })

const item = (id, label, more) => ({ id, label, onSelect: vi.fn(), ...more })
async function openMenu() {
  render(<GlobalAddPositionProvider />)
  await act(async () => {
    window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', { detail: {
      sym: 'nvda', bar: { t: 1757700000, c: 180.5 }, clickPrice: 191.25, currentPrice: 180.5, clientX: 100, clientY: 100,
      sections: [
        { id: 'priceactions', title: 'At $191.25', items: [item('pa-line', 'Draw line at $191.25')] },
        { id: 'region', title: 'Chart', items: [item('pr-ind', 'Indicators', { kind: 'submenu', submenu: [] }), item('pr-log', 'Log scale', { kind: 'toggle', checked: true })] },
        { id: 'tf', title: 'Timeframe', items: [item('tf-D', 'Daily', { kind: 'toggle', checked: true }), item('tf-W', 'Weekly', { kind: 'toggle' })] },
        { id: 'view', items: [item('reset', 'Reset view'), item('chart-set', 'Chart settings')] },
      ],
    } }))
  })
  return screen.findByRole('menu', { name: 'Chart actions for NVDA' })
}
const all = (menu) => [...menu.querySelectorAll('[role^="menuitem"]')].map((r) => r.textContent)

describe('the chart menu\'s words', () => {
  it('named groups, one row for each list, the view last', async () => {
    const menu = await openMenu()
    expect(all(menu)).toEqual([
      'Draw line at $191.25', 'Add alert at $191.25…',
      'TimeframeDaily', 'Indicators', 'Chart options',
      'Log open position…', 'Save to Notebook', 'Flag', 'TagFocus', 'Add to watchlist',
      'Reset view', 'Chart settings',
    ])
    for (const title of ['At $191.25', 'Chart', 'NVDA', 'View']) expect(within(menu).getByText(title)).toBeTruthy()
  })
  it('no emoji and no signs in front of a row', async () => {
    const menu = await openMenu()
    expect(menu.textContent).not.toMatch(/\p{Extended_Pictographic}|[⚑＋✓▸]|(^|\s)\+ /u)
  })
  it('the flag is a switch that says whether it is on, and pressing it flags', async () => {
    const menu = await openMenu()
    const row = within(menu).getByRole('menuitemcheckbox', { name: 'Flag' })
    expect(row.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(row)
    expect(flag).toHaveBeenCalledWith('NVDA')
  })
  it('a tag is one of a list, with its own colour', async () => {
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Tag/ }))
    expect(within(menu).getByRole('menuitemradio', { name: 'Focus' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemradio', { name: 'Avoid' }).querySelector('[style]').style.background).toBe('rgb(223, 70, 70)')
    expect(within(menu).getByRole('menuitem', { name: 'Clear tag' })).toBeTruthy()
  })
})

describe('adding the stock to a watchlist', () => {
  // The answer was never looked at: a list that was gone, or a server that refused, still said "Added".
  it.each([
    [200, 'Added NVDA to Leaders.'],
    [404, "Couldn't add it to that list. Nothing was changed. Try again."],
  ])('the server answers %i', async (status, words) => {
    const asked = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: status === 200, status, json: async () => ({}) })
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Add to watchlist' }))
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Leaders' }))
    expect(await screen.findByText(words)).toBeTruthy()
    expect(asked).toHaveBeenCalledWith('/api/watchlists/7/items', expect.objectContaining({ method: 'POST' }))
    asked.mockRestore()
  })
})

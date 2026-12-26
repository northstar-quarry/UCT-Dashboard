/**
 * The Tracker (2026-12-26).
 *
 * It needs none of the day's trades, so it draws while they are still on their way. The line at the
 * foot of the page read the trades' dates all the same, and pressing the tab before they landed
 * replaced the whole page with "Something went wrong" (seen on the live site).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, email: 't@t.dev', role: 'admin', plan: 'paid' } }),
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../components/TickerPopup', () => ({ default: ({ children }) => <span>{children}</span> }))

import OptionsFlow from './OptionsFlow.jsx'

const pick = (sym, over) => ({ id: sym, sym, cp: 'C', strike: 100, exp: '1/21/28', entry: 10, grade: 'A', dateSaved: '2026-12-24', stocketf: 'STOCK', history: [], ...over })
const PICKS = { archived: [], active: [
  pick('FELL', { history: [{ date: '2026-12-24', price: 8, oi: 500 }, { date: '2026-12-26', price: 6, oi: 200 }] }), // never above its entry; its open interest left
  pick('ROSE', { history: [{ date: '2026-12-24', price: 15, oi: 500 }, { date: '2026-12-26', price: 12, oi: 510 }] }),
] }

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(url => {
    if (!String(url).includes('/api/top-flow/history')) return new Promise(() => {}) // the trades never land
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(PICKS) })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const row = async sym => (await screen.findByText(sym, { selector: 'td' }, { timeout: 8000 })).closest('tr')

describe('the Tracker', () => {
  it('opens before the day\'s trades have landed', async () => {
    render(<OptionsFlow />)
    fireEvent.click(screen.getByRole('button', { name: 'Tracker' }))
    expect(await row('ROSE')).toBeTruthy()
    expect(document.body.textContent).toContain('Options Flow Dashboard')
    expect(document.body.textContent).not.toContain('Dashboard · ')
  }, 30000)

  it('points up only at a peak above what the contract cost', async () => {
    render(<OptionsFlow />)
    fireEvent.click(screen.getByRole('button', { name: 'Tracker' }))
    expect(within(await row('ROSE')).getByText('↑+50.0%')).toBeTruthy()
    expect(within(await row('FELL')).getByText('-20.0%')).toBeTruthy()
  }, 30000)

  it('hangs the tag after the ticker, where it cannot push it out of line', async () => {
    render(<OptionsFlow />)
    fireEvent.click(screen.getByRole('button', { name: 'Tracker' }))
    expect(within(await row('FELL')).getByText('EXIT').className).toBe('of-after')
    expect(within(await row('ROSE')).queryByText('EXIT')).toBeNull()
  }, 30000)
})

// The help button's corner belongs to the page on Charts, Breadth and the Screener's boards (desktop only).
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../context/AuthContext'
vi.mock('./NavBar', async importOriginal => ({ ...(await importOriginal()), default: () => null }))
vi.mock('./MobileNav', () => ({ default: () => null }))
vi.mock('./FeedbackWidget', () => ({ default: () => <div data-testid="help" /> }))
vi.mock('./mobile/MoreSheet', () => ({ default: () => null }))
vi.mock('./mobile/TickerHubSheet', () => ({ default: () => null }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {} }), parsePref: (raw, fallback) => raw ?? fallback }))
vi.mock('../lib/barsPackClient', () => ({ initBarsPack: () => {} }))
import Layout from './Layout'

const real = window.matchMedia
const wide = px => { window.matchMedia = q => { const max = /max-width:\s*(\d+)px/.exec(q), min = /min-width:\s*(\d+)px/.exec(q); return { matches: (!max || px <= +max[1]) && (!min || px >= +min[1]), media: q, addEventListener: () => {}, removeEventListener: () => {} } } }
beforeEach(() => { globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })); localStorage.clear() })
afterEach(() => { window.matchMedia = real })
const at = (path, on) => render(
  <AuthContext.Provider value={{ user: { id: 'u' }, screenerWorkspaceEnabled: on }}><MemoryRouter initialEntries={[path]}><Routes><Route element={<Layout />}>
    <Route path="*" element={<div>page</div>} />
  </Route></Routes></MemoryRouter></AuthContext.Provider>)

test.each([
  ['the boards on a desktop', '/screener', true, 1400, false],
  ['the page before them', '/screener', false, 1400, true],
  ['the boards on a tablet', '/screener', true, 820, true],
  ['another page that only starts the same', '/screener-help', true, 1400, true],
])('%s', (_name, path, on, px, shows) => {
  wide(px)
  at(path, on)
  expect(!!screen.queryByTestId('help')).toBe(shows)
})

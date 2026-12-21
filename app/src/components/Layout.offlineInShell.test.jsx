// app/src/components/Layout.offlineInShell.test.jsx
//
// QA pass 3 follow-up (O12): offline, a page whose code was never fetched cannot load. App.jsx's boundary sits ABOVE
// Layout, so its "You are offline" page took the top bar and the tab bar with it. Layout now owns a page boundary
// INSIDE <main>: the fallback shows in the shell and the nav (the stand-in for the tab bar here) stays on screen.
// The rail fails if that boundary is removed or hoisted above the nav: the outer fallback takes over.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import ErrorBoundary from './ErrorBoundary'
import Layout from './Layout'

vi.mock('../utils/staleChunk', () => ({ recoverFromStaleChunk: () => {} }))
vi.mock('../lib/errorBeacon', () => ({ reportError: () => {} }))
vi.mock('./NavBar', async (importOriginal) => ({
  ...(await importOriginal()),
  default: () => <div data-testid="nav-marker">nav</div>,
}))
vi.mock('./MobileNav', () => ({ default: () => null }))
vi.mock('./FeedbackWidget', () => ({ default: () => null }))
vi.mock('./mobile/MoreSheet', () => ({ default: () => null }))
vi.mock('./mobile/TickerHubSheet', () => ({ default: () => null }))
// `parsePref` is included so this mock reflects the REAL module surface —
// `hub/useHubSettings.js` reaches for it (namespace import, defensively) and
// HubRoot mounts inside this Layout render tree. `useHubSettings.js` already
// guards a missing export with try/catch, so this addition isn't required to
// avoid a crash today, but a mock missing an export the real module has is a
// latent trap for the next file that imports it less defensively — keep the
// two surfaces in sync. Mirrors `usePreferences.js`'s own
// `parsePref(raw, fallback)` contract.
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {} }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
}))
vi.mock('../lib/barsPackClient', () => ({ initBarsPack: () => {} }))

beforeEach(() => { global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => ({}) })) })
afterEach(() => { vi.restoreAllMocks() })


let onLine
beforeEach(() => {
  onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

function BrokenChunkPage() {
  const e = new TypeError('Failed to fetch dynamically imported module')
  throw e
}

test('offline, a page that cannot load shows "You are offline" INSIDE the shell: the nav stays', () => {
  render(
    <MemoryRouter initialEntries={['/community']}>
      {/* stands in for App.jsx's route-level boundary, above Layout */}
      <ErrorBoundary fallback={<div data-testid="outer-fallback">outer</div>}>
        <Layout><BrokenChunkPage /></Layout>
      </ErrorBoundary>
    </MemoryRouter>,
  )
  expect(screen.queryByTestId('outer-fallback')).toBeNull()
  expect(screen.getByTestId('nav-marker')).toBeInTheDocument()
  expect(screen.getByText('You are offline')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  // the in-shell copy never claims the whole viewport, so it cannot push the tab bar off screen
  expect(screen.getByText('You are offline').parentElement.style.minHeight).toBe('60vh')
  // and it draws no darker box of its own (it ended at 60vh above the tab bar)
  expect(screen.getByText('You are offline').parentElement.style.background).toBe('transparent')
  expect(onLine).toHaveBeenCalled()
})

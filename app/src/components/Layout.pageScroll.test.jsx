// (review of #3467) the shell is no longer remounted by a navigation (lib/routePageKey.js), so what the remount used to reset
// is reset per page: <main> (the app's scroller) opens a new page at the top, before its paint; an in-page hash link keeps
// its scroll.
//   S1 (red first) scroll <main>, navigate: the new page's scrollTop is 0
//   S2 a hash link on the same page keeps the scroll
import { render, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import Layout from './Layout'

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


let navigate
function Nav() { navigate = useNavigate(); return null }
function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Nav />
      <Routes>
        <Route element={<Layout />}>
          <Route path="/a" element={<div style={{ height: 5000 }}>page a</div>} />
          <Route path="/b" element={<div style={{ height: 5000 }}>page b</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}
const main = () => document.querySelector('main')

test('S1 a new page opens at the top of <main>', async () => {
  renderAt('/a')
  main().scrollTop = 800
  expect(main().scrollTop, 'NON-VACUITY').toBe(800)
  await act(async () => { navigate('/b') })
  expect(main().scrollTop).toBe(0)
})

test('S2 an in-page hash link keeps the scroll', async () => {
  renderAt('/a')
  main().scrollTop = 600
  await act(async () => { navigate('/a#section') })
  expect(main().scrollTop).toBe(600)
})

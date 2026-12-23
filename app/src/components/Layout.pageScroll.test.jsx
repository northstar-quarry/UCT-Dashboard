// (review of #3467) the shell is no longer remounted by a navigation (lib/routePageKey.js), so what the remount used to reset
// is reset per page: <main> (the app's scroller) opens a new page at the top, before its paint; an in-page hash link keeps
// its scroll.
//   S1 (red first) scroll <main>, navigate: the new page's scrollTop is 0
//   S2 a hash link on the same page keeps the scroll
import { render, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import Layout from './Layout'
import { rememberScroll, flushScrollMemo, __resetScrollMemo } from '../lib/scrollMemo'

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

beforeEach(() => { global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => ({}) })); localStorage.clear(); __resetScrollMemo() })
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

// Top-tier audit #3: the place outlives the document (lib/scrollMemo.js).
// Top-tier audit #11: the iOS status-bar tap (bridge v9) scrolls <main> to its top. Red if Layout stops wiring it.
test('S-tap a tap on the iOS status bar scrolls <main> to its top', async () => {
  let tap = null
  window.uctNative = {
    platform: 'ios', bridgeVersion: 9, capabilities: ['status-bar-tap'],
    statusBar: { setStyle: () => {}, onTap: (cb) => { tap = cb; return () => { tap = null } } },
  }
  try {
    const { unmount } = renderAt('/a')
    expect(typeof tap, 'Layout subscribes to the tap').toBe('function')
    main().scrollTop = 900
    act(() => { tap() })
    expect(main().scrollTop).toBe(0)
    unmount()
    expect(tap, 'and unsubscribes when it goes').toBe(null)
  } finally { delete window.uctNative }
})

test('S3 a fresh document on a page the member was on within 30 min opens where they were', async () => {
  rememberScroll('some-old-entry', '/a', 1400)
  flushScrollMemo(); __resetScrollMemo()
  renderAt('/a')
  expect(main().scrollTop).toBe(1400)
})

test('S4 CONTROL: another page saved, this one not: the top', async () => {
  rememberScroll('some-old-entry', '/b', 1400)
  flushScrollMemo(); __resetScrollMemo()
  renderAt('/a')
  expect(main().scrollTop).toBe(0)
})

test('S5 scrolling records the place; hiding the page writes it to storage', async () => {
  renderAt('/a')
  main().scrollTop = 650
  main().dispatchEvent(new Event('scroll'))
  expect(localStorage.getItem('uct.scrollMemo.v1')).toBeNull()
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  const stored = JSON.parse(localStorage.getItem('uct.scrollMemo.v1'))
  expect(Object.values(stored).some((e) => e.p === '/a' && e.y === 650)).toBe(true)
})

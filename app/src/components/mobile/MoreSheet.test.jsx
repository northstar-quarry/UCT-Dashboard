import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { vi } from 'vitest'

let mockPlan = 'pro'
let mockRole = null
let mockArchiveOn = false
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, display_name: 'Pat', role: mockRole },
    plan: mockPlan,
    // AuthContext is the single source for paid access (admin counts as paid).
    isPaid: mockRole === 'admin' || (!!mockPlan && mockPlan !== 'free'),
    wisdomArchiveEnabled: mockArchiveOn,
  }),
}))
vi.mock('swr', () => ({ default: () => ({ data: null }) }))
// V19: the UCT Terminal entry's target comes from useTerminalNavPath (unit-tested beside it).
let mockTerminalNavPath = '/terminal'
vi.mock('../../pages/terminal/TerminalRoutes', () => ({ useTerminalNavPath: () => mockTerminalNavPath }))

import MoreSheet from './MoreSheet'

function renderSheet(props = {}) {
  return render(
    <MemoryRouter>
      <MoreSheet open onClose={vi.fn()} {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => { mockPlan = 'pro'; mockRole = null; mockArchiveOn = false; mockTerminalNavPath = '/terminal' })

test('renders the full directory for a paid user', () => {
  renderSheet()
  ;['Morning Wire', 'UCT 20', 'Breadth', 'Charts', 'UCT Terminal',
    // ⚰️ 'Patterns' REMOVED — the page was retired (15.7% precision) and
    // `MoreSheet.jsx` stopped listing it; this expectation was left behind, so
    // the directory test failed on a row the product deliberately dropped.
    'Screener', 'Options Flow', 'Model Book',
    'Journal', 'Settings', 'Website'].forEach((label) =>
    expect(screen.getByText(label)).toBeInTheDocument(),
  )
})

test('free users see every tool; paid ones render locked (not hidden)', () => {
  mockPlan = 'free'
  renderSheet()
  // Free tools
  expect(screen.getByText('Breadth')).toBeInTheDocument()
  expect(screen.getByText('Charts')).toBeInTheDocument()
  expect(screen.getByText('Model Book')).toBeInTheDocument()
  expect(screen.getByText('Settings')).toBeInTheDocument()
  // Paid tools now render (locked → upgrade) instead of being hidden
  expect(screen.getByText('Morning Wire')).toBeInTheDocument()
  expect(screen.getByText('UCT 20')).toBeInTheDocument()
})

test('admin sees the Admin link', () => {
  mockRole = 'admin'
  renderSheet()
  expect(screen.getByText('Admin')).toBeInTheDocument()
})

test('clicking a link calls onClose', () => {
  const onClose = vi.fn()
  renderSheet({ onClose })
  fireEvent.click(screen.getByText('Settings'))
  expect(onClose).toHaveBeenCalled()
})

test('renders nothing when closed', () => {
  render(<MemoryRouter><MoreSheet open={false} onClose={vi.fn()} /></MemoryRouter>)
  expect(screen.queryByText('Settings')).toBeNull()
})

test('Flow Scoreboard is reachable from the mobile More menu too, not only the desktop nav', () => {
  renderSheet()
  expect(screen.getByText('Flow Record')).toBeInTheDocument()
})

// V19: "keep classic calendar" must reach the phone menu's UCT Terminal entry too.
function renderSheetAndWatch() {
  function Where() { return <span data-testid="where">{useLocation().pathname}</span> }
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <MoreSheet open onClose={vi.fn()} />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  )
}

test('V19: UCT Terminal opens the classic calendar for a member who kept it', () => {
  mockTerminalNavPath = '/calendar'
  renderSheetAndWatch()
  fireEvent.click(screen.getByText('UCT Terminal'))
  expect(screen.getByTestId('where').textContent).toBe('/calendar')
})

test('V19: UCT Terminal opens the terminal for everyone else', () => {
  renderSheetAndWatch()
  fireEvent.click(screen.getByText('UCT Terminal'))
  expect(screen.getByTestId('where').textContent).toBe('/terminal')
})

// Trader Archive: lives in The Desk since 2026-10-28, so the menu has no row for it, on or off.
test.each([true, false])('Trader Archive: no menu row (archive on: %s)', (on) => {
  mockArchiveOn = on
  renderSheet()
  expect(screen.getByText('Model Book')).toBeInTheDocument()   // control: the section rendered
  expect(screen.queryByText('Trader Archive')).toBeNull()
})

// QA pass 1 (2026-12-20): the identity circle reads the photo the way Settings does (pages/settings/useAvatar.js).
// The avatar route answers a transparent non-webp placeholder when there is no photo; the menu drew that (an empty
// circle) instead of the member's initials.
describe('the identity circle', () => {
  afterEach(() => { vi.restoreAllMocks() })

  test('no photo (the placeholder answer): initials, never an empty <img>', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x', { status: 200, headers: { 'content-type': 'image/png' } }))
    const { container } = renderSheet()
    expect((await screen.findByTestId('more-avatar-initials')).textContent).toBe('P')
    expect(container.querySelector('img[src^="/api/auth/avatar"]')).toBeNull()
  })

  test('a real photo: the photo is drawn, and an upload elsewhere shows at once', async () => {
    renderSheet()
    await screen.findByTestId('more-avatar-initials')
    // Settings broadcasts an upload (useAvatar announceAvatar); the menu follows without a refetch
    const { announceAvatar } = await import('../../pages/settings/useAvatar')
    act(() => announceAvatar(1, '/api/auth/avatar/1?t=1'))
    expect(document.querySelector('img[src="/api/auth/avatar/1?t=1"]')).not.toBeNull()
    expect(screen.queryByTestId('more-avatar-initials')).toBeNull()
  })
})

// QA pass 1 (2026-12-20): the phone/tablet menu is the app's only directory, so every page the desktop rail opens
// has a door in it (Catalysts History and Portfolio Risk were desktop-only). By destination, not label.
test('every desktop rail destination is in the menu', async () => {
  const { NAV_ITEMS } = await import('../NavBar')
  const { NAV_SECTIONS } = await import('./MoreSheet')
  const menu = new Set(NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.to)))
  const missing = NAV_ITEMS.map((i) => i.to).filter((to) => !menu.has(to))
  expect(missing).toEqual([])
  renderSheet()
  expect(screen.getByText('Catalysts History')).toBeInTheDocument()
  expect(screen.getByText('Portfolio Risk')).toBeInTheDocument()
})

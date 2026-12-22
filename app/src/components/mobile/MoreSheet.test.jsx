import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { vi } from 'vitest'

let mockPlan = 'pro'
let mockRole = null
let mockArchiveOn = false
const mockLogout = vi.fn(async () => {})
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, display_name: 'Pat', role: mockRole },
    plan: mockPlan,
    // AuthContext is the single source for paid access (admin counts as paid).
    isPaid: mockRole === 'admin' || (!!mockPlan && mockPlan !== 'free'),
    wisdomArchiveEnabled: mockArchiveOn,
    logout: mockLogout,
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

// QA pass 1 (2026-12-20): with no upload the avatar route answers a transparent placeholder (never an error), so the
// old onError swap never fired and the menu showed an empty circle. The initial is always drawn, visible, and the
// photo sits on it (absolutely positioned), so a real photo covers it and a placeholder shows it.
describe('the identity circle', () => {
  test('the initial is drawn and visible even while the photo element is present', () => {
    renderSheet()
    const ini = document.querySelector('[class*="avatarInitials"]')
    expect(ini.textContent).toBe('P')
    expect(ini.style.display).not.toBe('none')
    expect(document.querySelector('img[src="/api/auth/avatar/1"]')).not.toBeNull()
  })

  test('the photo is laid over the initial, not beside it', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const css = readFileSync(join(process.cwd(), 'src/components/mobile/MoreSheet.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.avatar \{\s*position: relative;/)
    expect(css).toMatch(/\.avatarImg \{ position: absolute; inset: 0;/)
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

// QA pass 2 (2026-12-21), owner decision 3: in the phone apps (billing mode 'none') a locked row says
// "Not included in your current plan" and goes nowhere: no upgrade link, no call to action. The web keeps its copy.
describe('locked rows where the client may not sell', () => {
  afterEach(() => { delete window.uctNative })
  const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }

  test('the phone app: neutral copy, aria-disabled, and a tap does not navigate', () => {
    inApp()
    mockPlan = 'free'
    const onClose = vi.fn()
    renderSheet({ onClose })
    const wire = screen.getByRole('button', { name: 'Morning Wire — Not included in your current plan' })
    expect(wire).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(wire)
    expect(onClose).not.toHaveBeenCalled()
    const settings = screen.getByRole('button', { name: 'Settings — Not included in your current plan' })
    fireEvent.click(settings)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /unlock with pro/i })).toBeNull()
  })

  test('the website keeps "unlock with Pro" and the upgrade route', () => {
    mockPlan = 'free'
    const onClose = vi.fn()
    renderSheet({ onClose })
    const wire = screen.getByRole('button', { name: 'Morning Wire — unlock with Pro' })
    expect(wire).not.toHaveAttribute('aria-disabled')
    fireEvent.click(wire)
    expect(onClose).toHaveBeenCalled()
  })
})

// Top-tier audit #14: Sign out from the menu, two taps so a brushed row never signs anyone out.
describe('Sign out', () => {
  function Where() { return <p data-testid="where">{useLocation().pathname}</p> }
  function renderAt() {
    const onClose = vi.fn()
    render(
      <MemoryRouter initialEntries={['/charts']}>
        <Routes><Route path="*" element={<><MoreSheet open onClose={onClose} /><Where /></>} /></Routes>
      </MemoryRouter>,
    )
    return onClose
  }
  beforeEach(() => { mockLogout.mockClear(); vi.useRealTimers() })

  test('the first tap only arms it; the second signs out, closes the menu and lands on /login', async () => {
    const onClose = renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(mockLogout).not.toHaveBeenCalled()
    const armed = screen.getByRole('button', { name: 'Tap again to sign out' })
    expect(armed.dataset.signOut).toBe('armed')
    fireEvent.click(armed)
    await vi.waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/login'))
    expect(mockLogout).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalled()
  })

  test('an armed Sign out disarms by itself', async () => {
    vi.useFakeTimers()
    const { SIGN_OUT_ARM_MS } = await import('./MoreSheet')
    renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByRole('button', { name: 'Tap again to sign out' })).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(SIGN_OUT_ARM_MS + 1) })
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(mockLogout).not.toHaveBeenCalled()
    vi.useRealTimers()
  })
})

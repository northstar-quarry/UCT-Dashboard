import { useState } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'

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
// Release 2 (2026-12-23): the sheet's two footer buttons go through the Help door; the count on "Help" is the
// member's unread replies.
let mockUnread = 0
let mockHost = true
const mockOpenFeedback = vi.fn()
const mockOpenReport = vi.fn()
vi.mock('../../hooks/useSupportUnread', () => ({ default: () => mockUnread }))
vi.mock('../feedbackDoor', async (orig) => ({
  ...(await orig()),
  openFeedback: (...a) => mockOpenFeedback(...a),
  openReport: (...a) => mockOpenReport(...a),
  feedbackMenuMounted: () => mockHost,
}))
// V19: the UCT Terminal entry's target comes from useTerminalNavPath (unit-tested beside it).
let mockTerminalNavPath = '/terminal'
vi.mock('../../pages/terminal/TerminalRoutes', () => ({ useTerminalNavPath: () => mockTerminalNavPath }))

import MoreSheet from './MoreSheet'
import { uiconSvgString } from '../ui/UIcon'

/** The shapes the icon set draws for `name` (the registry's own markup, stroked in currentColor). */
const glyphShapes = (name) => {
  const host = document.createElement('div')
  host.innerHTML = uiconSvgString(name)
  return host.querySelector('svg')?.innerHTML
}

function renderSheet(props = {}) {
  return render(
    <MemoryRouter>
      <MoreSheet open onClose={vi.fn()} {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mockPlan = 'pro'; mockRole = null; mockArchiveOn = false; mockTerminalNavPath = '/terminal'
  mockUnread = 0; mockHost = true; mockOpenFeedback.mockClear(); mockOpenReport.mockClear()
})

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
// Release 2 (2026-12-23): all but '/support', which has no row on either surface any more. The rail has its Help row
// and this sheet its two footer buttons (below).
test('every desktop rail destination is in the menu', async () => {
  const { NAV_ITEMS } = await import('../NavBar')
  const { NAV_SECTIONS } = await import('./MoreSheet')
  const menu = new Set(NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.to)))
  expect(NAV_ITEMS.some((i) => i.to === '/support'), 'CONTROL: the rail still declares it').toBe(true)
  const missing = NAV_ITEMS.map((i) => i.to).filter((to) => to !== '/support' && !menu.has(to))
  expect(missing).toEqual([])
  expect(menu.has('/support')).toBe(false)
  renderSheet()
  expect(screen.getByText('Catalysts History')).toBeInTheDocument()
  expect(screen.getByText('Portfolio Risk')).toBeInTheDocument()
})

// Owner decision 2026-12-22 (App Store 3.1.1 / 3.1.3(b); top-tier audit round 2, R-1), superseding QA pass 2: in the
// phone apps (billing mode 'none') a locked row is LEFT OUT, with no lock, no plan name and no link to buy. The web
// keeps its locked rows and their upgrade route.
describe('locked rows where the client may not sell', () => {
  afterEach(() => { delete window.uctNative })
  const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }

  test('the phone app: no locked row, no empty section, no lock and no plan name', () => {
    inApp()
    mockPlan = 'free'
    const { container } = renderSheet()
    expect(screen.queryByRole('button', { name: /morning wire/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^settings/i })).toBeNull()
    expect(screen.queryByText('Markets')).toBeNull()                     // a section left with no rows is not drawn
    expect(container.textContent).not.toMatch(/unlock with pro|not included|· free|· pro/i)
    expect(container.querySelector('[aria-disabled="true"]')).toBeNull()
    // what is still offered: the two help doors and sign out
    expect(screen.getByRole('button', { name: 'Report a problem' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })

  test('the phone app, paid: every tool, and the header names no plan', () => {
    inApp()
    renderSheet()
    expect(screen.getByRole('button', { name: /morning wire/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^settings/i })).toBeInTheDocument()
    expect(screen.getByText('UCT Intelligence')).toBeInTheDocument()
    expect(screen.queryByText(/UCT Intelligence · Pro/)).toBeNull()
  })

  test('the website keeps "unlock with Pro", the upgrade route and the plan name', () => {
    mockPlan = 'free'
    const onClose = vi.fn()
    renderSheet({ onClose })
    expect(screen.getByText(/UCT Intelligence · Free/)).toBeInTheDocument()
    const wire = screen.getByRole('button', { name: 'Morning Wire — unlock with Pro' })
    expect(wire).not.toHaveAttribute('aria-disabled')
    fireEvent.click(wire)
    expect(onClose).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Settings — unlock with Pro' })).toBeInTheDocument()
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

// Lane AL (top-tier audit round 3, #3): the alert center is one tap from the menu, not only behind the bell.
test('the My alerts row opens /alerts', () => {
  renderSheetAndWatch()
  fireEvent.click(screen.getByText('My alerts'))
  expect(screen.getByTestId('where').textContent).toBe('/alerts')
})

// ── Release 2 (2026-12-23), spec B7b: the footer's two help doors ────────────────────────────────────────────────
// The sheet ends in exactly two buttons, "Report a problem" and "Help", side by side under the list. The Support row
// and the old "Help & feedback" row are gone: these two are the doors.
describe('the footer: Report a problem and Help', () => {
  function Where() { return <p data-testid="where">{useLocation().pathname + useLocation().search}</p> }
  function renderAt(route = '/charts') {
    const onClose = vi.fn()
    const view = render(
      <MemoryRouter initialEntries={[route]}>
        <Routes><Route path="*" element={<><MoreSheet open onClose={onClose} /><Where /></>} /></Routes>
      </MemoryRouter>,
    )
    return { onClose, ...view }
  }
  const footer = () => document.querySelector('[data-more-footer]')
  const footerButtons = () => [...footer().querySelectorAll('button, a, [role="button"]')]

  test('exactly two buttons, in order: "Report a problem", then "Help"', () => {
    renderAt()
    expect(document.querySelectorAll('[data-more-footer]')).toHaveLength(1)
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Report a problem', 'Help'])
    for (const b of footerButtons()) {
      expect(b.tagName).toBe('BUTTON')
      expect(b.getAttribute('type')).toBe('button')
    }
    expect(screen.getByRole('button', { name: 'Report a problem' })).toBe(footerButtons()[0])
    expect(screen.getByRole('button', { name: 'Help' })).toBe(footerButtons()[1])
  })

  test('"Help" carries the Help glyph (the rail row\'s own), hidden from a screen reader', () => {
    renderAt()
    const help = footerButtons()[1]
    const icon = help.querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon.innerHTML).toBe(glyphShapes('help'))
    expect(glyphShapes('help')).not.toBe(glyphShapes('info'))           // CONTROL: the two glyphs are different drawings
    expect(icon.getAttribute('aria-hidden')).toBe('true')               // the name stays the word "Help"
  })

  test.each([
    ['a paid member', () => {}],
    ['a member without a plan', () => { mockPlan = 'free' }],
    ['an admin', () => { mockRole = 'admin' }],
    ['a member without a plan in the phone app', () => { mockPlan = 'free'; window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }],
  ])('the same two for %s, never locked', (_who, arrange) => {
    arrange()
    try {
      renderAt()
      expect(footerButtons().map((b) => b.textContent)).toEqual(['Report a problem', 'Help'])
      for (const b of footerButtons()) {
        expect(b.className).not.toMatch(/locked/)
        expect(b).not.toBeDisabled()
        expect(b.getAttribute('aria-label') || '').not.toMatch(/unlock/i)
      }
    } finally {
      delete window.uctNative
    }
  })

  test('they sit in the sheet\'s own footer, outside the list that scrolls', () => {
    renderAt()
    const panel = document.querySelector('[data-sheet-panel]')
    expect(panel.contains(footer())).toBe(true)
    // the list (and its scrolling body) does not hold them: they never scroll away, and never push the list off a short phone
    const list = screen.getByText('Morning Wire').closest('[class*="list"]')
    expect(list.contains(footer())).toBe(false)
    const body = list.parentElement
    expect(body.className).toMatch(/body/)
    expect(body.contains(footer())).toBe(false)
    expect(footer().parentElement.className).toMatch(/footer/)
    // and the footer comes after the body in the sheet
    expect(body.compareDocumentPosition(footer()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('"Report a problem": the menu closes, then the report panel is asked for as a problem', () => {
    const { onClose } = renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mockOpenReport).toHaveBeenCalledTimes(1)
    expect(mockOpenReport).toHaveBeenCalledWith({ kind: 'problem', returnTo: null })   // no opener on this bare page: see "focus goes back" below
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(mockOpenReport.mock.invocationCallOrder[0])
    expect(mockOpenFeedback).not.toHaveBeenCalled()
    expect(screen.getByTestId('where').textContent).toBe('/charts')     // over the page it was asked from
  })

  test('"Help": the menu closes, then the Help menu is asked for', () => {
    const { onClose } = renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mockOpenFeedback).toHaveBeenCalledTimes(1)
    expect(mockOpenFeedback).toHaveBeenCalledWith('menu', null)
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(mockOpenFeedback.mock.invocationCallOrder[0])
    expect(mockOpenReport).not.toHaveBeenCalled()
    expect(screen.getByTestId('where').textContent).toBe('/charts')
  })

  // Fix round 2: the two buttons are gone the moment the menu closes, so the panel and the Help menu had nowhere to
  // hand focus back to. Each now passes the menu's OWN opener: the control that had focus when the menu opened, or,
  // where a tap does not focus a button (iOS Safari), the tab bar's More button.
  describe('focus goes back to what opened the menu', () => {
    function Shell({ onClose, more = true }) {
      const [open, setOpen] = useState(false)
      return (
        <>
          {more && <nav data-app-tabbar=""><button type="button" data-tab="more" onClick={() => setOpen(true)}>More</button></nav>}
          <button type="button" onClick={() => setOpen(true)}>Chart menu</button>
          <MoreSheet open={open} onClose={() => { onClose(); setOpen(false) }} />
        </>
      )
    }
    function renderShell(props) {
      const onClose = vi.fn()
      render(<MemoryRouter initialEntries={['/charts']}><Shell onClose={onClose} {...props} /></MemoryRouter>)
      return { onClose, more: screen.queryByRole('button', { name: 'More' }), chartMenu: screen.getByRole('button', { name: 'Chart menu' }) }
    }
    /** Open the menu from `opener`; `focused` is whether the press left focus on it (a desktop does, iOS Safari does not). */
    const openFrom = (opener, focused = true) => {
      if (focused) opener.focus(); else document.activeElement?.blur?.()
      fireEvent.click(opener)
      expect(document.querySelector('[data-more-footer]')).not.toBeNull()
    }

    test.each([
      ['the press left focus on it', true],
      ['the press left focus on the page (iOS Safari)', false],
    ])('"Report a problem" hands the panel the tab bar\'s More button: %s', (_how, focused) => {
      const { more, onClose } = renderShell()
      openFrom(more, focused)
      fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
      expect(mockOpenReport).toHaveBeenCalledTimes(1)
      expect(mockOpenReport.mock.calls[0]).toHaveLength(1)
      expect(mockOpenReport.mock.calls[0][0].kind).toBe('problem')
      expect(mockOpenReport.mock.calls[0][0].returnTo).toBe(more)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    test.each([
      ['the press left focus on it', true],
      ['the press left focus on the page (iOS Safari)', false],
    ])('"Help" hands the Help menu the tab bar\'s More button: %s', (_how, focused) => {
      const { more } = renderShell()
      openFrom(more, focused)
      fireEvent.click(screen.getByRole('button', { name: 'Help' }))
      expect(mockOpenFeedback).toHaveBeenCalledTimes(1)
      expect(mockOpenFeedback.mock.calls[0][0]).toBe('menu')
      expect(mockOpenFeedback.mock.calls[0][1]).toBe(more)
    })

    test('opened from another control (the chart\'s own Menu button): focus goes back THERE, not to the tab bar', () => {
      const { more, chartMenu } = renderShell()
      openFrom(chartMenu)
      fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
      expect(mockOpenReport.mock.calls[0][0].returnTo).toBe(chartMenu)
      expect(mockOpenReport.mock.calls[0][0].returnTo).not.toBe(more)
    })

    test('each opening reads its own opener: the second time from the tab bar', () => {
      const { more, chartMenu } = renderShell()
      openFrom(chartMenu)
      fireEvent.click(screen.getByRole('button', { name: 'Help' }))
      expect(mockOpenFeedback.mock.calls[0][1]).toBe(chartMenu)
      expect(document.querySelector('[data-more-footer]')).toBeNull()          // the menu closed
      openFrom(more)
      fireEvent.click(screen.getByRole('button', { name: 'Help' }))
      expect(mockOpenFeedback.mock.calls[1][1]).toBe(more)
    })

    test.each([
      ['the tab bar\'s More button is', true],
      ['with no tab bar, nothing is', false],
    ])('an opener that has left the page is never handed over: %s', (_what, withBar) => {
      const { more, chartMenu } = renderShell({ more: withBar })
      const gone = document.body.appendChild(document.createElement('button'))   // has focus as the menu opens
      gone.focus()
      fireEvent.click(chartMenu)                           // (a click fired here does not move focus)
      gone.remove()
      fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
      const { returnTo } = mockOpenReport.mock.calls[0][0]
      expect(returnTo).not.toBe(gone)
      expect(returnTo).toBe(withBar ? more : null)
    })

    test('CONTROL: that same control, still on the page, IS handed over (so the test above reads the opener it thinks it does)', () => {
      const { chartMenu } = renderShell()
      const outside = document.body.appendChild(document.createElement('button'))
      outside.focus()
      fireEvent.click(chartMenu)
      fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
      expect(mockOpenReport.mock.calls[0][0].returnTo).toBe(outside)
      outside.remove()
    })

    test('nothing to go back to (no tab bar, focus on the page): null, and the door still opens', () => {
      const { chartMenu } = renderShell({ more: false })
      openFrom(chartMenu, false)
      fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
      expect(mockOpenReport).toHaveBeenCalledWith({ kind: 'problem', returnTo: null })
    })
  })

  test('with no Help host on the page, each still leads somewhere: the Support page', () => {
    mockHost = false
    const first = renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(mockOpenReport).not.toHaveBeenCalled()
    expect(first.onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/support?view=new')
    first.unmount()
    const second = renderAt()
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    expect(mockOpenFeedback).not.toHaveBeenCalled()
    expect(second.onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/support')
  })

  test.each([
    [1, '1', 'Help, 1 new reply'],
    [2, '2', 'Help, 2 new replies'],
    [14, '9+', 'Help, 14 new replies'],
  ])('%i unread: the count sits on "Help" in gold, and is in its name', (unread, badge, name) => {
    mockUnread = unread
    renderAt()
    const help = footerButtons()[1]
    const mark = help.querySelector('[data-support-unread]')
    expect(mark.textContent).toBe(badge)
    expect(mark.className).toMatch(/badge/)
    expect(mark.getAttribute('aria-hidden')).toBe('true')
    expect(help).toHaveAccessibleName(name)
    // only on Help
    expect(footerButtons()[0].querySelector('[data-support-unread]')).toBeNull()
    expect(document.querySelectorAll('[data-support-unread]')).toHaveLength(1)
  })

  test('nothing unread: no count, and the name is just "Help"', () => {
    renderAt()
    expect(document.querySelector('[data-support-unread]')).toBeNull()
    expect(footerButtons()[1]).toHaveAccessibleName('Help')
    expect(footerButtons()[1].hasAttribute('aria-label')).toBe(false)
  })

  test('the Support row and the old "Help & feedback" row are gone; the two formula rows stay', async () => {
    const { NAV_SECTIONS } = await import('./MoreSheet')
    expect(NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.to))).not.toContain('/support')
    renderAt()
    expect(screen.queryByText('Support')).toBeNull()
    expect(screen.queryByText(/Help & feedback/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /^support/i })).toBeNull()
    // the Help section keeps what it had beside Support
    expect(NAV_SECTIONS.find((s) => s.label === 'Help').items.map((i) => i.to)).toEqual(['/formulas/reference', '/formulas/library'])
    expect(screen.getByText('Formula reference')).toBeInTheDocument()
    expect(screen.getByText('Formula library')).toBeInTheDocument()
    // one "Help" door, not two: the footer button (the section's grey label is not a control)
    expect(screen.getAllByRole('button', { name: /^help/i })).toHaveLength(1)
  })

  test('the stylesheet: side by side, a thumb\'s height at every width, the gold count from the menu\'s own badge', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const css = readFileSync(fileURLToPath(import.meta.url).replace(/MoreSheet\.test\.jsx$/, 'MoreSheet.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.footer \{ display: flex; gap: var\(--space-sm\); \}/)
    const btn = /\.footBtn \{([^}]*)\}/.exec(css)?.[1] || ''
    // not inside a media query: phone and tablet both (styles/tapFloor.test.js)
    expect(btn).toMatch(/min-height: calc\(var\(--tap-min\) \+ 4px\);/)
    expect(css.slice(0, css.indexOf('.footBtn {'))).not.toMatch(/@media[^{]*\{[^}]*$/)
    expect(btn).toMatch(/flex: 1 1 0;/)
    expect(btn).toMatch(/min-width: 0;/)
    expect(btn).toMatch(/white-space: nowrap;/)
    expect(css).toMatch(/\.footBtnMain \{ flex-grow: 1\.6;/)
    expect(css).toMatch(/\.badge \{[^}]*background: var\(--ut-gold\);/)
  })
})

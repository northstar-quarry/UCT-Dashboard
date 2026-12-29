/**
 * AlertBell — the chime must belong to the signed-in member.
 *
 * The bell drives a SOUND and an OS notification off /api/alerts. That is the
 * user-visible face of the 2026-08-06 alert-feed leak: while the endpoint was
 * one unauthenticated global list, another member's alert could ding this
 * device. The server-side fix is in api/services/alerts.py; these tests cover
 * the client half — no poll while signed out, and a change of identity resets
 * the "already seen" bookkeeping so the next member's first poll is silent.
 *
 * ⚠️ Each refusal claim here is preceded by the positive control that proves
 * the mechanism it refuses actually works — a test that asserts "no sound"
 * against a component that can never make a sound proves nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { mutate as swrMutate } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AlertBell from './AlertBell'
import styles from './AlertBell.module.css'

const playAlertSound = vi.fn()
const showBrowserNotification = vi.fn()

vi.mock('../utils/alertSound', () => ({
  playAlertSound: (...a) => playAlertSound(...a),
  showBrowserNotification: (...a) => showBrowserNotification(...a),
  requestNotificationPermission: () => {},
}))

vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: { alert_sound: 'on', alert_sound_type: 'chime' }, savePref: () => {} }),
}))

function alert(id, title) {
  return {
    id,
    type: 'price_alert',
    severity: 'warning',
    title,
    message: `${title} body`,
    timestamp: new Date().toISOString(),
    read: false,
    data: {},
  }
}

/** Render the bell as `userId` (null = signed out). AlertBell mounts inside
 *  App.jsx's Router in production (it now uses useNavigate for S7's
 *  document-arrival deep-link) — MemoryRouter matches that reality. */
function renderAs(userId) {
  const value = { user: userId ? { id: userId, email: `${userId}@t.test` } : null, loading: false }
  return render(
    <MemoryRouter>
      <AuthContext.Provider value={value}>
        <AlertBell />
        <RouteSpy />
      </AuthContext.Provider>
    </MemoryRouter>,
  )
}

/** Renders the current route's pathname so a test can assert navigation
 *  actually happened, without mocking react-router-dom itself. */
function RouteSpy() {
  const location = useLocation()
  return <div data-testid="route-spy">{location.pathname}</div>
}
function SearchSpy() {
  const location = useLocation()
  return <div data-testid="search-spy">{location.pathname + location.search}</div>
}

let feed = []

beforeEach(() => {
  playAlertSound.mockClear()
  showBrowserNotification.mockClear()
  feed = []
  global.fetch = vi.fn((url) => {
    if (String(url).startsWith('/api/alerts')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(feed) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AlertBell identity scoping', () => {
  it('does not request the alert feed at all while signed out', async () => {
    feed = [alert('a_1', 'Alert: PRIV')]
    renderAs(null)

    // Give SWR a tick to do the fetch it must not do.
    await act(() => new Promise(r => setTimeout(r, 20)))

    const alertCalls = global.fetch.mock.calls
      .filter(([u]) => String(u).startsWith('/api/alerts'))
    expect(alertCalls).toHaveLength(0)
    expect(screen.queryByText('Alert: PRIV')).toBeNull()
  })

  it('serves the signed-in member their feed (the positive control)', async () => {
    feed = [alert('a_1', 'Alert: PRIV')]
    renderAs('u_a')

    await waitFor(() => {
      expect(
        global.fetch.mock.calls.filter(([u]) => String(u).startsWith('/api/alerts')).length,
      ).toBeGreaterThan(0)
    })
    await waitFor(() => expect(screen.getByLabelText('Notifications')).toBeInTheDocument())
    // The unread badge is the rendered proof the payload reached the component.
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
  })

  // Alerts v2 (2026-12-28): the bell shows the notification; the RING is the center alert's (alerts2/AlertPopHost,
  // one tab per alert: alerts2/ringClaim.js), so this bell never plays a sound itself.
  it('stays silent on the first poll, then notifies for a genuinely new alert (and never rings itself)', async () => {
    feed = [alert('a_1', 'Alert: ONE')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    expect(playAlertSound).not.toHaveBeenCalled()   // first load is silent

    // A later poll of the SAME member's feed brings a new id.
    feed = [alert('a_2', 'Alert: TWO'), alert('a_1', 'Alert: ONE')]
    await act(async () => {
      await swrMutate(['/api/alerts?limit=20', 'u_a'])
      await new Promise(r => setTimeout(r, 20))
    })

    // The mechanism works — this is what the identity test below refuses.
    await waitFor(() => expect(showBrowserNotification).toHaveBeenCalled())
    expect(playAlertSound).not.toHaveBeenCalled()
  })

  it('does not chime when a DIFFERENT member signs in on the same tab', async () => {
    feed = [alert('a_1', 'Alert: u_a ONE')]
    const { rerender } = renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    playAlertSound.mockClear()
    showBrowserNotification.mockClear()

    // u_b signs in; the server hands back u_b's OWN feed — entirely different
    // ids, which under the old id-set bookkeeping read as "all brand new".
    feed = [alert('b_1', 'Alert: u_b ONE'), alert('b_2', 'Alert: u_b TWO')]
    await act(async () => {
      rerender(
        <MemoryRouter>
          <AuthContext.Provider value={{ user: { id: 'u_b' }, loading: false }}>
            <AlertBell />
          </AuthContext.Provider>
        </MemoryRouter>,
      )
      await new Promise(r => setTimeout(r, 50))
    })

    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument())
    expect(playAlertSound).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
  })
})

describe('AlertBell -- notification click-through', () => {
  async function newAlertNotifications(extra) {
    feed = [alert('a_0', 'Old')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    feed = [{ ...alert('a_9', 'New'), ...extra }, alert('a_0', 'Old')]
    await act(async () => {
      await swrMutate(['/api/alerts?limit=20', 'u_a'])
      await new Promise(r => setTimeout(r, 20))
    })
    await waitFor(() => expect(showBrowserNotification).toHaveBeenCalled())
    return showBrowserNotification.mock.calls[0]
  }

  it('passes the alert id as the tag and a click handler that navigates in-app', async () => {
    const call = await newAlertNotifications({ data: { research_url: '/research/AAPL' } })
    expect(call[3].tag).toBe('uct-alert-a_9')
    expect(typeof call[3].onClick).toBe('function')
    act(() => call[3].onClick())
    expect(screen.getByTestId('route-spy').textContent).toBe('/research/AAPL')
  })

  it('gives no onClick when the alert has no usable URL (focus only)', async () => {
    const call = await newAlertNotifications({ data: {} })
    expect(call[3].tag).toBe('uct-alert-a_9')
    expect(call[3].onClick).toBeUndefined()
  })

  it('gives no onClick for an off-site research_url', async () => {
    const call = await newAlertNotifications({ data: { research_url: '//evil.example/x' } })
    expect(call[3].onClick).toBeUndefined()
  })
})

describe('AlertBell -- Lane Y4: a catalyst / news / filing alert opens the hub over the page the member is on', () => {
  it('a /today?hub=SYM row clicked on the charts page opens /charts?hub=SYM (the member stays on the chart)', async () => {
    feed = [{ ...alert('a_1', 'NVDA catalyst'), data: { sym: 'NVDA', research_url: '/today?hub=NVDA' } }]
    render(
      <MemoryRouter initialEntries={['/charts']}>
        <AuthContext.Provider value={{ user: { id: 'u_a' }, loading: false }}>
          <AlertBell />
          <SearchSpy />
        </AuthContext.Provider>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    await act(async () => { screen.getByLabelText('Notifications').click() })
    const item = await screen.findByText('NVDA catalyst')
    await act(async () => {
      item.closest('[class*="item"]').click()
      await new Promise(r => setTimeout(r, 10))
    })
    expect(screen.getByTestId('search-spy')).toHaveTextContent('/charts?hub=NVDA')
  })
})

describe('AlertBell -- S7 document-arrival deep-link (owner authorization, 2026-09-03)', () => {
  it('navigates to an alert\'s research_url on click, in addition to marking it read', async () => {
    feed = [{ ...alert('a_1', 'New 8-K — AAPL'), data: { sym: 'AAPL', research_url: '/research/AAPL' } }]
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthContext.Provider value={{ user: { id: 'u_a' }, loading: false }}>
          <AlertBell />
          <RouteSpy />
        </AuthContext.Provider>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = await screen.findByText('New 8-K — AAPL')

    await act(async () => {
      item.closest('[class*="item"]').click()
      await new Promise(r => setTimeout(r, 10))
    })

    const readCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/read'))
    expect(readCalls.length).toBeGreaterThan(0)
    expect(screen.getByTestId('route-spy')).toHaveTextContent('/research/AAPL')
  })

  it('an alert with no research_url keeps today\'s mark-read-only behavior', async () => {
    feed = [alert('a_1', 'Regular alert')]  // data: {} — no research_url
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = await screen.findByText('Regular alert')

    await act(async () => {
      item.closest('[class*="item"]').click()
      await new Promise(r => setTimeout(r, 10))
    })

    const readCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/read'))
    expect(readCalls.length).toBeGreaterThan(0)
  })
})

describe('AlertBell -- Seam 5 keyboard accessibility (owner authorization, 2026-09-06)', () => {
  it('exposes each notification row as a real interactive control', async () => {
    feed = [alert('a_1', 'Regular alert')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = (await screen.findByText('Regular alert')).closest('[role="button"]')

    expect(item).toHaveAttribute('role', 'button')
    expect(item).toHaveAttribute('tabIndex', '0')
    expect(item).toHaveAttribute('aria-label', 'Regular alert. Regular alert body. Unread')
  })

  it('Enter on a focused row opens it, identically to a click', async () => {
    feed = [{ ...alert('a_1', 'New 8-K — AAPL'), data: { sym: 'AAPL', research_url: '/research/AAPL' } }]
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthContext.Provider value={{ user: { id: 'u_a' }, loading: false }}>
          <AlertBell />
          <RouteSpy />
        </AuthContext.Provider>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = (await screen.findByText('New 8-K — AAPL')).closest('[class*="item"]')

    await act(async () => {
      fireEvent.keyDown(item, { key: 'Enter' })
      await new Promise(r => setTimeout(r, 10))
    })

    const readCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/read'))
    expect(readCalls.length).toBeGreaterThan(0)
    expect(screen.getByTestId('route-spy')).toHaveTextContent('/research/AAPL')
  })

  it('Space on a focused row opens it too, and does not also scroll the page', async () => {
    feed = [alert('a_1', 'Regular alert')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = (await screen.findByText('Regular alert')).closest('[class*="item"]')

    let prevented = false
    await act(async () => {
      const evt = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      item.dispatchEvent(evt)
      prevented = evt.defaultPrevented
      await new Promise(r => setTimeout(r, 10))
    })

    expect(prevented).toBe(true)
    const readCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/read'))
    expect(readCalls.length).toBeGreaterThan(0)
  })

  it('a key other than Enter/Space does nothing (no accidental activation)', async () => {
    feed = [alert('a_1', 'Regular alert')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    const item = (await screen.findByText('Regular alert')).closest('[class*="item"]')

    await act(async () => {
      fireEvent.keyDown(item, { key: 'Tab' })
      await new Promise(r => setTimeout(r, 10))
    })

    const readCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/read'))
    expect(readCalls).toHaveLength(0)
  })

  it('the bell button and Mark all read remain plain buttons (already accessible, unchanged)', async () => {
    feed = [alert('a_1', 'Regular alert')]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    expect(screen.getByLabelText('Notifications').tagName).toBe('BUTTON')

    await act(async () => {
      screen.getByLabelText('Notifications').click()
    })
    expect(screen.getByText('Mark all read').tagName).toBe('BUTTON')
  })
})

// How serious a notification is, is not a matter of up and down: with "red up, green down" a critical one was marked green
// (2026-12-28). The list is the quiet one of the app's other menus.
describe('the list', () => {
  const css = readFileSync(join(globalThis.process.cwd(), 'src/components/AlertBell.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('takes no colour from the member\'s up and down pair', () => {
    expect(css).toMatch(/\.sevCritical \.itemIcon \{ color: var\(--set-bad\); \}/)   // control: the sheet was read
    expect(css.match(/var\(--(?:gain|loss|success-ink|danger-ink|ut-green|ut-green-bright|set-up|set-down)\b/g)).toBeNull()
  })

  it('no capitals, no code font, no gold', () => {
    const list = css.slice(css.indexOf('.dropdown {'))
    expect(list).toMatch(/\.headerTitle \{/)
    expect(list).not.toMatch(/text-transform|letter-spacing|--font-mono|--ut-gold/)
  })

  it('one not read yet carries a dot, said in its name', async () => {
    feed = [alert('a_1', 'NVDA crossed 140'), { ...alert('a_2', 'PLTR hit its stop'), severity: 'critical', read: true }]
    renderAs('u_a')
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    fireEvent.click(screen.getByLabelText('Notifications'))
    const [unread, read] = [screen.getByRole('button', { name: /^NVDA crossed 140/ }), screen.getByRole('button', { name: /^PLTR hit its stop/ })]
    expect(unread).toHaveAccessibleName(/Unread$/)
    expect(unread.querySelector(`.${styles.dot}`)).toBeTruthy()
    expect(read).not.toHaveAccessibleName(/Unread/)
    expect(read.querySelector(`.${styles.dot}`)).toBeNull()
    expect(read.className).toContain(styles.sevCritical)
  })
})

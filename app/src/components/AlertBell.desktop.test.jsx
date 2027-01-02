/**
 * AlertBell inside the desktop app (0.1.22: capabilities badge, alert-notify, quick-actions). The taskbar badge is the
 * bell's unread count (the phone apps' icon badge, owner decision D4); a new alert's notification is shown BY THE
 * SHELL, which shows each tag once across the app's tabs, and the chime follows it so two tabs never ring one alert.
 * Each refusal is preceded by its positive control.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { mutate as swrMutate } from 'swr'
import { AuthContext } from '../context/AuthContext'
import AlertBell from './AlertBell'
import { pollWhileHidden } from '../hooks/useAlertVoice'
import { BEGAN_AT, OWN_RELOAD_KEY, __newPageForTests, keepAlertsSeen } from '../lib/ownReload'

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

const row = (id, extra = {}) => ({ id, type: 'price_alert', severity: 'warning', title: `**Alert** ${id}`, message: 'm',
  timestamp: new Date().toISOString(), read: false, data: {}, ...extra })

let feed = []
let uid = 0
const nextUser = () => `desk_u${++uid}`

function desktopShell(overrides = {}) {
  window.uctDesktop = {
    bridgeVersion: 1,
    capabilities: ['badge', 'alert-notify', 'quick-actions'],
    getInfo: async () => ({ appVersion: '0.1.22', platform: 'win32' }),
    setBadge: vi.fn(),
    showNotification: vi.fn(async () => true),
    onOpenPath: vi.fn(() => () => {}),
    ...overrides,
  }
}

function renderAs(userId) {
  return render(
    <MemoryRouter initialEntries={['/charts']}>
      <AuthContext.Provider value={{ user: { id: userId, email: 'x@t.test' }, loading: false }}>
        <AlertBell />
      </AuthContext.Provider>
    </MemoryRouter>,
  )
}

async function newAlertArrives(userId, extra) {
  feed = [row('old')]
  renderAs(userId)
  await waitFor(() => expect(window.uctDesktop.setBadge).toHaveBeenCalledWith(1))
  feed = [row('new', extra), row('old')]
  await act(async () => {
    await swrMutate(['/api/alerts?limit=20', userId])
    await new Promise((r) => setTimeout(r, 20))
  })
}

beforeEach(() => {
  playAlertSound.mockClear()
  showBrowserNotification.mockClear()
  feed = []
  globalThis.fetch = vi.fn((url) => (String(url).startsWith('/api/alerts')
    ? Promise.resolve({ ok: true, json: () => Promise.resolve(feed) })
    : Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})
afterEach(() => { delete window.uctDesktop; vi.restoreAllMocks() })

describe('AlertBell in the desktop app', () => {
  it('puts the unread count on the taskbar badge', async () => {
    desktopShell()
    feed = [row('a1'), row('a2'), row('a3', { read: true })]
    renderAs(nextUser())
    await waitFor(() => expect(window.uctDesktop.setBadge).toHaveBeenCalledWith(2))
  })

  // Alerts v2 (2026-12-28): the ring left this bell for the center alert (alerts2/AlertPopHost), which rings ONE tab
  // per alert (alerts2/ringClaim.js). The bell still hands every notification to the shell, once per tag.
  it('a new alert is shown by the shell, with its tag and in-app path; the bell itself never rings', async () => {
    desktopShell()
    await newAlertArrives(nextUser(), { data: { research_url: '/research/AAPL' } })
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalledTimes(1))
    expect(window.uctDesktop.showNotification).toHaveBeenCalledWith({ title: 'Alert new', body: 'm', path: '/research/AAPL', tag: 'uct-alert-new' })
    expect(playAlertSound).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled() // the page's own Notification is not used as well
  })

  it('a page that reloaded itself shows what went off in between; one the member loaded does not', async () => {
    for (const own of [true, false]) {
      desktopShell()
      const user = nextUser()
      __newPageForTests(); keepAlertsSeen(user, ['old'])
      sessionStorage.setItem(OWN_RELOAD_KEY, JSON.stringify({ target: 'x', at: own ? BEGAN_AT - 1500 : BEGAN_AT - 3600_000 }))
      feed = [row('missed'), row('gone', { read: true }), row('old')]
      const page = renderAs(user)
      await waitFor(() => expect(window.uctDesktop.setBadge).toHaveBeenCalledWith(2))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      expect(window.uctDesktop.showNotification.mock.calls.map(([n]) => n.tag), String(own)).toEqual(own ? ['uct-alert-missed'] : [])
      page.unmount()
      sessionStorage.clear()
    }
    __newPageForTests()
  })

  it('hands the shell the row\'s notification buttons (the server\'s `actions`, as on the phones)', async () => {
    desktopShell({ capabilities: ['badge', 'alert-notify', 'quick-actions', 'notification-actions'] })
    const actions = { category: 'UCT_ALERT_SNOOZE', chart: '/charts?sym=NVDA&tf=D', alert: 'indicator_alert_1_ab', snooze: 'indicator:42' }
    await newAlertArrives(nextUser(), { data: { research_url: '/charts?sym=NVDA&tf=D' }, actions })
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalledTimes(1))
    expect(window.uctDesktop.showNotification).toHaveBeenCalledWith({ title: 'Alert new', body: 'm', path: '/charts?sym=NVDA&tf=D', tag: 'uct-alert-new', actions })
  })

  // Lane R1 (2026-12-22): an expired alert's notice is QUIET: counted on the badge, never shown, never chimed.
  it('a quiet row (an expired alert\'s notice) is counted but neither shown nor chimed; the next real one is', async () => {
    desktopShell()
    const userId = nextUser()
    await newAlertArrives(userId, { type: 'price_alert_expired', severity: 'info', data: { quiet: true, research_url: '/charts?sym=NVDA&alert=a1' } })
    await waitFor(() => expect(window.uctDesktop.setBadge).toHaveBeenCalledWith(2))
    await new Promise((r) => setTimeout(r, 30))
    expect(window.uctDesktop.showNotification).not.toHaveBeenCalled()
    expect(playAlertSound).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
    // control: a real alert arriving after it is shown
    feed = [row('real'), ...feed]
    await act(async () => {
      await swrMutate(['/api/alerts?limit=20', userId])
      await new Promise((r) => setTimeout(r, 20))
    })
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalledTimes(1))
  })

  it('a row without buttons sends none', async () => {
    desktopShell()
    await newAlertArrives(nextUser(), { data: {}, actions: null })
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalled())
    expect(window.uctDesktop.showNotification.mock.calls[0][0].actions ?? null).toBeNull()
  })

  it('an off-site research_url never reaches the shell as a path', async () => {
    desktopShell()
    await newAlertArrives(nextUser(), { data: { research_url: '//evil.example/x' } })
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalled())
    expect(window.uctDesktop.showNotification.mock.calls[0][0].path).toBeNull()
  })

  it('stays quiet when the shell had already shown that alert (another tab asked first)', async () => {
    desktopShell({ showNotification: vi.fn(async () => false) })
    await newAlertArrives(nextUser())
    await waitFor(() => expect(window.uctDesktop.showNotification).toHaveBeenCalled())
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(playAlertSound).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
  })

  it('falls back to the page\'s own notification when the shell cannot show one', async () => {
    desktopShell({ showNotification: vi.fn(async () => { throw new Error('gone') }) })
    await newAlertArrives(nextUser())
    await waitFor(() => expect(showBrowserNotification).toHaveBeenCalledTimes(1))
    expect(showBrowserNotification.mock.calls[0][3].tag).toBe('uct-alert-new')
    expect(playAlertSound).not.toHaveBeenCalled()
  })

  it('an older shell (no alert-notify) keeps the page\'s own path', async () => {
    desktopShell({ capabilities: ['badge'], showNotification: undefined })
    await newAlertArrives(nextUser())
    await waitFor(() => expect(showBrowserNotification).toHaveBeenCalledTimes(1))
    expect(playAlertSound).not.toHaveBeenCalled()
  })
})

describe('the bell\'s poll while the desk is hidden', () => {
  it('only the desktop app\'s voice tab keeps reading; every other page stops as before', () => {
    expect(pollWhileHidden(true, true)).toBe(true)
    expect(pollWhileHidden(true, false)).toBe(false)   // another tab of the app
    expect(pollWhileHidden(false, true)).toBe(false)   // a browser, a phone, an older shell
    expect(pollWhileHidden(false, false)).toBe(false)
  })
})

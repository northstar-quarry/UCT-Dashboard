// app/src/alerts2/AlertPopHost.withBell.test.jsx — the card and the bell on ONE page after its own reload, as they are everywhere (App.jsx: the
// card's host stands before the routes, the bell inside them, so the card looks at the feed first), with the app's own SWR rules.
// From the reviews of #7040: each R was red before its cure. Each C is the control of the R beside it.
//   C1 R1 R2 the desktop app: what went off around its reload reaches Windows, once; put in the tray then, its card waits for the member
//   C2 R3    after one refused answer (401, 403, 404) the feed is asked again: the next alert pops
//   C3 R4    a hidden browser tab: shown on the return, and no notification of the system at the moment of the reload
//   T1 T2    five minutes without an answer while it is in the tray (T2: from the page's first request on), and the next alert still
//            reaches Windows
//   R6       signed out and in again without a page load (AlertsV2Root takes the card's host away meanwhile): nothing pops twice
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig, mutate } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { isAppVisible, setDeskHidden, __resetDeskVisibility } from '../lib/deskVisibility'
import { shouldRetryOnErrorAppWide } from '../lib/swrRetry'
import { createKeepAsking } from '../lib/keepAsking'
import { BEGAN_AT, OWN_RELOAD_KEY, __newPageForTests, keepAlertsSeen } from '../lib/ownReload'
import { __resetPrefsSessionForTests, publishPrefsUser } from '../lib/prefsSession'

vi.mock('./alertSounds', () => ({ playSound: vi.fn(), NO_SOUND: 'none' }))
vi.mock('./QuickAlertHost', () => ({ default: () => null }))
vi.mock('./AlertSettingsHost', () => ({ default: () => null }))
vi.mock('./CreateAlertHost', () => ({ default: () => null }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: vi.fn(), setPrefMerged: vi.fn() }),
  parsePref: (raw, fb) => (raw == null ? fb : raw),
}))
vi.mock('../utils/alertSound', () => ({
  showBrowserNotification: vi.fn(), requestNotificationPermission: () => {}, playAlertSound: vi.fn(),
}))
import { showBrowserNotification } from '../utils/alertSound'
import AlertPopHost from './AlertPopHost'
import AlertsV2Root from './AlertsV2Root'
import AlertBell from '../components/AlertBell'

const MIN = 60_000, HOUR = 60 * MIN
const row = (id, more) => ({
  id, type: 'price_alert', title: `Alert: ${id}`, message: `${id} went off`, read: false, data: { symbol: id },
  timestamp: new Date().toISOString(), ...more,
})

// App.jsx's SWR_CONFIG, built from the same parts (without the deploy gap's report, which only a 502 or 504 reaches)
const keepAsking = createKeepAsking({
  ask: (key) => { mutate(key) },
  read: (key) => SWRConfig.defaultValue.cache.get(key),
  quick: SWRConfig.defaultValue.onErrorRetry,
  isVisible: isAppVisible,
})
const appRules = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  dedupingInterval: 8000,
  errorRetryCount: 3,
  shouldRetryOnError: shouldRetryOnErrorAppWide,
  isVisible: isAppVisible,
  onSuccess: keepAsking.onSuccess,
  onError: keepAsking.onError,
  onErrorRetry: keepAsking.onErrorRetry,
}

let feed, status, vis, refused
let members = 0
const member = () => `with_bell_${++members}`        // the app's one SWR cache is used, so each case has a member of its own

/** The page: the card's host before the routed page with the bell, as in App.jsx. */
const around = (user, children) => (
  <SWRConfig value={appRules}>
    <AuthContext.Provider value={{ user: user ? { id: user } : null, loading: false }}><MemoryRouter>{children}</MemoryRouter></AuthContext.Provider>
  </SWRConfig>
)
const page = (user, { card = true } = {}) => render(around(user, <>{card && <AlertPopHost />}<AlertBell /></>))
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const desk = async (hidden) => { act(() => setDeskHidden(hidden)); await pass() }
const tab = async (v) => { vis = v; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await pass() }
/** The page before this one had seen `ids` and reloaded ITSELF a moment before this one began. */
const ownReload = (user, ids) => {
  keepAlertsSeen(user, ids)
  sessionStorage.setItem(OWN_RELOAD_KEY, JSON.stringify({ target: 'assets/index-new.js', at: BEGAN_AT - 1500 }))
  __newPageForTests(); __resetDeskVisibility()
}
/** The desktop app's shell (0.1.22), as in AlertBell.desktop.test.jsx. */
const shell = () => {
  window.uctDesktop = {
    bridgeVersion: 1,
    capabilities: ['badge', 'alert-notify', 'quick-actions'],
    getInfo: async () => ({ appVersion: '0.1.22', platform: 'win32' }),
    setBadge: vi.fn(),
    showNotification: vi.fn(async () => true),
    onOpenPath: vi.fn(() => () => {}),
  }
}
const windowsTags = () => window.uctDesktop.showNotification.mock.calls.map(([n]) => n.tag)
const cardNow = () => {
  const c = screen.queryByTestId('alert-pop')
  return c ? (/([A-Z]{3}) went off/.exec(c.textContent)?.[1] ?? '?') : null
}
/** Let `ms` go by and name every card that stood on the screen meanwhile (a card hides itself after 8 seconds). */
const cardsWithin = async (ms) => {
  const out = []
  for (let t = 0; t < ms; t += 4000) {
    await pass(4000)
    const id = cardNow()
    if (id && out.at(-1) !== id) out.push(id)
  }
  return out
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear(); sessionStorage.clear(); __newPageForTests(); __resetDeskVisibility(); __resetPrefsSessionForTests(); showBrowserNotification.mockClear()
  feed = [row('AAA')]; status = 200; vis = 'visible'; refused = 0
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis })
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (!String(url).startsWith('/api/alerts?')) return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) }
    if (status !== 200) refused += 1
    return { ok: status === 200, status, headers: new Headers(), json: async () => (status === 200 ? feed.map((r) => ({ ...r })) : { detail: 'no' }) }
  }))
})
afterEach(() => {
  cleanup()
  delete window.uctDesktop
  delete navigator.locks
  delete document.visibilityState
  __resetDeskVisibility(); vi.unstubAllGlobals(); vi.useRealTimers()
})

describe('the desktop app reloaded itself', () => {
  const again = (o) => {
    const user = member(); shell()
    ownReload(user, ['AAA'])
    feed = [row('BBB'), row('AAA')]
    page(user, o)
  }

  it('C1 control: the bell alone hands the missed alert to Windows', async () => {
    again({ card: false }); await pass(300)
    expect(windowsTags()).toEqual(['uct-alert-BBB'])
  })

  it('R1 with the alert card on the same page it still reaches Windows, once, and its card is shown', async () => {
    again(); await pass(300)
    expect([windowsTags(), cardNow()]).toEqual([['uct-alert-BBB'], 'BBB'])
    await pass(10 * MIN)
    expect(windowsTags()).toEqual(['uct-alert-BBB'])
  })

  it('R2 put in the tray while the new page begins: its card is there when the member opens the app', async () => {
    again(); await desk(true)
    await pass(HOUR)
    expect(windowsTags()).toEqual(['uct-alert-BBB'])
    await desk(false)
    expect(cardNow()).toBe('BBB')
  })
})

describe('the desktop app in the tray', () => {
  it('T1 five minutes without an answer (a release), and the next alert still reaches Windows', async () => {
    const user = member(); shell()
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_name, _opts, held) => held() } })      // this tab is the voice
    page(user); await pass(300)
    await desk(true)
    status = 502
    await pass(5 * MIN)
    expect(refused).toBeGreaterThan(4)                // the quick tries are used up
    status = 200
    feed = [row('CCC'), row('AAA')]
    await pass(3 * MIN)
    expect(windowsTags()).toEqual(['uct-alert-CCC'])
  })

  it('T2 no answer at all in the first five minutes of the page, which the card asked for first', async () => {
    const user = member(); shell()
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_name, _opts, held) => held() } })
    ownReload(user, ['AAA'])
    status = 502
    page(user); await pass(300)
    await desk(true)
    await pass(5 * MIN)
    expect(refused).toBeGreaterThan(3)                // the first try and the three quick ones
    status = 200
    feed = [row('CCC'), row('AAA')]
    await pass(5 * MIN)
    expect(windowsTags()).toEqual(['uct-alert-CCC'])
  })
})

describe('signed out and in again on a page that had reloaded itself, without a page load', () => {
  it('R6 what was already shown does not pop again', async () => {
    const user = member()
    const root = (who) => { publishPrefsUser(who); return around(who, <AlertsV2Root />) }      // (context/AuthContext.jsx says it at every change of member)
    ownReload(user, ['AAA'])
    feed = [row('BBB'), row('AAA')]
    const ui = render(root(user))
    expect(await cardsWithin(16_000)).toEqual(['BBB'])                     // shown once, after the reload
    ui.rerender(root(null)); await pass(1000)
    expect(cardNow()).toBeNull()
    ui.rerender(root(user))
    expect(await cardsWithin(16_000)).toEqual([])
  })
})

describe('the feed is asked again after an answer the server did not give, with the app\'s own rules', () => {
  const afterOne = async (code) => {
    const user = member()
    page(user); await pass()
    expect(cardNow()).toBeNull()                      // the first answer is silent
    status = code
    for (let i = 0; i < 20 && !refused; i++) await pass(5000)
    expect(refused).toBeGreaterThan(0)                // it was really asked, and really refused
    status = 200
    feed = [row('CCC'), row('AAA')]
    return cardsWithin(10 * MIN)
  }

  it('C2 control: one 502, and the next alert pops', async () => {
    expect(await afterOne(502)).toEqual(['CCC'])
  })

  for (const code of [401, 403, 404]) {
    it(`R3 one ${code}, and the next alert pops`, async () => {
      expect(await afterOne(code)).toEqual(['CCC'])
    })
  }
})

describe('a hidden browser tab that reloaded itself', () => {
  const back = async () => {
    const user = member()
    ownReload(user, ['AAA'])
    feed = [row('BBB'), row('AAA')]
    vis = 'hidden'
    page(user); await pass(5 * MIN)
  }

  it('C3 control: what went off meanwhile pops when the member is back', async () => {
    await back()
    expect(cardNow()).toBeNull()
    await tab('visible')
    expect(cardNow()).toBe('BBB')
  })

  it('R4 it raises no notification of the system at the moment of the reload, hours after the alert', async () => {
    await back()
    expect(showBrowserNotification).not.toHaveBeenCalled()
  })
})

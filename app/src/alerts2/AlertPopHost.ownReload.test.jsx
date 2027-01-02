// app/src/alerts2/AlertPopHost.ownReload.test.jsx — no alert is lost because the page reloaded ITSELF (lib/quietReload.js).
//
// A hidden page asks for no alerts. What went off meanwhile is in the reloaded page's FIRST answer, which counts as seen on a page
// the member loaded: no card, no ring, ever. Each case mounts one page after the other over the same sessionStorage, as a reload does.
//   P1 hidden, reloaded itself: what went off waits, and pops and rings when the member is back (a browser tab; P1b the desktop app, put
//      in the tray while the new page begins: it reloads itself only in front)
//   P2 a page the MEMBER loaded stays silent about it (no note, an old note); the next new row pops there too
//   P3 one that was dismissed elsewhere meanwhile is not shown
//   P4 reloaded itself twice before the member was back: shown once, then
//   P5 another member on the new page, or on the one that still holds something back: silent
//   P6 a visible page (the evening): shown at once
//   P7 one that comes after the reload while this tab goes on asking behind a hidden desk (the desktop app's voice tab): at once
//   P8 the feed cannot be asked again on the return: what is known is shown
//   P9 an answer the server could not give (it restarts at a release) is no empty feed: no old alert comes back as new after it
//   P10 the member's settings are not here yet: it waits for them, and a group that is turned off stays silent
//   P11 signed out and in again on that page: what the page before had seen no longer counts
// The card AND the bell on one page, the desktop app, a refused answer: AlertPopHost.withBell.test.jsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import useSWR, { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { isAppVisible, setDeskHidden, __resetDeskVisibility } from '../lib/deskVisibility'
import { BEGAN_AT, OWN_RELOAD_KEY, __newPageForTests } from '../lib/ownReload'
import { __resetPrefsSessionForTests, publishPrefsUser } from '../lib/prefsSession'

vi.mock('./alertSounds', () => ({ playSound: vi.fn(), NO_SOUND: 'none' }))
const member = vi.hoisted(() => ({ prefs: {}, loading: false }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: member.prefs, loading: member.loading, setPref: vi.fn(), setPrefMerged: vi.fn() }),
  parsePref: (raw, fb) => (raw == null ? fb : raw),
}))
import { playSound } from './alertSounds'
import AlertPopHost from './AlertPopHost'

const MIN = 60_000, HOUR = 60 * MIN
const row = (id, more) => ({ id, type: 'price_alert', title: `Alert: ${id}`, message: `${id} went off`, read: false, data: { symbol: id }, ...more })
let feed, down, status, vis

/** Another reader of the same feed that asks while the app is hidden too (the desktop app's voice tab: components/AlertBell.jsx). */
function Voice() {
  useSWR(['/api/alerts?limit=20', 'm1'], ([url]) => fetch(url).then((r) => r.json()), { refreshInterval: MIN, refreshWhenHidden: true })
  return null
}
const swr = { provider: () => new Map(), isVisible: isAppVisible, dedupingInterval: 0, revalidateOnFocus: false }
const ui = (user, voice) => (
  <SWRConfig value={swr}>
    <AuthContext.Provider value={{ user: { id: user } }}>
      <MemoryRouter><AlertPopHost />{voice && <Voice />}</MemoryRouter>
    </AuthContext.Provider>
  </SWRConfig>
)
const page = (user = 'm1', voice = false) => render(ui(user, voice))
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const tab = async (v) => { vis = v; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await pass() }
const desk = async (hidden) => { act(() => setDeskHidden(hidden)); await pass() }
/** The page reloads: by itself (its note, written the moment before the new page began, as quietReload.js writes it) or, `at` another
 *  time or null, by the member. */
const reload = (at = BEGAN_AT - 1500) => {
  cleanup()
  if (at === null) sessionStorage.removeItem(OWN_RELOAD_KEY)
  else sessionStorage.setItem(OWN_RELOAD_KEY, JSON.stringify({ target: 'assets/index-new.js', at }))
  __newPageForTests(); __resetDeskVisibility()
}
/** What the member is shown, one card after the other (each is dismissed), oldest first. */
const cards = async () => {
  const out = []
  for (let c; (c = screen.queryByTestId('alert-pop')) && out.length < 9;) {
    out.push(/([A-Z]{3}) went off/.exec(c.textContent)[1])
    act(() => screen.getByRole('button', { name: 'Dismiss' }).click())
  }
  return out
}
const rings = () => { const n = playSound.mock.calls.length; playSound.mockClear(); return n }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear(); sessionStorage.clear(); __newPageForTests(); __resetDeskVisibility(); __resetPrefsSessionForTests(); playSound.mockClear()
  feed = [row('AAA')]; down = false; status = 200; vis = 'visible'; member.prefs = {}; member.loading = false
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis })
  vi.stubGlobal('fetch', vi.fn(async () => { if (down) throw new Error('offline'); return { ok: status === 200, status, json: async () => feed.map((r) => ({ ...r })) } }))
})
afterEach(() => { cleanup(); delete document.visibilityState; __resetDeskVisibility(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('an alert that went off around the page\'s own reload', () => {
  const waits = async (hide, back) => {
    await hide()
    await pass(5 * MIN)
    expect(await cards()).toEqual([])                                      // nobody is there: not shown, not rung, not lost
    expect(rings()).toBe(0)
    await back()
    expect(await cards()).toEqual(['BBB', 'CCC'])
    expect(rings()).toBe(2)
    await pass(5 * MIN)
    expect(await cards()).toEqual([])                                      // once
  }
  it('P1 a browser tab: hidden for hours, it waits, and pops and rings when the member is back', async () => {
    page(); await pass()
    expect(await cards()).toEqual([])                                      // the feed's first answer is silent
    await tab('hidden')
    feed = [row('CCC'), row('BBB'), row('AAA')]
    await pass(3 * HOUR)
    await waits(() => { reload(); page() }, () => tab('visible'))
  })

  it('P1b the desktop app, put in the tray while the new page begins: the same', async () => {
    page(); await pass()
    feed = [row('CCC'), row('BBB'), row('AAA')]
    await waits(() => { reload(); page(); return desk(true) }, () => desk(false))
  })

  it('P2 a page the member loaded stays silent about it, whatever an older one left; the next new one pops', async () => {
    for (const note of [null, BEGAN_AT - HOUR, BEGAN_AT + HOUR]) {
      feed = [row('AAA')]
      page(); await pass()
      feed = [row('BBB'), row('AAA')]
      reload(note); page(); await pass()
      expect(await cards(), String(note)).toEqual([])
      feed = [row('CCC'), row('BBB'), row('AAA')]
      await pass(MIN)
      expect(await cards(), String(note)).toEqual(['CCC'])
      cleanup()
    }
  })

  it('P3 one that was dismissed on another device meanwhile is not shown', async () => {
    page(); await pass(); await tab('hidden')
    feed = [row('CCC'), row('BBB'), row('AAA')]
    reload(); page(); await pass()
    feed = [row('CCC'), row('BBB', { read: true }), row('AAA')]
    await tab('visible')
    expect(await cards()).toEqual(['CCC'])
  })

  it('P4 reloaded itself twice before the member was back: shown then, once', async () => {
    page(); await pass(); await tab('hidden')
    feed = [row('BBB'), row('AAA')]
    reload(); page(); await pass()
    feed = [row('CCC'), row('BBB'), row('AAA')]
    reload(); page(); await pass()
    expect(await cards()).toEqual([])
    await tab('visible')
    expect(await cards()).toEqual(['BBB', 'CCC'])
    reload(); page(); await pass()
    expect(await cards()).toEqual([])                                      // the page after that knows they were shown
  })

  it('P5 another member on the new page, or on the one that still holds something back: silent', async () => {
    page('m1'); await pass(); await tab('hidden')
    feed = [row('BBB'), row('AAA')]
    reload(); page('m2'); await pass(); await tab('visible')
    expect(await cards()).toEqual([])
    cleanup(); sessionStorage.clear(); __newPageForTests(); feed = [row('AAA')]
    page('m1'); await pass(); await tab('hidden')
    feed = [row('BBB'), row('AAA')]
    reload(); const { rerender } = page('m1'); await pass()
    let answer; fetch.mockImplementationOnce(() => new Promise((f) => { answer = f }))
    rerender(ui('m2'))
    await tab('visible')                                                   // the new member's feed has not answered yet
    answer({ ok: true, json: async () => [row('BBB'), row('AAA')] }); await pass()
    expect(await cards()).toEqual([])
  })

  it('P6 a visible page (the evening): shown at once', async () => {
    page(); await pass()
    feed = [row('BBB'), row('AAA')]
    reload(); page(); await pass()
    expect(await cards()).toEqual(['BBB'])
    expect(rings()).toBe(1)
  })

  it('P7 behind a hidden desk the desktop app\'s voice tab rings what comes AFTER the reload at once', async () => {
    page('m1', true); await pass()
    feed = [row('BBB'), row('AAA')]
    reload(); page('m1', true); await desk(true)
    expect(rings()).toBe(0)
    feed = [row('CCC'), row('BBB'), row('AAA')]
    await pass(MIN)
    expect(rings()).toBe(1)
    expect(await cards()).toEqual(['CCC'])
    await desk(false)
    expect(await cards()).toEqual(['BBB'])
  })

  it('P8 the feed cannot be asked again on the return: what is known is shown', async () => {
    page(); await pass(); await tab('hidden')
    feed = [row('BBB'), row('AAA')]
    reload(); page(); await pass()
    down = true
    await tab('visible')
    expect(await cards()).toEqual(['BBB'])
  })

  it('P9 an answer the server could not give is no empty feed: no old alert comes back as new after it', async () => {
    feed = [row('BBB'), row('AAA')]
    page(); await pass()
    status = 502
    await pass(MIN)
    status = 200
    await pass(2 * MIN)
    expect(await cards()).toEqual([])
    feed = [row('CCC'), row('BBB'), row('AAA')]
    await pass(MIN)
    expect(await cards()).toEqual(['CCC'])                                 // (it still looks)
  })

  it('P10 before the member\'s settings are here nothing missed is shown; then only what they let through', async () => {
    page(); await pass()
    feed = [row('CCC', { type: 'catalyst' }), row('BBB'), row('AAA')]
    reload()
    member.loading = true                                                  // the new page reads them as it reads the feed
    const { rerender } = page(); await pass(5000)
    expect([await cards(), rings()]).toEqual([[], 0])
    member.loading = false
    member.prefs = { alert_center_settings: { inboxMuted: ['catalysts'] } }
    rerender(ui('m1')); await pass()
    expect([await cards(), rings()]).toEqual([['BBB'], 1])
  })

  it('P11 signed out and in again on a page that reloaded itself: what it took over does not come a second time', async () => {
    publishPrefsUser('m1')                                                 // (context/AuthContext.jsx says it at every change of member)
    page(); await pass()
    feed = [row('BBB'), row('AAA')]
    reload()
    const { rerender } = page('m1'); await pass()
    expect(await cards()).toEqual(['BBB'])
    publishPrefsUser(null); rerender(ui(null)); await pass()
    publishPrefsUser('m1'); rerender(ui('m1')); await pass(5 * MIN)
    expect(await cards()).toEqual([])
    feed = [row('CCC'), row('BBB'), row('AAA')]; await pass(MIN)           // ...and what goes off from now on does, as ever
    expect(await cards()).toEqual(['CCC'])
  })
})

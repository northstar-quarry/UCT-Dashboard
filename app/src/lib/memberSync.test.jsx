// Lane X2 (2026-12-20): a change made on another device reaches this open page without a reload, and never over an
// edit of this page still on its way (lib/memberSync.js). A fake server answers the probe, the keyed read and the
// whole read; the cache is the real SWR global cache that usePreferences reads and writes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { cache as swrCache } from 'swr/_internal'
import usePreferences, { __resetRevisionStateForTests } from '../hooks/usePreferences'
import { startMemberSync, PROBE_URL } from './memberSync'
import { REMOTE_FOCUS_EVENT } from './remoteFocus'
import { setDeskHidden, __resetDeskVisibility } from './deskVisibility'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'
import { FLAGGED_OWNER_KEY, readFlagged } from '../hooks/flaggedStore'

let server            // the account's preferences on the server
let probe             // what the version probe answers next
let flagged           // the account's flags on the server
let postGate          // resolves the in-flight POST (null = answer at once)
let calls
function json(body, status = 200) { return { ok: status < 400, status, json: async () => body, headers: { get: () => null } } }

beforeEach(() => {
  swrCache.delete('/api/auth/preferences')
  __resetRevisionStateForTests()
  __resetPrefsSessionForTests()
  publishPrefsUser('m1')
  localStorage.clear()
  server = { theme: 'oled', today_layout: '{"order":["a","b"]}', charts_workspace_groups: '{"A":"NVDA","B":"SPY"}' }
  probe = { v: 1, changed: [] }
  flagged = []
  postGate = null
  calls = []
  global.fetch = vi.fn(async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`)
    if (String(url).startsWith(PROBE_URL)) return json(probe)
    if (url === '/api/watchlists/flagged') return json({ items: flagged.map((sym) => ({ sym })) })
    if (String(url).startsWith('/api/auth/preferences?keys=')) {
      const keys = decodeURIComponent(String(url).split('keys=')[1]).split(',')
      return json(Object.fromEntries(keys.filter((k) => k in server).map((k) => [k, server[k]])))
    }
    if (url === '/api/auth/preferences' && init.method === 'POST') {
      const { key, value } = JSON.parse(init.body)
      if (postGate) await postGate
      server[key] = value
      return json({ ok: true })
    }
    if (url === '/api/auth/preferences') return json({ ...server })
    return json({}, 404)
  })
})
afterEach(() => { vi.restoreAllMocks(); __resetPrefsSessionForTests() })

async function loaded() {
  const hook = renderHook(() => usePreferences())
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return hook
}
const cached = (k) => swrCache.get('/api/auth/preferences')?.data?.[k]

describe('memberSync: another device changed something', () => {
  it('M1 a changed key lands in the cache from a KEYED read, never the whole preferences', async () => {
    const { result } = await loaded()
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await waitFor(() => expect(calls.some((c) => c.startsWith(`GET ${PROBE_URL}?at=`))).toBe(true))
    server.today_layout = '{"order":["b","a"]}'
    probe = { v: 2, changed: ['today_layout'], src: { today_layout: 'iphone' } }
    const before = calls.filter((c) => c === 'GET /api/auth/preferences').length
    await act(async () => { await stop.probe() })
    expect(result.current.prefs.today_layout).toBe('{"order":["b","a"]}')
    expect(calls).toContain('GET /api/auth/preferences?keys=today_layout')
    expect(calls.filter((c) => c === 'GET /api/auth/preferences').length).toBe(before)
    // the next probe asks only for what is newer than what it has
    await act(async () => { await stop.probe() })
    expect(calls.filter((c) => c.startsWith(`GET ${PROBE_URL}`)).pop()).toBe(`GET ${PROBE_URL}?since=2`)
    stop()
  })

  it('M2 a round is not landed while a write of this page is open, and the counter does not move', async () => {
    const { result } = await loaded()
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await act(async () => { await stop.probe() })
    let release
    postGate = new Promise((r) => { release = r })
    let pending
    act(() => { pending = result.current.setPref('theme', 'midnight') })   // this page's edit, on its way
    server.today_layout = '{"order":["z"]}'
    probe = { v: 5, changed: ['today_layout'] }
    await act(async () => { await stop.probe() })
    expect(cached('today_layout')).toBe('{"order":["a","b"]}')              // not landed
    expect(cached('theme')).toBe('midnight')                                 // the edit on screen
    await act(async () => { release(); await pending })
    await act(async () => { await stop.probe() })
    expect(calls.filter((c) => c.startsWith(`GET ${PROBE_URL}`)).pop()).toBe(`GET ${PROBE_URL}?since=1`)  // asked again
    expect(cached('today_layout')).toBe('{"order":["z"]}')
    expect(cached('theme')).toBe('midnight')
    stop()
  })

  it('M3 a key changed here while its re-read was on the wire keeps the value made here', async () => {
    const { result } = await loaded()
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await act(async () => { await stop.probe() })
    server.theme = 'light'
    probe = { v: 3, changed: ['theme'] }
    const realFetch = global.fetch
    global.fetch = vi.fn(async (url, init) => {
      if (String(url).startsWith('/api/auth/preferences?keys=')) {
        // this page's own change lands in the cache while the keyed read is out (already confirmed: no write open)
        const { mergeIntoPreferenceCache } = await import('../hooks/usePreferences')
        await mergeIntoPreferenceCache('theme', 'midnight')
      }
      return realFetch(url, init)
    })
    await act(async () => { await stop.probe() })
    expect(result.current.prefs.theme).toBe('midnight')
    stop()
  })

  it('M4 the linked symbol from another device is announced with WHO changed it; an equal value is not', async () => {
    await loaded()
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await act(async () => { await stop.probe() })
    const heard = []
    const on = (e) => heard.push(e.detail)
    window.addEventListener(REMOTE_FOCUS_EVENT, on)
    probe = { v: 2, changed: ['charts_workspace_groups'] }                  // our own write: same value
    await act(async () => { await stop.probe() })
    expect(heard).toEqual([])
    server.charts_workspace_groups = '{"A":"aapl","B":"SPY"}'
    probe = { v: 3, changed: ['charts_workspace_groups'], src: { charts_workspace_groups: 'iphone' } }
    await act(async () => { await stop.probe() })
    expect(heard).toEqual([{ sym: 'AAPL', src: 'iphone' }])
    window.removeEventListener(REMOTE_FOCUS_EVENT, on)
    stop()
  })

  it('M5 the account flags are read and laid under this device; a cache that is another account\'s is left alone', async () => {
    await loaded()
    localStorage.setItem(FLAGGED_OWNER_KEY, 'm1')
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await act(async () => { await stop.probe() })
    flagged = ['TSLA']
    probe = { v: 2, changed: ['@flagged'] }
    await act(async () => { await stop.probe() })
    expect(readFlagged()).toEqual(['TSLA'])
    localStorage.setItem(FLAGGED_OWNER_KEY, 'someone-else')
    flagged = ['TSLA', 'AMD']
    probe = { v: 3, changed: ['@flagged'] }
    await act(async () => { await stop.probe() })
    expect(readFlagged()).toEqual(['TSLA'])
    stop()
  })

  it('M6 a 404 (the kill switch) stops the page asking', async () => {
    await loaded()
    probe = null
    global.fetch.mockImplementation(async (url) => { calls.push(url); return json({}, 404) })
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await waitFor(() => expect(calls.filter((c) => String(c).startsWith(PROBE_URL)).length).toBe(1))
    await act(async () => { await stop.probe(); window.dispatchEvent(new Event('focus')) })
    expect(calls.filter((c) => String(c).startsWith(PROBE_URL)).length).toBe(1)
  })

  it('M8 the desktop desk coming back probes at once, even when the window\'s focus arrived first (refused while hidden)', async () => {
    await loaded()
    const probes = () => calls.filter((c) => String(c).includes(PROBE_URL)).length
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    try {
      await waitFor(() => expect(probes()).toBe(1))
      setDeskHidden(true)
      await new Promise((r) => setTimeout(r, 1600)) // past the 1.5 s gap
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(probes()).toBe(1) // the control: focus while the desk is still hidden is refused
      await act(async () => { setDeskHidden(false) })
      await waitFor(() => expect(probes()).toBe(2))
    } finally {
      stop()
      __resetDeskVisibility()
    }
  })

  it('M7 nothing lands before the page\'s own first read, and the counter waits for it', async () => {
    const stop = startMemberSync({ cache: swrCache, origin: Date.now() })
    await waitFor(() => expect(calls.some((c) => c.startsWith(`GET ${PROBE_URL}?at=`))).toBe(true))
    await act(async () => { await stop.probe() })                       // nothing changed: the counter is 1
    server.today_layout = '{"order":["late"]}'
    probe = { v: 4, changed: ['today_layout'] }
    await act(async () => { await stop.probe() })                       // the page has not read its preferences yet
    expect(calls.some((c) => c.startsWith('GET /api/auth/preferences?keys='))).toBe(false)
    await loaded()
    await act(async () => { await stop.probe() })
    const probes = calls.filter((c) => c.startsWith(`GET ${PROBE_URL}`))
    expect(probes.slice(-2)).toEqual([`GET ${PROBE_URL}?since=1`, `GET ${PROBE_URL}?since=1`])  // asked again, not skipped
    expect(calls).toContain('GET /api/auth/preferences?keys=today_layout')
    expect(cached('today_layout')).toBe('{"order":["late"]}')
    stop()
  })
})

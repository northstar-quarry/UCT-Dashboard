// Lane O2 rails (see the describe below). Harness: usePreferences.sessionAndSeries.test.jsx's.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'
import usePreferences, { __resetRevisionStateForTests, preferenceWritesOpen } from './usePreferences'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'

const GROUPS = 'charts_workspace_groups'
let server, posts, gets, getAnswers
function installFetch() {
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body); posts.push(body); server[body.key] = body.value
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
    }
    gets += 1
    const mode = getAnswers.length ? getAnswers.shift() : 'ok'
    if (mode === '502') return { ok: false, status: 502, headers: { get: () => null }, json: async () => ({}) }
    const snapshot = { ...server }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => snapshot }
  })
}
// The app's own arrangement: the GLOBAL SWR cache (App.jsx's SWRConfig sets no provider).
const gwrapper = ({ children }) => <SWRConfig value={{ dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
)
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }
async function advance(ms) {
  for (let t = 0; t < ms; t += 1000) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  }
}

beforeEach(async () => {
  __resetRevisionStateForTests(); __resetPrefsSessionForTests()
  await globalMutate(() => true, undefined, { revalidate: false })
  posts = []; gets = 0; getAnswers = []; installFetch()
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })


// Lane O2 (2026-12-20) — NO WRITE BEFORE THE FIRST READ. Every overwrite-the-account bug Lane M closed (#5557) went
// through `setPref` POSTing before the member's preferences had been read: a value built from defaults replaced the
// account's. The rule, at the one door (usePreferences `_heldWrites`):
//   H1 a setPref while the first read is in flight is not sent until it answers; the account's non-empty value stands
//   H2 a refused read: nothing is sent (fail closed), a re-read is scheduled, and the account's value still stands
//   H3 CONTROL: after a good read, a setPref is sent at once
//   H4 CONTROL: the account holds nothing for the key: the held write is sent once a read answers
//   H5 a write held for member A is never sent into member B's account
const SCAN = 'volume_scan_lists'
const flushH = flush
describe('Lane O2 — setPref never writes before the first read', () => {
  it('H1 the first read in flight: the write waits for it, and is not sent over the account\'s value', async () => {
    server = { [SCAN]: JSON.stringify(['ACCOUNT_LIST']) }
    let answer
    global.fetch = vi.fn(async (url, init) => {
      if (init && init.method === 'POST') { const b = JSON.parse(init.body); posts.push(b); server[b.key] = b.value; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) } }
      gets += 1
      await new Promise((r) => { answer = r })
      const snapshot = { ...server }
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => snapshot }
    })
    const { result } = renderHook(() => usePreferences(), { wrapper })
    await flushH()
    let p
    act(() => { p = result.current.setPref(SCAN, JSON.stringify(['DEFAULT_LIST'])) })
    await flushH()
    expect(posts).toHaveLength(0)
    await act(async () => { answer() })
    let r
    await act(async () => { r = await p })
    await flushH()
    expect(r).toBe(false)
    expect(posts).toHaveLength(0)
    expect(JSON.parse(server[SCAN])).toEqual(['ACCOUNT_LIST'])
    expect(JSON.parse(result.current.prefs[SCAN])).toEqual(['ACCOUNT_LIST'])
  })

  it('H2 a refused read: nothing sent, a re-read scheduled, and the account\'s value still stands', async () => {
    vi.useFakeTimers()
    server = { [SCAN]: JSON.stringify(['ACCOUNT_LIST']) }
    getAnswers = ['502']
    const { result } = renderHook(() => usePreferences(), { wrapper })
    await flushH()
    expect(result.current.readFailed).toBe(true)
    let r
    await act(async () => { r = await result.current.setPref(SCAN, JSON.stringify(['DEFAULT_LIST'])) })
    expect(r).toBe(false)
    expect(posts).toHaveLength(0)
    // the held write is unsaved work: a quiet reload (lib/quietReload.js) must not cut it
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
    const before = gets
    await advance(10000)
    await flushH()
    expect(gets, 'a re-read was scheduled').toBeGreaterThan(before)
    expect(posts).toHaveLength(0)
    expect(JSON.parse(server[SCAN])).toEqual(['ACCOUNT_LIST'])
    expect(JSON.parse(result.current.prefs[SCAN])).toEqual(['ACCOUNT_LIST'])
  })

  it('H3 CONTROL: after a good read a setPref is sent at once', async () => {
    server = { [SCAN]: JSON.stringify(['ACCOUNT_LIST']) }
    const { result } = renderHook(() => usePreferences(), { wrapper })
    await flushH()
    let r
    await act(async () => { r = await result.current.setPref(SCAN, JSON.stringify(['MEMBER_EDIT'])) })
    expect(r).toBe(true)
    expect(posts.map((p) => p.key)).toEqual([SCAN])
  })

  it('H4 CONTROL: the account holds nothing for the key: the held write is sent once a read answers', async () => {
    vi.useFakeTimers()
    server = {}
    getAnswers = ['502']
    const { result } = renderHook(() => usePreferences(), { wrapper })
    await flushH()
    await act(async () => { await result.current.setPref(SCAN, JSON.stringify(['FIRST_LIST'])) })
    expect(posts).toHaveLength(0)
    await advance(10000)
    await flushH()
    expect(posts.map((p) => [p.key, JSON.parse(p.value)])).toEqual([[SCAN, ['FIRST_LIST']]])
  })

  it('H5 a write held for member A is never sent into member B\'s account', async () => {
    vi.useFakeTimers()
    publishPrefsUser('user-a')
    server = {}
    getAnswers = Array(5).fill('502')
    const { result } = renderHook(() => usePreferences(), { wrapper: gwrapper })
    await flushH()
    await act(async () => { await result.current.setPref(SCAN, JSON.stringify(['A_HELD'])) })
    await act(async () => { publishPrefsUser('user-b') })
    getAnswers = []
    server = {}
    await advance(60000)
    await flushH()
    expect(JSON.stringify(posts)).not.toMatch(/A_HELD/)
  })
})

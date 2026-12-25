// Lane RC: recents that follow the member across devices (lib/searchRecentsSync.js).
import { render, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import {
  cleanRecents, mergeRecents, readServerRecents, syncRecentsNow, SearchRecentsSync,
  SEARCH_RECENTS_KEY, SEARCH_RECENTS_MAX, RECENTS_BASE_KEY, PREFS_KEY,
  __resetRecentsSyncForTests, __setRecentsSyncContextForTests,
} from './searchRecentsSync'
import { listRecents, pushRecent, clearRecents, RECENTS_KEY } from '../pages/charts/mobile/mobileRecents'
import usePreferences, { PREFS_URL, resetPreferencesState } from '../hooks/usePreferences'

const base = () => { const r = localStorage.getItem(RECENTS_BASE_KEY); return r == null ? null : JSON.parse(r) }
const setLocal = (list) => localStorage.setItem(RECENTS_KEY, JSON.stringify(list))

/** A fake of what a mounted SearchRecentsSync hands the module: a server value and setPrefMerged. */
function fakeServer(initial, { ok = true } = {}) {
  const s = { raw: initial === undefined ? undefined : JSON.stringify(initial), posts: [], ok }
  s.ctx = {
    ready: true,
    readPrefs: () => (s.raw === undefined ? {} : { [SEARCH_RECENTS_KEY]: s.raw }),
    onRecents: vi.fn(),
    setPrefMerged: vi.fn(async (key, updater) => {
      const cur = s.raw === undefined ? undefined : JSON.parse(s.raw)
      const next = updater(cur)
      if (next === undefined) return undefined
      s.posts.push({ key, value: next })
      if (!s.ok) return undefined         // setPrefMerged's failure path resolves undefined after reverting
      s.raw = JSON.stringify(next)
      return { ok: true }
    }),
  }
  return s
}

beforeEach(() => { localStorage.clear(); __resetRecentsSyncForTests(); resetPreferencesState() })
afterEach(() => { cleanup(); vi.useRealTimers(); __resetRecentsSyncForTests() })

describe('the list rules (pure)', () => {
  test('a clean list: symbols only, no repeats, capped; anything but a list is unreadable', () => {
    expect(cleanRecents(['AAPL', 'aapl', 'AAPL', 7, '', 'BRK.B', 'ECON:USCPI', '$IDX:X', 'A B', '^VIX'])).toEqual(['AAPL', 'BRK.B', '^VIX'])
    expect(cleanRecents(Array.from({ length: 30 }, (_, i) => `T${i}`))).toHaveLength(SEARCH_RECENTS_MAX)
    expect(cleanRecents({ a: 1 })).toBeNull()
    expect(readServerRecents(undefined)).toEqual([])
    expect(readServerRecents('')).toEqual([])
    expect(readServerRecents('{"a":1}')).toBeNull()
    expect(readServerRecents('["NVDA"]')).toEqual(['NVDA'])
  })

  test('the SWR key read is the one usePreferences fills', () => {
    expect(PREFS_KEY).toBe(PREFS_URL)
  })

  test('the local list keeps as many as the server does', () => {
    for (let i = 0; i < 25; i += 1) pushRecent(`T${i}`)
    expect(listRecents()).toHaveLength(SEARCH_RECENTS_MAX)
  })

  test('first sync on a device: the union, the server order first', () => {
    expect(mergeRecents(['NVDA', 'AAPL'], ['TSLA', 'AAPL'], null)).toEqual(['NVDA', 'AAPL', 'TSLA'])
    const many = Array.from({ length: 20 }, (_, i) => `S${i}`)
    expect(mergeRecents(many, ['TSLA'], null)).toEqual(many)
  })

  test('nothing done here since the base: the server wins, a Clear on another device included', () => {
    expect(mergeRecents(['MSFT', 'NVDA', 'AAPL'], ['NVDA', 'AAPL'], ['NVDA', 'AAPL'])).toEqual(['MSFT', 'NVDA', 'AAPL'])
    expect(mergeRecents([], ['NVDA', 'AAPL'], ['NVDA', 'AAPL'])).toEqual([])
  })

  test('picks made here since the base go in front of what the server holds', () => {
    // a new symbol, and a re-pick of one already on the list
    expect(mergeRecents(['MSFT', 'NVDA', 'AAPL'], ['TSLA', 'NVDA', 'AAPL'], ['NVDA', 'AAPL'])).toEqual(['TSLA', 'MSFT', 'NVDA', 'AAPL'])
    expect(mergeRecents(['NVDA', 'AAPL', 'AMD'], ['AMD', 'NVDA', 'AAPL'], ['NVDA', 'AAPL', 'AMD'])).toEqual(['AMD', 'NVDA', 'AAPL'])
    // a new pick, then a re-pick of the old head: both are picks
    expect(mergeRecents(['NVDA', 'AAPL'], ['NVDA', 'TSLA', 'AAPL'], ['NVDA', 'AAPL'])).toEqual(['NVDA', 'TSLA', 'AAPL'])
  })

  test('a Clear here takes away what was agreed, never what another device added since', () => {
    expect(mergeRecents(['MSFT', 'NVDA', 'AAPL'], [], ['NVDA', 'AAPL'])).toEqual(['MSFT'])
    expect(mergeRecents(['NVDA', 'AAPL'], ['TSLA'], ['NVDA', 'AAPL'])).toEqual(['TSLA'])
  })
})

describe('a sync run', () => {
  test('first sign-in on a device: local and server are merged, written once, and the base recorded', async () => {
    setLocal(['TSLA', 'AAPL'])
    const s = fakeServer(['NVDA', 'AAPL'])
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(s.posts).toEqual([{ key: SEARCH_RECENTS_KEY, value: ['NVDA', 'AAPL', 'TSLA'] }])
    expect(listRecents()).toEqual(['NVDA', 'AAPL', 'TSLA'])
    expect(s.ctx.onRecents).toHaveBeenCalledWith(['NVDA', 'AAPL', 'TSLA'])
    expect(base()).toEqual(['NVDA', 'AAPL', 'TSLA'])
    // in step now: the next run sends nothing
    await syncRecentsNow()
    expect(s.posts).toHaveLength(1)
  })

  test('a list the server already holds is taken without a write', async () => {
    const s = fakeServer(['NVDA'])
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(s.posts).toEqual([])
    expect(listRecents()).toEqual(['NVDA'])
    expect(base()).toEqual(['NVDA'])
  })

  test('a pick, then a Clear: each written through; the Clear empties the server too', async () => {
    const s = fakeServer(['NVDA'])
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    pushRecent('AMD')
    await syncRecentsNow()
    expect(JSON.parse(s.raw)).toEqual(['AMD', 'NVDA'])
    clearRecents()
    await syncRecentsNow()
    expect(JSON.parse(s.raw)).toEqual([])
    expect(listRecents()).toEqual([])
    expect(base()).toEqual([])
  })

  test('offline: the pick stays here, the base does not move, and it is sent again later', async () => {
    const s = fakeServer(['NVDA'])
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    s.ok = false
    pushRecent('AMD')
    await syncRecentsNow()
    expect(listRecents()).toEqual(['AMD', 'NVDA'])
    expect(base()).toEqual(['NVDA'])
    await syncRecentsNow()                 // waits for a pick, an open or `online`: no retry loop
    expect(s.posts).toHaveLength(1)
    // back online (the component clears the hold): the same pick goes up
    s.ok = true
    __resetRecentsSyncForTests()
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(JSON.parse(s.raw)).toEqual(['AMD', 'NVDA'])
    expect(base()).toEqual(['AMD', 'NVDA'])
  })

  test('a stored value that is not a list is never saved over, and the local list is left alone', async () => {
    setLocal(['TSLA'])
    const s = fakeServer(undefined)
    s.raw = '{"not":"a list"}'
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(s.ctx.setPrefMerged).not.toHaveBeenCalled()
    expect(listRecents()).toEqual(['TSLA'])
    expect(base()).toBeNull()
  })

  test('nothing runs while the cache holds no preferences, or with no writer (a suite that mocks usePreferences)', async () => {
    setLocal(['TSLA'])
    const s = fakeServer([])
    s.ctx.readPrefs = () => undefined
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(s.ctx.setPrefMerged).not.toHaveBeenCalled()
    __setRecentsSyncContextForTests({ ...fakeServer([]).ctx, setPrefMerged: undefined })
    expect(() => syncRecentsNow()).not.toThrow()
    expect(base()).toBeNull()
  })

  test('nothing runs before the preferences are read', async () => {
    setLocal(['TSLA'])
    const s = fakeServer([])
    s.ctx.ready = false
    __setRecentsSyncContextForTests(s.ctx)
    await syncRecentsNow()
    expect(s.ctx.setPrefMerged).not.toHaveBeenCalled()
    expect(base()).toBeNull()
  })
})

describe('SearchRecentsSync (mounted)', () => {
  test('mounting costs no request: it reads the preferences the app shell already read', async () => {
    const answer = { [SEARCH_RECENTS_KEY]: '["AAPL","NVDA"]' }
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: () => Promise.resolve(answer) }))
    const cache = new Map()
    // the app shell's own reader, which reads the preferences once
    function Shell() { usePreferences(); return null }
    const tree = (sync) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <Shell />
        {sync}
      </SWRConfig>
    )
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { rerender } = render(tree(null))
    await waitFor(() => expect(cache.get(PREFS_URL)?.data?.[SEARCH_RECENTS_KEY]).toBe('["AAPL","NVDA"]'))
    // past the preferences' 5-minute dedupe window: an ordinary reader mounting now WOULD read again
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000)
    const reads = global.fetch.mock.calls.length
    const onRecents = vi.fn()
    rerender(tree(<SearchRecentsSync recents={[]} onRecents={onRecents} />))
    await waitFor(() => expect(listRecents()).toEqual(['AAPL', 'NVDA']))
    expect(onRecents).toHaveBeenCalledWith(['AAPL', 'NVDA'])
    await vi.advanceTimersByTimeAsync(100)
    expect(global.fetch.mock.calls.length).toBe(reads)

    // a pick closes the surface in the same render that stores it: the write still leaves, after it is gone
    pushRecent('AMD')
    rerender(tree(null))
    await vi.advanceTimersByTimeAsync(2000)
    const posts = global.fetch.mock.calls.filter(([u, o]) => String(u) === PREFS_URL && o?.method === 'POST')
    expect(posts.map(([, o]) => JSON.parse(o.body))).toEqual([{ key: SEARCH_RECENTS_KEY, value: '["AMD","AAPL","NVDA"]' }])
  })
})

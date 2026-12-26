// useWhatsNew (Release 6 spec B6, C3, D4): the three states, what counts as unread, and the one write that clears it.
// The member's preferences are the real hook's (hooks/usePreferences.js), answered by a fetch stand-in, so the write
// measured here is the request the browser would send.
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetRevisionStateForTests } from '../../hooks/usePreferences'
import { __resetPrefsSessionForTests } from '../../lib/prefsSession'
import useWhatsNew, { WHATS_NEW_KEY } from './useWhatsNew'

const NEWS = {
  latest: '2026-12-21',
  weeks: [
    { week: '2026-12-14', label: 'Week of December 14', groups: [{ key: 'fixed', label: 'Fixed', items: [{ line: 'The watchlist keeps its order.', credit: false }] }] },
    {
      week: '2026-12-21', label: 'Week of December 21',
      groups: [
        { key: 'fixed', label: 'Fixed', items: [{ line: 'The earnings date no longer shows a day early.', credit: true }] },
        { key: 'new', label: 'New', items: [{ line: 'Send a report from Discord with /report.', credit: false }] },
        { key: 'improved', label: 'Improved', items: [] },
      ],
    },
  ],
}
const PREFS_URL = '/api/auth/preferences'
const ok = (json) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => json })
const refused = (status) => ({ ok: false, status, headers: { get: () => null }, json: async () => ({}) })

let server, posts, gets, newsAnswer, prefsAnswer
function installFetch() {
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push({ url: u, body })
      server[body.key] = body.value
      return ok({ ok: true })
    }
    gets.push(u)
    if (u === WHATS_NEW_KEY) return newsAnswer()
    if (u === PREFS_URL) return prefsAnswer()
    return ok({})
  })
}
const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
)
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }
const seenPosts = () => posts.filter((p) => p.body.key === 'whats_new_seen')
const newsGets = () => gets.filter((u) => u === WHATS_NEW_KEY).length

beforeEach(async () => {
  __resetRevisionStateForTests(); __resetPrefsSessionForTests()
  await globalMutate(() => true, undefined, { revalidate: false })
  server = {}; posts = []; gets = []
  newsAnswer = () => ok(NEWS)
  prefsAnswer = () => ok({ ...server })
  installFetch()
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the three states', () => {
  it('loading until the weeks answer, then ready with the weeks newest first and empty groups left out', async () => {
    let answer
    newsAnswer = () => new Promise((r) => { answer = () => r(ok(NEWS)) })
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    expect(result.current.state).toBe('loading')
    expect(result.current.weeks).toEqual([])
    expect(result.current.latest).toBeNull()
    expect(result.current.unread).toBe(false)
    await flush()
    expect(result.current.state).toBe('loading')
    await act(async () => { answer() })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    expect(result.current.latest).toBe('2026-12-21')
    expect(result.current.weeks.map((w) => w.week)).toEqual(['2026-12-21', '2026-12-14'])
    expect(result.current.weeks[0].groups.map((g) => g.key)).toEqual(['new', 'fixed'])
    expect(gets).toContain('/api/auth/whats-new')
  })

  it('failed when the read is refused; retry reads again and shows the grey lines meanwhile', async () => {
    newsAnswer = () => refused(500)
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('failed'))
    expect(result.current.weeks).toEqual([])
    expect(result.current.unread).toBe(false)
    const before = newsGets()
    let answer
    newsAnswer = () => new Promise((r) => { answer = () => r(ok(NEWS)) })
    act(() => { result.current.retry() })
    await waitFor(() => expect(result.current.state).toBe('loading'))
    expect(newsGets()).toBe(before + 1)
    await act(async () => { answer() })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    expect(result.current.weeks).toHaveLength(2)
  })

  it('failed when the network drops, too', async () => {
    newsAnswer = () => Promise.reject(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('failed'))
  })

  it('ready with nothing published: no weeks, no latest, nothing unread', async () => {
    newsAnswer = () => ok({ latest: null, weeks: [] })
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.weeks).toEqual([])
    expect(result.current.latest).toBeNull()
    expect(result.current.unread).toBe(false)
  })

  it('not asked for (nobody signed in): nothing is read at all', async () => {
    const { result } = renderHook(() => useWhatsNew(false), { wrapper })
    await flush()
    expect(gets).toEqual([])
    expect(result.current.unread).toBe(false)
    expect(result.current.markSeen()).toBe(false)
    expect(posts).toEqual([])
  })
})

describe('unread: the newest published week is newer than the one the member last opened', () => {
  it.each([
    ['never opened one', undefined, true],
    ['opened an older week', '2026-12-14', true],
    ['opened this one', '2026-12-21', false],
    ['opened a newer one (a week since unpublished)', '2026-12-28', false],
    ['a stored value that is not a week', 'yes', true],
  ])('%s: %s', async (_name, seen, unread) => {
    if (seen !== undefined) server.whats_new_seen = seen
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.unread).toBe(unread)
  })

  it('is not claimed before the member\'s preferences have been read (no dot that flashes and goes)', async () => {
    server.whats_new_seen = '2026-12-21'
    let answerPrefs
    prefsAnswer = () => new Promise((r) => { answerPrefs = () => r(ok({ ...server })) })
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.unread).toBe(false)             // the weeks are in, the preferences are not
    expect(result.current.markSeen()).toBe(false)
    await act(async () => { answerPrefs() })
    await flush()
    expect(result.current.unread).toBe(false)             // and the member had opened it
    expect(posts).toEqual([])
  })

  it('CONTROL: the same wait, for a member who has not opened it: unread once the preferences are in', async () => {
    let answerPrefs
    prefsAnswer = () => new Promise((r) => { answerPrefs = () => r(ok({ ...server })) })
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.unread).toBe(false)
    await act(async () => { answerPrefs() })
    await waitFor(() => expect(result.current.unread).toBe(true))
  })

  it('is not claimed when the preferences could not be read', async () => {
    prefsAnswer = () => refused(502)
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.unread).toBe(false)
    expect(result.current.markSeen()).toBe(false)
    expect(posts).toEqual([])
  })
})

describe('markSeen', () => {
  it('stores the newest week as opened: one write of whats_new_seen, and the row is no longer unread', async () => {
    server.whats_new_seen = '2026-12-14'
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.unread).toBe(true))
    let wrote
    await act(async () => { wrote = result.current.markSeen() })
    await flush()
    expect(wrote).toBe(true)
    expect(seenPosts()).toHaveLength(1)
    expect(seenPosts()[0].url).toBe('/api/auth/preferences')
    expect(seenPosts()[0].body.key).toBe('whats_new_seen')
    expect(seenPosts()[0].body.value).toBe('2026-12-21')
    expect(result.current.unread).toBe(false)
    expect(server.whats_new_seen).toBe('2026-12-21')
  })

  it('writes once, however often it is called', async () => {
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.unread).toBe(true))
    const first = result.current.markSeen               // the callback a slow caller may still hold
    await act(async () => { first(); first(); result.current.markSeen() })
    await flush()
    await act(async () => { first(); result.current.markSeen() })
    await flush()
    expect(seenPosts()).toHaveLength(1)
    expect(posts).toHaveLength(1)                         // and nothing else is written
  })

  it('writes nothing when nothing is unread', async () => {
    server.whats_new_seen = '2026-12-21'
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    await flush()
    expect(result.current.unread).toBe(false)
    let wrote
    await act(async () => { wrote = result.current.markSeen() })
    await flush()
    expect(wrote).toBe(false)
    expect(posts).toEqual([])
  })

  it('writes nothing while the weeks are still loading or failed to load', async () => {
    newsAnswer = () => refused(503)
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('failed'))
    await act(async () => { result.current.markSeen() })
    await flush()
    expect(posts).toEqual([])
  })
})

describe('it never polls', () => {
  it('one read for a mounted menu: no timer and no refocus read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(result.current.state).toBe('ready'))
    expect(newsGets()).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000) })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    await flush()
    expect(newsGets()).toBe(1)
  })

  it('the next opening of the menu reads again', async () => {
    const first = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(first.result.current.state).toBe('ready'))
    first.unmount()
    const again = renderHook(() => useWhatsNew(), { wrapper })
    await waitFor(() => expect(again.result.current.state).toBe('ready'))
    expect(newsGets()).toBe(2)
  })
})

// A timed request goes on after answers that failed: with SWR itself, so a new version of it that stops elsewhere shows here.
import { act, renderHook } from '@testing-library/react'
import useSWR, { SWRConfig, mutate } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createKeepAsking } from './keepAsking'
import { shouldRetryOnErrorAppWide } from './swrRetry'

const SEC = 1000, MIN = 60 * SEC
const { cache, onErrorRetry } = SWRConfig.defaultValue
const refused = status => { throw Object.assign(new Error(`answered ${status}`), { status }) }
const nothing = () => { throw new TypeError('Failed to fetch') }
const pass = ms => act(() => vi.advanceTimersByTimeAsync(ms))
let n = 0

/** One part of a page with a timer of its own: what it shows, and how often its route was asked. `beside`: another part, shown
 *  first, reads the same route without a timer. */
function part({ every = MIN, options = {}, rule = true, random = () => 0, beside = false, answer = () => 'old', key = `/api/part-${++n}` } = {}) {
  const it = { key, answer, asked: 0, seen: true, shown: () => hook.result.current }
  const isVisible = () => it.seen
  const keep = createKeepAsking({ ask: k => { mutate(k) }, read: k => cache.get(k), quick: onErrorRetry, isVisible, random })
  const app = { revalidateOnFocus: false, dedupingInterval: 8 * SEC, errorRetryCount: 3, shouldRetryOnError: shouldRetryOnErrorAppWide, isVisible, ...(rule ? keep : {}) }
  const ask = async () => { it.asked++; return it.answer() }
  const hook = renderHook(() => { useSWR(beside ? key : null, ask); const { data } = useSWR(key, ask, { refreshInterval: every, ...options }); return data },
    { wrapper: ({ children }) => <SWRConfig value={app}>{children}</SWRConfig> })
  it.leave = hook.unmount
  return it
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) }) // SWR's quick tries: 10, 20 and 40 s apart
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('five minutes without an answer', () => {
  const outage = async it => {
    await pass(0)
    expect([it.asked, it.shown()]).toEqual([1, 'old'])
    it.answer = nothing
    await pass(5 * MIN)
    expect(it.shown()).toBe('old')
    it.answer = () => 'new'
  }
  test('SWR alone never asks again: the reason for all this', async () => {
    const it = part({ rule: false })
    await outage(it)
    const asked = it.asked
    await pass(60 * MIN)
    expect([it.asked - asked, it.shown()]).toEqual([0, 'old'])
  })
  test('the new numbers are there within a minute and a half, and the timer goes on', async () => {
    const it = part({ random: () => 0.99 })
    await outage(it)
    await pass(90 * SEC)
    expect(it.shown()).toBe('new')
    const asked = it.asked
    await pass(10 * MIN)
    expect(it.asked - asked).toBe(10)
    it.answer = nothing                  // a later failure has its quick tries again
    for (const n = it.asked; it.asked === n;) await pass(SEC)
    it.answer = () => 'newer'
    await pass(10 * SEC)
    expect(it.shown()).toBe('newer')
  })
  test('so are those of a route that a part without a timer reads too, and asked last', async () => {
    const it = part({ beside: true })
    await pass(MIN)                      // its own timer
    it.answer = nothing
    mutate(it.key)                       // as after a save, or when a restart is over: the first reader asks, the one without a timer
    await pass(5 * MIN)
    it.answer = () => 'new'
    await pass(MIN)
    expect(it.shown()).toBe('new')
  })
  test('so are those of a part that wanted no quick tries', async () => {
    const it = part({ options: { shouldRetryOnError: false } })
    await outage(it)
    await pass(MIN)
    expect(it.shown()).toBe('new')
  })
})

test('one failure that a quick try mends leaves everything as it was', async () => {
  const it = part({ random: () => 0.5 })
  await pass(0)
  it.answer = nothing
  await pass(MIN)
  it.answer = () => 'new'
  await pass(10 * SEC)
  expect(it.shown()).toBe('new')
  it.asked = 0
  await pass(10 * MIN)
  expect(it.asked).toBe(10)
})

describe('while nothing answers', () => {
  test('three quick tries, then one a minute', async () => {
    const it = part({ every: 10 * SEC })
    await pass(0)
    it.answer = nothing; it.asked = 0
    await pass(10 * SEC)                 // its own timer: the first that fails
    expect(it.asked).toBe(1)
    await pass(10 * MIN + SEC)
    expect(it.asked).toBe(1 + 3 + 10)
  })
  test.each([['a number', 5 * MIN, 0], ['told from its data', d => (d ? 5 * MIN : 10 * SEC), 10 * SEC]])('a part slower than that keeps its own pace: %s', async (_, every, start) => {
    const it = part({ every })
    await pass(start)
    it.answer = nothing; it.asked = 0
    await pass(5 * MIN)                  // its own timer
    expect(it.asked).toBe(1)
    await pass(4 * MIN)                  // the quick tries
    expect(it.asked).toBe(4)
    await pass(MIN)
    expect(it.asked).toBe(5)
  })
  test('two pages do not ask in the same second', async () => {
    const a = part({ options: { shouldRetryOnError: false }, random: () => 0 }), b = part({ options: { shouldRetryOnError: false }, random: () => 0.9 })
    await pass(0)
    for (const it of [a, b]) it.answer = nothing
    await pass(MIN)
    a.asked = b.asked = 0
    await pass(MIN)
    expect([a.asked, b.asked]).toEqual([1, 0])
    await pass(27 * SEC)
    expect([a.asked, b.asked]).toEqual([1, 1])
  })
  test.each([
    ['a refusal', () => refused(403), false], ['a refusal in words only', () => { throw new Error('403') }, false], ['a route that is not there, in words only', () => { throw new Error('alerts 404') }, false],
    ['a server that is starting', () => refused(503), true], ['the same in words only', () => { throw new Error('/api/bars?days=400 answered 503') }, true], ['too many at once', () => refused(429), true], ['no network', nothing, true],
  ])('%s: is it asked again?', async (_, answer, again) => {
    const it = part({ options: { shouldRetryOnError: false } })
    await pass(0)
    it.answer = answer; it.asked = 0
    await pass(60 * MIN)
    if (again) expect(it.asked).toBeGreaterThan(50)
    else expect(it.asked).toBe(1)
  })
  test('nothing is asked where nobody looks, and it is asked once somebody does', async () => {
    const it = part({ options: { shouldRetryOnError: false } })
    await pass(0)
    it.answer = nothing
    await pass(MIN)
    it.seen = false; it.asked = 0
    await pass(30 * MIN)
    expect(it.asked).toBe(0)
    it.seen = true; it.answer = () => 'new'
    await pass(MIN)
    expect([it.asked, it.shown()]).toEqual([1, 'new'])
  })
  test('but the alert feed is, in the desktop app: Windows shows what goes off while it is in the tray, whoever got the error', async () => {
    const asked = async (it) => {
      await pass(0)
      it.answer = nothing
      await pass(MIN)                      // its own timer, still seen: an error
      it.seen = false; it.asked = 0
      await pass(10 * MIN)
      return it.asked
    }
    const feed = () => part({ key: ['/api/alerts?limit=20', `tray-${++n}`], options: { shouldRetryOnError: false } })
    expect(await asked(feed())).toBe(0)    // a browser tab: as everything else
    window.uctDesktop = { bridgeVersion: 1, capabilities: [] }
    try {
      const it = feed()
      expect(await asked(it)).toBe(10)
      it.answer = () => 'new'
      await pass(MIN)
      expect(it.shown()).toBe('new')
      expect(await asked(part({ options: { shouldRetryOnError: false } }))).toBe(0)
    } finally { delete window.uctDesktop }
  })
  test.each([401, 403, 404])('the alert feed is asked again even after a refusal (%s); nothing else of its address is', async code => {
    const feed = part({ key: ['/api/alerts?limit=20', `member-${code}`] }), other = part({ key: ['/api/alerts/health', `member-${code}`] })
    await pass(0)
    for (const it of [feed, other]) { it.answer = () => refused(code); it.asked = 0 }
    await pass(MIN)
    expect([feed.asked, other.asked]).toEqual([1, 1])              // each one's own timer: refused
    for (const it of [feed, other]) it.answer = () => 'new'
    await pass(5 * MIN)
    expect([feed.shown(), other.shown()]).toEqual(['new', 'old'])
    expect([feed.asked, other.asked]).toEqual([1 + 5, 1])
  })
  test('a part that has gone, and one without a timer, are left alone', async () => {
    const gone = part(), once = part({ every: 0 })
    await pass(0)
    gone.answer = nothing
    await pass(MIN)
    gone.leave(); gone.asked = 0
    await pass(60 * MIN)
    expect(gone.asked).toBe(0)
    expect(once.asked).toBe(1)
    const never = part({ every: 0, answer: nothing })
    await pass(60 * MIN)
    expect(never.asked).toBe(1 + 3)
  })
})

test('the site uses it, and still tells the restart watcher what failed', async () => {
  const { SWR_CONFIG } = await import('../App')
  const { appServerGap } = await import('./serverGap')
  const said = vi.spyOn(appServerGap(), 'report')
  let answer = () => 'old'
  const { result } = renderHook(() => { const { data } = useSWR('/api/part-of-the-site', async () => answer(), { refreshInterval: MIN }); return data },
    { wrapper: ({ children }) => <SWRConfig value={SWR_CONFIG}>{children}</SWRConfig> })
  await pass(0)
  answer = () => refused(500)
  await pass(5 * MIN)
  expect(said).toHaveBeenCalledWith(500)
  answer = () => 'new'
  await pass(90 * SEC)
  expect(result.current).toBe('new')
}, 60_000)

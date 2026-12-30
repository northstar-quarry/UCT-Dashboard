import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  requestNoteLinkTarget, subscribeNoteLinkTargets, invalidateNoteLinkTarget, noteLinkTargetUnread, RETRY_MS,
  _resetNoteLinkTargetsBatchForTests,
} from './noteLinkTargetsBatch'

beforeEach(() => {
  _resetNoteLinkTargetsBatchForTests()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
})

function jsonResponse(body) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
}

describe('noteLinkTargetsBatch', () => {
  it('returns undefined (loading) on first request for an id', () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: {} }))
    expect(requestNoteLinkTarget('n1')).toBeUndefined()
  })

  it('batches multiple ids requested within the window into ONE fetch call', async () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: {
      n1: { title: 'One', status: 'active' },
      n2: { title: 'Two', status: 'active' },
    } }))
    requestNoteLinkTarget('n1')
    requestNoteLinkTarget('n2')
    requestNoteLinkTarget('n1') // duplicate -- still one entry in the batch

    await vi.runAllTimersAsync()

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    const url = globalThis.fetch.mock.calls[0][0]
    expect(url).toContain('n1')
    expect(url).toContain('n2')
  })

  it('resolves to the fetched title/status after the batch completes', async () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: { n1: { title: 'Thesis', status: 'active' } } }))
    const listener = vi.fn()
    subscribeNoteLinkTargets(listener)
    requestNoteLinkTarget('n1')

    await vi.runAllTimersAsync()

    expect(listener).toHaveBeenCalled()
    expect(requestNoteLinkTarget('n1')).toEqual({ title: 'Thesis', status: 'active' })
  })

  it('resolves to null (unavailable) for an id the server omits from targets', async () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: {} }))
    requestNoteLinkTarget('ghost')
    await vi.runAllTimersAsync()
    expect(requestNoteLinkTarget('ghost')).toBeNull()
  })

  // It was kept as "no such note": one server restart, and every link of an open note read "Note unavailable" until a reload.
  it.each([
    ['the request never got an answer', () => Promise.reject(new Error('network down'))],
    ['the server answered with a fault', () => Promise.resolve({ ok: false, status: 502 })],
  ])('%s: the note is not called gone, and is asked for again by itself', async (_, fails) => {
    globalThis.fetch = vi.fn(fails)
    const told = vi.fn()
    subscribeNoteLinkTargets(told)
    requestNoteLinkTarget('n1')
    await vi.advanceTimersByTimeAsync(50)
    expect(told).toHaveBeenCalledTimes(1)
    expect(requestNoteLinkTarget('n1')).toBeUndefined()
    expect(noteLinkTargetUnread('n1')).toBe(true)
    await vi.advanceTimersByTimeAsync(RETRY_MS[0] - 100)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)           // drawing the link again asks for nothing: its own timer does
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: { n1: { title: 'One', status: 'active' } } }))
    await vi.advanceTimersByTimeAsync(200)
    expect(requestNoteLinkTarget('n1')).toEqual({ title: 'One', status: 'active' })
    expect(noteLinkTargetUnread('n1')).toBe(false)
  })

  it('waits longer after each failure, and stops once no link is on screen', async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('network down')))
    const leave = subscribeNoteLinkTargets(() => requestNoteLinkTarget('n1'))     // a link on screen draws itself again when told
    requestNoteLinkTarget('n1')
    await vi.advanceTimersByTimeAsync(60)
    for (const [i, ms] of [...RETRY_MS, RETRY_MS.at(-1)].entries()) {
      await vi.advanceTimersByTimeAsync(ms + 60)
      expect(globalThis.fetch).toHaveBeenCalledTimes(i + 2)
    }
    leave()
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS.at(-1))
    expect(globalThis.fetch).toHaveBeenCalledTimes(RETRY_MS.length + 2)
    requestNoteLinkTarget('n1')                             // the note is opened again: asked at once
    await vi.advanceTimersByTimeAsync(60)
    expect(globalThis.fetch).toHaveBeenCalledTimes(RETRY_MS.length + 3)
  })

  it('a cached result never re-fetches', async () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: { n1: { title: 'One', status: 'active' } } }))
    requestNoteLinkTarget('n1')
    await vi.runAllTimersAsync()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    requestNoteLinkTarget('n1')
    await vi.runAllTimersAsync()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1) // still one -- served from cache
  })

  it('a second, later batch (new ids after the first flushed) fires a second fetch', async () => {
    globalThis.fetch = vi.fn(() => jsonResponse({ targets: { n1: { title: 'One', status: 'active' } } }))
    requestNoteLinkTarget('n1')
    await vi.runAllTimersAsync()

    requestNoteLinkTarget('n2')
    await vi.runAllTimersAsync()

    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('ignores a falsy id without queuing anything', () => {
    globalThis.fetch = vi.fn()
    expect(requestNoteLinkTarget(null)).toBeNull()
    expect(requestNoteLinkTarget('')).toBeNull()
  })

  it('invalidate evicts a cached id so the next request re-fetches fresh', async () => {
    globalThis.fetch = vi.fn()
      .mockImplementationOnce(() => jsonResponse({ targets: { n1: { title: 'Old Title', status: 'active' } } }))
      .mockImplementationOnce(() => jsonResponse({ targets: { n1: { title: 'New Title', status: 'active' } } }))
    requestNoteLinkTarget('n1')
    await vi.runAllTimersAsync()
    expect(requestNoteLinkTarget('n1')).toEqual({ title: 'Old Title', status: 'active' })

    const listener = vi.fn()
    subscribeNoteLinkTargets(listener)
    invalidateNoteLinkTarget('n1')
    expect(listener).toHaveBeenCalled() // mounted consumers re-render and re-request

    expect(requestNoteLinkTarget('n1')).toBeUndefined() // cache miss again
    await vi.runAllTimersAsync()
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(requestNoteLinkTarget('n1')).toEqual({ title: 'New Title', status: 'active' })
  })

  it('invalidate on an id never cached is a no-op (no spurious notify)', () => {
    const listener = vi.fn()
    subscribeNoteLinkTargets(listener)
    invalidateNoteLinkTarget('never-seen')
    expect(listener).not.toHaveBeenCalled()
  })

  it('invalidate ignores a falsy id', () => {
    const listener = vi.fn()
    subscribeNoteLinkTargets(listener)
    invalidateNoteLinkTarget(null)
    invalidateNoteLinkTarget('')
    expect(listener).not.toHaveBeenCalled()
  })
})

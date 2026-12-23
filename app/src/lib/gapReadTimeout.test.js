// A read's own give-up timer waits through a deploy gap (lib/gapReadTimeout.js, 2026-12-23 Lane CT): measured, two
// reads the front door was holding ended after ~10.6 s because the page's 10 s timer aborted them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { armGapReadTimeout, probeFrontGap, noteFrontGap, gapKnown, isFrontGapResponse, GAP_READ_CEILING_MS,
  GAP_SEEN_WINDOW_MS, GAP_PROBE_LEAD_MS, __resetGapReadTimeoutForTests } from './gapReadTimeout'
import { __resetServerGapForTests } from './serverGap'

const res = (status, headers = {}) => new Response(`s${status}`, { status, headers })

beforeEach(() => { __resetGapReadTimeoutForTests(); __resetServerGapForTests(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const opts = (extra = {}) => ({ known: () => false, probe: async () => false, isOffline: () => false, ...extra })

describe('armGapReadTimeout', () => {
  it('no gap: fires at exactly timeoutMs, as a plain setTimeout did (a normal failure is not slowed)', async () => {
    const fn = vi.fn()
    const probe = vi.fn(async () => false)
    armGapReadTimeout(fn, 10_000, opts({ probe }))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(fn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledTimes(1)        // asked once, ahead of the deadline
  })

  it('no gap and a probe that never answers: still fires at exactly timeoutMs', async () => {
    const fn = vi.fn()
    armGapReadTimeout(fn, 10_000, opts({ probe: () => new Promise(() => {}) }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a gap already known (a front-door gap answer seen): waits past timeoutMs, gives up at the ceiling', async () => {
    const fn = vi.fn()
    const probe = vi.fn(async () => false)
    noteFrontGap(Date.now())
    armGapReadTimeout(fn, 10_000, { probe, isOffline: () => false })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(GAP_READ_CEILING_MS - 10_000 - 1)
    expect(fn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(probe).not.toHaveBeenCalled()          // nothing to ask: the gap was already known
  })

  it('the health probe says the door answers for web: the read waits through the gap', async () => {
    const fn = vi.fn()
    armGapReadTimeout(fn, 10_000, opts({ probe: async () => true }))
    await vi.advanceTimersByTimeAsync(10_000 + 15_000)
    expect(fn).not.toHaveBeenCalled()
  })

  it('the probe is sent GAP_PROBE_LEAD_MS before the deadline, and only for a read still out then', async () => {
    const probe = vi.fn(async () => false)
    const cancel = armGapReadTimeout(() => {}, 10_000, opts({ probe }))
    await vi.advanceTimersByTimeAsync(10_000 - GAP_PROBE_LEAD_MS - 1)
    expect(probe).not.toHaveBeenCalled()
    cancel()                                      // the answer arrived: no probe, no fire
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probe).not.toHaveBeenCalled()
  })

  it('a write (idempotent: false) is never extended and never probes', async () => {
    const fn = vi.fn()
    const probe = vi.fn(async () => true)
    noteFrontGap(Date.now())
    armGapReadTimeout(fn, 10_000, { idempotent: false, probe, isOffline: () => false })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(probe).not.toHaveBeenCalled()
  })

  it('offline: fires at timeoutMs even with a gap known (the member\'s network, not a deploy)', async () => {
    const fn = vi.fn()
    noteFrontGap(Date.now())
    armGapReadTimeout(fn, 10_000, { isOffline: () => true, probe: async () => true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('cancel() after the deadline was extended: never fires', async () => {
    const fn = vi.fn()
    noteFrontGap(Date.now())
    const cancel = armGapReadTimeout(fn, 10_000, { isOffline: () => false })
    await vi.advanceTimersByTimeAsync(12_000)
    cancel()
    await vi.advanceTimersByTimeAsync(GAP_READ_CEILING_MS)
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('gap signals', () => {
  it('a noted front gap is known for GAP_SEEN_WINDOW_MS, then forgotten', () => {
    noteFrontGap(1_000)
    expect(gapKnown(1_000 + GAP_SEEN_WINDOW_MS - 1)).toBe(true)
    expect(gapKnown(1_000 + GAP_SEEN_WINDOW_MS)).toBe(false)
  })

  it('isFrontGapResponse: the door\'s 502 + X-Front-Gap only', () => {
    expect(isFrontGapResponse(res(502, { 'X-Front-Gap': '1', 'Retry-After': '2' }))).toBe(true)
    expect(isFrontGapResponse(res(502, { 'X-UCT-App': '1' }))).toBe(false)
    expect(isFrontGapResponse(res(503, { 'X-Front-Gap': '1' }))).toBe(false)
    expect(isFrontGapResponse(res(200))).toBe(false)
  })

  it('probeFrontGap: the door\'s gap answer = gap (and noted); the app answering or a failure = no gap', async () => {
    vi.useRealTimers()
    const seen = []
    const f = (r) => vi.fn(async (url, init) => { seen.push([url, init]); if (r instanceof Error) throw r; return r })
    expect(await probeFrontGap({ fetchImpl: f(res(502, { 'X-Front-Gap': '1' })), isOffline: () => false })).toBe(true)
    expect(gapKnown()).toBe(true)
    __resetGapReadTimeoutForTests()
    expect(await probeFrontGap({ fetchImpl: f(res(502, { 'X-UCT-App': '1' })), isOffline: () => false })).toBe(false)
    expect(await probeFrontGap({ fetchImpl: f(res(200, { 'X-UCT-App': '1' })), isOffline: () => false })).toBe(false)
    expect(await probeFrontGap({ fetchImpl: f(new TypeError('Failed to fetch')), isOffline: () => false })).toBe(false)
    expect(gapKnown()).toBe(false)
    // it opts out of the ride-through, which would otherwise hold the probe for 45 s
    expect(seen[0][0]).toBe('/api/health')
    expect(seen[0][1].deployRetry).toBe(false)
  })

  it('probeFrontGap: a health ask that never answers (and ignores its signal) is given up, never hangs', async () => {
    const p = probeFrontGap({ fetchImpl: () => new Promise(() => {}), isOffline: () => false, timeoutMs: 2_000 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await p).toBe(false)
  })
})

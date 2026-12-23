// The SPA's deploy ride-through (lib/deployRetryFetch.js): one rail per class (review of #3169: offline, jitter,
// one probe per page, 504, opt-out, the bars path).
import { describe, it, expect, vi } from 'vitest'
import { makeRetryFetch, shouldRetryResponse, isRetryable, installDeployRetryFetch, DEPLOY_BUDGET_MS,
  NETWORK_BUDGET_MS, MAX_ATTEMPTS, CLIENT_BACKOFF_MS, OPT_OUT_HEADER, RETRY_AFTER_CAP_MS, RETRY_AFTER_JITTER_MS,
  frontGapRetryAfterMs } from './deployRetryFetch'
import { FRONT_GAP_AT_KEY, gapKnown, __resetGapReadTimeoutForTests } from './gapReadTimeout'

const ORIGIN = 'https://uctintelligence.com'
const res = (status, headers = {}) => new Response(`s${status}`, { status, headers })

function scripted(...answers) {
  const calls = []
  const base = vi.fn(async (input, init) => {
    calls.push([input, init])
    if (calls.length > 80) throw new Error('runaway retry loop')
    const a = answers.length > 1 ? answers.shift() : answers[0]
    if (a instanceof Error) throw a
    return typeof a === 'number' ? res(a) : a
  })
  return { base, calls }
}
function clock() {
  let t = 0
  const sleeps = []
  return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms }, sleeps }
}
const make = (base, extra = {}) => makeRetryFetch(base, { origin: ORIGIN, ...clock(), ...extra })

describe('deployRetryFetch', () => {
  it('a GET answered 502 / 503 during a deploy resolves later with the good answer', async () => {
    const { base, calls } = scripted(502, 503, 502, res(200))
    const r = await make(base)(`${ORIGIN}/api/auth/me`)
    expect(r.status).toBe(200)
    expect(calls.length).toBe(4)
  })

  it('504 is NOT retried (often a real slow endpoint the app already had)', async () => {
    const { base, calls } = scripted(504, res(200))
    expect((await make(base)('/api/x')).status).toBe(504)
    expect(calls.length).toBe(1)
  })

  it('offline: no retry at all, the failure reaches the caller at once', async () => {
    const { base, calls } = scripted(new TypeError('Failed to fetch'), res(200))
    await expect(make(base, { isOffline: () => true })('/api/x')).rejects.toThrow('Failed to fetch')
    expect(calls.length).toBe(1)
    const s2 = scripted(502, res(200))
    expect((await make(s2.base, { isOffline: () => true })('/api/x')).status).toBe(502)
    expect(s2.calls.length).toBe(1)
  })

  it('going offline MID-ride (navigator.onLine turns false) stops the next retry', async () => {
    let off = false
    const { base, calls } = scripted(502)
    const sleep = async () => { off = true }
    const r = await makeRetryFetch(base, { origin: ORIGIN, sleep, now: () => 0, random: () => 0,
      isOffline: () => off })('/api/x')
    expect(r.status).toBe(502)
    expect(calls.length).toBe(2)
  })

  it('a request that STARTS while the probe is out waits for it and asks once, after it', async () => {
    let up = false
    const log = []
    const base = vi.fn(async (u) => { log.push([u, up]); return up ? res(200) : res(502) })
    let release
    const gate = new Promise((r) => { release = r })
    let first = true
    const sleep = async () => { if (first) { first = false; await gate } up = true }
    const f = makeRetryFetch(base, { origin: ORIGIN, sleep, now: () => 0, random: () => 0 })
    const pa = f('/api/a')
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    const pb = f('/api/b')                               // the probe (/api/a) is out, waiting
    await new Promise((r) => setTimeout(r, 0))
    expect(log.filter(([u]) => u === '/api/b').length).toBe(0)
    release()
    expect((await pa).status).toBe(200)
    expect((await pb).status).toBe(200)
    expect(log.filter(([u]) => u === '/api/b')).toEqual([['/api/b', true]])
  })

  it('an `offline` event during the wait ends the ride at once', async () => {
    let fire = null
    const offline = { on: (fn) => { fire = fn }, off: () => { fire = null } }
    const { base, calls } = scripted(502, res(200))
    const f = makeRetryFetch(base, { origin: ORIGIN, offline,
      sleep: () => new Promise((r) => setTimeout(r, 10000)), random: () => 0.5 })
    const p = f('/api/x')
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(fire).toBeTypeOf('function')
    fire()
    expect((await p).status).toBe(502)
    expect(calls.length).toBe(1)
  })

  it('a network failure gets the SHORT budget, a 502 the long one', async () => {
    const c1 = clock()
    const s1 = scripted(new TypeError('Failed to fetch'))
    await expect(makeRetryFetch(s1.base, { origin: ORIGIN, ...c1, random: () => 0.99 })('/api/x')).rejects.toThrow()
    expect(c1.now()).toBeLessThanOrEqual(NETWORK_BUDGET_MS)
    const c2 = clock()
    const s2 = scripted(502)
    await makeRetryFetch(s2.base, { origin: ORIGIN, ...c2, random: () => 0.99, maxAttempts: 1000 })('/api/x')
    expect(c2.now()).toBeGreaterThan(NETWORK_BUDGET_MS)
    expect(c2.now()).toBeLessThanOrEqual(DEPLOY_BUDGET_MS)
  })

  it('full jitter: every delay lies in [0, the backoff step)', async () => {
    const c = clock()
    const seq = [0.0, 0.5, 0.999, 0.25, 0.75]
    let i = 0
    const s = scripted(502)
    await makeRetryFetch(s.base, { origin: ORIGIN, ...c, random: () => seq[i++ % seq.length] })('/api/x')
    expect(c.sleeps.length).toBeGreaterThan(2)
    c.sleeps.forEach((ms, k) => {
      const step = CLIENT_BACKOFF_MS[Math.min(k, CLIENT_BACKOFF_MS.length - 1)]
      expect(ms).toBeGreaterThanOrEqual(0)
      expect(ms).toBeLessThan(step)
    })
    expect(new Set(c.sleeps).size).toBeGreaterThan(1)
  })

  it('the attempt cap ends a long ride', async () => {
    const s = scripted(502)
    await makeRetryFetch(s.base, { origin: ORIGIN, ...clock(), random: () => 0 })('/api/x')
    expect(s.calls.length).toBe(MAX_ATTEMPTS)
  })

  it('N requests failing together coalesce into ONE probe; the rest wait and try once', async () => {
    let up = false
    const calls = []
    const base = vi.fn(async (u) => { calls.push(u); return up ? res(200) : res(502) })
    let tick = 0
    const sleep = async () => { tick += 1; if (tick === 3) up = true; await new Promise((r) => setTimeout(r, 0)) }
    const f = makeRetryFetch(base, { origin: ORIGIN, sleep, now: () => 0, random: () => 0 })
    const rs = await Promise.all(['/api/a', '/api/b', '/api/c', '/api/d', '/api/e'].map((u) => f(u)))
    expect(rs.every((r) => r.status === 200)).toBe(true)
    // the probe asked /api/a until up (1 + 3 retries); the others asked once before it, once after it
    const others = calls.filter((u) => u !== '/api/a').length
    expect(others).toBeLessThanOrEqual(8)
    expect(calls.filter((u) => u === '/api/a').length).toBe(4)
  })

  it('NOT retried: the app\'s deliberate 503 (Retry-After / X-Bars-Shed) and an answer the edge already rode out', async () => {
    for (const r0 of [res(503, { 'Retry-After': '2' }), res(503, { 'X-Bars-Shed': 'warming' }),
      res(502, { 'X-Site-Edge-Retry': '9' })]) {
      const { base, calls } = scripted(r0, res(200))
      expect((await make(base)('/api/x')).status).toBe(r0.status)
      expect(calls.length).toBe(1)
    }
  })

  it('NOT retried: POST / DELETE, cross-origin, streams, SSE, the bars data path', async () => {
    const cases = [
      ['/api/auth/login', { method: 'POST', body: '{}' }],
      ['/api/x', { method: 'DELETE' }],
      ['https://other.example.com/api/x', undefined],
      ['/api/stream/prices?tickers=SPY', undefined],
      ['/api/x', { headers: { Accept: 'text/event-stream' } }],
      ['/api/bars/SPY?tf=D', undefined], ['/api/bars-history/SPY?tf=D', undefined],
      ['/api/hist/SPY/D/1', undefined], ['/api/seed/x', undefined],
    ]
    for (const [u, init] of cases) {
      const { base, calls } = scripted(502, res(200))
      const r = await make(base)(u, init)
      expect(r.status).toBe(502)
      expect(calls.length).toBe(1)
    }
  })

  it('an opt-out request is not retried, and its marker never reaches the server', async () => {
    const s1 = scripted(502, res(200))
    expect((await make(s1.base)('/api/x', { headers: { [OPT_OUT_HEADER]: '1', 'X-Keep': 'y' } })).status).toBe(502)
    expect(s1.calls.length).toBe(1)
    const sent = new Headers(s1.calls[0][1].headers)
    expect(sent.has(OPT_OUT_HEADER)).toBe(false)
    expect(sent.get('X-Keep')).toBe('y')
    const s2 = scripted(502, res(200))
    expect((await make(s2.base)('/api/x', { deployRetry: false })).status).toBe(502)
    expect(s2.calls.length).toBe(1)
    expect('deployRetry' in s2.calls[0][1]).toBe(false)
  })

  it('an APP-stamped 502 / 503 (X-UCT-App) is not retried and starts no probe: another GET meanwhile is not held', async () => {
    for (const status of [502, 503]) {
      const log = []
      const base = vi.fn(async (u) => {
        log.push(u)
        if (u === '/api/broker/sync') return res(status, { 'X-UCT-App': '1' })
        return res(200)
      })
      const f = makeRetryFetch(base, { origin: ORIGIN, ...clock() })
      const [a, b] = await Promise.all([f('/api/broker/sync'), f('/api/watchlists')])
      expect(a.status).toBe(status)
      expect(b.status).toBe(200)
      expect(log.filter((u) => u === '/api/broker/sync').length).toBe(1)
      expect(log.filter((u) => u === '/api/watchlists').length).toBe(1)
    }
  })

  it('an aborted WAITER rejects AbortError at once and never sends', async () => {
    let up = false
    const log = []
    const base = vi.fn(async (u) => { log.push(u); return up ? res(200) : res(502) })
    let release
    const gate = new Promise((r) => { release = r })
    let first = true
    const sleep = async () => { if (first) { first = false; await gate } up = true }
    const f = makeRetryFetch(base, { origin: ORIGIN, sleep, now: () => 0, random: () => 0 })
    const pa = f('/api/a')
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    const ac = new AbortController()
    const pb = f('/api/b', { signal: ac.signal })     // waits on the probe
    await new Promise((r) => setTimeout(r, 0))
    ac.abort()
    await expect(pb).rejects.toMatchObject({ name: 'AbortError' })
    release()
    expect((await pa).status).toBe(200)
    expect(log.filter((u) => u === '/api/b').length).toBe(0)
  })

  it('NOT retried: app 4xx / 500 answers', async () => {
    for (const s of [401, 404, 429, 500]) {
      const { base, calls } = scripted(s, res(200))
      expect((await make(base)('/api/x')).status).toBe(s)
      expect(calls.length).toBe(1)
    }
  })

  it('an abort during the wait ends it at once', async () => {
    const ac = new AbortController()
    let n = 0
    const base = vi.fn(async () => { n += 1; if (n === 1) setTimeout(() => ac.abort(), 0); return res(502) })
    const f = makeRetryFetch(base, { origin: ORIGIN, sleep: () => new Promise((r) => setTimeout(r, 50)), random: () => 0.5 })
    await expect(f('/api/x', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(n).toBe(1)
  })

  it('emits a quiet active/inactive pair while the probe waits, and nothing for a first-time answer', async () => {
    const seen = []
    const { base } = scripted(502, res(200))
    await make(base, { emit: (d) => seen.push(d.active) })('/api/x')
    expect(seen).toEqual([true, false])
    const seen2 = []
    const { base: b2 } = scripted(res(200))
    await make(b2, { emit: (d) => seen2.push(d.active) })('/api/x')
    expect(seen2).toEqual([])
  })

  it('the kill switch passes everything straight through', async () => {
    const { base, calls } = scripted(502, res(200))
    expect((await make(base, { disabled: () => true })('/api/x')).status).toBe(502)
    expect(calls.length).toBe(1)
  })

  it('installs once on window.fetch, offline-aware', () => {
    const win = { fetch: vi.fn(), location: { origin: ORIGIN }, dispatchEvent: () => {},
      localStorage: { getItem: () => null }, navigator: { onLine: true }, addEventListener: () => {},
      removeEventListener: () => {} }
    installDeployRetryFetch(win)
    const first = win.fetch
    installDeployRetryFetch(win)
    expect(win.fetch).toBe(first)
    expect(first.__uctDeployRetry).toBe(true)
  })

  it('the classifiers', () => {
    expect(shouldRetryResponse(res(502))).toBe(true)
    expect(shouldRetryResponse(res(504))).toBe(false)
    expect(isRetryable({ method: 'GET', url: new URL('/api/x', ORIGIN), accept: '', signal: null }, ORIGIN)).toBe(true)
  })

  // (2026-12-23, Lane CT) the front door's gap 502 says when to ask again, and every gap answer is reported so a read's
  // own give-up timer (lib/gapReadTimeout.js) knows a deploy is in progress.
  it('the front door\'s gap 502 + Retry-After: the next try waits that long (plus a little jitter), capped', async () => {
    const gap = (ra) => res(502, { 'X-Front-Gap': '1', 'Retry-After': ra })
    const c = clock()
    const { base, calls } = scripted(gap('2'), res(200))
    const r = await makeRetryFetch(base, { origin: ORIGIN, ...c, random: () => 0 })('/api/x')
    expect(r.status).toBe(200)
    expect(calls.length).toBe(2)
    expect(c.sleeps).toEqual([2000])              // not the first jitter step's [0, 400)
    const c2 = clock()
    const s2 = scripted(gap('600'), res(200))
    await makeRetryFetch(s2.base, { origin: ORIGIN, ...c2, random: () => 0.5 })('/api/x')
    expect(c2.sleeps).toEqual([RETRY_AFTER_CAP_MS + RETRY_AFTER_JITTER_MS / 2])
    expect(frontGapRetryAfterMs(res(502, { 'Retry-After': '2' }))).toBe(0)        // not the door's: no delay named
    expect(frontGapRetryAfterMs(res(503, { 'X-Front-Gap': '1', 'Retry-After': '2' }))).toBe(0)
  })

  it('every same-origin gap answer is reported, on a path it does not retry too (bars fail fast through the door)', async () => {
    const onFrontGap = vi.fn()
    const gap = res(502, { 'X-Front-Gap': '1', 'Retry-After': '2' })
    const { base } = scripted(gap)
    const r = await make(base, { onFrontGap })('/api/bars?sym=SPY')
    expect(r.status).toBe(502)
    expect(onFrontGap).toHaveBeenCalledTimes(1)
    const s2 = scripted(res(502, { 'X-UCT-App': '1' }), res(200))
    await make(s2.base, { onFrontGap })('/api/x')                                   // the app's own 502: not a gap
    expect(onFrontGap).toHaveBeenCalledTimes(1)
    const s3 = scripted(res(502, { 'X-Front-Gap': '1' }))
    await make(s3.base, { onFrontGap })('https://other.example.com/api/x')          // another origin's answer: ignored
    expect(onFrontGap).toHaveBeenCalledTimes(1)
  })

  it('the installed wrapper writes a gap answer where lib/gapReadTimeout.js reads it (the two names agree)', async () => {
    __resetGapReadTimeoutForTests()
    const gap = res(502, { 'X-Front-Gap': '1', 'Retry-After': '2' })
    const win = { fetch: vi.fn(async () => gap), location: { origin: ORIGIN }, dispatchEvent: () => {},
      localStorage: { getItem: () => null }, navigator: { onLine: true }, addEventListener: () => {},
      removeEventListener: () => {} }
    installDeployRetryFetch(win)
    await win.fetch('/api/bars?sym=SPY')
    expect(typeof win[FRONT_GAP_AT_KEY]).toBe('number')
    expect(gapKnown()).toBe(false)                         // not yet: the fake window is not globalThis
    globalThis[FRONT_GAP_AT_KEY] = win[FRONT_GAP_AT_KEY]
    expect(gapKnown()).toBe(true)
    __resetGapReadTimeoutForTests()
  })
})

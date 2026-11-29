// The SPA's deploy ride-through (lib/deployRetryFetch.js): one rail per class.
import { describe, it, expect, vi } from 'vitest'
import { makeRetryFetch, shouldRetryResponse, isRetryable, installDeployRetryFetch, CLIENT_RETRY_BUDGET_MS } from './deployRetryFetch'

const ORIGIN = 'https://uctintelligence.com'
const res = (status, headers = {}) => new Response(status === 204 ? null : `s${status}`, { status, headers })

function scripted(...answers) {
  const calls = []
  const base = vi.fn(async (input, init) => {
    calls.push([input, init])
    if (calls.length > 60) throw new Error('runaway retry loop')
    const a = answers.length > 1 ? answers.shift() : answers[0]
    if (a instanceof Error) throw a
    return typeof a === 'number' ? res(a) : a
  })
  return { base, calls }
}
function clock() {
  let t = 0
  return { now: () => t, sleep: async (ms) => { t += ms } }
}
const make = (base, extra = {}) => makeRetryFetch(base, { origin: ORIGIN, ...clock(), ...extra })

describe('deployRetryFetch', () => {
  it('a GET answered 502 / 503 / 504 during a deploy resolves later with the good answer', async () => {
    const { base, calls } = scripted(502, 503, 504, res(200))
    const r = await make(base)(`${ORIGIN}/api/auth/me`)
    expect(r.status).toBe(200)
    expect(calls.length).toBe(4)
  })

  it('a network failure (TypeError) is retried too', async () => {
    const { base } = scripted(new TypeError('Failed to fetch'), res(200))
    expect((await make(base)('/api/watchlists')).status).toBe(200)
  })

  it('the budget ends it: the last answer is returned (callers keep their own transient handling)', async () => {
    const c = clock()
    const { base, calls } = scripted(502)
    const r = await makeRetryFetch(base, { origin: ORIGIN, ...c })('/api/x')
    expect(r.status).toBe(502)
    expect(c.now()).toBeLessThanOrEqual(CLIENT_RETRY_BUDGET_MS)
    expect(calls.length).toBeGreaterThan(4)
    expect(calls.length).toBeLessThan(60)
  })

  it('NOT retried: the app\'s deliberate 503 (Retry-After / X-Bars-Shed) and an answer the edge already rode out', async () => {
    for (const r0 of [res(503, { 'Retry-After': '2' }), res(503, { 'X-Bars-Shed': 'warming' }),
      res(502, { 'X-Site-Edge-Retry': '9' })]) {
      const { base, calls } = scripted(r0, res(200))
      expect((await make(base)('/api/x')).status).toBe(r0.status)
      expect(calls.length).toBe(1)
    }
  })

  it('NOT retried: POST / PUT / DELETE, cross-origin, streams, SSE', async () => {
    const cases = [
      ['/api/auth/login', { method: 'POST', body: '{}' }],
      ['/api/x', { method: 'DELETE' }],
      ['https://other.example.com/api/x', undefined],
      ['/api/stream/prices?tickers=SPY', undefined],
      ['/api/x', { headers: { Accept: 'text/event-stream' } }],
    ]
    for (const [u, init] of cases) {
      const { base, calls } = scripted(502, res(200))
      const r = await make(base)(u, init)
      expect(r.status).toBe(502)
      expect(calls.length).toBe(1)
    }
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
    const f = makeRetryFetch(base, { origin: ORIGIN, sleep: (ms) => new Promise((r) => setTimeout(r, 50)) })
    await expect(f('/api/x', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(n).toBe(1)
  })

  it('emits a quiet active/inactive pair while it waits, and nothing for a first-time answer', async () => {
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
    const r = await make(base, { disabled: () => true })('/api/x')
    expect(r.status).toBe(502)
    expect(calls.length).toBe(1)
  })

  it('installs once on window.fetch', () => {
    const win = { fetch: vi.fn(), location: { origin: ORIGIN }, dispatchEvent: () => {}, localStorage: { getItem: () => null } }
    installDeployRetryFetch(win)
    const first = win.fetch
    installDeployRetryFetch(win)
    expect(win.fetch).toBe(first)
    expect(first.__uctDeployRetry).toBe(true)
  })

  it('the classifiers', () => {
    expect(shouldRetryResponse(res(504))).toBe(true)
    expect(shouldRetryResponse(res(200))).toBe(false)
    expect(isRetryable({ method: 'GET', url: new URL('/api/x', ORIGIN), accept: '', signal: null }, ORIGIN)).toBe(true)
  })
})

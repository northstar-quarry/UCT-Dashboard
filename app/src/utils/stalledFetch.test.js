// A fetch that gives up only on silence (utils/stalledFetch).
//   SF1 no headers for a minute: given up, the request cancelled, and the error is not an abort's
//   SF2 headers, then no more body for a minute: the same
//   SF3 CONTROL a slow answer still coming is never given up, however long it takes in all; its bytes, status and headers whole
//   SF4 CONTROL the caller's own cancel is an abort, at once; a plain answer with no readable body is handed back as it is
//   SF5 nothing is left running after any of them
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { stalledFetch, STALL_MS } from './stalledFetch'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const settled = (p) => { const o = { state: 'waiting' }; p.then((v) => { o.state = 'done'; o.v = v }, (e) => { o.state = 'failed'; o.e = e }); return o }
const go = (ms) => vi.advanceTimersByTimeAsync(ms)

/** a server under the test's hand: `answer()` sends the headers, `send(text)` a piece of the body, `close()` ends it */
function server() {
  const s = { cancelled: false, signal: null }
  s.doFetch = vi.fn((url, init) => new Promise((resolve, reject) => {
    s.signal = init.signal
    let ctl
    const body = new ReadableStream({ start(c) { ctl = c }, cancel() { s.cancelled = true } })
    const die = () => { const e = init.signal.reason ?? new DOMException('aborted', 'AbortError'); reject(e); try { ctl.error(e) } catch { /* closed */ } }
    if (init.signal.aborted) return die()
    init.signal.addEventListener('abort', die)
    s.answer = () => resolve(new Response(body, { status: 206, headers: { 'x-piece': 'head', age: '7' } }))
    s.send = (t) => ctl.enqueue(new TextEncoder().encode(t))
    s.close = () => ctl.close()
  }))
  return s
}

describe('stalledFetch', () => {
  it('SF1 no headers for a minute: given up, and not as an abort', async () => {
    const s = server()
    const r = settled(stalledFetch('/api/x?a=1', undefined, { doFetch: s.doFetch }))
    await go(STALL_MS - 1)
    expect(r.state).toBe('waiting')
    await go(2)
    expect(r.state).toBe('failed')
    expect([r.e.name, r.e.stalled]).toEqual(['StalledError', true])
    expect(s.signal.aborted, 'the request is cancelled').toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('SF2 the body stops for a minute: given up', async () => {
    const s = server()
    const p = stalledFetch('/api/x', undefined, { doFetch: s.doFetch })
    s.answer()
    const r = settled((await p).text())
    s.send('half')
    await go(STALL_MS - 1)
    expect(r.state).toBe('waiting')
    await go(2)
    expect([r.state, r.e?.name]).toEqual(['failed', 'StalledError'])
    expect(s.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('SF3 CONTROL a slow answer still coming is never given up', async () => {
    const s = server()
    const p = settled(stalledFetch('/api/x', undefined, { doFetch: s.doFetch }))
    await go(STALL_MS - 5000)
    s.answer()
    await go(0)
    const res = p.v
    expect([res.status, res.headers.get('x-piece'), res.headers.get('age')]).toEqual([206, 'head', '7'])
    const r = settled(res.text())
    for (let i = 0; i < 10; i++) { await go(STALL_MS - 5000); s.send(`p${i} `) }   // nine minutes in all
    s.close()
    await go(0)
    expect([r.state, r.v]).toEqual(['done', 'p0 p1 p2 p3 p4 p5 p6 p7 p8 p9 '])
    expect(s.signal.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('SF4 CONTROL the caller\u0027s own cancel is an abort, before and during the body', async () => {
    const s = server(), c = new AbortController()
    const r = settled(stalledFetch('/api/x', { signal: c.signal }, { doFetch: s.doFetch }))
    await go(100)
    c.abort()
    await go(0)
    expect([r.state, r.e?.name]).toEqual(['failed', 'AbortError'])
    const s2 = server(), c2 = new AbortController()
    const p2 = stalledFetch('/api/x', { signal: c2.signal }, { doFetch: s2.doFetch })
    s2.answer()
    const r2 = settled((await p2).text())
    s2.send('half')
    await go(100)
    c2.abort()
    await go(0)
    expect([r2.state, r2.e?.name]).toEqual(['failed', 'AbortError'])
    const gone = new AbortController(); gone.abort()
    const r3 = settled(stalledFetch('/api/x', { signal: gone.signal }, { doFetch: server().doFetch }))
    await go(0)
    expect([r3.state, r3.e?.name]).toEqual(['failed', 'AbortError'])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('SF4 CONTROL an answer with no readable body is handed back as it is; a failed fetch fails as it did', async () => {
    const plain = { ok: true, status: 200, json: async () => ({ a: 1 }) }
    expect(await stalledFetch('/api/x', undefined, { doFetch: async () => plain })).toBe(plain)
    const none = new Response(null, { status: 204 })
    expect(await stalledFetch('/api/x', undefined, { doFetch: async () => none })).toBe(none)
    await expect(stalledFetch('/api/x', undefined, { doFetch: async () => { throw new TypeError('network') } })).rejects.toThrow('network')
    expect(vi.getTimerCount()).toBe(0)
  })
})

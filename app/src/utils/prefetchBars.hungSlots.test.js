// ⛔ (2026-12-10) TWO HUNG BACKGROUND READS STOPPED EVERY BACKGROUND WARM UNTIL A RELOAD: the lane has two slots, freed only
// when their request settled. Now each gives up after a minute of silence (utils/stalledFetch), its slot goes to the next
// waiter, and the next ask for the same URL is sent again.
//   HS1 the lane: two hung reads, a third waits; a minute on it goes, and the hung URL asked again is a new request
//   HS2 CONTROL not before the minute; a chart's own request (visible) goes at once all along, and is never given up by this
//   HS3 the warm queue (prefetchBars): hung jobs give way, and every symbol is asked for in the end
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { STALL_MS } from './stalledFetch'

let lane
const pending = []
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
beforeEach(async () => {
  vi.useFakeTimers()
  pending.length = 0
  localStorage.setItem('barspack.version', 'test')
  globalThis.fetch = vi.fn((url, opts) => new Promise((resolve, reject) => {
    pending.push({ url: String(url), opts, resolve: (body) => resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, clone() { return this } }) })
    opts?.signal?.addEventListener?.('abort', () => reject(opts.signal.reason ?? new DOMException('aborted', 'AbortError')))
  }))
  vi.resetModules()
  lane = await import('./prefetchBars')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })
const urls = () => pending.map((p) => p.url)

describe('two hung background reads', () => {
  it('HS1 a minute of silence frees their slots; the next ask is sent again', async () => {
    const failed = []
    for (const u of ['/x/a', '/x/b']) lane.barsLaneRequest(u, { priority: 'urgent' }).catch((e) => failed.push(e.name))
    await flush()
    lane.barsLaneRequest('/x/c', { priority: 'background' }).catch(() => {})
    await vi.advanceTimersByTimeAsync(STALL_MS - 100)
    expect(urls(), 'both slots are held').toEqual(['/x/a', '/x/b'])
    await vi.advanceTimersByTimeAsync(200)
    expect(failed).toEqual(['StalledError', 'StalledError'])
    expect(urls()).toEqual(['/x/a', '/x/b', '/x/c'])
    const again = lane.barsLaneRequest('/x/a', { priority: 'urgent' })
    await flush()
    expect(urls()).toEqual(['/x/a', '/x/b', '/x/c', '/x/a'])
    pending[3].resolve({ bars: [1] })
    expect((await again).bars).toEqual([1])
  })
  it('HS2 CONTROL a chart\u0027s own request goes at once, and is not given up', async () => {
    for (const u of ['/x/a', '/x/b']) lane.barsLaneRequest(u, { priority: 'urgent' }).catch(() => {})
    await flush()
    let state = 'waiting'
    const p = lane.barsLaneRequest('/x/v', { priority: 'visible' }).then((v) => { state = 'done'; return v }, (e) => { state = e.name })
    await flush()
    expect(urls()).toEqual(['/x/a', '/x/b', '/x/v'])
    await vi.advanceTimersByTimeAsync(STALL_MS * 3)
    expect(state).toBe('waiting')
    pending[2].resolve({ bars: [2] })
    expect((await p).bars).toEqual([2])
  })
  it('HS3 the warm queue: a hung job frees its slot too', async () => {
    const syms = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH']
    const askedFor = () => new Set(urls().map((u) => /^\/api\/bars\/(\w+)/.exec(u)?.[1]).filter(Boolean))   // (each name is looked up too)
    lane.prefetchBars(syms, '5')
    await vi.advanceTimersByTimeAsync(STALL_MS - 5000)
    const held = askedFor().size
    expect(held, 'NON-VACUITY: the two slots are held').toBe(2)
    await vi.advanceTimersByTimeAsync(STALL_MS * 8)
    expect(askedFor()).toEqual(new Set(syms))
  })
})

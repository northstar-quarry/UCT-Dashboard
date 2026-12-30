// (2026-12-28, the design-7 cloud A/A rows) A DATED WINDOW THE DATE BOX JUST READ IS NOT READ AGAIN WHEN THE CHART OPENS IT.
// 601 of 756 intraday date jumps read their window twice: the read-ahead landed it as the date was typed, and the chart's
// first subscription asked it again, an 8,000-row lake read decoded and merged in front of the paint.
//   W1 read ahead, then opened: one read, and the chart is answered at once with the same rows
//   W2 read ahead in another session: the chart reads its own; W3 fewer rows than the chart asks: read; W4 an old read-ahead: read
//   W5 an unfinished answer (`filling`): read; W6 the rows changed since: read; W7 the switch off: read
//   W8 opened while the read-ahead is on its way: that read, one in all
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, WINDOW_JUST_READ_MS, WINDOW_ONCE_KEY } from './network'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'

const NOW = Date.UTC(2026, 11, 10, 17, 0)
const key = keyOf({ sym: 'AAA', tf: '5', window: viewWindowOfDate('2026-09-15', '5') })
/** 04:00-20:00 New York, every 5 minutes, the 12 weekdays up to Sep 15 */
const ROWS = (() => {
  const out = []
  for (let d = Date.UTC(2026, 7, 31, 12); d <= Date.UTC(2026, 8, 15, 12); d += 86400000) {
    const day = new Date(d); if ([0, 6].includes(day.getUTCDay())) continue
    const m0 = etMidnightEpoch(day.toISOString().slice(0, 10))
    for (let t = m0 + 4 * 3600; t < m0 + 20 * 3600; t += 300) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
  }
  return out
})()

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear() })
afterEach(() => { vi.useRealTimers(); localStorage.clear() })

function world({ filling = false } = {}) {
  const urls = []
  // (no lake: every read is the origin's `to=`, one URL each)
  const request = vi.fn(async (url) => {
    urls.push(url)
    await new Promise((r) => setTimeout(r, 40))
    const bars = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'AAA', tf: '5', bars: ROWS.slice(-bars), ...(filling && urls.length === 1 ? { filling: true } : {}) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  registry.acquire(key)
  return { urls, registry, net }
}
const ahead = async (w, o = {}) => { const p = w.net.fetchOnce(key, { priority: 'background', warm: true, race: true, wanted: true, depth: 2000, session: 'eth', ...o }); await vi.advanceTimersByTimeAsync(100); await p }
const open = async (w, o = {}) => { const stop = w.net.start(key, { session: 'eth', priority: 'visible', depth: 2000, ...o }); await vi.advanceTimersByTimeAsync(300); return stop }

describe('a dated window just read answers the chart that opens it', () => {
  it('W1 read ahead, then opened: one read; answered at once, in its session, on the rows read', async () => {
    const w = world()
    await ahead(w)
    expect(w.urls.length, 'NON-VACUITY: it was read ahead').toBe(1)
    const rows = w.registry.peek(key).bars
    expect(rows.length).toBeGreaterThan(1500)
    const told = vi.fn()
    const stop = w.net.start(key, { session: 'eth', priority: 'visible', depth: 2000 })
    w.net.subscribeAnswered(key, told)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.net.answered(key)).toBe(true)
    expect(w.net.answeredIn(key, 'eth')).toBe(true)
    expect(told).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.urls.length, 'the same window read again').toBe(1)
    expect(w.registry.peek(key).bars).toBe(rows)
    stop()
  })
  it('W2 read ahead in the other session: the chart reads its own', async () => {
    const w = world()
    await ahead(w, { session: 'rth' })
    await open(w)
    expect(w.urls.length).toBe(2)
    expect(w.urls[1]).toMatch(/session=eth/)
  })
  it('W3 fewer rows than the chart asks: read', async () => {
    const w = world()
    await ahead(w, { depth: 1200 })
    await open(w, { depth: 2200 })
    expect(w.urls.length).toBe(2)
  })
  it('W4 a read-ahead older than WINDOW_JUST_READ_MS: read', async () => {
    const w = world()
    await ahead(w)
    await vi.advanceTimersByTimeAsync(WINDOW_JUST_READ_MS + 1)
    await open(w)
    expect(w.urls.length).toBe(2)
  })
  it('W5 an answer the server was still filling: read', async () => {
    const w = world({ filling: true })
    await ahead(w)
    const n = w.urls.length
    await open(w)
    expect(w.urls.length).toBeGreaterThan(n)
  })
  it('W6 other rows are held now: read', async () => {
    const w = world()
    await ahead(w)
    w.registry.invalidate(key, 'test')
    await open(w)
    expect(w.urls.length).toBe(2)
  })
  it('W7 the switch off: read again, as before', async () => {
    localStorage.setItem(WINDOW_ONCE_KEY, '0')
    const w = world()
    await ahead(w)
    await open(w)
    expect(w.urls.length).toBe(2)
  })
  it('W8 opened while the read-ahead is on its way: that read, one in all', async () => {
    const w = world()
    w.net.fetchOnce(key, { priority: 'background', warm: true, race: true, wanted: true, depth: 2000, session: 'eth' })
    await vi.advanceTimersByTimeAsync(10)
    await open(w)
    expect(w.urls.length).toBe(1)
    expect(w.net.answeredIn(key, 'eth')).toBe(true)
  })
})

// ⛔⛔ (2026-12-27, DD 60m Origin on 6 cloud A/B sides: c-d6n p5 base & cand, c-6571n p5 base, c6-6538n p5 base,
// c6-6576n p5 base, c-d6w p5 base) "ALL THE LAKE HOLDS" IS NOT "ALL THERE IS". historyComplete proved DD's history whole at
// 5,098 rows (oldest 2025-02-13), Origin framed that row in the click, and 161 ms later a REST scroll-back page landed 1,995
// older rows (oldest 2024-04-30). The lake had settled `complete` at a depth the held rows only ever grew past (`held >=
// at`), while the server's own full answer said it holds rows back to 2014-12-23 (`held_from`). The proof now stands only
// where nothing held contradicts it:
//   W1 (red first) the server states it holds rows older than the held first row: not complete
//   W2 CONTROL the server's first row is held: complete
//   W3 (red first) no server statement, and a scroll-back lands rows OLDER than the complete lake load gave: not complete
//   W4 CONTROL no server statement, nothing older than the lake's rows held: complete (network.historyComplete.test C1)
//   W5 CONTROL a complete lake that gave no rows (nothing older in its index), no statement: complete (C4)
//   W6 (red first; review of #6617, nit 1) a complete lake that gave NO rows, no statement, and a scroll-back lands rows older
//      than the held ones: not complete
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'

const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 09:30 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(OPEN * 1000 + 60 * 60_000) })
afterEach(() => { vi.useRealTimers() })

const bar = (t) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 5 })
// the lake's rows: older ones that share the answer's 12 bars (the join proves its price basis over them)
const LAKE_N = 300
const lakeRows = () => Array.from({ length: LAKE_N + 12 }, (_, i) => bar(OPEN - (LAKE_N - i) * 300))
const LAKE_FIRST = OPEN - LAKE_N * 300
// the server's older page (a `to=` read): 20 rows just older than the lake's first
const serverOlder = () => Array.from({ length: 21 }, (_, i) => bar(LAKE_FIRST - (20 - i) * 300))

function world({ heldFrom, lake = async () => ({ bars: lakeRows(), exhausted: false, complete: true }) } = {}) {
  const request = vi.fn(async (url) => {
    if (/[?&]to=/.test(String(url))) return { ticker: 'SIM', tf: '5', bars: serverOlder() }
    const bars = []
    for (let i = 0; i < 12; i++) bars.push(bar(OPEN + i * 300))
    return { ticker: 'SIM', tf: '5', bars, ...(heldFrom != null ? { held_from: heldFrom } : {}) }
  })
  let lakeCalls = 0
  // the first load is the lake seed; every later ask (a scroll-back) finds nothing older in the lake
  const olderBars = vi.fn(async (...a) => (lakeCalls++ === 0 ? lake(...a) : { bars: [], exhausted: true, complete: true }))
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {}, history: { olderBars } })
  return { net, registry, request, key: keyOf({ sym: 'SIM', tf: '5' }) }
}
async function seeded(o) {
  const w = world(o)
  w.net.fetchOnce(w.key)
  await vi.advanceTimersByTimeAsync(20)
  await w.net.lakeSeed(w.key)
  await vi.advanceTimersByTimeAsync(0)
  return w
}

describe('historyComplete is never proved against held evidence', () => {
  it('W1 the server holds rows older than the held first row (DD: held_from 2014-12-23): not complete', async () => {
    const w = await seeded({ heldFrom: LAKE_FIRST - 400 * 300 })
    expect(w.registry.peek(w.key).bars[0].t, 'non-vacuity: the lake joined').toBe(LAKE_FIRST)
    expect(w.net.lakePending(w.key)).toBe(false)
    expect(w.net.historyComplete(w.key)).toBe(false)
  })
  it('W2 CONTROL the server\'s first row is held: complete', async () => {
    const w = await seeded({ heldFrom: LAKE_FIRST })
    expect(w.net.historyComplete(w.key)).toBe(true)
  })
  it('W3 no statement; a scroll-back lands rows OLDER than the complete lake gave: not complete', async () => {
    const w = await seeded({})
    expect(w.net.historyComplete(w.key), 'non-vacuity: whole before the older page').toBe(true)
    const held = w.registry.peek(w.key).bars.length
    const p = w.net.scrollBack(w.key)
    await vi.advanceTimersByTimeAsync(500)
    await p
    const cur = w.registry.peek(w.key)
    expect(cur.bars.length, 'non-vacuity: the server page landed older rows').toBeGreaterThan(held)
    expect(cur.bars[0].t).toBeLessThan(LAKE_FIRST)
    expect(w.net.historyComplete(w.key)).toBe(false)
  })
  it('W4 CONTROL no statement, nothing older than the lake\'s rows held: complete', async () => {
    const w = await seeded({})
    expect(w.net.historyComplete(w.key)).toBe(true)
  })
  it('W5 CONTROL a complete lake with nothing older in its index, no statement: complete', async () => {
    const w = await seeded({ lake: async () => ({ bars: [], exhausted: true, complete: true }) })
    expect(w.net.historyComplete(w.key)).toBe(true)
  })
  it('W6 a complete lake that gave no rows, no statement; a scroll-back lands older rows: not complete', async () => {
    const w = await seeded({ lake: async () => ({ bars: [], exhausted: true, complete: true }) })
    expect(w.net.historyComplete(w.key), 'non-vacuity: whole before the older page').toBe(true)
    const before = w.registry.peek(w.key).bars
    const p = w.net.scrollBack(w.key)
    await vi.advanceTimersByTimeAsync(500)
    await p
    const cur = w.registry.peek(w.key)
    expect(cur.bars.length, 'non-vacuity: the server page landed older rows').toBeGreaterThan(before.length)
    expect(cur.bars[0].t).toBeLessThan(before[0].t)
    expect(w.net.historyComplete(w.key)).toBe(false)
  })
})

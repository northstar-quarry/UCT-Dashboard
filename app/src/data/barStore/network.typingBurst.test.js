// (2026-12-19, utils/typingBurst) WHILE A TICKER IS BEING TYPED, A SERVER ANSWER FOR A KEY NO CHART SHOWS, OF A SYMBOL THE TEXT
// CANNOT BECOME, IS INGESTED ONCE THE BURST ENDS (network `_send`):
//   NB1 a warm of another symbol answered during the burst is not in the store until the burst ends and its paint passes;
//       then it is, whole (nothing dropped), and its caller's promise settles then
///   NB2 never deferred: a symbol the text can become, a key a chart shows, any answer with no burst
//   NB3 a live tick during a burst lands at once (never deferred), and once the deferred answer lands the key's last bar and
//       developing bar are exactly what the same tick then answer give with no burst (a deferral is only a later answer)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf, ACTION } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { noteTypingText, endTypingBurst, typingBurstStats, __resetTypingBurstForTests } from '../../utils/typingBurst'

const T0 = Date.UTC(2026, 10, 10, 15, 0)
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000
let paints = []
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0); paints = []
  __resetTypingBurstForTests({ afterPaint: (fn) => { paints.push(fn) } })
})
afterEach(() => { endTypingBurst(); __resetTypingBurstForTests(); vi.useRealTimers(); vi.unstubAllGlobals() })

function answer(sym, tf) {
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = OPEN; t <= now; t = bucketEndUnix(t, tf, {})) bars.push({ t: bucketStartUnix(t, tf, {}), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:${tf}:eth-clock`, series_rev: Date.now(),
    history_rev: 1, verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified' }
}
function world() {
  const request = vi.fn(async (url) => {
    await new Promise((r) => setTimeout(r, 5))
    const sym = decodeURIComponent(url.split('/api/bars/')[1].split('?')[0])
    return answer(sym, Number(/[?&]tf=([^&]+)/.exec(url)[1]))
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, history: null, idle: (fn) => { fn(); return () => {} }, isHidden: () => false, onVisible: () => () => {} })
  return { registry, net, request }
}
const rows = (w, key) => w.registry.peek(key)?.bars?.length || 0

describe('a warm answered during a typing burst lands after it', () => {
  it('NB1 another symbol\'s warm waits for the end and its paint, then lands whole', async () => {
    const w = world()
    const key = keyOf({ sym: 'MSFT', tf: '5' })
    noteTypingText('gl')
    let settled = false
    w.net.fetchOnce(key, { priority: 'background' }).then(() => { settled = true }, () => { settled = true })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.request).toHaveBeenCalledTimes(1)
    expect(rows(w, key), 'answered, not ingested').toBe(0)
    expect(settled).toBe(false)
    expect(typingBurstStats().cur.deferredAnswers).toBe(1)
    endTypingBurst('enter')
    await vi.advanceTimersByTimeAsync(5)
    expect(rows(w, key), 'not before the end\'s paint').toBe(0)
    for (const fn of paints.splice(0)) fn()
    await vi.advanceTimersByTimeAsync(5)
    expect(rows(w, key), 'whole once it ends').toBe(answer('MSFT', 5).bars.length)
    expect(settled).toBe(true)
  })

  it('NB2 never deferred: the text can become it, a chart shows the key, or no burst', async () => {
    const w = world()
    noteTypingText('gl')
    const typed = keyOf({ sym: 'GLD', tf: '5' })
    w.net.fetchOnce(typed, { priority: 'visible' }).catch(() => {})
    const shown = keyOf({ sym: 'SPY', tf: '5' })
    w.registry.acquire(shown)
    const stop = w.net.start(shown)                              // a chart: the network record of the key has a subscriber
    await vi.advanceTimersByTimeAsync(50)
    expect(rows(w, typed), 'the text can become GLD').toBeGreaterThan(0)
    expect(rows(w, shown), 'a chart shows SPY').toBeGreaterThan(0)
    // the counters (registry.dispatch): each answer's dispatch, by kind x class x lane
    expect(Object.keys(typingBurstStats().cur.ms).sort()).toEqual(expect.arrayContaining(['server:other:chart', 'server:typed:typing']))
    stop()
    endTypingBurst('enter'); for (const fn of paints.splice(0)) fn()
    const other = keyOf({ sym: 'MSFT', tf: '5' })
    w.net.fetchOnce(other, { priority: 'background' }).catch(() => {})
    await vi.advanceTimersByTimeAsync(50)
    expect(rows(w, other), 'no burst: at once').toBeGreaterThan(0)
  })
})

describe('a live tick during a typing burst', () => {
  const noRev = (b) => { if (!b) return b; const { rev, ...x } = b; return x }   // (rev: the answer's own wall-clock stamp)
  const last = (w, key) => { const s = w.registry.peek(key); return { bar: noRev(s.bars.at(-1)), dev: s.developing ? { t: s.developing.t, c: s.developing.c, h: s.developing.h } : null } }
  const run = async (burst) => {
    const w = world()
    const key = keyOf({ sym: 'MSFT', tf: '5' })
    w.net.fetchOnce(key, { priority: 'background' }).catch(() => {}) // held already: a warm landed before any typing
    await vi.advanceTimersByTimeAsync(50)
    await vi.advanceTimersByTimeAsync(60_000)                            // a minute later the bucket is still forming
    if (burst) noteTypingText('gl')
    const now = Math.floor(Date.now() / 1000)
    const t = bucketStartUnix(now, 5, {})
    w.registry.dispatch(key, { type: ACTION.PUSH_BAR, key, event: { sym: 'MSFT', t, o: 100, h: 107, l: 99, c: 105, v: 20, rev: Date.now() } })
    const atTick = last(w, key)
    w.net.fetchOnce(key, { priority: 'background' }).catch(() => {})
    await vi.advanceTimersByTimeAsync(50)
    if (burst) { endTypingBurst('enter'); for (const fn of paints.splice(0)) fn(); await vi.advanceTimersByTimeAsync(5) }
    return { atTick, after: last(w, key), t }
  }
  it('NB3 the tick lands at once; after the flush the last bar is what tick-then-answer gives with no burst', async () => {
    const plain = await run(false)
    const typed = await run(true)
    expect(typed.atTick.dev ?? typed.atTick.bar, 'the tick landed during the burst').toMatchObject({ t: typed.t, c: 105 })
    expect(typed.after, 'the same last bar as with no burst').toEqual(plain.after)
    expect(plain.after.dev ?? plain.after.bar, 'NON-VACUITY: a bar at the tick\'s bucket').toMatchObject({ t: plain.t })
  })
})

// (2026-12-31) A SERVER THAT IS AWAY IS NOT AN ERROR OF THE CHART. A release restarts the chart server (2 to 17 s, three times in that
// day's session); a chart with nothing to show said "Failed to load chart for TSLA" at the first 502 or dropped connection, and asked
// again after 1.5, 3, 6, 12 s, so it stood empty for up to twice the outage.
//   SA1 away for 15 s (a gateway's 502, 504, 52x, 530, or no answer at all): never an error, and the chart is there within 2 s of the server
//   SA2 away for longer than AWAY_HOLD_MS: then it is said, and the page asks on at its usual, growing distance
//   SA3 a server's own word is said at once, as before: a 4xx, a 500, a 503 `warming`
//   SA4 a chart that has rows: as before
//   SA5 no chart on it (a warm): as before
//   SA6 the chart was closed and opened again: its own time
//   SA7 the charts of a release do not all ask in one moment
//   SA8 "in a row": an answer in between, even one with no rows yet, starts the time anew
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, AWAY_HOLD_MS, AWAY_RETRY_MS, ERROR_RETRY_MS, serverAway } from './network'
import { ACTION, keyOf } from './types'

const T0 = Date.UTC(2026, 11, 31, 17, 22, 4)     // Thu 2026-12-31 12:22:04 ET
const K = keyOf({ sym: 'TSLA', tf: '5' })
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const bars = (n = 30) => { const end = Math.floor(Date.now() / 300_000) * 300; return Array.from({ length: n }, (_, i) => ({ t: end - (n - 1 - i) * 300, o: 10, h: 11, l: 9, c: 10.5, v: 100 })) }
const answer = () => ({ bars: bars(), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:TSLA:5:eth-clock', series_rev: Date.now(), history_rev: 1, tail_status: 'verified', verified_through: Math.floor(Date.now() / 1000) })
const fail = (status, more = {}) => Object.assign(status == null ? new TypeError('Failed to fetch') : new Error(`HTTP ${status}`), status == null ? {} : { status }, more)

/** A page whose server fails with `how()` for `ms`; every state of the entry and every ask, with its time. */
function world(how, ms) {
  const asks = [], errors = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
    request: vi.fn(async () => { asks.push(Date.now() - T0); if (Date.now() - T0 < ms) throw how(); return answer() }) })
  registry.subscribe(K, () => { const e = registry.getSnapshot(K).error; if (e) errors.push([Date.now() - T0, e]) })
  return { registry, net, asks, errors, rows: () => registry.peek(K)?.bars?.length ?? 0 }
}
const pass = (ms) => vi.advanceTimersByTimeAsync(ms)
const HOWS = [['no answer', null], ['502', 502], ['504', 504], ['522', 522], ['530', 530]]

describe('a chart with nothing to show, and the server away', () => {
  it.each(HOWS)('SA1 %s for 15 s: no error, and the chart within 2 s of the server', async (_, status) => {
    const w = world(() => fail(status), 15_000)
    const stop = w.net.start(K)
    let at = null
    for (let t = 0; t < 30_000 && at == null; t += 50) { await pass(50); if (w.rows()) at = Date.now() - T0 }
    expect(w.errors).toEqual([])
    expect(at).toBeGreaterThanOrEqual(15_000)
    expect(at).toBeLessThan(15_000 + AWAY_RETRY_MS * 1.25 + 100)
    expect(w.asks.length, 'about every 1.5 s, not more often').toBeLessThan(15_000 / (AWAY_RETRY_MS * 0.75) + 3)
    stop()
  })

  it.each(HOWS)('SA2 %s for good: said after AWAY_HOLD_MS, and asked on at the usual distance', async (_, status) => {
    const w = world(() => fail(status), Infinity)
    const stop = w.net.start(K)
    await pass(AWAY_HOLD_MS - 100)
    expect(w.errors).toEqual([])
    expect(w.asks.length, 'NON-VACUITY').toBeGreaterThan(8)
    await pass(AWAY_RETRY_MS * 1.25 + 200)
    expect(w.errors.map((e) => e[1])).toEqual([String(status ?? 'network')])
    await pass(60_000)
    const after = w.asks.filter((at) => at >= w.errors[0][0])     // (the ask that ended the hold, and those after it)
    const gaps = after.slice(1).map((x, i) => x - after[i])
    expect(gaps.slice(0, 4), 'a growing distance, no second hold').toEqual([ERROR_RETRY_MS, ERROR_RETRY_MS * 2, ERROR_RETRY_MS * 4, ERROR_RETRY_MS * 8])
    stop()
  })

  it('SA2 ...and the chart comes when the server does, however late', async () => {
    const w = world(() => fail(502), 40_000)
    const stop = w.net.start(K)
    await pass(80_000)
    expect(w.rows()).toBeGreaterThan(20)
    expect(w.registry.getSnapshot(K).error).toBeNull()
    stop()
  })

  it.each([['404', () => fail(404)], ['400', () => fail(400)], ['500', () => fail(500)], ['503 warming', () => fail(503, { warming: true })]])('SA3 %s: said at once, as before', async (_, how) => {
    const w = world(how, Infinity)
    const stop = w.net.start(K)
    await pass(50)
    expect(w.errors.length).toBe(1)
    expect(w.errors[0][0]).toBeLessThan(50)
    stop()
  })

  it('SA4 a chart that has rows: as before', async () => {
    const w = world(() => fail(502), Infinity)
    w.registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, gen: 0, payload: { bars: bars() } })
    expect(w.rows(), 'NON-VACUITY').toBeGreaterThan(20)
    const stop = w.net.start(K)
    await pass(50)
    expect(w.errors.map((e) => e[1])).toEqual(['502'])
    expect(w.rows(), 'its rows stay').toBeGreaterThan(20)
    stop()
  })

  it('SA5 no chart on it: as before', async () => {
    const w = world(() => fail(null), Infinity)
    await w.net.fetchOnce(K, { priority: 'background' })
    expect(w.errors.map((e) => e[1])).toEqual(['network'])
    expect(w.asks.length).toBe(1)
  })

  it('SA6 closed and opened again: its own time', async () => {
    const w = world(() => fail(502), Infinity)
    w.net.start(K)()
    await pass(AWAY_HOLD_MS)
    const n = w.errors.length
    const stop = w.net.start(K)
    await pass(AWAY_HOLD_MS - 100)
    expect(w.errors.length).toBe(n)
    stop()
  })

  it('SA7 the charts of a release do not ask in one moment', async () => {
    const at = new Set()
    for (const x of [0, 0.25, 0.5, 0.75, 0.999]) {
      vi.spyOn(Math, 'random').mockReturnValue(x)
      vi.setSystemTime(T0)
      const w = world(() => fail(502), Infinity)
      const stop = w.net.start(K)
      await pass(AWAY_RETRY_MS * 1.25 + 10)
      at.add(w.asks[1])
      stop()
    }
    expect(at.size).toBe(5)
    expect(Math.max(...at) - Math.min(...at)).toBeGreaterThan(AWAY_RETRY_MS / 3)
  })

  it('SA8 answered in between: the time starts anew', async () => {
    const asks = [], errors = []
    let answeredAt = null
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
      request: async () => {
        const at = Date.now() - T0
        asks.push(at)
        if (at >= 12_000 && answeredAt == null) { answeredAt = at; return { ...answer(), bars: [] } }     // it has no rows yet
        throw fail(502)
      } })
    registry.subscribe(K, () => { const e = registry.getSnapshot(K).error; if (e) errors.push(Date.now() - T0) })
    const stop = net.start(K)
    let again = null
    for (let i = 0; i < 1200 && again == null; i += 1) { await pass(100); again = answeredAt == null ? null : asks.find((at) => at > answeredAt) ?? null }
    expect(again, 'NON-VACUITY: away again when the first time would have run out').toBeGreaterThan(AWAY_HOLD_MS)
    await pass(AWAY_HOLD_MS - 200)
    expect(errors, 'its own time').toEqual([])
    await pass(AWAY_RETRY_MS * 1.25 + 400)
    expect(errors.length).toBe(1)
    stop()
  })

  it('serverAway: nobody answered', () => {
    expect([undefined, 502, 504, 520, 521, 522, 524, 530].map((status) => serverAway({ status }))).toEqual(Array(8).fill(true))
    expect([400, 401, 403, 404, 429, 500, 501, 503, 519, 531].map((status) => serverAway({ status }))).toEqual(Array(10).fill(false))
  })
})

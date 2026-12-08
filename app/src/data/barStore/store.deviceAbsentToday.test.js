// A NO-BARS PROOF THROUGH YESTERDAY SAYS NOTHING OF TODAY'S SESSION (2026-12-08). Synthetic symbols only.
// The nightly build's absent list is proved through its as-of session. On 12/08 six symbols it listed through 12/07
// TRADED, and a member who opened one saw "no data" first and the server's candles after: a staged paint and a wrong
// first answer. From the next session's first minute (sessions.absentProofUntil: 04:00 ET of that date or earlier) the
// list claims nothing and such a symbol waits on the server exactly as any symbol in no pack does.
// Through the real store and prefetch facade, with the REAL page device client (deviceStore/client.js, a fake worker
// answering the leader's list) behind the device source's `absent` read:
//   ST1 a symbol listed through yesterday that has a minute today: no "no data" note at any point, the request leaves,
//       the server's rows are what is shown (row for row), even when the leader is a tab on older code that named the
//       whole of today as covered
//   ST2 a truly absent symbol before the session opens: the note at once, as before (provisional; the server confirms)
//   ST3 a truly absent symbol in session: no claim; the server's own no_data is the note, exactly as for any symbol
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, STATUS } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { createDeviceClient } from '../deviceStore/client'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const ASOF = '2026-11-09'                                // Mon: the list is proved through this session
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 2026-11-10 09:30 ET, the next session
const FIRST_MINUTE_TODAY = (OPEN + 60) * 1000           // 09:31 ET: the symbol's first minute today has printed
const PRE_SESSION = Date.UTC(2026, 10, 10, 7, 0)        // Tue 02:00 ET: before the session's first minute
const OLD_LEADER_UNTIL = Date.UTC(2026, 10, 11, 4, 0)   // what an engine before this fix named: Tue 23:00 ET
const SYM = 'NOBARS'
const rows = (n = 12) => Array.from({ length: n }, (_, i) => ({ t: OPEN + i * 300, o: 10, h: 10.5, l: 9.5, c: 10.25, v: 100 + i }))
const answer = () => ({
  ticker: SYM, tf: '5', bars: rows(), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:5:eth-clock`,
  series_rev: 9000, history_rev: 1, verified_through: OPEN + 3600, complete_through: OPEN + 3600,
  tail_status: 'verified', developing: null,
})
const NO_DATA = { ticker: SYM, tf: '5', bars: [], no_data: true, reason: 'no_provider_data' }

/** The real page client, its worker faked: the leader answers the `absent` question with `until` of its own choosing. */
async function pageClient(until) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, idle: () => {}, manifestUrl: () => 'https://x.test/seed/latest.json',
    now: () => Date.now(), visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {},
  })
  c.start()
  const ask = w.posted.find((m) => m.op === 'absent')
  w.onmessage({ data: { id: ask.id, ok: true, res: { tfs: { '5': { asof: ASOF, until, symbols: [SYM] } } } } })
  await Promise.resolve(); await Promise.resolve()
  return c
}
/** A device source holding no pack row for anything; its `absent` read is the page client's (as source.js reads it). */
const deviceOf = (client) => ({ peek: vi.fn(() => null), read: vi.fn(async () => null), absent: vi.fn((s, tf) => client.isAbsent(s, tf) === true) })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); __resetChartSpeedForTests(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); __resetChartSpeedForTests() })

function boot({ device, request }) {
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: vi.fn(async () => {}), memPutMonotonic: vi.fn(() => {}) }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {} }), key: keyOf({ sym: SYM, tf: '5' }) }
}

describe('a no-bars proof through yesterday in today\'s session', () => {
  it('ST1 listed through yesterday, a minute today: never a "no data" note; the server\'s rows are what is shown', async () => {
    for (const until of [OLD_LEADER_UNTIL, FIRST_MINUTE_TODAY + 3_600_000]) {
      vi.setSystemTime(FIRST_MINUTE_TODAY)
      const client = await pageClient(until)
      const device = deviceOf(client)
      let release
      const request = vi.fn(() => new Promise((r) => { release = () => r(answer()) }))
      const { store, pf, key } = boot({ device, request })
      const seen = []
      expect(pf.noDataNow(SYM, '5'), `until ${until}: the switch's look finds no note`).toBe(false)
      expect(device.absent, 'NON-VACUITY: the list was asked').toHaveBeenCalledWith(SYM, '5')
      const off = store.subscribe(key, () => { seen.push(store.getSnapshot(key)) })
      seen.push(store.getSnapshot(key))
      await vi.advanceTimersByTimeAsync(1)
      expect(request, 'the request left').toHaveBeenCalledTimes(1)
      release()
      await vi.advanceTimersByTimeAsync(20)
      const s = store.getSnapshot(key)
      expect(s.restSeen).toBe(true)
      expect(s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]), 'the server\'s rows, row for row')
        .toEqual(rows().map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]))
      expect(seen.length, 'NON-VACUITY: the entry was watched').toBeGreaterThan(1)
      expect(seen.filter((x) => x.status === STATUS.UNAVAILABLE || x.absentProvisional || x.error === 'no_data'), 'no note, ever').toEqual([])
      off()
      store.dispose()
      client.shutdown()
    }
  })

  it('ST2 truly absent, before the session opens: the note at once, as before; the server confirms it', async () => {
    vi.setSystemTime(PRE_SESSION)
    const client = await pageClient(OLD_LEADER_UNTIL)
    const request = vi.fn(async () => NO_DATA)
    const { store, pf, key } = boot({ device: deviceOf(client), request })
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    expect(store.peek(key).absentProvisional).toBe(true)
    expect(request, 'the look itself asks nothing').not.toHaveBeenCalled()
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(request).toHaveBeenCalledTimes(1)
    expect(s.restSeen).toBe(true)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.noDataReason).toBe('no_provider_data')
    off()
    store.dispose()
    client.shutdown()
  })

  it('ST3 truly absent, in session: no claim; the server\'s own no_data is the note, as for any symbol', async () => {
    vi.setSystemTime(FIRST_MINUTE_TODAY)
    const client = await pageClient(OLD_LEADER_UNTIL)
    let release
    const request = vi.fn(() => new Promise((r) => { release = () => r(NO_DATA) }))
    const { store, pf, key } = boot({ device: deviceOf(client), request })
    expect(pf.noDataNow(SYM, '5')).toBe(false)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot(key).status, 'waiting on the server').not.toBe(STATUS.UNAVAILABLE)
    release()
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(s.restSeen).toBe(true)
    expect(s.absentProvisional).toBeFalsy()
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(pf.noDataNow(SYM, '5')).toBe(true)
    off()
    store.dispose()
    client.shutdown()
  })
})

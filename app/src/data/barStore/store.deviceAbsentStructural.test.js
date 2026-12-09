// A STRUCTURAL NO-DATA CLAIM IN SESSION PAINTS THE SERVER'S OWN NOTE AT ONCE (2026-12-08). Synthetic symbols only.
// MEASURED (owner-board-trace typed stage, fair A/B 12-08): 9 of 22 typed tickers that missed 60 ms had no data on the
// server, each answered delisted (JXSB FATP VKV BZA) or no_provider_data (IXFTR DJIEU NQHKN KIXTR; WRBPF at 60m only),
// and each cost a server round trip in session: the list's claim had ended at the session's open (#4322). A reason the
// server gives for a cause no trade can undo (sessions.STRUCTURAL_ABSENT_REASONS) holds all session (absentClaimUntil).
// Through the real store and prefetch facade, with the REAL page device client behind the device source's reads:
//   SS1 in session, a symbol the list names under `delisted` / `no_provider_data`: the switch's own look finds the
//       server's own answer shape (unavailable, that reason) in the same call; the request still leaves; the server's
//       answer confirms it, and no published snapshot ever showed anything else (no staged paint)
//   SS2 in session, the plain list (#4322 unchanged): no claim; the server's own no_data is the note
//   SS3 rows that arrive end a structural claim (a symbol the list names that the server answers with rows)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, STATUS } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { createDeviceClient } from '../deviceStore/client'
import { absentClaimUntil } from '../deviceStore/sessions'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const ASOF = '2026-11-09'                                // Mon: the list is of this session
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000     // Tue 2026-11-10 09:30 ET, the next session
const IN_SESSION = (OPEN + 3600) * 1000                 // 10:30 ET
const LIST = { asof: ASOF, symbols: ['NOBARS'], reasons: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] } }
const rows = (sym, n = 12) => Array.from({ length: n }, (_, i) => ({ t: OPEN + i * 300, o: 10, h: 10.5, l: 9.5, c: 10.25, v: 100 + i }))
const answer = (sym) => ({
  ticker: sym, tf: '5', bars: rows(sym), contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:5:eth-clock`,
  series_rev: 9000, history_rev: 1, verified_through: OPEN + 3600, complete_through: OPEN + 3600, tail_status: 'verified', developing: null,
})
/** The server's no-data answers (api/routers/bars.py `_no_data_response`, bars_fetch `_get_delisted_bars_response`). */
const NO_DATA = (sym, reason) => ({ ticker: sym, tf: '5', bars: [], no_data: true, reason })

/** The real page client, its worker faked: the leader answers as engine.absentFor does in session (AS2). */
async function pageClient() {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, idle: () => {}, manifestUrl: () => 'https://x.test/seed/latest.json',
    now: () => Date.now(), visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {},
  })
  c.start()
  const ask = w.posted.find((m) => m.op === 'absent')
  const untilBy = Object.fromEntries(Object.keys(LIST.reasons).map((r) => [r, absentClaimUntil(ASOF, r)]))
  w.onmessage({ data: { id: ask.id, ok: true, res: { tfs: { '5': { asof: ASOF, until: absentClaimUntil(ASOF, ''), symbols: LIST.symbols, reasons: LIST.reasons, untilBy, allSession: LIST.reasons } } } } })
  await Promise.resolve(); await Promise.resolve()
  return c
}
/** A device source holding no pack row; its `absent` / `absentReason` reads are the page client's (as source.js reads them). */
const deviceOf = (client) => ({
  peek: vi.fn(() => null), read: vi.fn(async () => null),
  absent: vi.fn((s, tf) => client.isAbsent(s, tf) === true),
  absentReason: vi.fn((s, tf) => client.absentReason(s, tf)),
})

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); __resetChartSpeedForTests(); vi.useFakeTimers(); vi.setSystemTime(IN_SESSION) })
afterEach(() => { vi.useRealTimers(); __resetChartSpeedForTests() })

function boot({ device, request, sym }) {
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: vi.fn(async () => {}), memPutMonotonic: vi.fn(() => {}) }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {} }), key: keyOf({ sym, tf: '5' }) }
}

describe('a structural no-data claim in session', () => {
  it("SS1 the server's own note at once, the request still leaves, the answer confirms it: nothing else is ever shown", async () => {
    for (const [sym, reason] of [['DEADCO', 'delisted'], ['IDXNAME', 'no_provider_data']]) {
      const client = await pageClient()
      let release
      const request = vi.fn(() => new Promise((r) => { release = () => r(NO_DATA(sym, reason)) }))
      const { store, pf, key } = boot({ device: deviceOf(client), request, sym })
      expect(pf.noDataNow(sym, '5'), `${sym}: the switch's own look finds the note`).toBe(true)
      const first = store.peek(key)
      expect(first.status).toBe(STATUS.UNAVAILABLE)
      expect(first.noDataReason, 'the server\'s own reason').toBe(reason)
      expect(first.absentProvisional).toBe(true)
      expect(request, 'the look itself asks nothing').not.toHaveBeenCalled()
      const seen = []
      const off = store.subscribe(key, () => { const s = store.getSnapshot(key); seen.push([s.status, s.noDataReason, s.bars.length]) })
      await vi.advanceTimersByTimeAsync(1)
      expect(request, 'the chart still asks the server').toHaveBeenCalledTimes(1)
      release()
      await vi.advanceTimersByTimeAsync(20)
      const s = store.getSnapshot(key)
      expect(s.restSeen, "the server's word now").toBe(true)
      expect(s.absentProvisional).toBe(false)
      expect([s.status, s.noDataReason]).toEqual([STATUS.UNAVAILABLE, reason])
      expect(seen.length, 'NON-VACUITY: the answer was published').toBeGreaterThan(0)
      expect(seen.filter(([st, r, n]) => !(st === STATUS.UNAVAILABLE && r === reason && n === 0)), JSON.stringify(seen)).toEqual([])
      off()
      store.dispose()
      client.shutdown()
    }
  })

  it('SS2 the plain list in session: no claim; the server\'s own no_data is the note (#4322 unchanged)', async () => {
    const client = await pageClient()
    let release
    const request = vi.fn(() => new Promise((r) => { release = () => r(NO_DATA('NOBARS', 'no_provider_data')) }))
    const { store, pf, key } = boot({ device: deviceOf(client), request, sym: 'NOBARS' })
    expect(pf.noDataNow('NOBARS', '5')).toBe(false)
    expect(client.isAbsent('DEADCO', '5'), 'CONTROL: the same list claims its reason symbols').toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(store.getSnapshot(key).status, 'waiting on the server').not.toBe(STATUS.UNAVAILABLE)
    release()
    await vi.advanceTimersByTimeAsync(20)
    expect(store.getSnapshot(key).absentProvisional).toBeFalsy()
    expect(store.getSnapshot(key).noDataReason).toBe('no_provider_data')
    off()
    store.dispose()
    client.shutdown()
  })

  it('SS3 rows that arrive end a structural claim; the server\'s rows are what is shown, row for row', async () => {
    const client = await pageClient()
    const request = vi.fn(async () => answer('IDXNAME'))
    const { store, pf, key } = boot({ device: deviceOf(client), request, sym: 'IDXNAME' })
    expect(pf.noDataNow('IDXNAME', '5')).toBe(true)
    const off = store.subscribe(key, () => {})
    await vi.advanceTimersByTimeAsync(20)
    const s = store.getSnapshot(key)
    expect(s.absentProvisional).toBe(false)
    expect(s.error).toBeNull()
    expect(s.noDataReason ?? null).toBeNull()
    expect(s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])).toEqual(rows('IDXNAME').map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]))
    off()
    store.dispose()
    client.shutdown()
  })
})

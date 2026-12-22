// THE SERIES-START RULE IS INERT WHILE NO ANSWER CARRIES THE FIELD: ONE WHOLE LIFE THROUGH THE STORE (review of #5884).
// createBarStore over the persist path, the fake IndexedDB, the memory cache and a lake, with a server whose rule is
// dry (no answer carries `series_start`), on a symbol whose saved copy holds an earlier company's rows: a saved copy
// read back, the chart's full read and its deltas, a scroll-back into the lake, a date jump before the stored rows
// (the settled `no_intraday_history` beside its earliest rows), the writes. What it leaves behind (the request list, the
// saved records' bytes and stamps, the memory copy, the page's localStorage) is pinned to a digest MEASURED ON MASTER
// (origin/master c8c17ee29f, 2026-12-22, which has none of the client rule: the same file run there gives the same digest). A change to any
// of it while the server is dry turns this red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear, memPeekEntry } from '../../utils/barsMemCache'
import { idbGet, idbGetHistoryEntry, idbPutMonotonic } from '../../utils/barsIDB'
import { etUnix } from './__fixtures__/seededSeries'
import { etMidnightEpoch } from '../historyLake/adjust'
import { viewWindowOfDate } from '../../components/chart/viewWindow'

const SYM = 'DRY'
const NOW = Date.UTC(2026, 10, 10, 23, 0)                     // Tue 2026-11-10 18:00 ET
const CK = `b1:${SYM}:15:plain`
function rows(days, px) {
  const out = []
  for (const iso of days) for (let m = 570; m < 960; m += 15) {
    const c = Math.round((px + (out.length % 23) * 0.01) * 100) / 100
    out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + out.length })
  }
  return out
}
const OLD = rows(['2026-10-21', '2026-10-22', '2026-10-23'], 6)                     // an earlier holder's (no gap over 7 days anywhere: the record reads)
const MID = rows(['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'], 18)
const NEW = rows(['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'], 20)
const SERVED = [...MID, ...NEW]
const K = keyOf({ sym: SYM, tf: '15' })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); try { localStorage.clear() } catch { /* none */ } })
afterEach(() => { vi.useRealTimers() })

/** The server whose series-start rule is dry: the contract without `series_start`, as master's server answers. */
function dryServer() {
  const calls = []
  const contract = { contract: 1, cache_key: CK, history_rev: 7, series_rev: 11, complete_through: NEW.at(-1).t + 900, verified_through: NEW.at(-1).t + 900,
    developing: null, tail_status: 'verified', grid: 'plain', session: 'rth' }
  const request = vi.fn(async (url) => {
    calls.push(String(url))
    const u = new URL(String(url), 'http://x')
    const bars = Number(u.searchParams.get('bars')) || 400
    const to = u.searchParams.get('to')
    const since = u.searchParams.get('since')
    if (to) {
      const cutoff = etMidnightEpoch(to) + 86400
      const at = SERVED.filter((b) => b.t < cutoff)
      if (!at.length) {
        return { ticker: SYM, tf: '15', bars: [], no_data: true, reason: 'no_intraday_history', window_complete: true,
          earliest: { bars: SERVED.slice(0, bars), proven: false } }
      }
      return { ticker: SYM, tf: '15', bars: at.slice(-bars), window_complete: true, ...contract }
    }
    if (since) return { ticker: SYM, tf: '15', bars: SERVED.filter((b) => b.t > Number(since)), ...contract }
    return { ticker: SYM, tf: '15', bars: SERVED.slice(-bars), held_from: SERVED[0].t, ...contract }
  })
  return { request, calls }
}
/** A lake that holds the earlier holder's rows too (an index not cut). */
function lake() {
  const all = [...OLD, ...MID]
  return {
    olderBars: vi.fn(async (key, beforeT, { bars = 2000 } = {}) => {
      const at = all.filter((b) => b.t <= beforeT)
      return at.some((b) => b.t < beforeT) ? { bars: at.slice(-bars - 1), exhausted: false, complete: false } : { bars: [], exhausted: true }
    }),
    windowBars: vi.fn(async () => null),
    prime: vi.fn(), hasSymbol: async () => true, edgeWarm: async () => 0,
  }
}
/** `p` resolved under the fake clock (the fake IndexedDB answers in later tasks). */
async function settled(p) {
  let done = false, out
  p.then((v) => { done = true; out = v }, () => { done = true })
  for (let i = 0; i < 50 && !done; i++) await vi.advanceTimersByTimeAsync(10)
  return out
}
/** FNV-1a over a string: the digest a whole life leaves behind. */
function fnv(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

describe('a whole life with a dry server leaves exactly what master leaves', () => {
  it('requests, saved records (bytes and stamps), the memory copy and localStorage', async () => {
    // the saved copy from before: the earlier holder's rows and the symbol's own
    const before = [...OLD, ...MID, ...NEW.slice(0, -2)]                     // (a tail the reader keeps: today's, two bars behind)
    await settled(idbPutMonotonic(SYM, '15', before, { meta: null }))
    expect((await settled(idbGet(SYM, '15')))?.bars?.length, 'NON-VACUITY: the saved copy is there').toBe(before.length)
    const server = dryServer()
    const lk = lake()
    const store = createBarStore({ request: server.request, history: lk, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
    const leave = store.subscribe(K, () => {})
    await vi.advanceTimersByTimeAsync(5_000)
    await store.scrollBack(K, { priority: 'urgent' })
    await vi.advanceTimersByTimeAsync(5_000)
    const KW = keyOf({ sym: SYM, tf: '15', session: 'rth', window: viewWindowOfDate('2010-03-02', '15') })
    const leaveW = store.subscribe(KW, () => {})
    await vi.advanceTimersByTimeAsync(60_000)
    await store.flush()
    const snap = store.getSnapshot(K)
    const win = store.getSnapshot(KW)
    leaveW(); leave()
    await vi.advanceTimersByTimeAsync(1_000)
    store.dispose()
    const tail = await settled(idbGet(SYM, '15'))
    const hist = await settled(idbGetHistoryEntry(SYM, '15'))
    const mem = memPeekEntry(SYM, '15')
    let ls = []
    // (every key but the diagnostics' random sampling bucket, drawn per page)
    try { ls = Object.keys(localStorage).sort().filter((k) => k !== 'uct.intradayComplete.bucket').map((k) => [k, localStorage.getItem(k)]) } catch { ls = [] }
    const life = {
      urls: server.calls,
      lake: lk.olderBars.mock.calls.map((c) => [c[0], c[1]]),
      shown: snap.bars.map((b) => b.t), win: [win.bars.length, win.error ?? null],
      tail: tail ? { bars: tail.bars, meta: tail.meta ?? null, savedAt: tail.savedAt ?? null } : null,
      hist: hist ? JSON.parse(JSON.stringify(hist)) : null,
      mem: mem ? { bars: mem.bars, meta: mem.meta ?? null } : null,
      ls,
    }
    // NON-VACUITY: this life holds the earlier holder's rows (no rule ran on them) and asked the server
    expect(snap.bars.some((b) => b.t < MID[0].t), 'the earlier holder\'s rows are held: no rule ran').toBe(true)
    expect(server.calls.length).toBeGreaterThan(0)
    expect(tail.bars.some((b) => b.t < MID[0].t)).toBe(true)
    expect(ls.some(([k]) => k === 'uct.bars.seriesStart'), 'no table written').toBe(false)
    const digest = fnv(JSON.stringify(life))
    if (process.env.DRY_LIFE_DUMP) (await import('node:fs')).writeFileSync(process.env.DRY_LIFE_DUMP, JSON.stringify(life, null, 1))
    // (printed so the master measurement can be repeated: run this file on origin/master)
    console.info(`[series-start dry life] digest ${digest} urls ${server.calls.length} lake ${life.lake.length} shown ${snap.bars.length} win ${JSON.stringify(life.win)} tail ${tail.bars.length} hist ${hist ? hist.bars?.length : null} mem ${mem ? mem.bars.length : null} stamp ${JSON.stringify(tail.meta ? Object.keys(tail.meta) : null)}`)
    expect(digest).toBe(MASTER_DIGEST)
  })
})

// measured on origin/master c8c17ee29f (this file copied there, run unchanged, twice), 2026-12-22. `DRY_LIFE_DUMP=<path>`
// writes the whole life as JSON, to diff a red against master's.
const MASTER_DIGEST = 'e12f1505'

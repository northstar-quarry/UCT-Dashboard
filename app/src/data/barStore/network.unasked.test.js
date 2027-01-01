// THE STRETCH BETWEEN A SAVED COPY AND THE FIRST ANSWER (2026-12-31, found by the reviewer of #6992). A busy name looked at
// yesterday at 10:00 and again today at 11:00, in a new page: the copy saved in the browser ends at 10:00, the first answer's 960
// candles reach back to yesterday 11:00, and nobody asked for the hour between. Real store, real browser storage (fake IndexedDB),
// a made-up server that keeps every minute of three days. Synthetic prices.
//   U1 the two visits: the first answer is asked and drawn as ever; then ONE request more, and the hour is there
//   U2 ...and nothing the chart held from the answer on has changed
//   U3 a copy that meets the answer: no request more
//   U4 nothing traded in that hour: asked once, never again
//   U5 the member passes through: nothing is asked for a ticker they left; the next visit asks for it
//   U6 a chart nobody sees asks nothing until it is shown
//   U7 a page left open overnight has the same hole, whatever the device holds by then, and the same cure
//   U8 the device's own copy fills the hour: no request more; yesterday's device copy (the new one not here yet) does not
//   U9 a request that fails is made again by the next poll
//   U10 5-minute candles: a first answer reaches back five days, further than any saved copy
//   U11 a page left open for a week: a stretch that old is not asked for (thousands of candles)
//   U12 an answer that vouches for nothing closes nothing: still not asked again in this visit
//   U13 a thin name: the quiet minutes behind its newest candle are no such stretch, on no visit
//   U14 a copy read after the answer has landed does not join over the stretch: no hole, nothing asked
//   F1 - F7 the rule alone (reducer `unaskedFrom`)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { ACTION, keyOf } from './types'
import { unaskedFrom } from './reducer'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { idbGet } from '../../utils/barsIDB'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const day = (d) => Date.UTC(2026, 10, d, 5) / 1000            // ET midnight, winter time
const MON = day(16), TUE = day(17), WED = day(18)
const at = (d, h, m = 0, s = 0) => d + h * 3600 + m * 60 + s
const px = (t) => { const k = Math.floor(t / 60) % 97; return { o: 100 + k / 100, h: 100.5 + k / 100, l: 99.5 + k / 100, c: 100.2 + k / 100, v: 100 + k } }
/** Every candle of `tf` minutes the name traded, 04:00 to 20:00 of the last ten trading days, but for those `quiet` names. */
function tapeOf(tf, quiet) {
  const out = []
  for (const d of [day(5), day(6), day(9), day(10), day(11), day(12), day(13), MON, TUE, WED]) for (let m = 240; m < 1200; m += tf) if (!quiet?.(d + m * 60)) out.push({ t: d + m * 60, ...px(d + m * 60) })
  return out
}
function server({ tf = 1, quiet = null } = {}) {
  const tape = tapeOf(tf, quiet), asks = [], srv = { asks, fail: () => false }
  srv.request = vi.fn(async (url) => {
    const u = new URL(String(url), 'http://x'), q = Object.fromEntries(u.searchParams), now = Date.now() / 1000
    const ask = { at: now, since: q.since != null ? Number(q.since) : null, mute: false, bars: Number(q.bars), to: q.to ?? null }
    asks.push(ask)
    await new Promise((r) => setTimeout(r, 120))
    if (srv.fail(ask)) throw Object.assign(new Error('502'), { status: 502 })
    const done = tape.filter((b) => b.t + tf * 60 <= now), rows = ask.since != null ? done.filter((b) => b.t > ask.since) : done.slice(-ask.bars)
    ask.rows = rows.length
    srv.mute?.(ask)
    const cur = Math.floor(now / (tf * 60)) * tf * 60
    return { ticker: 'QQ', tf: String(tf), bars: rows, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:QQ:${tf}:eth-clock`, series_rev: Math.round(now * 1000), history_rev: 1,
      verified_through: Math.floor(now / 60) * 60, complete_through: ask.mute ? null : done.at(-1).t + tf * 60, tail_status: 'current', developing: { t: cur, ...px(cur), rev: Math.round(now * 1000) } }
  })
  return srv
}
/** A device copy of regular-hours rows, complete through the close of day `last`. */
function deviceThrough(last) {
  const rows = tapeOf(1).filter((b) => isRthBar(b.t) && b.t < last + 86400).slice(-1000)
  const hit = (s, tf) => (s === 'QQ' && tf === '1' ? { rows, n: rows.length, through: Date.UTC(2026, 10, new Date(last * 1000).getUTCDate() + 1) / 1000, savedAt: (last + 21 * 3600) * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, rthWholeFrom: null } : null)
  return { peek: vi.fn(hit), read: vi.fn(async (s, tf) => hit(s, tf)) }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const open = (srv, device = null, io = null) => createBarStore({ ...(io ? { io } : null), request: srv.request, device, history: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => { const h = setTimeout(fn, 0); return () => clearTimeout(h) } })
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
/** One visit: a chart of the key open for `ms`; `leave` false: it stays. */
async function visit(store, key, ms, opts = {}) { const off = store.subscribe(key, () => {}, { session: 'rth', ...opts }); await tick(ms); return off }
/** Yesterday's (`when`) visit in a page of its own: the copy it leaves in the browser. */
async function yesterday(srv, key, when = at(TUE, 10, 0, 20)) {
  vi.setSystemTime(when * 1000)
  const store = open(srv), off = await visit(store, key, 5000)
  off(); await tick(3000); store.dispose(); await tick(1000)
  memClear(); srv.asks.length = 0
}
/** The minutes of 04:00 to 20:00 missing between the first and the last candle held. */
function missing(s, tf = 1) {
  const held = new Set(s.bars.map((b) => b.t)), out = []
  for (const b of tapeOf(tf)) if (b.t > s.bars[0].t && b.t < s.bars[s.bars.length - 1].t && !held.has(b.t)) out.push(b.t)
  return out
}
const extra = (srv) => srv.asks.filter((a) => a.since != null && a.since < at(WED, 4))
const KEY = keyOf({ sym: 'QQ', tf: '1' })

describe('the stretch between a saved copy and the first answer', () => {
  it('U1 + U2 the hour is asked for once, after the first picture, and nothing held from the answer on changes', async () => {
    const srv = server()
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const store = open(srv)
    await visit(store, KEY, 400)
    const first = store.peek(KEY)
    expect(srv.asks).toHaveLength(1)
    expect(srv.asks[0]).toMatchObject({ since: null, bars: 960 })
    expect(first.restSeen).toBe(true)
    expect(first.bars[0].t).toBeLessThan(at(TUE, 10))                      // the older candles are there at once, as ever
    expect(missing(first)).toHaveLength(60)
    expect([missing(first)[0], missing(first).at(-1)]).toEqual([at(TUE, 10, 0), at(TUE, 10, 59)])
    const from = srv.asks[0].at
    await tick(4000)
    const s = store.peek(KEY)
    expect(missing(s)).toEqual([])
    expect(extra(srv)).toHaveLength(1)
    expect(extra(srv)[0].at - from).toBeGreaterThanOrEqual(1)               // never beside the first picture
    expect(extra(srv)[0].since).toBeGreaterThan(at(TUE, 9, 55))
    expect(extra(srv)[0].rows).toBeLessThan(1100)
    const a0 = at(TUE, 11), tail = (x) => x.bars.filter((b) => b.t >= a0 && b.t < at(WED, 11)).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
    expect(tail(s)).toEqual(tail(first))
    await tick(200_000)
    expect(extra(srv)).toHaveLength(1)
    store.dispose()
  })

  it('U3 a copy that meets the answer: no request more', async () => {
    const srv = server()
    await yesterday(srv, KEY, at(TUE, 12, 30))
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const store = open(srv)
    await visit(store, KEY, 100_000)
    expect(missing(store.peek(KEY))).toEqual([])
    expect(extra(srv)).toEqual([])
    store.dispose()
  })

  it('U4 nothing traded in that hour: asked once, never again, on no later visit either', async () => {
    const srv = server({ quiet: (t) => t >= at(TUE, 10, 1) && t < at(TUE, 11) || (t >= at(TUE, 4) && t < at(TUE, 4, 30)) })
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 12, 0, 7) * 1000)
    const store = open(srv)
    const off = await visit(store, KEY, 100_000)
    expect(extra(srv)).toHaveLength(1)
    off(); await tick(3000); store.dispose(); await tick(1000); memClear()
    const again = open(srv)
    await visit(again, KEY, 100_000)
    expect(extra(srv)).toHaveLength(1)
    again.dispose()
  })

  it('U5 a member who passes through asks nothing; the next visit closes it', async () => {
    const srv = server()
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const store = open(srv)
    const off = await visit(store, KEY, 600)
    off(); await tick(5000)
    expect(extra(srv)).toEqual([])
    store.dispose(); await tick(1000); memClear()
    const again = open(srv)
    await visit(again, KEY, 5000)
    expect(missing(again.peek(KEY))).toEqual([])
    expect(extra(srv)).toHaveLength(1)
    again.dispose()
  })

  it('U6 a hidden chart asks nothing until it is shown', async () => {
    const srv = server()
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const store = open(srv)
    const off = await visit(store, KEY, 20_000, { hidden: true, priority: 'background' })
    expect(missing(store.peek(KEY))).toHaveLength(60)
    expect(extra(srv)).toEqual([])
    off.setHidden(false)
    await tick(5000)
    expect(missing(store.peek(KEY))).toEqual([])
    expect(extra(srv)).toHaveLength(1)
    store.dispose()
  })

  it('U7 a page left open overnight', async () => {
    for (const copies of [false, true]) {
      const srv = server()
      vi.setSystemTime(at(TUE, 10, 0, 20) * 1000)
      const since = (s) => missing(s).filter((t) => t >= at(TUE, 4))         // (a device copy has regular hours only, further back)
      const old = deviceThrough(MON), night = deviceThrough(TUE), dev = () => (Date.now() / 1000 < at(WED, 0) ? old : night)
      const store = open(srv, copies ? { peek: (...a) => dev().peek(...a), read: (...a) => dev().read(...a) } : null), off = await visit(store, KEY, 5000)
      off(); await tick(3000)
      srv.asks.length = 0
      vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
      await visit(store, KEY, 400)
      expect(srv.asks[0].since).toBe(null)
      expect(since(store.peek(KEY)).length).toBeGreaterThan(55)
      await tick(5000)
      expect(since(store.peek(KEY))).toEqual([])
      expect(extra(srv)).toHaveLength(1)
      store.dispose(); await tick(1000); memClear(); fakeDb._clear()
    }
  })

  it('U8 the device copy of last night fills it by itself; the one of the night before does not', async () => {
    for (const [last, asked] of [[TUE, 0], [MON, 1]]) {
      const srv = server()
      fakeDb._clear()
      await yesterday(srv, KEY)
      vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
      const store = open(srv, deviceThrough(last))
      await visit(store, KEY, 400)
      const rth = missing(store.peek(KEY)).filter(isRthBar).length
      expect([last === TUE ? 'last night' : 'the night before', rth]).toEqual([last === TUE ? 'last night' : 'the night before', asked ? 60 : 0])
      await tick(5000)
      expect(missing(store.peek(KEY)).filter(isRthBar)).toEqual([])
      expect(extra(srv)).toHaveLength(asked)
      store.dispose(); await tick(1000); memClear()
    }
  })

  it('U9 a request that fails is made again', async () => {
    const srv = server()
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    let left = 1
    srv.fail = (a) => a.since != null && a.since < at(WED, 4) && left-- > 0
    const store = open(srv)
    await visit(store, KEY, 60_000)
    expect(missing(store.peek(KEY))).toEqual([])
    expect(extra(srv)).toHaveLength(2)
    store.dispose()
  })

  it('U10 5-minute candles reach back further than any saved copy', async () => {
    const srv = server({ tf: 5 }), key = keyOf({ sym: 'QQ', tf: '5' })
    for (const [d, h] of [[TUE, 10], [day(13), 10], [day(10), 10]]) {
      fakeDb._clear()
      await yesterday(srv, key, at(d, h, 0, 20))
      vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
      const store = open(srv)
      await visit(store, key, 40_000)
      expect(missing(store.peek(key), 5)).toEqual([])
      expect(srv.asks.filter((a) => a.since != null && a.since < at(TUE, 4))).toEqual([])
      store.dispose(); await tick(1000); memClear()
    }
  })

  it('U11 a page left open for a week', async () => {
    const srv = server()
    vi.setSystemTime(at(day(11), 10, 0, 20) * 1000)
    const store = open(srv), off = await visit(store, KEY, 5000)
    off(); await tick(3000)
    srv.asks.length = 0
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    await visit(store, KEY, 60_000)
    expect(store.peek(KEY).restSeen).toBe(true)
    expect(extra(srv)).toEqual([])
    store.dispose()
  })

  it('U12 an answer that vouches for nothing', async () => {
    const srv = server({ quiet: (t) => t >= at(TUE, 10) && t < at(TUE, 11) })
    await yesterday(srv, KEY)
    srv.mute = (a) => { a.mute = a.since != null }
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const store = open(srv)
    await visit(store, KEY, 300_000)
    expect(srv.asks.length, 'NON-VACUITY: it kept asking for newer candles').toBeGreaterThan(3)
    expect(extra(srv)).toHaveLength(1)
    store.dispose()
  })

  it('U13 a thin name', async () => {
    const srv = server({ quiet: (t) => (t / 60) % 7 > 0 })
    await yesterday(srv, KEY)
    for (const [h, m] of [[9, 41], [9, 58], [11, 3]]) {
      vi.setSystemTime(at(WED, h, m, 7) * 1000)
      const store = open(srv)
      await visit(store, KEY, 200_000)
      expect(store.peek(KEY).sealedSpans.length, 'its seals').toBeGreaterThan(0)
      store.dispose(); await tick(1000); memClear()
    }
    expect(srv.asks.length, 'NON-VACUITY').toBeGreaterThan(9)
    const at0 = srv.asks.map((a) => a.since).filter((t) => t != null)
    expect(at0.filter((t, i) => i && t < at0[i - 1]), 'no request reached back behind one before it').toEqual([])
  })

  it('U14 the copy is read after the answer has landed', async () => {
    const srv = server()
    await yesterday(srv, KEY)
    vi.setSystemTime(at(WED, 11, 0, 7) * 1000)
    const io = { idbGet: async (...a) => { const got = await idbGet(...a); await new Promise((r) => setTimeout(r, 900)); return got } }
    const store = open(srv, null, io)
    await visit(store, KEY, 500)
    expect(store.peek(KEY).restSeen).toBe(true)
    expect(store.peek(KEY).bars[0].t, 'NON-VACUITY: the answer alone').toBeGreaterThan(at(TUE, 10))
    await tick(30_000)
    expect(missing(store.peek(KEY))).toEqual([])
    expect(extra(srv)).toEqual([])
    store.dispose()
  })
})

describe('unaskedFrom', () => {
  const row = (t, more) => ({ t, ...px(t), src: 'rest', ...more }), min = (a, b) => { const out = []; for (let t = a; t < b; t += 60) out.push(row(t)); return out }
  const T0 = at(TUE, 9, 30), OLD = at(TUE, 10), NEW = at(TUE, 11)
  const st = (more = {}) => ({ key: KEY, sym: 'QQ', tf: '1', grid: 'eth-clock', fullFrom: NEW, bars: [...min(T0, OLD), ...min(NEW, NEW + 1800)], sealedSpans: [[T0, OLD], [NEW, NEW + 1800]], ...more })
  it('F1 from the last row before the stretch', () => { expect(unaskedFrom(st())).toBe(OLD - 60) })
  it('F2 from where the older seal ends when rows no answer has spoken for follow it', () => {
    expect(unaskedFrom(st({ bars: [...min(T0, OLD + 180), ...min(NEW, NEW + 1800)] }))).toBe(OLD)
  })
  it('F3 no stretch: one seal; the two meet; only the night lies between; no full answer', () => {
    expect(unaskedFrom(st({ sealedSpans: [[T0, NEW + 1800]] }))).toBe(null)
    expect(unaskedFrom(st({ bars: min(T0, NEW + 1800) }))).toBe(null)
    const eve = at(TUE, 20), dawn = at(WED, 4)
    expect(unaskedFrom(st({ fullFrom: dawn, bars: [...min(eve - 600, eve), ...min(dawn, dawn + 600)], sealedSpans: [[eve - 600, eve], [dawn, dawn + 600]] }))).toBe(null)
    expect(unaskedFrom(st({ fullFrom: null }))).toBe(null)
    expect(unaskedFrom(st({ fullFrom: T0 }))).toBe(null)
  })
  it('F4 rows of the device or of the lake stand before the newer seal', () => {
    for (const mark of ['dv', 'lk']) expect(unaskedFrom(st({ bars: [...min(T0, OLD), row(NEW - 300, { [mark]: true }), ...min(NEW, NEW + 1800)] }))).toBe(null)
  })
  it('F6 the seal before the full answer counts, no other pair', () => {
    const eve = at(MON, 15)
    expect(unaskedFrom(st({ bars: [...min(eve, eve + 600), ...min(T0, OLD), ...min(NEW, NEW + 1800)], sealedSpans: [[eve, eve + 600], [T0, OLD], [NEW, NEW + 1800]] }))).toBe(OLD - 60)
    const later = [NEW + 2400, NEW + 3000]                                  // (a delta's seal, behind ten quiet minutes)
    expect(unaskedFrom(st({ bars: [...min(T0, OLD), ...min(NEW, NEW + 1800), ...min(...later)], sealedSpans: [[T0, OLD], [NEW, NEW + 1800], later] }))).toBe(OLD - 60)
    expect(unaskedFrom(st({ fullFrom: T0, bars: [...min(T0, NEW + 1800), ...min(...later)], sealedSpans: [[T0, NEW + 1800], later] }))).toBe(null)
  })
  it('F7 the mark stays with its rows: no other copy takes it away, before the answer or after', () => {
    vi.setSystemTime((NEW + 1800) * 1000)
    const rows = (a, b) => ({ bars: min(a, b).map(({ t }) => ({ t, ...px(t) })) })
    const fresh = () => { const store = open(server()); store.registry.acquire(KEY); return [store, () => store.registry.getSnapshot(KEY), (type, payload) => store.registry.dispatch(KEY, { type, key: KEY, gen: store.registry.getSnapshot(KEY).gen, payload: { ticker: 'QQ', tf: '1', contract: 1, grid: 'eth-clock', cache_key: 'b1:QQ:1:eth-clock', history_rev: 1, ...payload } })] }
    const [a, now, land] = fresh()
    land(ACTION.REST_FULL, { ...rows(NEW, NEW + 1800), series_rev: 2, complete_through: NEW + 1800 })
    expect(now().fullFrom).toBe(NEW)
    land(ACTION.IDB_HIT, { ...rows(NEW - 600, NEW + 60), series_rev: 1, full_from: T0 })
    expect(now().bars[0].t, 'NON-VACUITY: it joined').toBe(NEW - 600)
    expect(now().fullFrom).toBe(NEW)
    a.dispose()
    const [b, seen, copy] = fresh()
    copy(ACTION.IDB_HIT, { ...rows(NEW, NEW + 1200), series_rev: 1, full_from: NEW })
    copy(ACTION.IDB_HIT, { ...rows(NEW, NEW + 1500), series_rev: 1 })
    expect(seen().bars.length, 'NON-VACUITY: the second joined').toBe(25)
    expect(seen().fullFrom).toBe(NEW)
    b.dispose()
  })
  it('F5 nothing older is held, or a daily series', () => {
    expect(unaskedFrom(st({ bars: min(NEW, NEW + 1800) }))).toBe(null)
    expect(unaskedFrom(st({ tf: 'D' }))).toBe(null)
    expect(unaskedFrom(null)).toBe(null)
  })
})

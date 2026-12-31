// @vitest-environment jsdom
// THE EXTENDED COPIES' OWN OFF ON AN OPEN PAGE (2026-12-30, deviceStore/ethSwitch.js ethSwitchOffNow). ETH_PACKS_ENABLED=0 on
// web sends `uct_eth_packs=0` with every auth answer and every price poll; an open page's device client reads the jar on its
// visible beat. Until then the switch was read once per page load, so a tab left open went on painting from copies the
// server had taken back. Through the real store and the real prefetch facade:
//   EO1 before it the extended copy paints at once; once it is seen no door paints it and the switch asks the server, while
//       an ordinary copy held beside it paints on
//   EO2 at it the keys that hold extended rows are asked again now, and only they. The chart on screen keeps its candles,
//       every one, until the answer's own replace them
//   EO3 a copy whose read was still out joins nothing, and no ordinary copy joins extended rows without a server answer
//   EO4 from it on the device is asked for the ordinary copy alone, and for the extended 60m not at all; which session a
//       chart asks for is the one on screen, no longer what was noted while the copies were on
//   EO5 what is not that OFF changes nothing: no cookie, a share, a browser on by its own word, a store with no device source
//   EO6 nor is a store told that is gone
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, deviceRefusalOf } from './prefetch'
import { keyOf, ACTION } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours, deviceSlotFor, ethPacksWanted, askerExtended, noteChartSession } from '../deviceStore/extHours'
import { ethSwitchOffNow, ethSwitchOn, ethOffSeen, ETH_PACKS_KEY } from '../deviceStore/ethSwitch'
import { setViewShowExtended } from '../../utils/viewSession'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                     // Wed 2026-11-18 21:00 ET
const CLOSE_20 = Date.UTC(2026, 10, 19, 1, 0) / 1000           // 20:00 ET
/** The newest `n` 5m bars before 20:00 ET, 04:00-20:00 ET days. */
function both(n, c = 5.05) {
  const out = []
  for (let t = CLOSE_20 - 300; out.length < n; t -= 300) {
    const etMin = ((t - 5 * 3600) % 86400) / 60                // (EST)
    const day = new Date((t - 5 * 3600) * 1000).getUTCDay()
    if (day !== 0 && day !== 6 && etMin >= 240 && etMin < 1200) out.unshift({ t, o: 5, h: 5.1, l: 4.9, c, v: 100 })
  }
  return out
}
const hit = (rows, eth) => ({ rows, n: rows.length, through: CLOSE_20, savedAt: CLOSE_20 * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, ...(eth ? { eth: true } : {}) })
const X = both(COVER_ROWS)
const MAIN = both(COVER_ROWS * 4).filter((r) => isRthBar(r.t))
const KEY = keyOf({ sym: 'AAA', tf: '5' })
const jar = (v) => { document.cookie = v == null ? 'uct_eth_packs=; max-age=0; path=/' : `uct_eth_packs=${v}; path=/` }
const off = () => { jar('0'); return ethSwitchOffNow() }       // (what the device client's beat does)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT); jar(null); localStorage.removeItem(ETH_PACKS_KEY); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => { vi.useRealTimers(); jar(null); localStorage.removeItem(ETH_PACKS_KEY); _resetExtHours(); setViewShowExtended(false) })

function boot({ copies = { e5: hit(X, true), 5: hit(MAIN, false) }, read = async (s, t) => copies[t] ?? null, device = undefined } = {}) {
  const dev = device !== undefined ? device : { peek: vi.fn((s, t) => copies[t] ?? null), read: vi.fn(read) }
  const asks = []
  const store = createBarStore({
    request: vi.fn((url) => new Promise((resolve) => { asks.push({ url: String(url), resolve }) })), device: dev,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  const land = async (sym = 'AAA', showExtended = true) => { await pf.deviceWarm(sym, '5', { showExtended }); await vi.advanceTimersByTimeAsync(20) }
  return { store, pf, dev, asks, land, slots: () => [...new Set(dev.read.mock.calls.map((c) => c[1]))] }     // (which slots were read)
}

describe("the extended copies' own OFF on an open page", () => {
  it('EO1 no door paints an extended copy once it is seen, and the switch asks the server; an ordinary copy paints on', async () => {
    const b = boot()
    await b.land()
    await b.land('BBB', false)                                       // a regular-hours chart's: the ordinary copy
    expect(b.slots()).toEqual(['e5', '5'])
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: true, held: 'device' })
    expect(b.pf.peekDisplayable('BBB', '5', { showExtended: false })).toBe(true)
    expect(off()).toBe(true)
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: false, reason: 'killed', held: 'device' })
    expect(b.pf.peekDisplayable('AAA', '5', { showExtended: true })).toBe(false)
    expect(b.pf.devicePaints('AAA', '5', { showExtended: true })).toBe(false)
    expect(b.pf.peekDisplayable('BBB', '5', { showExtended: false }), 'the ordinary copy').toBe(true)
    let outcome = null
    b.pf.prepareForDisplay('AAA', '5', { showExtended: true }).then((o) => { outcome = o })
    await vi.advanceTimersByTimeAsync(200)
    expect(outcome).toBeNull()                                       // not 'current' on the copy: the server is asked
    expect(b.asks.some((a) => a.url.includes('/api/bars/AAA'))).toBe(true)
    b.store.dispose()
  })

  it('EO1b the one refusal: rows of an extended copy, on either view, and no other rows', async () => {
    const b = boot()
    await b.land()
    const s = b.store.peek(KEY)
    const of = (over, o) => deviceRefusalOf({ ...s, ...over }, { extended: true, through: CLOSE_20, nowMs: NIGHT, ...o })
    expect(of({}, {})).toBeNull()                                    // (the control)
    expect(of({}, { ethOff: true })).toBe('killed')
    expect(of({}, { ethOff: true, extended: false })).toBe('killed')
    expect(of({ deviceExt: false }, { ethOff: true, extended: false })).toBeNull()
    expect(of({ restSeen: true }, { ethOff: true })).toBeNull()
    off()
    expect(of({}, {})).toBe('killed')                                // (every caller: the page's own latch is the default)
    b.store.dispose()
  })

  it('EO2 at it the extended key is asked again, once and alone; the candles on screen stay until the answer has them', async () => {
    const b = boot()
    await b.land()
    await b.land('BBB', false)
    const seen = []
    const letGo = b.store.subscribe(KEY, () => { seen.push(b.store.getSnapshot(KEY).bars.length) }, { session: 'eth' })
    const kick = vi.spyOn(b.store.network, 'kick')
    const before = b.store.peek(KEY)
    expect(before.bars.length).toBe(COVER_ROWS)
    expect(off()).toBe(true)
    expect(kick.mock.calls.map((c) => c[0])).toEqual([KEY])
    expect(ethSwitchOffNow()).toBe(true)                             // a later beat: nothing again
    expect(kick).toHaveBeenCalledTimes(1)
    expect(b.store.peek(KEY).bars).toEqual(before.bars)              // nothing blanked
    expect(b.store.peek(KEY).deviceThrough ?? null).toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    const ask = b.asks.filter((a) => a.url.includes('/api/bars/AAA')).at(-1)
    expect(ask, 'the server is asked').toBeTruthy()
    expect(ask.url).not.toMatch(/[?&]since=/)                        // ...for its whole first page
    expect(b.store.peek(KEY).bars).toEqual(before.bars)
    ask.resolve({                                                    // the server's closes are its own
      ticker: 'AAA', tf: '5', bars: both(COVER_ROWS, 5.06), contract: 1, grid: 'eth-clock', session: 'eth', cache_key: 'b1:AAA:5:eth-clock',
      series_rev: 9000, history_rev: 1, verified_through: CLOSE_20, complete_through: CLOSE_20, tail_status: 'verified', developing: null,
    })
    await vi.advanceTimersByTimeAsync(20)
    const after = b.store.peek(KEY)
    expect(after.restSeen).toBe(true)
    expect(after.bars.map((r) => r.t)).toEqual(before.bars.map((r) => r.t))
    expect(new Set(after.bars.map((r) => r.c))).toEqual(new Set([5.06]))
    expect(seen.every((n) => n >= COVER_ROWS), 'never fewer candles than before').toBe(true)
    letGo()
    b.store.dispose()
  })

  it('EO3 a copy still being read joins nothing; an ordinary copy joins no extended rows without an answer', async () => {
    let give = null
    const late = boot({ read: (s, t) => (t === 'e5' ? new Promise((r) => { give = () => r(hit(X, true)) }) : Promise.resolve(null)) })
    late.dev.peek.mockReturnValue(null)
    late.pf.deviceWarm('AAA', '5', { showExtended: true })
    await vi.advanceTimersByTimeAsync(20)
    expect(give, 'NON-VACUITY: the read is out').toBeTypeOf('function')
    off()
    give()
    await vi.advanceTimersByTimeAsync(20)
    expect(late.store.peek(KEY)?.deviceRows).not.toBe(true)
    late.store.dispose()

    jar(null); _resetExtHours({ on: true, account: true })
    const b = boot()
    await b.land()
    off()
    setViewShowExtended(false)
    await b.land('AAA', false)                                       // a regular-hours chart asks for the same key
    expect(b.slots(), 'NON-VACUITY: the ordinary copy was read').toContain('5')
    const s = b.store.peek(KEY)
    expect(s.deviceExt).toBe(true)
    expect(s.bars[0].t).toBe(X[0].t)
    expect(b.pf.peekDisplayable('AAA', '5', { showExtended: false })).toBe(false)
    b.store.dispose()
  })

  it('EO4 from it on the device is asked for the ordinary copy alone', async () => {
    const b = boot()
    expect([deviceSlotFor('5', true), deviceSlotFor('60e', true)]).toEqual(['e5', 'e60'])
    off()
    expect([deviceSlotFor('5', true), deviceSlotFor('60e', true)]).toEqual(['5', null])
    expect([ethSwitchOn(), ethPacksWanted(), ethOffSeen()]).toEqual([false, false, true])
    await b.land()
    expect(b.slots()).toEqual(['5'])
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: false, reason: 'ext-hours' })
    b.store.dispose()
  })

  it('EO4b which session asks for a key is the chart on screen\'s from it on: a note from before it speaks for nobody', () => {
    noteChartSession(KEY, true); noteChartSession('AAA_15', false)
    setViewShowExtended(false)
    expect([askerExtended(KEY), askerExtended('AAA_15')]).toEqual([true, false])
    off()
    noteChartSession(KEY, true)
    expect([askerExtended(KEY), askerExtended('AAA_15')]).toEqual([false, false])
    setViewShowExtended(true)
    expect([askerExtended(KEY), askerExtended('AAA_15')]).toEqual([true, true])
  })

  it('EO5 no cookie, a share, or a browser on by its own word: nothing changes; nor does a store with no device source', async () => {
    const b = boot()
    await b.land()
    for (const v of [null, '10', '100', 'junk']) {
      jar(v)
      expect(ethSwitchOffNow(), String(v)).toBe(false)
      expect(b.pf.peekDisplayable('AAA', '5', { showExtended: true }), String(v)).toBe(true)
    }
    localStorage.setItem(ETH_PACKS_KEY, '1')
    expect(off()).toBe(false)
    expect(b.pf.peekDisplayable('AAA', '5', { showExtended: true })).toBe(true)
    b.store.dispose()

    localStorage.removeItem(ETH_PACKS_KEY); jar(null)
    const none = boot({ device: null })
    none.store.registry.dispatch(KEY, { type: ACTION.MEM_HIT, key: KEY, payload: { sym: 'AAA', bars: X } })
    const before = none.store.peek(KEY)
    const kick = vi.spyOn(none.store.network, 'kick'), looked = vi.spyOn(none.store.registry, 'keys')
    expect(off()).toBe(true)
    expect(none.store.peek(KEY)).toBe(before)
    expect(kick).not.toHaveBeenCalled()
    expect(looked, 'it does not listen').not.toHaveBeenCalled()
    none.store.dispose()
  })

  it('EO6 a store that is gone is not told', async () => {
    const b = boot()
    await b.land()
    const kick = vi.spyOn(b.store.network, 'kick')
    b.store.dispose()
    const before = b.store.peek(KEY)
    expect(before.deviceExt, 'NON-VACUITY: it still holds their rows').toBe(true)
    expect(off()).toBe(true)
    expect(kick).not.toHaveBeenCalled()
    expect(b.store.peek(KEY)).toBe(before)
  })
})

// "NOTHING TRADED SINCE" (2026-12-29, heldVouch.js, `uct.press.vouch`): a copy the page holds from the server is shown in the
// press when a witness says that the name did not trade since: the device's copy of today ('device'), or the server's own
// proof, whoever asked for it ('server'). The real store and facade; the server and the device are one market told twice
// (testing/quietMarket), so no rail writes the two sides' rows apart.
//   W1 each witness, in every session a chart shows: the regular one; extended hours before the open, in the session and after
//      the close; 1m, 5m, 15m, 60m and the extended 60m (the clock's hours). CONTROL: without the word the switch waits.
//   W2 the extended 60m, where `edgeSettled` says nothing. CONTROL: without the word the switch waits (since 2026-12-30)
//   D* what the device's word must say          S* what the server's proof must be        N* where nobody may speak
//   A* when the device is asked, and what       T* two tabs
//   L* a live candle on the copy (the stream's frame can land before the tail's answer) proves nothing about the closed ones
//   M* the page a member has, nothing set (the switch is on since 2027-01-01): both witnesses; '0' none; outside a session as with '0'
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, viewKeyFor } from './prefetch'
import { createHeldVouch, TAILS_PER_ASK } from './heldVouch'
import { appHeldVouch, PRESS_VOUCH_KEY, __setPressVouchForTests } from './heldVouchSwitch'
import { keyOf, parseKey } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, answerOf, wordOf, minuteMessage } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended, holdOvernightView } from '../../utils/viewSession'
import { _resetExtHours } from '../deviceStore/extHours'
import { noteDeviceStoreStopped, __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { markFirstChartPaint, __resetFirstChartPaint } from '../../lib/firstChartPaint'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
/** Every minute of a regular session. */
const session = (iso, close = [15, 59]) => steady(et(iso, 9, 30), et(iso, ...close))
/** A name that traded every minute today from `open` to its last trade, and all of yesterday's session. */
const quietSince = (hh, mm, open = [9, 30]) => [...session(THU), ...steady(et(FRI, ...open), et(FRI, hh, mm))]

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); __resetChartSpeedForTests() })

/** The channel the device's worker speaks on, heard by every page of the site. */
function createHub() {
  const open = []
  return { open, makeChannel: (name) => { const ch = { name, onmessage: null }; open.push(ch); return ch }, post: (data) => { for (const ch of open) ch.onmessage?.({ data }) } }
}

/**
 * One page. `trades`: sym -> its trades. `packs`: this browser holds the extended-hours packs. `mode`: the switch (null: off; 'page': the
 * page's own, with what this browser stored).
 * Time only runs forward (`go`), so the wall clock and the ages move together.
 */
function world({ mode = '1', ext = false, packs = ext, trades, iso = FRI, start = et(iso, 4, 0) - 3600, hub = createHub(), store = 'on', push = false }) {
  vi.setSystemTime(start * 1000)
  _resetExtHours({ on: packs, account: packs })
  setViewShowExtended(ext)
  const dev = { through: 0, none: new Set() }
  const device = { tails: vi.fn(async (syms, slot) => syms.map((s) => (dev.none.has(s) || !trades[s] ? null : wordOf(trades[s], slot, dev.through)))) }
  const server = { opts: {}, late: null }
  const request = vi.fn(async (url) => {
    if (server.late) await server.late
    const p = parseKey(server.key)
    if (!String(url).startsWith('/api/bars/')) throw new Error('not in this rail')
    return answerOf(p.sym, trades[p.sym], p.cacheTf, Math.floor(Date.now() / 1000), server.opts)
  })
  const vis = { on: true }
  const stream = fakeStream()
  const s = createBarStore({
    request, stream, pushEnabled: () => push, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  let rule = null
  const pf = createPrefetch({
    store: s, tickerMeta: () => {}, extended: () => ext, visible: () => vis.on, deviceSource: () => (store === 'on' ? device : null),
    heldVouch: (deps) => (mode === 'page' ? appHeldVouch({ ...deps, makeChannel: hub.makeChannel })
      : mode ? (rule = createHeldVouch({ ...deps, mode, makeChannel: hub.makeChannel })) : null),
  })
  const w = {
    store: s, pf, device, dev, server, stream, vis, hub, request, ext, trades,
    status: () => rule.status(),
    key: (sym, tf) => keyOf({ sym, tf, session: ext ? 'eth' : 'rth' }),
    async go(to) { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) },
    /** A list's warm of (sym, tf) is answered at `at`: never the switch's own ask. */
    async answered(sym, tf, at, opts = {}) {
      await w.go(at)
      const key = w.key(sym, tf)
      server.key = key; server.opts = opts
      pf.prefetch([key], { priority: 'urgent' })
      await vi.advanceTimersByTimeAsync(20)
      expect(s.peek(key)?.restSeen, `the server answered ${key}`).toBe(true)
      return s.peek(key)
    },
    /** The device applied the minute that ends at `through`, 9 s later, and says so. */
    async minute(through) {
      await w.go(through + 9)
      dev.through = through
      hub.post(minuteMessage(iso, through))
      await vi.advanceTimersByTimeAsync(1)
    },
    /** May the switch show (sym, tf) in the press, now? */
    shows: (sym, tf) => pf.peekDisplayable(sym, tf, { showExtended: ext }),
    /** Who says so. */
    who: (sym, tf) => pf.vouchedBy(sym, tf, { showExtended: ext }),
    /** ...and is it that word which ends the switch's wait? */
    ends: (sym, tf) => pf.vouchedBy(sym, tf, { showExtended: ext, ending: true }),
  }
  return w
}

// [the chart, extended hours?, timeframe, its last trade, the open of its day, answered at, pressed at (the minute before it applied), an answer whose
//  proof reaches the newest closed candle lands at]
const CHARTS = [
  ['1m, regular hours', false, '1', [10, 21], [9, 30], [10, 33], [10, 46, 45], [10, 46, 40]],
  ['5m, regular hours', false, '5', [10, 21], [9, 30], [10, 33], [10, 46, 20], [10, 45, 40]],
  ['60m, regular hours', false, '60', [10, 21], [9, 30], [10, 40], [12, 46, 20], [12, 30, 40]],
  ['5m with extended hours, before the open', true, '5', [7, 21], [4, 0], [7, 33], [7, 46, 20], [7, 45, 40]],
  ['5m with extended hours, in the session', true, '5', [10, 21], [4, 0], [10, 33], [10, 46, 20], [10, 45, 40]],
  ['5m with extended hours, after the close', true, '5', [16, 21], [4, 0], [16, 33], [16, 46, 20], [16, 45, 40]],
  ['15m with extended hours, after the close', true, '15', [16, 21], [4, 0], [16, 33], [17, 16, 20], [17, 15, 40]],
]
const HOURS = [
  ['before the open', [5, 21], [6, 5], [7, 46, 20], [7, 0, 40]],
  ['in the session', [10, 21], [11, 5], [12, 46, 20], [12, 0, 40]],
  ['after the close', [16, 21], [17, 5], [18, 46, 20], [18, 0, 40]],
]

describe.each(CHARTS)('W1 %s: a name quiet since before the page read it', (_, ext, tf, last, open, answered, pressed, proved) => {
  const trades = { QQ: quietSince(...last, open) }
  const at = et(FRI, ...pressed)

  it('the device says so: shown in the press; without its word the switch waits, as with the switch off', async () => {
    for (const mode of [null, 'device']) {
      const w = world({ mode, ext, trades })
      await w.answered('QQ', tf, et(FRI, ...answered))
      await w.go(Math.floor(at / 60) * 60 - 1)
      expect(w.shows('QQ', tf), 'CONTROL: no word yet').toBe(false)
      await w.minute(Math.floor(at / 60) * 60)
      await w.go(at)
      expect([mode, w.shows('QQ', tf), w.who('QQ', tf), w.ends('QQ', tf)]).toEqual(mode ? ['device', true, 'device', 'device'] : [null, false, null, null])
    }
  })

  it('the server\'s proof says so, whoever asked: shown in the press; not with the switch off', async () => {
    for (const mode of [null, 'server']) {
      const w = world({ mode, ext, trades })
      await w.answered('QQ', tf, et(FRI, ...proved))
      await w.go(et(FRI, ...proved) + (tf === '1' ? 10 : 45))
      expect([mode, w.shows('QQ', tf), w.who('QQ', tf), w.ends('QQ', tf)]).toEqual(mode ? ['server', true, 'server', 'server'] : [null, false, null, null])
      expect(w.device.tails, 'the device is not asked for this witness').not.toHaveBeenCalled()
    }
  })
})

describe.each(HOURS)('W2 60m with extended hours, %s (the clock\'s hours)', (_, last, answered, pressed, proved) => {
  const trades = { QQ: quietSince(...last, [4, 0]) }
  it('a switch and a timeframe press have a witness where edgeSettled says nothing', async () => {
    for (const [mode, read, at] of [['device', answered, et(FRI, ...pressed)], ['server', proved, et(FRI, ...proved) + 45]]) {
      const w = world({ mode, ext: true, trades })
      await w.answered('QQ', '60', et(FRI, ...read))
      expect(w.key('QQ', '60')).toBe('QQ_60e')
      if (mode === 'device') await w.minute(Math.floor(at / 60) * 60)
      await w.go(at)
      expect([w.shows('QQ', '60'), w.pf.edgeSettled('QQ_60e', { showExtended: true }), w.who('QQ', '60')]).toEqual([true, null, mode])
      // (the server's proof ends that wait without this switch too: prefetch `_hoursKnownEmpty`)
      expect(w.pf.vouchedBy('QQ', '60', { showExtended: true, ending: true }), 'the word is what ends its wait').toBe(mode === 'device' ? mode : null)
    }
  })
  it('an hour that did trade since the copy was read: nobody vouches', async () => {
    const w = world({ mode: '1', ext: true, trades: { QQ: [...trades.QQ, [et(FRI, pressed[0] - 1, 40), 11]] } })
    await w.answered('QQ', '60', et(FRI, ...answered))
    const at = et(FRI, ...pressed)
    await w.minute(Math.floor(at / 60) * 60)
    await w.go(at)
    expect(w.who('QQ', '60')).toBe(null)
  })
})

/** The regular 5m chart of W1, read at 10:33 and pressed at 10:46:20, with one thing changed. */
async function pressed5({ trades = quietSince(10, 21), through = et(FRI, 10, 46), at = et(FRI, 10, 46, 20), read = et(FRI, 10, 33), opts = {}, before = null, ...o } = {}) {
  const w = world({ mode: 'device', trades: { QQ: trades }, ...o })
  await w.answered('QQ', '5', read, opts)
  if (before) await before(w)
  if (through != null) await w.minute(through)
  await w.go(at)
  return w
}
const said = (w) => [w.shows('QQ', '5'), w.who('QQ', '5')]
/** A row older than all this page holds of it: what a deeper page or a saved copy may still bring to an answered copy. */
const OLDER = { t: et(THU, 9, 25), o: 10, h: 10, l: 10, c: 10, v: 1 }

describe('D the device\'s word', () => {
  it('D1 a candle closed since: the switch waits for the server, as before', async () => {
    const w = await pressed5({ trades: [...quietSince(10, 21), [et(FRI, 10, 41), 10.9]] })
    expect(w.device.tails).toHaveBeenCalled()
    expect(said(w)).toEqual([false, null])
  })
  it('D2 a candle is forming now: the copy lacks it, and the switch waits', async () => {
    expect(said(await pressed5({ trades: [...quietSince(10, 21), [et(FRI, 10, 45, 30), 10.9]] }))).toEqual([false, null])
  })
  it('D3 the newest candle closed at another price, or the day holds another number of candles: it says nothing', async () => {
    const t = quietSince(10, 21)
    const w = await pressed5({ before: (x) => { x.trades.QQ = [...t.slice(0, -1), [t[t.length - 1][0], 10.77]] } })
    expect(said(w), 'the last trade corrected after the answer').toEqual([false, null])
    const n = await pressed5({ before: (x) => { x.trades.QQ = t.filter(([s]) => s < et(FRI, 9, 50) || s >= et(FRI, 9, 55)) } })
    expect(said(n), 'one candle of the morning is on one side only').toEqual([false, null])
  })
  it('D9 the newest candle is another one in any of its numbers: it says nothing', async () => {
    const t = quietSince(10, 19)
    // 10:20 to 10:25 in four trades: the open, the high, the low, the close; 100 shares each
    const market = ({ o = 10.5, h = 10.6, l = 10.4, c = 10.55, more = [] } = {}) => [...t, [et(FRI, 10, 20), o], [et(FRI, 10, 20, 20), h], [et(FRI, 10, 20, 40), l], ...more, [et(FRI, 10, 21), c]]
    const after = (trades) => pressed5({ trades: market(), before: (x) => { x.trades.QQ = trades } })
    expect(said(await after(market())), 'CONTROL: the same candle').toEqual([true, 'device'])
    for (const other of [{ o: 10.45 }, { h: 10.7 }, { l: 10.3 }, { c: 10.52 }, { more: [[et(FRI, 10, 20, 50), 10.5]] }]) {
      expect([other, ...said(await after(market(other)))]).toEqual([other, false, null])
    }
  })
  it('D10 its volume to 1%: a pack rounds volumes', async () => {
    const t = quietSince(10, 19)
    const market = (n) => [...t, ...Array.from({ length: n }, (_, i) => [et(FRI, 10, 20) + i / 10, 10.5])]
    const after = (n) => pressed5({ trades: market(200), before: (x) => { x.trades.QQ = market(n) } })
    expect(said(await after(202)), 'one in a hundred more').toEqual([true, 'device'])
    expect(said(await after(203))).toEqual([false, null])
  })
  it('D11 an answer read within 8 s of its newest candle\'s end may lack that candle\'s last minute: the device does not vouch for it', async () => {
    const trades = [...quietSince(10, 23), [et(FRI, 10, 24, 59), quietSince(10, 23).at(-1)[1]]]
    const at = (sec, opts) => pressed5({ trades, read: et(FRI, 10, 25, sec), opts })
    const short = await at(3, { storeLag: 5 })
    expect(short.store.peek('QQ_5').bars.at(-1), 'NON-VACUITY: the last trade was not stored yet, and the close is the same').toMatchObject({ t: et(FRI, 10, 20), v: 400 })
    expect(said(short)).toEqual([false, null])
    expect(said(await at(3, { storeLag: 0 })), 'whole, but nobody can know').toEqual([false, null])
    expect(said(await at(8, { storeLag: 5 })), 'CONTROL: 8 s after').toEqual([true, 'device'])
  })
  it('D4 a feed that stalled: no word that reaches the newest closed candle, or one over 2 minutes old', async () => {
    expect(said(await pressed5({ through: et(FRI, 10, 44), at: et(FRI, 10, 45, 50) })), '110 s old, it stops short of 10:45').toEqual([false, null])
    expect(said(await pressed5({ through: et(FRI, 10, 45), at: et(FRI, 10, 45, 50) })), 'CONTROL: it reaches 10:45').toEqual([true, 'device'])
    expect(said(await pressed5({ at: et(FRI, 10, 47, 59) })), 'CONTROL: 119 s old').toEqual([true, 'device'])
    expect(said(await pressed5({ at: et(FRI, 10, 48, 1) })), '121 s old').toEqual([false, null])
  })
  it('D5 a copy the server answered yesterday: the device does not vouch for it', async () => {
    const w = world({ mode: 'device', trades: { QQ: session(THU) }, start: et(THU, 15, 0) })
    await w.answered('QQ', '5', et(THU, 16, 5))
    await w.minute(et(FRI, 10, 46))
    await w.go(et(FRI, 10, 46, 20))
    expect(w.store.peek('QQ_5').bars.at(-1).t, 'NON-VACUITY: the same newest candle on both sides').toBe(et(THU, 15, 55))
    expect(said(w)).toEqual([false, null])
  })
  it('D6 a split day (or any day the device hands out no copy): no word', async () => {
    const w = await pressed5({ before: (x) => { x.dev.none.add('QQ') } })
    expect(w.device.tails).toHaveBeenCalledWith(['QQ'], '5')
    expect(said(w)).toEqual([false, null])
    // ...and a word it gave earlier is gone with the copy
    const later = await pressed5({ before: async (x) => { await x.minute(et(FRI, 10, 45)); x.dev.none.add('QQ') } })
    expect(said(later)).toEqual([false, null])
  })
  it('D7 a halted name: shown while nothing trades; the first trade after the halt ends it', async () => {
    const w = await pressed5({ trades: [...quietSince(10, 21), ...steady(et(FRI, 11, 5), et(FRI, 11, 30))] })
    expect(said(w)).toEqual([true, 'device'])
    await w.minute(et(FRI, 11, 6))
    expect(said(w)).toEqual([false, null])
  })
  it('D8 with extended hours on and only the regular packs: it speaks in the session, and only over a proven pre-market', async () => {
    const pre = { ext: true, packs: false }
    const morning = quietSince(10, 21, [4, 0])
    expect(said(await pressed5({ ...pre, trades: morning })), 'the server proved 10:32').toEqual([true, 'device'])
    expect(said(await pressed5({ ...pre, trades: morning, opts: { over: { verified_through: et(FRI, 9, 29) } } })), 'the pre-market is not proven').toEqual([false, null])
    const early = await pressed5({ ...pre, trades: quietSince(7, 21, [4, 0]), read: et(FRI, 7, 33), through: et(FRI, 7, 46), at: et(FRI, 7, 46, 20) })
    expect(said(early), 'before the open those packs know no minute').toEqual([false, null])
    const late = await pressed5({ ...pre, trades: quietSince(16, 21, [4, 0]), read: et(FRI, 16, 33), through: et(FRI, 16, 46), at: et(FRI, 16, 46, 20) })
    expect(said(late), 'nor after the close').toEqual([false, null])
    // the last trade before the open, 09:29:55, stored 10 s later; an answer read 3 s after the open proves 09:30 and lacks it
    const dawn = (sec) => pressed5({ ...pre, trades: [...session(THU), ...steady(et(FRI, 9, 0), et(FRI, 9, 21)), [et(FRI, 9, 29, 55), 10.5]], read: et(FRI, 9, 30, sec), through: et(FRI, 9, 46), at: et(FRI, 9, 46, 20),
      opts: { storeLag: 10, over: { verified_through: et(FRI, 9, 30) } } })
    const short = await dawn(3)
    expect(short.store.peek('QQ_5').bars.at(-1).t, 'NON-VACUITY: the 09:25 candle is missing').toBe(et(FRI, 9, 20))
    expect(said(short)).toEqual([false, null])
    const whole = await dawn(9)
    expect([whole.store.peek('QQ_5').bars.at(-1).t, ...said(whole)], 'CONTROL: read 9 s after the open').toEqual([et(FRI, 9, 25), true, 'device'])
  })
})

/** The regular 5m chart answered at `landed`, pressed at 10:46:20: only the server's proof may speak. */
const proved5 = (landed, opts = {}, o = {}) => pressed5({ mode: 'server', through: null, read: landed, opts, ...o })

describe('S the server\'s own proof', () => {
  it('S1 an answer that landed under 8 s after the candle closed proves nothing (it may still be short); at 8 s it does', async () => {
    // (the server can stamp its proof past the roll before the closed candle is stored)
    const past = { over: { verified_through: et(FRI, 10, 45) } }
    expect(said(await proved5(et(FRI, 10, 45, 7), past))).toEqual([false, null])
    expect(said(await proved5(et(FRI, 10, 45, 8), past))).toEqual([true, 'server'])
  })
  it('S2 the proof must reach the end of the newest closed candle, and the server must stand by its tail', async () => {
    const at = et(FRI, 10, 45, 40)
    expect(said(await proved5(at, { over: { verified_through: et(FRI, 10, 44, 59) } }))).toEqual([false, null])
    expect(said(await proved5(at, { tail: 'unverified' }))).toEqual([false, null])
    expect(said(await proved5(at)), 'CONTROL').toEqual([true, 'server'])
  })
  it('S3 a proof over 2 minutes old says nothing of the candle now forming', async () => {
    const proof = { over: { verified_through: et(FRI, 10, 45, 10) } }
    expect(said(await proved5(et(FRI, 10, 45, 40), proof, { at: et(FRI, 10, 47, 9) }))).toEqual([true, 'server'])
    expect(said(await proved5(et(FRI, 10, 45, 40), proof, { at: et(FRI, 10, 47, 11) }))).toEqual([false, null])
  })
  it('S4 a proof whose landing is not known (a saved copy brought it, the answer since states none) says nothing', async () => {
    const trades = { QQ: quietSince(10, 21) }
    const proof = et(FRI, 10, 45, 20)
    for (const restated of [false, true]) {
      const w = world({ mode: 'server', trades })
      const lands = async (at, type, verified_through) => {
        await w.go(at)
        const answer = answerOf('QQ', trades.QQ, '5', at, { tail: null, over: { verified_through } })
        w.store.registry.dispatch('QQ_5', { type, key: 'QQ_5', payload: type === 'rest-full' ? answer : { bars: answer.bars, verified_through } })
      }
      await lands(et(FRI, 10, 45, 40), 'idb-hit', proof)
      await lands(et(FRI, 10, 45, 50), 'rest-full', restated ? proof : null)
      const s = w.store.peek('QQ_5')
      expect([s.restSeen, s.verifiedThrough, s.verifiedAt != null], 'NON-VACUITY').toEqual([true, proof, restated])
      await w.go(et(FRI, 10, 46, 20))
      expect(said(w), restated ? 'CONTROL: the answer restates it' : 'no answer stated it').toEqual(restated ? [true, 'server'] : [false, null])
    }
  })
  it('S5 with both on, a newer candle on the device silences the server\'s proof too', async () => {
    // the server's answer at 10:45:40 lacks the 10:41 trade it says it proved: its store lags more than 8 s
    const short = { storeLag: 600 }
    const trades = [...quietSince(10, 21), [et(FRI, 10, 41), 10.9]]
    const o = { trades, read: et(FRI, 10, 45, 40), opts: short, through: et(FRI, 10, 46) }
    expect(said(await pressed5({ ...o, mode: 'server' })), 'CONTROL: alone it is believed').toEqual([true, 'server'])
    expect(said(await pressed5({ ...o, mode: '1' }))).toEqual([false, null])
  })
  it('S6 the value `device` leaves the server\'s proof out', async () => {
    const o = { through: null, read: et(FRI, 10, 45, 40) }
    expect(said(await pressed5({ ...o, mode: 'device' }))).toEqual([false, null])
    expect(said(await pressed5({ ...o, mode: '1' })), 'CONTROL').toEqual([true, 'server'])
  })
})

describe('N where nobody may speak', () => {
  const both = { mode: '1' }
  it('N1 the first candle of the regular session, in either view, of the extended day, and after the close', async () => {
    for (const ext of [false, true]) {
      const trades = ext ? quietSince(8, 21, [4, 0]) : session(THU)
      const run = (at, through) => pressed5({ ...both, ext, trades, read: et(FRI, 9, 30, 40), opts: { proofLag: 0 }, through, at })
      expect(said(await run(et(FRI, 9, 34, 50), et(FRI, 9, 34))), `09:34, extended ${ext}`).toEqual([false, null])
      expect(said(await run(et(FRI, 9, 35, 50), et(FRI, 9, 35))), `CONTROL 09:35, extended ${ext}`).toEqual([true, 'device'])
    }
    const night = (at, through) => pressed5({ ...both, ext: true, trades: session(THU), read: et(FRI, 4, 0, 40), opts: { proofLag: 0 }, through, at })
    expect((await night(et(FRI, 4, 4, 50), et(FRI, 4, 4))).who('QQ', '5'), '04:04').toBe(null)
    expect((await night(et(FRI, 4, 6, 20), et(FRI, 4, 6))).who('QQ', '5'), 'CONTROL 04:06').toBe('device')
    const bell = (at, through) => pressed5({ ...both, ext: true, trades: quietSince(15, 21, [4, 0]), read: et(FRI, 16, 0, 40), opts: { proofLag: 0 }, through, at })
    expect(said(await bell(et(FRI, 16, 4, 50), et(FRI, 16, 4))), '16:04').toEqual([false, null])
    expect(said(await bell(et(FRI, 16, 5, 50), et(FRI, 16, 5))), 'CONTROL 16:05').toEqual([true, 'device'])
  })
  it('N2 a half day: the regular chart until 13:00, the extended one until 17:00', async () => {
    const HALF = '2026-11-27', WED = '2026-11-25'
    const run = async (ext, last, read, through) => {
      const trades = [...session(WED), ...steady(et(HALF, ...(ext ? [4, 0] : [9, 30])), et(HALF, ...last))]
      const w = world({ mode: 'device', ext, trades: { QQ: trades }, iso: HALF })
      await w.answered('QQ', '5', et(HALF, ...read))
      await w.minute(et(HALF, ...through))
      return w.who('QQ', '5')
    }
    expect(await run(false, [12, 21], [12, 33], [12, 59])).toBe('device')
    expect(await run(false, [12, 21], [12, 33], [13, 6]), 'after the 13:00 close').toBe(null)
    expect(await run(true, [12, 21], [12, 33], [13, 6])).toBe('device')
    expect(await run(true, [16, 21], [16, 33], [16, 59])).toBe('device')
    expect(await run(true, [16, 21], [16, 33], [17, 6]), 'after the 17:00 close').toBe(null)
  })
  it('N3 a copy with a repair due (its history changed, or its last ask was refused), and one with a forming candle', async () => {
    for (const [type, payload, mark] of [
      ['scroll-back', { bars: [OLDER], history_rev: 2 }, { needsFull: true, pendingHistoryRev: 2 }],
      ['scroll-back', { bars: [OLDER], adj_basis: 'split:2' }, { needsFull: true, pendingHistoryRev: null }],
      ['rest-error', { status: 503, error: 'warming' }, { error: 'warming' }],
    ]) {
      const w = await pressed5({ ...both, opts: { over: { adj_basis: 'split:1' } } })
      expect(said(w), 'CONTROL').toEqual([true, 'device'])
      w.store.registry.dispatch('QQ_5', { type, key: 'QQ_5', payload })
      expect(w.store.peek('QQ_5'), 'NON-VACUITY').toMatchObject({ restSeen: true, ...mark })
      expect(w.store.peek('QQ_5').bars.length).toBeGreaterThan(80)
      expect(w.who('QQ', '5'), type).toBe(null)
    }
    // the forming candle: of this session, and of the pre-market under a regular chart, which does not draw it
    for (const [t, read, trades] of [[et(FRI, 10, 30), et(FRI, 10, 33), quietSince(10, 21)], [et(FRI, 9, 25), et(FRI, 9, 28), session(THU)]]) {
      const forming = { over: { developing: { t, o: 10, h: 10, l: 10, c: 10, v: 1, rev: read * 1000 } } }
      const dev = await pressed5({ ...both, trades, read, opts: forming })
      expect(dev.store.peek('QQ_5').developing?.t, 'NON-VACUITY').toBe(t)
      expect(dev.who('QQ', '5')).toBe(null)
      expect((await pressed5({ ...both, trades, read })).who('QQ', '5'), 'CONTROL: without it').toBe('device')
    }
  })
  it('N4 another timeframe of the name on this page holds a later trade', async () => {
    // the 1m chart was read after the 10:41 trade, which neither the 5m copy nor (its feed lagging) the device knows
    const later = [...quietSince(10, 21), [et(FRI, 10, 41), 10.9]]
    const w = await pressed5({ ...both, before: async (x) => {
      const quiet = x.trades.QQ
      x.trades.QQ = later
      await x.answered('QQ', '1', et(FRI, 10, 43))
      x.trades.QQ = quiet
    } })
    expect(w.store.peek('QQ_1').bars.at(-1).t).toBe(et(FRI, 10, 41))
    expect(said(w)).toEqual([false, null])
    // with extended hours: the 60m chart keeps a series of its own, and it alone knows the 11:02 trade
    const o = { ...both, ext: true, trades: quietSince(10, 21, [4, 0]), through: et(FRI, 11, 5), at: et(FRI, 11, 6, 20) }
    const hour = { t: et(FRI, 11, 0), o: 10.9, h: 10.9, l: 10.9, c: 10.9, v: 1, rev: et(FRI, 11, 4) * 1000 }
    const e = await pressed5({ ...o, before: (x) => x.answered('QQ', '60', et(FRI, 11, 4), { over: { developing: hour } }) })
    expect(e.store.peek('QQ_60e').developing?.t, 'NON-VACUITY').toBe(hour.t)
    expect(e.who('QQ', '5')).toBe(null)
    expect((await pressed5(o)).who('QQ', '5'), 'CONTROL: without the 60m chart').toBe('device')
  })
  it('N5 the 24-hour view', async () => {
    for (const [who, o] of [['device', {}], ['server', { through: null, read: et(FRI, 10, 45, 40) }]]) {
      const w = await pressed5({ ...both, ext: true, trades: quietSince(10, 21, [4, 0]), ...o })
      expect(w.who('QQ', '5'), 'CONTROL').toBe(who)
      const release = holdOvernightView()
      try { expect(w.who('QQ', '5'), who).toBe(null) } finally { release() }
    }
  })
  it('N6 the device store off, or killed on the open page: as before, and nothing is asked', async () => {
    const off = await pressed5({ mode: '1', store: 'off', read: et(FRI, 10, 45, 40) })
    expect(said(off)).toEqual([false, null])
    expect(off.hub.open, 'no channel is opened').toEqual([])
    expect(off.device.tails).not.toHaveBeenCalled()
    const w = await pressed5(both)
    expect(w.who('QQ', '5'), 'CONTROL').toBe('device')
    w.device.tails.mockClear()
    noteDeviceStoreStopped()
    expect(w.who('QQ', '5')).toBe(null)
    await w.minute(et(FRI, 10, 47))
    expect(w.device.tails).not.toHaveBeenCalled()
  })
  it('N7 a window at a date, and a daily chart', async () => {
    const w = await pressed5({ ...both, through: null, read: et(FRI, 10, 45, 40) })
    expect(w.who('QQ', '5'), 'CONTROL').toBe('server')
    const viewWindow = { to: et(FRI, 10, 46) }
    const key = viewKeyFor('QQ', '5', { window: viewWindow })
    w.store.registry.dispatch(key, { type: 'rest-full', key, payload: answerOf('QQ', w.trades.QQ, '5', et(FRI, 10, 45, 40)) })
    expect(w.store.peek(key), 'NON-VACUITY: the same answer, held as the window').toMatchObject({ restSeen: true, verifiedThrough: et(FRI, 10, 45, 10) })
    expect(w.pf.vouchedBy('QQ', '5', { showExtended: false, viewWindow })).toBe(null)
    expect(w.pf.vouchedBy('QQ', 'D')).toBe(null)
  })
})

describe('M the page a member has, nothing set', () => {
  const SAT = '2026-11-21', THANKS = '2026-11-26', WED = '2026-11-25'
  const clear = () => { localStorage.removeItem(PRESS_VOUCH_KEY); __setPressVouchForTests(undefined); __resetFirstChartPaint(); delete window.__uctHeldVouch }
  afterEach(clear)
  /** The page's own switch, `stored` in this browser; QQ read at `read`, the minute to `through` applied, pressed at `at`. */
  async function page(stored, { iso = FRI, ext = false, trades = quietSince(10, 21, ext ? [4, 0] : [9, 30]), read, through = null, at }) {
    clear()
    if (stored != null) localStorage.setItem(PRESS_VOUCH_KEY, stored)
    markFirstChartPaint()
    const w = world({ mode: 'page', ext, iso, trades: { QQ: trades } })
    await vi.dynamicImportSettled()   // (the rule's own chunk)
    await w.answered('QQ', '5', et(iso, ...read))
    if (through) await w.minute(et(iso, ...through))
    await w.go(et(iso, ...at))
    return w
  }
  const all = (w) => [w.shows('QQ', '5'), w.who('QQ', '5'), w.ends('QQ', '5')]

  it('M1 in the session both witnesses speak; with \'0\' stored nobody does, and nothing is asked', async () => {
    for (const ext of [false, true]) {
      const device = { ext, read: [10, 33], through: [10, 46], at: [10, 46, 20] }, server = { ext, read: [10, 45, 40], at: [10, 46, 20] }
      expect([ext, all(await page(null, device)), all(await page(null, server))]).toEqual([ext, [true, 'device', 'device'], [true, 'server', 'server']])
      const off = await page('0', device)
      expect([ext, all(off), all(await page('0', server))]).toEqual([ext, [false, null, null], [false, null, null]])
      expect([off.device.tails.mock.calls.length, off.hub.open.length, window.__uctHeldVouch]).toEqual([0, 0, undefined])
    }
  })

  // [when, extended hours?, the day, read at, pressed at]
  it.each([
    ['after the close, the regular chart', false, FRI, [15, 33], [16, 20]],
    ['...read after the close', false, FRI, [16, 1, 30], [16, 20]],
    ['before the open, the regular chart', false, FRI, [8, 1], [8, 20]],
    ['after 20:00, the extended chart', true, FRI, [19, 33], [20, 20]],
    ['...read after 20:00', true, FRI, [20, 1, 30], [20, 20]],
    ['before 04:00, the extended chart', true, FRI, [3, 5], [3, 40]],
    ['a Saturday, the regular chart', false, SAT, [10, 40], [11, 1]],
    ['a Saturday, the extended chart', true, SAT, [10, 40], [11, 1]],
    ['Thanksgiving, the regular chart', false, THANKS, [10, 40], [11, 1]],
    ['Thanksgiving, the extended chart', true, THANKS, [10, 40], [11, 1]],
  ])('M2 outside a session nothing is another way than with \'0\': %s', async (_, ext, iso, read, at) => {
    const trades = iso === THANKS ? session(WED) : iso === SAT ? session(FRI) : quietSince(10, 21, ext ? [4, 0] : [9, 30])
    const seen = []
    for (const stored of [null, '0']) {
      const w = await page(stored, { iso, ext, trades, read, at })
      expect(w.store.peek('QQ_5').bars.length, 'NON-VACUITY: a copy is held').toBeGreaterThan(70)
      w.device.tails.mockClear()
      w.dev.through = et(iso, ...at)
      w.hub.post(minuteMessage(iso, et(iso, ...at) - (et(iso, ...at) % 60)))   // (even if the device said that it applied a minute)
      await vi.advanceTimersByTimeAsync(20)
      expect(w.device.tails, 'nothing is asked of the device').not.toHaveBeenCalled()
      seen.push([all(w), w.request.mock.calls.length])
    }
    expect(seen[0]).toEqual(seen[1])
    expect(seen[0][0].slice(1)).toEqual([null, null])
  })
})

/** The stream's frame of the candle that opened at `t`, as liveFeed hands it to the store, now. */
function live(w, tf, t, px, type = 'push-bar') {
  const key = w.key('QQ', tf)
  const bar = { t: t * 1000, o: px, h: px, l: px, c: px, v: 100, final: type === 'push-final' }
  w.store.registry.dispatch(key, { type, key, event: { sym: 'QQ', tf, t_s: t, bar, rev: Date.now() } })
  return w.store.peek(key)
}

describe('L a live candle says nothing of the closed ones: only the device\'s own `through` and the server\'s tail do', () => {
  // [the chart, extended hours?, timeframe, answered at, its newest candle then, the trade that it lacks, the device's last minute before that trade, the open of the candle now forming]
  it.each([
    ['1m, regular hours', false, '1', [10, 33], [10, 21], [10, 44, 30], [10, 44], [10, 45]],
    ['5m, regular hours', false, '5', [10, 33], [10, 20], [10, 44, 30], [10, 44], [10, 45]],
    ['5m, extended hours', true, '5', [10, 33], [10, 20], [10, 44, 30], [10, 44], [10, 45]],
    ['60m, extended hours', true, '60', [11, 5], [10, 0], [11, 59, 30], [11, 59], [12, 0]],
  ])('L1 %s: the frame lands first, the tail later, a closed candle is missing: nobody vouches', async (_, ext, tf, read, newest, missed, through, now) => {
    const t = et(FRI, ...now)
    const trades = { QQ: [...quietSince(10, 21, ext ? [4, 0] : [9, 30]), [et(FRI, ...missed), 10.9], [t + 20, 10.95]] }
    const shown = []
    for (const mode of [null, '1']) {
      const w = world({ mode, ext, trades })
      await w.answered('QQ', tf, et(FRI, ...read))
      await w.minute(et(FRI, ...through))
      await w.go(t + 30)
      const s = live(w, tf, t, 10.95)
      expect([s.bars.at(-1).t, s.developing?.t], 'NON-VACUITY: the live candle is on the copy, the closed one is not').toEqual([et(FRI, ...newest), t])
      await w.go(t + 40)
      shown.push(w.shows('QQ', tf))
      expect(w.who('QQ', tf), 'the device\'s word is 100 s old and short of the candle that closed').toBe(null)
      await w.minute(t + 60)
      expect(w.who('QQ', tf), 'its next word knows both trades').toBe(null)
      await w.go(t + 80)
      const key = w.key('QQ', tf)
      w.store.registry.dispatch(key, { type: 'rest-full', key, payload: answerOf('QQ', trades.QQ, parseKey(key).cacheTf, t + 80) })
      expect([w.store.peek(key).bars.some((b) => b.c === 10.9), w.shows('QQ', tf)], 'the tail brings it').toEqual([true, true])
    }
    expect(shown[1], 'the switch does here what it did without the word').toBe(shown[0])
  })
  it('L2 a witness whose own feed lacks that candle: the live one shows that the name trades, and nobody vouches', async () => {
    for (const ext of [false, true]) {
      for (const [who, o] of [['device', {}], ['server', { through: null, read: et(FRI, 10, 45, 40) }]]) {
        const w = await pressed5({ mode: '1', ext, trades: quietSince(10, 21, ext ? [4, 0] : [9, 30]), ...o })
        expect(w.who('QQ', '5'), 'CONTROL: before the frame').toBe(who)
        live(w, '5', et(FRI, 10, 45), 10.95)
        expect([w.who('QQ', '5'), w.ends('QQ', '5')], `${who}, extended ${ext}`).toEqual([null, null])
      }
    }
  })
  it('L3 the stream has closed its candle: a copy that still lacks the one before holds one candle less than the device', async () => {
    const quiet = quietSince(10, 21)
    for (const lacks of [true, false]) {
      const w = world({ mode: 'device', trades: { QQ: quiet } })
      await w.answered('QQ', '5', et(FRI, 10, 45, 40))
      live(w, '5', et(FRI, 10, 45), 10.95)
      await w.go(et(FRI, 10, 50, 1))
      const s = live(w, '5', et(FRI, 10, 45), 10.95, 'push-final')
      expect([s.bars.at(-1).t, s.developing, s.liveGapFrom], 'NON-VACUITY: closed, and no gap the store knows of').toEqual([et(FRI, 10, 45), null, null])
      w.trades.QQ = [...quiet, [et(FRI, 10, 45, 20), 10.95]]
      await w.minute(et(FRI, 10, 51))
      expect(w.who('QQ', '5'), 'no answer since that candle ended: it may stand as the stream left it').toBe(null)
      // the chart opens and leaves again: its own tail is answered at 10:55:10
      await w.go(et(FRI, 10, 55, 10))
      const off = w.store.subscribe(w.key('QQ', '5'), () => {}, { session: 'rth' })
      await vi.advanceTimersByTimeAsync(100)
      off()
      expect(w.store.network.lastAnsweredAt(w.key('QQ', '5')), 'NON-VACUITY: it was answered again').toBeGreaterThan(et(FRI, 10, 55) * 1000)
      if (lacks) w.trades.QQ.splice(quiet.length, 0, [et(FRI, 10, 41), 10.9])   // (the server had not stored this trade: a late row)
      await w.minute(et(FRI, 10, 56))
      expect(w.store.peek(w.key('QQ', '5')).bars.at(-1).t, 'NON-VACUITY: the same newest candle').toBe(et(FRI, 10, 45))
      expect(w.who('QQ', '5'), lacks ? 'the 10:40 candle is missing' : 'CONTROL: nothing is missing').toBe(lacks ? null : 'device')
    }
  })
  // (#6811: the store may hold a frame that opens a later candle back until the key's own answer has landed)
  it.each([['the chart opened on a vouched copy', [10, 46, 20], null], ['the word that comes while the tail is late', [10, 46, 5], [10, 46]]])('L4 %s: the tail is asked at once, the stream\'s frame is on the chart once it lands, and the word releases nothing before', async (_, opened, word) => {
    for (const ext of [false, true]) {
      const early = []
      for (const mode of [null, '1']) {
        const w = world({ mode, ext, push: true, trades: { QQ: quietSince(10, 21, ext ? [4, 0] : [9, 30]) } })
        const key = w.key('QQ', '5'), at = et(FRI, ...opened)
        await w.answered('QQ', '5', et(FRI, 10, 33))
        await w.minute(et(FRI, 10, word ? 44 : 46))
        await w.go(at)
        expect(w.shows('QQ', '5'), 'NON-VACUITY: the press').toBe(!word && !!mode)
        let lands
        w.server.late = new Promise((r) => { lands = r })
        const asked = w.request.mock.calls.length
        w.store.subscribe(key, () => {}, { session: ext ? 'eth' : 'rth' })
        await vi.advanceTimersByTimeAsync(50)
        expect(w.request.mock.calls.length, 'the chart asks for its tail').toBeGreaterThan(asked)
        const t = et(FRI, 10, 45)
        w.stream.emit('QQ', '5', { sym: 'QQ', tf: '5', t_s: t, rev: Date.now(), bar: { t: t * 1000, o: 10.95, h: 10.95, l: 10.95, c: 10.95, v: 100, final: false } })
        await vi.advanceTimersByTimeAsync(50)
        const held = w.store.peek(key)
        early.push(held.developing?.t ?? null)
        if (word) await w.go(et(FRI, ...word) + 9)   // (a kept frame may land by itself meanwhile: the word is judged alone)
        const then = word ? w.store.peek(key) : held
        if (word) await w.minute(et(FRI, ...word))
        expect(w.store.peek(key), 'the word and its wake write nothing').toBe(then)
        expect(w.store.network.answered(key), 'nor do they count as the answer').toBe(false)
        w.server.late = null
        lands()
        await vi.advanceTimersByTimeAsync(100)
        expect([w.store.network.answered(key), w.store.peek(key).developing?.t], 'the tail landed: the live candle is there').toEqual([true, t])
      }
      expect(early[1], 'before the tail the store did what it does with the switch off').toBe(early[0])
    }
  })
  // (the chart's own answer is a delta; the server re-read its history meanwhile, and the store refuses a delta of another history)
  it.each(['device', 'server'])('L5 the answer behind a copy shown on the %s\'s word is refused for a new history: nobody vouches for that copy again, and the full read replaces it', async (who) => {
    for (const ext of [false, true]) {
      const seen = []
      for (const mode of [null, '1']) {
        const w = world({ mode, ext, push: true, trades: { QQ: quietSince(10, 21, ext ? [4, 0] : [9, 30]) } })
        const key = w.key('QQ', '5')
        await w.answered('QQ', '5', who === 'server' ? et(FRI, 10, 45, 40) : et(FRI, 10, 33))
        if (who === 'device') await w.minute(et(FRI, 10, 46))
        await w.go(et(FRI, 10, 46, 20))
        expect([w.shows('QQ', '5'), w.who('QQ', '5')], 'NON-VACUITY: the press').toEqual(mode ? [true, who] : [false, null])
        // one trade of the morning was corrected, under a new history
        w.trades.QQ = w.trades.QQ.map(([t, x]) => (t === et(FRI, 10, 0) ? [t, 11.5] : [t, x]))
        w.server.opts = { over: { history_rev: 2 } }
        const held = () => { let go; w.server.late = new Promise((r) => { go = r }); return go }
        const delta = held()
        w.store.subscribe(key, () => {}, { session: ext ? 'eth' : 'rth' })
        await vi.advanceTimersByTimeAsync(50)
        const full = held()
        delta()
        await vi.advanceTimersByTimeAsync(50)
        expect(w.store.peek(key), 'NON-VACUITY: it was refused').toMatchObject({ needsFull: true, invalidatedFor: 'history_rev' })
        if (who === 'device') await w.minute(et(FRI, 10, 47))
        const t = et(FRI, 10, 45)
        w.stream.emit('QQ', '5', { sym: 'QQ', tf: '5', t_s: t, rev: Date.now(), bar: { t: t * 1000, o: 10.95, h: 10.95, l: 10.95, c: 10.95, v: 100, final: false } })
        await vi.advanceTimersByTimeAsync(50)
        expect([w.who('QQ', '5'), w.ends('QQ', '5')], 'a press now has nobody\'s word').toEqual([null, null])
        seen.push(w.shows('QQ', '5'))
        w.server.late = null
        full()
        await vi.advanceTimersByTimeAsync(100)
        const s = w.store.peek(key)
        expect([s.needsFull, s.bars.find((b) => b.t === et(FRI, 10, 0)).h, s.developing?.t], 'the full read landed: the corrected candle and the live one').toEqual([false, 11.5, t])
      }
      expect(seen[1], 'shown in a press only as with the switch off').toBe(seen[0])
    }
  })
})

describe('A when the device is asked', () => {
  const calls = (w) => w.device.tails.mock.calls
  it('A1 once a minute, the held copies without a newer candle; not a name it said traded since', async () => {
    const trades = { QQ: quietSince(10, 21), BUSY: quietSince(15, 59) }
    const w = world({ mode: 'device', trades })
    await w.answered('QQ', '5', et(FRI, 10, 33))
    await w.answered('BUSY', '5', et(FRI, 10, 33, 30))
    w.device.tails.mockClear()   // (QQ's own ask, at the landing: A4)
    await w.minute(et(FRI, 10, 41))
    expect(calls(w).map(([s]) => [...s].sort())).toEqual([['BUSY', 'QQ']])
    await w.minute(et(FRI, 10, 42))
    expect(calls(w).slice(1)).toEqual([[['QQ'], '5']])
    await w.go(et(FRI, 10, 42, 50))
    expect(calls(w).length, 'nothing between two minutes').toBe(2)
    expect(w.status()).toEqual({ device: true, asks: 3, names: 4, words: 2 })
  })
  it('A2 a hidden page asks nothing; seen again, the next minute does', async () => {
    const w = await pressed5({ before: (x) => { x.vis.on = false; x.device.tails.mockClear() } })
    expect(calls(w)).toEqual([])
    w.vis.on = true
    // (nothing is left over from the hidden minute: an answer that lands now asks for its own name)
    w.trades.RR = quietSince(10, 11)
    await w.answered('RR', '5', et(FRI, 10, 46, 30))
    expect(calls(w)).toEqual([[['RR'], '5']])
    await w.minute(et(FRI, 10, 47))
    expect(calls(w).slice(1).map(([s, slot]) => [[...s].sort(), slot])).toEqual([[['QQ', 'RR'], '5']])
    expect(said(w)).toEqual([true, 'device'])
  })
  it('A3 a few names a message, one message at a time, each timeframe on its own', async () => {
    const names = Array.from({ length: TAILS_PER_ASK + 3 }, (_, i) => `Q${i}`)
    const w = world({ mode: 'device', trades: Object.fromEntries(names.map((s) => [s, quietSince(10, 21)])) })
    for (const s of names) await w.answered(s, '5', et(FRI, 10, 33))
    await w.answered('Q0', '15', et(FRI, 10, 33))
    w.device.tails.mockClear()
    let out = 0, most = 0
    const answer = w.device.tails.getMockImplementation()
    w.device.tails.mockImplementation(async (syms, slot) => { most = Math.max(most, ++out); await new Promise((r) => setTimeout(r, 60)); out--; return answer(syms, slot) })
    await w.minute(et(FRI, 10, 46))
    // ...an answer that lands while a message is out waits for the next one
    w.trades.NEW = quietSince(10, 11)
    await w.answered('NEW', '5', et(FRI, 10, 46, 9))
    expect([calls(w).length, out], 'NON-VACUITY: the first message is still out').toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(400)
    expect(calls(w).map(([s, slot]) => [slot, s.length]).sort()).toEqual([['15', 1], ['5', 4], ['5', TAILS_PER_ASK]])
    expect(calls(w)[1][0][0], 'the newest first').toBe('NEW')
    expect(most).toBe(1)
    for (const s of [...names, 'NEW']) expect(w.shows(s, '5'), s).toBe(true)
  })
  it('A4 an answer that lands and leaves the copy behind: the device is asked at once, and the switch that waits is woken', async () => {
    // TMAT 5m, 2026-12-29 15:28:04Z: read ahead 0.2 s before the press, the server's proof over 4 minutes old
    const w = world({ mode: '1', trades: { QQ: quietSince(10, 21), BUSY: quietSince(10, 46) } })
    await w.go(et(FRI, 10, 46, 9))
    w.dev.through = et(FRI, 10, 46)
    const woke = vi.fn()
    w.pf.watch('QQ', '5', { showExtended: false }, woke)
    const answer = w.device.tails.getMockImplementation()
    w.device.tails.mockImplementation(async (...a) => { await new Promise((r) => setTimeout(r, 10)); woke.mockClear(); return answer(...a) })
    await w.answered('QQ', '5', et(FRI, 10, 46, 20), { over: { verified_through: et(FRI, 10, 41) }, tail: 'unverified' })
    expect(calls(w)).toEqual([[['QQ'], '5']])
    expect(woke, 'by the device\'s word, not only by the answer').toHaveBeenCalled()
    expect(said(w)).toEqual([true, 'device'])
    // CONTROL: an answer that holds the newest closed candle asks nothing
    await w.answered('BUSY', '5', et(FRI, 10, 46, 30))
    expect(calls(w).length).toBe(1)
  })
  it('A5 a worker that does not know the question (another tab still runs the last version): no word, no error', async () => {
    const w = await pressed5({ before: (x) => { x.device.tails.mockClear(); x.device.tails.mockResolvedValue(null) } })
    expect(calls(w).length).toBe(1)
    expect(said(w)).toEqual([false, null])
    const old = await pressed5({ before: (x) => { delete x.device.tails } })
    expect(said(old)).toEqual([false, null])
  })
})

describe('T two tabs', () => {
  it('T1 both hear the minute the one worker applied, and each asks for the names it holds', async () => {
    const hub = createHub()
    const trades = { QQ: quietSince(10, 21), RR: quietSince(10, 11) }
    const a = world({ mode: 'device', trades, hub })
    const b = world({ mode: 'device', trades, hub })
    await a.answered('QQ', '5', et(FRI, 10, 33))
    await b.answered('RR', '5', et(FRI, 10, 34))
    for (const x of [a, b]) x.device.tails.mockClear()
    b.dev.through = et(FRI, 10, 46)
    await a.minute(et(FRI, 10, 46))
    expect([a.device.tails.mock.calls, b.device.tails.mock.calls]).toEqual([[[['QQ'], '5']], [[['RR'], '5']]])
    expect([a.shows('QQ', '5'), b.shows('RR', '5')]).toEqual([true, true])
  })
})

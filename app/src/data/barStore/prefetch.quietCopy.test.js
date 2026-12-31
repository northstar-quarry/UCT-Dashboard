// (2026-12-31, `uct.press.quietCopy`) WHEN A TIMEFRAME PRESS MAY SHOW THE DEVICE'S COPY OF A TICKER THAT HAS NOT TRADED SINCE
// (createPrefetch `quietCopy`): each condition alone, on entries written by hand. The press itself, through the real hook and store:
// components/chart/useBarSnapshotBars.quietCopy.test.jsx.
//   Q1 the case it is for: 5m in regular hours, 60m with extended hours, and the other timeframes
//   Q2 one doubt, and the word is null: every condition with the case beside it that differs in nothing else
//   Q3 the session's first candle and the close's own wait; the candle after each does not
//   Q4 the switch, the device store's kill, a daily and a custom timeframe
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { et } from './testing/quietMarket'
import { __setPressQuietCopyForTests } from '../../components/chart/pressSwitch'
import * as speed from '../../lib/chartSpeed'

const P = vi.hoisted(() => ({ prices: {}, overnight: false }))
vi.mock('../../hooks/livePriceStore', async (orig) => ({ ...(await orig()), getSnapshot: () => P.prices }))
vi.mock('../../utils/viewSession', async (orig) => ({ ...(await orig()), viewShowOvernight: () => P.overnight }))
const { createPrefetch, viewKeyFor } = await import('./prefetch')

const FRI = '2026-11-20', SYM = 'QQ'
const at = (...hms) => et(FRI, ...hms)
const bar = (t, c = 10.5) => ({ t, o: 10.4, h: 10.6, l: 10.3, c, v: 100 })
/** An entry of the device's copy whose newest candle is `last`, complete to `through`. */
const copy = (last, through, over = {}) => ({ deviceRows: true, deviceThrough: through, deviceExt: false, bars: [bar(last - 300), bar(last)], developing: null, priceDispute: false, restSeen: false, needsFull: true, invalidatedFor: null, error: null, ...over })

/** 10:46:20 on a Friday: the last trade was at 10:21, the copies are complete to 10:46. `shown`: the chart being left. */
function ask({ tf = '5', from = '15', ext = false, now = at(10, 46, 20), held = {}, shown = {}, more = {} } = {}) {
  const key = (t) => viewKeyFor(SYM, t, { showExtended: ext })
  const last = tf === '60' ? (ext ? at(10, 0) : at(9, 30)) : tf === '30' ? at(10, 0) : tf === '1' ? at(10, 21) : tf === '15' ? at(10, 15) : at(10, 20)
  const entries = {
    [key(tf)]: held === null ? null : copy(last, at(10, 46), { deviceExt: ext, ...held }),
    [key(from)]: shown === null ? null : { bars: [bar(at(10, 0), 9), bar(at(10, 15))], developing: null, ...shown },
    ...Object.fromEntries(Object.entries(more).map(([t, e]) => [key(t), e])),
  }
  const pf = createPrefetch({ store: { peek: (k) => entries[k] ?? null }, tickerMeta: () => {}, extended: () => ext, now: () => now * 1000 })
  return pf.quietCopy(SYM, tf, from, { showExtended: ext })
}

beforeEach(() => { P.prices = {}; P.overnight = false; __setPressQuietCopyForTests(true); speed.__resetChartSpeedForTests() })
afterEach(() => { __setPressQuietCopyForTests(null); document.cookie = 'uct_device_store=; max-age=0; path=/'; speed.__resetChartSpeedForTests() })

describe('Q1 nothing traded since the device\'s copy', () => {
  it.each([['5', '15', false], ['1', '15', false], ['30', '5', false], ['15', '5', false], ['5', '15', true], ['1', '5', true]])('%s from %s, extended %s', (tf, from, ext) => {
    expect(ask({ tf, from, ext })).toBe('quiet')
  })
  it('60m with extended hours, once its hour has passed', () => {
    expect(ask({ tf: '60', from: '5', ext: true, now: at(11, 2), held: { deviceThrough: at(11, 1) } })).toBe('quiet')
  })
  it('the chart being left is known by its running candle where it has one', () => {
    expect(ask({ shown: { bars: [bar(at(10, 0), 9)], developing: bar(at(10, 15)) } })).toBe('quiet')
  })
  it('the server has answered it since: the same', () => {
    expect(ask({ held: { restSeen: true, needsFull: false, source: 'rest' } })).toBe('quiet')
  })
})

describe('Q2 any doubt, and the press waits as before', () => {
  it.each([
    ['no copy', { held: null }],
    ['not the device\'s', { held: { deviceRows: false } }],
    ['a copy with no candle', { held: { bars: [] } }],
    ['the copies disagree on the prices', { held: { priceDispute: true } }],
    ['a repair is due', { held: { restSeen: true, needsFull: true } }],
    ['the server has refused its history', { held: { invalidatedFor: 'history_rev' } }],
    ['a gap', { held: { localHoleFrom: at(10, 0) } }],
    ['a candle is forming', { held: { developing: bar(at(10, 45)) } }],
    ['its stamp stops before the running candle', { now: at(10, 45, 10), held: { deviceThrough: at(10, 44) } }],
    ['no stamp', { held: { deviceThrough: null } }],
    ['its stamp is old', { now: at(10, 49, 30) }],
    ['it holds the running candle already', { held: { bars: [bar(at(10, 45))] } }],
    ['another price on the chart being left', { shown: { bars: [bar(at(10, 15), 10.51)] } }],
    ['...in its running candle', { shown: { developing: bar(at(10, 15), 10.51) } }],
    ['nothing held of the chart being left', { shown: null }],
    ['a later candle in another timeframe', { more: { 1: { bars: [bar(at(10, 45))] } } }],
    ['...or one forming there', { more: { 1: { bars: [], developing: bar(at(10, 46)) } } }],
    ['extended hours on a copy of the regular ones', { ext: true, held: { deviceExt: false } }],
  ])('%s', (_, over) => {
    expect(ask(over)).toBe(null)
  })
  it('...while a candle no later than the copy\'s own, in another timeframe, is no doubt', () => {
    expect(ask({ more: { 1: { bars: [bar(at(10, 21))] } } })).toBe('quiet')
  })
  it('the stamp at the running candle\'s own start is enough', () => {
    expect(ask({ now: at(10, 45, 10), held: { deviceThrough: at(10, 45) } })).toBe('quiet')
  })
  it('a trade after the stamp in the page\'s price row; one before it, or a row without a time, is no doubt', () => {
    const price = (ms) => { P.prices = { QQ: { price: 10.5, last_trade_ms: ms } }; return ask() }
    expect([price(at(10, 46, 5) * 1000), price(at(10, 21) * 1000), price(null)]).toEqual([null, 'quiet', 'quiet'])
  })
  it('a candle before the open says nothing in a chart of the regular hours, and does in one of the extended', () => {
    const eve = [bar(et('2026-11-19', 15, 55))]
    const early = { held: { bars: eve }, shown: { bars: eve }, more: { 1: { bars: [bar(at(8, 0))] } } }
    expect([ask(early), ask({ ...early, ext: true })]).toEqual(['quiet', null])
  })
  it('the 24-hour view', () => {
    P.overnight = true
    expect([ask({ ext: true }), ask()]).toEqual([null, 'quiet'])
  })
})

describe('Q3 where an auction prints', () => {
  const near = (last, now, through, ext = false) => ask({ ext, now, held: { bars: [bar(last)], deviceThrough: through }, shown: { bars: [bar(last)] } })
  it('the session\'s first candle waits, the second does not', () => {
    const eve = et('2026-11-19', 15, 55)
    expect([near(eve, at(9, 33), at(9, 32)), near(eve, at(9, 36), at(9, 35))]).toEqual([null, 'quiet'])
    expect([near(eve, at(4, 3), at(4, 2), true), near(eve, at(4, 6), at(4, 5), true)]).toEqual([null, 'quiet'])
  })
  it('the first candle after the close waits, the next does not', () => {
    expect([near(at(15, 40), at(16, 3), at(16, 2), true), near(at(15, 40), at(16, 6), at(16, 5), true)]).toEqual([null, 'quiet'])
  })
  it('no session: null', () => {
    expect([near(at(15, 40), at(16, 6), at(16, 5)), near(at(15, 40), at(20, 6), at(20, 5), true)]).toEqual([null, null])
  })
})

describe('Q4 where it is not asked', () => {
  it('the switch off', () => { __setPressQuietCopyForTests(false); expect(ask()).toBe(null) })
  it('a device store the server has killed', () => {
    document.cookie = 'uct_device_store=0; path=/'
    expect(speed.deviceStoreKilledNow(), 'NON-VACUITY').toBe(true)
    expect(ask()).toBe(null)
  })
  it.each(['D', 'W', '3', '240'])('%s', (tf) => { expect(ask({ tf })).toBe(null) })
})

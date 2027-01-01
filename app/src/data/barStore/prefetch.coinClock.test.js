// A COIN AT NIGHT AND AT THE WEEKEND HAS THE CLOCK OF NOON (2026-12-31, `uct.press.offHours`; marketSession ALL_DAY). By the stocks' clock its copy of the
// afternoon lacked nothing once their market had closed: a switch showed it without its newest candles, they came in after the picture, and
// nothing was asked ahead of a press. The real store and facade over a coin's server (testing/coinMarket.js), answering in 100 ms. All prices are synthetic.
//   CP1 a copy three candles short, at 21:02, 00:03, Saturday noon, Monday 03:02 and Wednesday noon: not shown. The pointer resting on the
//       coin asks once; then it is shown at once and whole, a timeframe press finds it proved, and a second rest in the same candle asks nothing.
//       A typed name asks the same
//       CONTROL: with the switch off, and under the server's kill, it is shown short at night, and nothing is asked ahead
//   CP2 pressed with nothing asked ahead: one request, and the picture has its newest candles from the first moment it may be shown
//   CP3 at those hours too: no trade in its last candles, or a server that had not read its source for long (prefetch.coinAnswer.test.js)
//   CP4 it goes on no live stream ahead of a press then (that stream carries stocks); at noon as before
//   CP5 the funds BTC and ETH, a stock: their copies whole to the close are shown at once at night, and nothing is asked
//   CP6 a list of coins left open for two hours, and the other timeframes of the coin on screen: at night and over a weekend the same requests at
//       the same moments as from noon, none once nobody has moved for TAIL_ACTIVE_MS, also from a server that has a closed candle only 10 s
//       later. Stocks in the list whose copies lack candles are asked nothing
//   CP7 a list's next row whose copy is of an earlier candle is asked again, once per candle. CONTROL: with the switch off, never
//   CP8 the stocks' opens mean nothing to it: at 04:00 and 09:30 a copy with its last finished candle is shown at once
//   CP9 the page opened again over a copy saved three candles ago, and a server that takes a second: the switch's request ends with the answer. By the
//       stocks' clock it ended after 0.4 s at night, with the saved copy
//   CP10 down a list of coins nobody had looked at for hours, each server's copy as old: whole at every press, and there at once from the fourth row on
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { TAIL_ACTIVE_MS, TAIL_MAX_INFLIGHT, KEEP_TAILS_INFLIGHT } from './prefetch'
import { fakeStream } from './testing/fakeFeeds'
import { et, steady, answerOf } from './testing/quietMarket'
import { NOON, NIGHTS, ANSWER_MS, COIN, NO_IO, coinPage, coinLeft, coinServer, coinTrades, coinAnswer, quietFor, closePages, candle, secs, tick, kill } from './testing/coinMarket'
import { memClear, memPeekEntry, memPutMonotonic } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const MOMENTS = { ...NIGHTS, 'Wed 12:02': NOON }

beforeEach(() => { memClear(); vi.useFakeTimers() })
afterEach(() => { closePages(); vi.useRealTimers() })

const TFS = ['1', '5', '60']
const CASES = Object.keys(MOMENTS).flatMap((m) => TFS.map((tf) => [m, tf]))
/** (Not these two: the copy of 18:02 is short by the stocks' clock too, whose evening ends at 20:00; and with the switch off a 5-minute chart at 00:03
 *  waited for 23:55 whatever it was of, marketSession.midnight.test.js.) */
const SHORT_AT_NIGHT = Object.keys(NIGHTS).flatMap((m) => TFS.map((tf) => [m, tf])).filter(([m, tf]) => !(m === 'Wed 21:02' && tf === '60') && !(m === 'Thu 00:03' && tf === '5'))

describe('a coin left three candles ago', () => {
  it.each(CASES)('CP1 %s, %sm: not shown short; one rest of the pointer, and it is there at the press', async (m, tf) => {
    const at = MOMENTS[m], w = await coinLeft(at, tf, 3)
    expect([w.shows(tf), w.newest(tf) < candle(tf, at) - secs(tf)]).toEqual([false, true])
    expect(await w.rest(tf)).toBe(1)
    expect([w.shows(tf), w.newest(tf), w.warmed(tf)]).toEqual([true, candle(tf, at) - secs(tf), true])
    expect(await w.rest(tf), 'asked twice in one candle').toBe(0)
  })

  it.each(Object.keys(MOMENTS))('CP1 %s, its name typed: asked once, and there at Enter', async (m) => {
    const w = await coinLeft(MOMENTS[m], '5', 3)
    for (let i = 0; i < 2; i++) { w.pf.tailAhead(COIN, '5', { showExtended: true, lane: 'typed' }); await tick(ANSWER_MS + 50) }
    expect([w.asks.length, w.shows('5'), w.newest('5')]).toEqual([1, true, candle('5', MOMENTS[m]) - 300])
  })

  it.each(SHORT_AT_NIGHT)('CP1 CONTROL %s, %sm: with the switch off it is shown short, and nothing is asked', async (m, tf) => {
    const at = MOMENTS[m], w = await coinLeft(at, tf, 3, { on: false })
    expect([w.shows(tf), w.newest(tf) < candle(tf, at) - secs(tf), await w.rest(tf), w.warmed(tf)]).toEqual([true, true, 0, false])
  })

  it.each(['1', '5'])('CP1 CONTROL under the server\'s kill, %sm: as with the switch off', async (tf) => {
    const w = await coinLeft(NIGHTS['Sat 12:02'], tf, 3)
    expect(w.shows(tf)).toBe(false)
    kill(true)
    expect([w.shows(tf), await w.rest(tf)]).toEqual([true, 0])
  })

  it.each(CASES)('CP2 %s, %sm, pressed with nothing asked ahead: one request, and whole from its first moment', async (m, tf) => {
    const at = MOMENTS[m], w = await coinLeft(at, tf, 3)
    const ms = await w.press(tf)
    expect([ms > 0 && ms < ANSWER_MS + 50, w.asks.length, w.newest(tf)]).toEqual([true, 1, candle(tf, at) - secs(tf)])
  })
})

describe('CP3 at those hours too', () => {
  it.each(Object.keys(NIGHTS).flatMap((m) => [['1', 12], ['5', 1], ['60', 2]].map(([tf, n]) => [m, tf, n])))('%s, %sm, no trade in its last %s: shown on its own answer', async (m, tf, n) => {
    const at = NIGHTS[m], w = await coinLeft(at, tf, n + 2, quietFor(at, tf, n))
    const ms = await w.press(tf)
    expect([ms > 0 && ms < ANSWER_MS + 50, w.asks.length, w.newest(tf)]).toEqual([true, 1, candle(tf, at) - (n + 1) * secs(tf)])
    expect([await w.press(tf), w.asks.length], 'again within the candle').toEqual([0, 1])
  })

  it.each(Object.keys(NIGHTS))('%s: a server that had not read its source for 5 minutes is asked once more', async (m) => {
    const at = NIGHTS[m], tf = '5', trades = coinTrades(at + 3600), w = await coinLeft(at, tf, 3)
    w.say = (url, ms, a) => coinAnswer(url, trades, ms, w.asks.indexOf(a) === 0 ? { knows: candle(tf, at) - secs(tf), readAt: at - 300 } : {})
    const ms = await w.press(tf)
    expect([ms > ANSWER_MS && ms < 2 * ANSWER_MS + 60, w.asks.map((a) => a.full), w.newest(tf)]).toEqual([true, [false, true], candle(tf, at) - secs(tf)])
  })
})

it('CP4 at night a coin goes on no live stream ahead of a press; at noon as before', async () => {
  for (const [at, pairs] of [[NIGHTS['Sat 12:02'], 0], [NIGHTS['Wed 21:02'], 0], [NOON, 1]]) {
    const stream = fakeStream(), w = coinPage(at, { more: { stream, pushEnabled: () => true } })
    await w.rest('5')
    w.pf.liveAhead(COIN, '5', { showExtended: true, lane: 'typed' })
    expect(stream.subsOf(`${COIN}:5`).length > 0 ? 1 : 0, new Date(at * 1000).toISOString()).toBe(pairs)
  }
})

describe('everything that is not a coin', () => {
  it.each(Object.keys(NIGHTS).flatMap((m) => ['BTC', 'ETH', 'NVDA'].map((s) => [m, s])))('CP5 %s, %s: whole to the close, shown at once, nothing asked', async (m, sym) => {
    const at = NIGHTS[m], day = m === 'Wed 21:02' || m === 'Thu 00:03' ? '2026-11-18' : '2026-11-20'
    const trades = [...steady(et('2026-11-16', 4), et('2026-11-16', 19, 59)), ...steady(et('2026-11-17', 4), et('2026-11-17', 19, 59)), ...steady(et(day, 4), et(day, 19, 59))]
    const w = coinPage(et(day, 20, 30), { answer: (url, ms, a) => answerOf(a.sym, trades, a.tf, Math.floor(ms / 1000)) })
    await w.press('5', sym, 100)
    await tick(at * 1000 - Date.now())
    w.asks.length = 0
    expect([w.shows('5', sym, 100), await w.rest('5', sym), w.newest('5', sym)]).toEqual([true, 0, et(day, 19, 55)])
    w.pf.keepTails(sym, ['1', '5', '15'], { showExtended: true })
    await tick(10 * 60_000)
    expect(w.asks).toEqual([])
  })
})

describe('CP6 left open', () => {
  const COINS = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'ADAUSD']
  /** The requests of two hours, from `at`: [seconds after `at`, symbol, timeframe]. The member moves twice, then nothing. */
  async function hours(at, { on = true, rows = COINS, kept = false, late = 0, answer = null } = {}) {
    const w = coinPage(at, { on, answer })
    if (late) w.say = (url, ms) => coinAnswer(url, w.trades, ms, { knows: candle('1', ms / 1000 - late) })
    for (const s of rows) { w.pf.prefetch([w.key('1', s)], { priority: 'urgent' }).catch(() => {}); await tick(ANSWER_MS + 20) }
    if (kept) for (const tf of ['5', '15', '30', '60']) { w.pf.prefetch([w.key(tf)], { priority: 'urgent' }).catch(() => {}); await tick(ANSWER_MS + 20) }
    await tick((at + 10) * 1000 - Date.now())
    w.asks.length = 0; w.most = 0
    const hold = w.pf.createNeighborHold(), off = kept ? w.pf.keepTails(COIN, ['5', '15', '30', '60'], { showExtended: true }) : () => {}
    for (const selected of ['a', 'b']) { hold.set(rows, '1', { showExtended: true, tail: rows.slice(0, 3), live: rows.slice(0, 3), selected }); await tick(1000) }
    await tick(2 * 3_600_000)
    hold.clear(); off()
    return { asks: w.asks.map((a) => [Math.round(a.at - at), a.sym, a.tf]), most: w.most }
  }

  it.each([[false, 0], [true, 0], [false, 10]])('a list of coins (with the shown coin\'s other timeframes: %s; the server has a closed candle %s s later): the same requests as from noon', async (kept, late) => {
    const noon = await hours(NOON, { kept, late })
    expect(noon.asks.length, 'NON-VACUITY').toBeGreaterThan(5)
    expect(noon.asks.at(-1)[0], 'none once nobody has moved for a while').toBeLessThan(TAIL_ACTIVE_MS / 1000 + 20)
    expect(noon.most).toBeLessThanOrEqual(TAIL_MAX_INFLIGHT + KEEP_TAILS_INFLIGHT)
    for (const m of Object.keys(NIGHTS).filter((x) => x !== 'Thu 00:03')) expect(await hours(NIGHTS[m], { kept, late }), m).toEqual(noon)
    expect((await hours(NIGHTS['Sat 12:02'], { kept, late, on: false })).asks, 'CONTROL: nothing with the switch off').toEqual([])
  })

  it('stocks beside them are asked nothing, though their copies lack the last hour before the close', async () => {
    const all = coinTrades(NIGHTS['Mon 03:02']), friday = { knows: et('2026-11-20', 19) }
    const got = await hours(NIGHTS['Sat 12:02'], { rows: ['NVDA', 'BTCUSD', 'BTC', 'ETHUSD'], answer: (url, ms, a) => coinAnswer(url, all, ms, a.sym.endsWith('USD') ? {} : { ...friday }) })
    expect([...new Set(got.asks.map((a) => a[1]))]).toEqual(['BTCUSD'])
  })
})

it.each(Object.keys(MOMENTS))('CP7 %s: a list\'s next row, of three candles ago, is asked again, once in the candle', async (m) => {
  const w = await coinLeft(MOMENTS[m], '5', 3), warm = async () => { w.pf.prefetchBars([COIN], '5', { priority: true, urgent: true }); await tick(ANSWER_MS + 50); return w.asks.length }
  expect([await warm(), w.shows('5'), await warm()]).toEqual([1, true, 1])
  if (m === 'Wed 12:02') return
  const off = await coinLeft(MOMENTS[m], '5', 3, { on: false })
  off.pf.prefetchBars([COIN], '5', { priority: true, urgent: true })
  await tick(ANSWER_MS + 50)
  expect(off.asks.length, 'CONTROL').toBe(0)
})

it.each([['04:00', 4, 0, true], ['09:30', 9, 30, false]])('CP8 Wednesday %s, no trade yet in the new candle: shown at once', async (_, h, m, ext) => {
  const open = et('2026-11-18', h, m), w = await coinLeft(open + 1.8, '5', 3, { ext, ...quietFor(open + 1.8, '5', 0) })
  expect(await w.rest('5')).toBe(1)
  expect([w.newest('5'), w.shows('5')]).toEqual([open - 300, true])
})

it.each(Object.keys(MOMENTS))('CP9 %s: over a copy saved three candles ago, and a server that takes a second: the prepare ends with its answer', async (m) => {
  const at = MOMENTS[m], more = { io: { ...NO_IO, memPutMonotonic, memPeekEntry } }
  const before = await coinLeft(at, '5', 3, { more })
  before.store.dispose()
  const w = coinPage(at, { more, takes: 1000 })
  let said = null
  w.pf.prepareForDisplay(COIN, '5', { showExtended: true, need: 600 }).then((o) => { said = o })
  await tick(900)
  expect([said, w.shows('5'), w.newest('5')]).toEqual([null, false, candle('5', at) - 4 * 300])
  await tick(200)
  expect([said, w.shows('5'), w.newest('5')]).toEqual(['current', true, candle('5', at) - 300])
})

describe('CP10 down a list of coins whose copies on the server are hours old, a row every 1.5 s, the next three asked ahead', () => {
  const ROWS = ['AAVE', 'ALGO', 'APT', 'ARB', 'ATOM', 'AVAX', 'BCH', 'CRV', 'DOT', 'ENS'].map((s) => `${s}USD`)
  /** Of every press: [the ms until it is shown (null: it stood), the finished candles it lacks then]. */
  async function down(at, on) {
    const w = coinPage(at, { on, answer: coinServer(at) }), hold = w.pf.createNeighborHold(), got = []
    for (const [i, sym] of ROWS.entries()) {
      const t0 = Date.now(), ms = await w.press('5', sym), next = ROWS.slice(i + 1, i + 4)
      got.push([ms, (candle('5', at) - secs('5') - w.newest('5', sym)) / secs('5')])
      w.pf.prefetchBars(next, '5', { priority: true, urgent: true })
      hold.set(ROWS, '5', { showExtended: true, tail: next, live: next, selected: sym })
      await tick(Math.max(0, 1500 - (Date.now() - t0)))
    }
    hold.clear()
    return got
  }

  it.each(['Wed 12:02', 'Sat 12:02'])('%s: none stands and none is shown short; from the fourth row on they are there at the press', async (m) => {
    const got = await down(MOMENTS[m], true)
    expect([got.map(([, lacks]) => lacks), got.slice(3).map(([ms]) => ms)]).toEqual([ROWS.map(() => 0), ROWS.slice(3).map(() => 0)])
    expect(Math.max(...got.map(([ms]) => ms ?? Infinity)), 'the server\'s own read, and one answer').toBeLessThan(1400 + 2 * ANSWER_MS)
  })

  it('CONTROL Saturday, with the switch off: every row is shown short', async () => {
    expect((await down(MOMENTS['Sat 12:02'], false)).map(([, lacks]) => lacks)).toEqual(ROWS.map(() => 84))
  })
})

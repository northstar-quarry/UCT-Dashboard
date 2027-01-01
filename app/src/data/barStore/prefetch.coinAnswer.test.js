// WHAT A COIN'S NEWEST ANSWER LACKS IS NOT THERE (2026-12-31, `uct.press.offHours`; prefetch `_coinSaid`). A coin's server proves nothing and draws no candle
// for a minute without a trade, so a switch to a coin that had not traded in its last candle stood to the 4 s hang guard, answered or not. The
// real store and facade over a coin's server (testing/coinMarket.js), Wednesday noon, each answer after 100 ms. All prices are synthetic.
//   CA1 no trade in its last candles: its own answer lacks them, and is shown; again at once within the candle; asked once more in the next one.
//       CONTROL: with the switch off, and under the server's kill, not shown for 4 s
//   CA2 the server had not read its source for long: asked once more, in full, and that answer is shown, with the candle or without, and
//       whenever its source was read
//   CA4 the server's own copy is seven hours old and its source takes 1.4 s, longer than an answer waits for it: asked ahead, that first answer (a full
//       one) is not shown, a press waits for one more and is whole; with nothing asked ahead the first picture comes after 1.5 s, whole
//   CA5 its source is down: what there is, after the one repeat, and again at once within the candle; no answer of the next candle is a repeat
//       until the switch has made one
//   CA3 what is not its last word: an answer that landed 2 s after the candle closed and that no switch had asked for (one of 5 s after it is), a
//       failed request, one of another series (it is not taken: the copy is read again in full, as before), a server that does say how far its
//       tail reaches, the fund BTC's
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { memClear } from '../../utils/barsMemCache'
import { NOON, ANSWER_MS, COIN, coinPage, coinLeft, coinServer, coinTrades, coinAnswer, quietFor, closePages, candle, secs, tick, kill } from './testing/coinMarket'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

beforeEach(() => { memClear(); vi.useFakeTimers() })
afterEach(() => { closePages(); vi.useRealTimers() })

describe('a coin that does not trade in every candle', () => {
  const THIN = [['1', 1], ['1', 12], ['5', 1], ['60', 2]]

  it.each(THIN)('CA1 %sm, no trade in its last %s: its own answer says so, and it is shown', async (tf, n) => {
    const w = await coinLeft(NOON, tf, n + 2, quietFor(NOON, tf, n))
    const ms = await w.press(tf)
    expect([ms > 0 && ms < ANSWER_MS + 50, w.asks.length, w.newest(tf)]).toEqual([true, 1, candle(tf, NOON) - (n + 1) * secs(tf)])
    expect([await w.press(tf), w.asks.length], 'again within the candle').toEqual([0, 1])
    await tick((candle(tf, NOON) + secs(tf) + 20) * 1000 - Date.now())
    expect(w.shows(tf), 'in the next candle').toBe(false)
    expect([await w.press(tf) < ANSWER_MS + 50, w.asks.length]).toEqual([true, 2])
  })

  it.each(THIN)('CA1 CONTROL %sm, no trade in its last %s, with the switch off: not shown for 4 s', async (tf, n) => {
    const w = await coinLeft(NOON, tf, n + 2, { on: false, ...quietFor(NOON, tf, n) })
    expect(await w.press(tf)).toBe(null)
  })

  it('CA1 CONTROL under the server\'s kill: not shown for 4 s', async () => {
    const w = await coinLeft(NOON, '5', 3, quietFor(NOON, '5', 1))
    kill(true)
    expect(await w.press('5')).toBe(null)
  })
})

it.each([[1, true], [1, false], [2, false]])('CA2 its first %s answers are from a copy the server had read 5 minutes before; the candle is there once it has read again: %s', async (old, there) => {
  const tf = '5', trades = coinTrades(NOON + 3600), short = { knows: candle(tf, NOON) - secs(tf) }
  const w = await coinLeft(NOON, tf, 3)
  w.say = (url, ms, a) => coinAnswer(url, trades, ms, w.asks.indexOf(a) < old ? { ...short, readAt: NOON - 300 } : there ? {} : short)
  const ms = await w.press(tf)
  expect([ms > ANSWER_MS && ms < 2 * ANSWER_MS + 60, w.asks.map((a) => a.full), w.newest(tf)]).toEqual([true, [false, true], candle(tf, NOON) - (there ? 1 : 2) * secs(tf)])
})

describe('a server whose own copy is hours old', () => {
  it.each(['1', '5', '60'])('CA4 %sm, asked ahead: that answer is not shown; a press waits for one more, and is whole', async (tf) => {
    const w = coinPage(NOON - 6, { answer: coinServer(NOON) })
    w.pf.prefetchBars([COIN], tf, { priority: true, urgent: true })
    await tick(6000)
    expect([w.asks.map((a) => a.full), candle(tf, NOON) - w.newest(tf) > 6 * 3600], 'NON-VACUITY: its full answer is hours old').toEqual([[true], true])
    expect(w.shows(tf)).toBe(false)
    const ms = await w.press(tf)
    expect([ms > 0 && ms < ANSWER_MS + 50, w.asks.length, w.newest(tf)]).toEqual([true, 2, candle(tf, NOON) - secs(tf)])
  })

  it.each(['1', '5', '60'])('CA4 %sm, nothing asked ahead: the first picture comes once the server has read its source, whole', async (tf) => {
    const w = coinPage(NOON, { answer: coinServer(NOON) }), ms = await w.press(tf)
    expect([ms > 1400 && ms < 1600, w.asks.map((a) => a.full), w.newest(tf)]).toEqual([true, [true, true], candle(tf, NOON) - secs(tf)])
  })

  it('CA5 its source is down: what there is after one repeat, again at once within the candle; asked ahead in the next one it is not shown', async () => {
    const w = coinPage(NOON, { answer: coinServer(NOON, { reads: Infinity }) }), ms = await w.press('5')
    expect([ms > 1900 && ms < 2100, w.asks.map((a) => a.full)]).toEqual([true, [true, true]])
    expect([await w.press('5'), w.asks.length], 'again within the candle').toEqual([0, 2])
    await tick((candle('5', NOON) + 320) * 1000 - Date.now())
    w.pf.prefetchBars([COIN], '5', { priority: true, urgent: true })
    await tick(1200)
    expect([w.asks.length, w.shows('5')]).toEqual([3, false])
    expect([await w.press('5') < 2100, w.asks.length]).toEqual([true, 5])
  })
})

describe('what is not its last word', () => {
  it.each([[1.8, false], [4.8, true]])('CA3 the pointer rested on it %s s after the candle closed: shown at once: %s', async (after, shown) => {
    const at = candle('1', NOON) + after, w = await coinLeft(at, '1', 3, quietFor(at, '1', 1))
    expect(await w.rest('1'), 'NON-VACUITY: it asked').toBe(1)
    expect(w.shows('1')).toBe(shown)
    expect([await w.press('1') < ANSWER_MS + 50, w.asks.length]).toEqual([true, shown ? 1 : 2])
  })

  it.each([
    ['a failed request', () => Object.assign(new Error('down'), { status: 500 })],
    ['a server that says its tail is not whole', (url, ms, short) => ({ ...coinAnswer(url, coinTrades(NOON), ms, short), tail_status: 'unverified' })],
    ['a server that proves it to an earlier minute', (url, ms, short) => ({ ...coinAnswer(url, coinTrades(NOON), ms, short), verified_through: NOON - 900 })],
  ])('CA3 %s', async (_, bad) => {
    const w = await coinLeft(NOON, '5', 3)
    w.say = (url, ms) => bad(url, ms, { knows: candle('5', NOON) - secs('5') })
    expect([await w.press('5'), w.asks.length > 0]).toEqual([null, true])
  })

  it('CA3 an answer of another series: read again in full, and only that is shown', async () => {
    const w = await coinLeft(NOON, '5', 3)
    w.say = (url, ms) => ({ ...coinAnswer(url, w.trades, ms), cache_key: 'c2:BTCUSD:5' })
    const ms = await w.press('5')
    expect([ms > 2 * ANSWER_MS && ms < 4 * ANSWER_MS, w.asks.map((a) => a.full), w.newest('5')]).toEqual([true, [false, true, true], candle('5', NOON) - 300])
  })

  it('CA3 the fund BTC, no trade in its last candle and no word from the server: as before, not shown for 4 s, and a full answer is not asked for twice', async () => {
    const w = await coinLeft(NOON, '5', 3, { sym: 'BTC', ...quietFor(NOON, '5', 1) })
    expect([await w.press('5', 'BTC'), w.asks.map((a) => a.full)]).toEqual([null, [false, true]])
    const cold = coinPage(NOON, quietFor(NOON, '5', 1))
    expect([await cold.press('5', 'BTC'), cold.asks.map((a) => a.full)]).toEqual([null, [true]])
  })
})

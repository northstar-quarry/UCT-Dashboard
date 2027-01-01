// A COIN ON A BOARD WITH REGULAR HOURS (2026-12-31, `uct.press.offHours`). A coin's chart shows every hour whatever its board's setting (StockChart `_pairId`), but
// the switch went by the setting: on 1h it read and asked another copy than the chart's, and on every timeframe it counted only the candles
// between 09:30 and 16:00, found too few and waited for an answer at EVERY press. The real store and facade over a coin's server
// (testing/coinMarket.js), Wednesday noon. All prices are synthetic.
//   CB1 the switch names the chart's own copy (useBarSnapshotBars chartKeyFor), on every timeframe and at a past date; a stock's, BTC's and ETH's as
//       before. CONTROL: so is a coin's with the switch off, and under the server's kill
//   CB2 a coin never opened: one request, all its candles counted, and shown at once from then on. CONTROL: with the switch off three requests,
//       and the next press waits again
//   CB3 the pointer's rest and the timeframes kept current ask for the chart's own copy
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { viewKeyFor } from './prefetch'
import { chartKeyFor } from '../../components/chart/useBarSnapshotBars'
import { __setPressOffHoursForTests } from '../../components/chart/pressSwitch'
import { memClear } from '../../utils/barsMemCache'
import { NOON, ANSWER_MS, COIN, coinPage, coinLeft, closePages, candle, tick, kill } from './testing/coinMarket'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

beforeEach(() => { memClear(); vi.useFakeTimers() })
afterEach(() => { closePages(); vi.useRealTimers() })

const TFS = ['1', '5', '15', '30', '60'], ALL = [...TFS, 'D', 'W', 'M']
const PAST = { to: NOON - 90 * 86400 }
const names = (sym, showExtended, tfs = ALL, window = null) => tfs.map((tf) => viewKeyFor(sym, tf, { showExtended, window }))
/** What a chart of `sym` reads when it shows extended hours (`ext`). (At a past date a D/W/M chart reads its plain copy: no window.) */
const charts = (sym, ext, tfs = ALL, viewWindow = null) => tfs.map((resolvedTf) => chartKeyFor({ sym, resolvedTf, showExtended: ext, replayCutoff: null, hasOverride: false, viewWindow }))

describe('CB1 the copy the switch names', () => {
  it.each([[false], [true]])('a coin\'s: the chart\'s own, on a board that shows extended hours: %s', (ext) => {
    for (const sym of ['BTCUSD', 'ETHUSD', 'DOGEUSD']) {
      expect(names(sym, ext)).toEqual(charts(sym, true))
      expect(names(sym, ext, TFS, PAST)).toEqual(charts(sym, true, TFS, PAST))
    }
    expect(names(COIN, false)[4], 'NON-VACUITY').toBe('BTCUSD_60e')
  })

  it('a stock\'s, and the funds BTC and ETH: the board\'s', () => {
    for (const sym of ['NVDA', 'BTC', 'ETH', 'SPX']) for (const ext of [false, true]) expect(names(sym, ext), `${sym} ${ext}`).toEqual(charts(sym, ext))
    expect(names('BTC', false)[4]).toBe('BTC_60')
  })

  it('CONTROL a coin\'s with the switch off, and under the kill: the board\'s, as before', () => {
    __setPressOffHoursForTests(false)
    expect(names(COIN, false)[4]).toBe('BTCUSD_60')
    __setPressOffHoursForTests(true)
    kill(true)
    expect(names(COIN, false)[4]).toBe('BTCUSD_60')
  })
})

it.each(TFS)('CB2 %sm, a coin never opened: one request, then shown, and at once from then on', async (tf) => {
  const w = coinPage(NOON, { ext: false })
  const ms = await w.press(tf)
  expect([ms > 0 && ms < ANSWER_MS + 50, w.asks.length]).toEqual([true, 1])
  await tick(1000)
  expect([await w.press(tf), w.asks.length]).toEqual([0, 1])
})

it.each(TFS)('CB2 CONTROL %sm with the switch off: more than one request, and never at once', async (tf) => {
  const w = coinPage(NOON, { ext: false, on: false })
  await w.press(tf)
  expect([w.asks.length > 1, w.shows(tf)]).toEqual([true, false])
})

it.each([
  ['the pointer\'s rest', (w) => w.rest('60')],
  ['the timeframes kept current', async (w) => { const off = w.pf.keepTails(COIN, ['60'], { showExtended: false }); await tick(1000); off(); return w.asks.length }],
])('CB3 %s asks for the chart\'s own copy', async (_, ask) => {
  const w = await coinLeft(NOON, '60', 3, { ext: false })
  expect(w.newest('60'), 'NON-VACUITY: three candles short').toBeLessThan(candle('60', NOON) - 3600)
  expect(await ask(w)).toBe(1)
  expect(w.store.peek('BTCUSD_60e').bars.findLast((b) => b.t + 3600 <= NOON).t).toBe(candle('60', NOON) - 3600)
  expect(w.store.peek('BTCUSD_60')?.bars?.length ?? 0, 'the other copy').toBe(0)
})

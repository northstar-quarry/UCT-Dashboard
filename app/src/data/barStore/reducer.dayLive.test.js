// ⭐ (2027-01-01) A DAY, WEEK OR MONTH THAT RUNS: an answer older by `rev` than the stream's candle still knows more of its period (`uct.dayLive`, on by default,
// reducer `_olderDay`): it widens the range and brings the larger volume; the price, the rev and the word of the stream stand.
//   RL1 (red with the switch off) D, W and M: range and volume taken, price, rev and source kept; the next frame goes on from there
//   RL2 an answer that counts less, or lies inside the range, changes nothing of it
//   RL3 CONTROLS as before: an answer newer by `rev`; an intraday candle; a candle a price tick touched; no live candle; the switch off
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { __resetLiveSoonForTests } from './liveSoonSwitch'

const NOW = etUnix('2026-11-10', 612) * 1000 + 20_000                  // Tue 10:12:20 ET
const ctx = { nowMs: NOW, streamLive: true }
const RUNS = { D: '2026-11-10', W: '2026-11-13', M: '2026-11-01' }, BEFORE = { D: '2026-11-09', W: '2026-11-06', M: '2026-10-01' }
const TFS = Object.keys(RUNS)
const put = (on) => { if (on) localStorage.removeItem('uct.dayLive'); else localStorage.setItem('uct.dayLive', '0'); __resetLiveSoonForTests() }
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); put(true) })
afterEach(() => { vi.useRealTimers(); put(true) })

const bar = (t, o = {}) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 500, ...o })
const answer = (tf, dev) => ({ type: 'rest-full', payload: {
  ticker: 'SIM', tf, bars: [bar(BEFORE[tf])], contract: 1, grid: 'plain', session: null, cache_key: `b1:SIM:${tf}:plain`, series_rev: dev.rev, history_rev: 5,
  verified_through: null, sealed_through: null, complete_through: null, developing: bar(RUNS[tf], dev) } })
const frame = (tf, o = {}) => ({ type: 'push-bar', event: { t: RUNS[tf], o: 100, h: 101, l: 99, c: 100.9, v: 900, rev: NOW - 100, ...o } })
const tick = { type: 'tick-fallback', event: { price: 100.97, ts: NOW - 50 }, ctx: { ...ctx, streamLive: false } }
const run = (tf, ...actions) => actions.reduce((s, a) => reduce(s, a, a.ctx ?? ctx), initialState(keyOf({ sym: 'SIM', tf }), ctx)).developing
const first = (tf) => answer(tf, { v: 800, rev: NOW - 60_000 })
/** What an answer written three seconds before the newest frame says. */
const later = (tf, o = {}) => answer(tf, { h: 101.5, l: 98.5, c: 100.2, v: 1000, rev: NOW - 3_100, ...o })

describe('an answer older than the live candle', () => {
  it.each(TFS)('RL1 %s: its range and its volume, the stream\'s price, rev and word', (tf) => {
    expect(run(tf, first(tf), frame(tf), later(tf))).toMatchObject({ o: 100, h: 101.5, l: 98.5, c: 100.9, v: 1000, rev: NOW - 100, src: 'push' })
    expect(run(tf, first(tf), frame(tf), later(tf), frame(tf, { c: 101.2, h: 101.2, v: 1010, rev: NOW - 20 }))).toMatchObject({ h: 101.5, l: 98.5, c: 101.2, v: 1010 })
  })

  it.each(TFS)('RL2 %s: one that counts less and lies inside it changes nothing', (tf) => {
    const inside = later(tf, { h: 100.95, l: 99.5, v: 850 })
    expect(run(tf, first(tf), frame(tf), inside)).toMatchObject({ h: 101, l: 99, c: 100.9, v: 900, rev: NOW - 100, src: 'push' })
    expect(run(tf, first(tf), frame(tf), later(tf, { v: 850 })), 'the wider range alone').toMatchObject({ h: 101.5, l: 98.5, c: 100.9, v: 900 })
    expect(run(tf, first(tf), frame(tf), later(tf, { h: 101, l: 99 })), 'the larger volume alone').toMatchObject({ h: 101, l: 99, c: 100.9, v: 1000 })
  })
})

describe('RL3 CONTROLS: as before', () => {
  /** The same actions with the switch off and on. */
  const both = (tf, ...actions) => [false, true].map((on) => { put(on); return run(tf, ...actions) })
  it.each(TFS)('%s: an answer newer by rev takes the price too', (tf) => {
    const [off, on] = both(tf, first(tf), frame(tf), later(tf, { rev: NOW - 10 }))
    expect(on).toEqual(off)
    expect(on).toMatchObject({ c: 100.2, src: 'server', rev: NOW - 10 })
  })
  it.each(TFS)('%s: a candle a price tick touched', (tf) => {
    expect(run(tf, first(tf), frame(tf), tick)).toMatchObject({ c: 100.97, src: 'push', ticked: true })
    const [off, on] = both(tf, first(tf), frame(tf), tick, later(tf))
    expect(on).toEqual(off)
  })
  it.each(TFS)('%s: two answers, no frame of the stream', (tf) => {
    const [off, on] = both(tf, first(tf), later(tf, { rev: NOW - 70_000 }))
    expect(on).toEqual(off)
    expect(on).toMatchObject({ c: 100.5, v: 800 })
  })
  it.each(TFS)('%s: switched off, the older answer is refused', (tf) => {
    put(false)
    expect(run(tf, first(tf), frame(tf), later(tf))).toMatchObject({ h: 101, l: 99, c: 100.9, v: 900 })
  })
  it('5m: an answer older by rev changes nothing', () => {
    const T = etUnix('2026-11-10', 610), K5 = keyOf({ sym: 'SIM', tf: '5' })
    const five = (dev) => ({ type: 'rest-full', payload: { ticker: 'SIM', tf: '5', bars: [bar(T - 600), bar(T - 300)], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock',
      series_rev: dev.rev, history_rev: 5, verified_through: null, complete_through: T - 300, developing: bar(T, dev) } })
    const live = { type: 'push-bar', event: { t: T, o: 100, h: 101, l: 99, c: 100.9, v: 900, rev: NOW - 100, trade_ts: NOW - 150 } }
    const s = [five({ v: 800, rev: NOW - 60_000 }), live, five({ h: 101.5, l: 98.5, c: 100.2, v: 1000, rev: NOW - 3_100 })].reduce((a, x) => reduce(a, x, ctx), initialState(K5, ctx))
    expect(s.developing).toMatchObject({ h: 101, l: 99, c: 100.9, v: 900 })
  })
})

// One price grain, whichever copy a row came from (2026-12-10): the device packs hold the server's declared 4 decimals,
// bars-api's older live rows hold more (AEIS 222.9513 against 222.951321), so the answer 0.2 s after a device paint
// redrew a candle nobody could see change. The answer keeps the drawn prices where they are the same at 4 decimals. Values from the sweep of 2026-12-10.
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { serverPrice } from '../deviceStore/price'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const K = keyOf({ sym: 'AEIS', tf: '60', session: 'rth' })
const at = (h) => etUnix('2026-12-04', h * 60 + 30)
const ctx = { nowMs: etUnix('2026-12-07', 6 * 60) * 1000 }
const row = (t, o, h, l, c, v = 21217) => ({ t, o, h, l, c, v })

const SERVER = [
  row(at(9), 225.1, 226.01, 224.5, 225.2),
  row(at(10), 221.57, 224.09, 220.36, 222.951321),
  row(at(11), 714.84, 718.133967, 712.78, 715.7703),
  row(at(12), 71.135165, 71.26, 70.84, 70.88),
]
const DEVICE = SERVER.map((r) => ({ ...r, o: serverPrice(r.o), h: serverPrice(r.h), l: serverPrice(r.l), c: serverPrice(r.c) }))
const drawn = (s) => s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
const answer = (bars, x = {}) => ({ contract: 1, grid: 'session', cache_key: 'k', series_rev: 1000, history_rev: 5, complete_through: at(12), bars, developing: null, ...x })

describe('one price grain', () => {
  it('the fixture is the sweep: the same bars, the device at 4 decimals and the answer at more', () => {
    expect(DEVICE[1].c).toBe(222.9513)
    expect(DEVICE).not.toEqual(SERVER)
  })

  for (const kind of ['device-hit', 'mem-hit', 'lake-hit', 'idb-hit']) {
    it(`a ${kind} copy and the answer after it draw the same candles`, () => {
      const s1 = reduce(initialState(K, ctx), { type: kind, payload: { bars: DEVICE, grid: 'session' } }, ctx)
      expect(drawn(s1)).toEqual(drawn({ bars: DEVICE }))
      const s2 = reduce(s1, { type: 'rest-full', payload: answer(SERVER) }, ctx)
      expect(s2.bars.every((b) => b.src === 'rest')).toBe(true)
      expect(drawn(s2)).toEqual(drawn(s1))
    })
  }

  it('the other way round too: a saved copy of the longer prices, then an answer at 4 decimals', () => {
    const s1 = reduce(initialState(K, ctx), { type: 'idb-hit', payload: { bars: SERVER, grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(DEVICE) }, ctx)
    expect(drawn(s2)).toEqual(drawn(s1))
  })

  it('a real correction still lands', () => {
    const s1 = reduce(initialState(K, ctx), { type: 'device-hit', payload: { bars: DEVICE, grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(SERVER.map((r, i) => (i === 1 ? { ...r, l: 219.5, c: 222.9514 } : r))) }, ctx)
    expect([s2.bars[1].l, s2.bars[1].c]).toEqual([219.5, 222.9514])
  })

  it('one price of the four differing is the whole bar: the answer stands', () => {
    const s1 = reduce(initialState(K, ctx), { type: 'device-hit', payload: { bars: DEVICE, grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(SERVER.map((r, i) => (i === 1 ? { ...r, h: 225 } : r))) }, ctx)
    expect([s2.bars[1].h, s2.bars[1].c]).toEqual([225, 222.951321])
  })

  it('the volume is always taken from the answer', () => {
    const s1 = reduce(initialState(K, ctx), { type: 'device-hit', payload: { bars: DEVICE, grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(SERVER.map((r) => ({ ...r, v: 30000 }))) }, ctx)
    expect(s2.bars.map((b) => b.v)).toEqual([30000, 30000, 30000, 30000])
    expect(s2.bars.map((b) => b.c)).toEqual(s1.bars.map((b) => b.c))
  })

  for (const from of ['device-hit', 'rest-full']) {
    it(`the same answer again changes nothing: no rebuild (after a ${from})`, () => {
      const open = { complete_through: null }                                  // (no row sealed: a sealed one is never compared)
      const first = from === 'rest-full' ? answer(DEVICE, { ...open, series_rev: 900 }) : { bars: DEVICE, grid: 'session' }
      const s1 = reduce(initialState(K, ctx), { type: from, payload: first }, ctx)
      const s2 = reduce(s1, { type: 'rest-full', payload: answer(SERVER, open) }, ctx)
      let s = s2
      for (let i = 0; i < 3; i++) s = reduce(s, { type: 'rest-full', payload: answer(SERVER.map((r) => ({ ...r })), open) }, ctx)
      expect(s.baseRev).toBe(s2.baseRev)
      expect(s.bars).toBe(s2.bars)
    })
  }

  it('the same prices with another volume is another answer: it lands, and once', () => {
    const open = { complete_through: null }
    const s1 = reduce(initialState(K, ctx), { type: 'rest-full', payload: answer(DEVICE, open) }, ctx)
    const more = () => answer(SERVER.map((r) => ({ ...r, v: r.v + 500 })), open)
    const s2 = reduce(s1, { type: 'rest-full', payload: more() }, ctx)
    expect(s2.bars.map((b) => b.v)).toEqual([21717, 21717, 21717, 21717])
    expect(s2.baseRev).toBeGreaterThan(s1.baseRev)
    expect(reduce(s2, { type: 'rest-full', payload: more() }, ctx).baseRev).toBe(s2.baseRev)
  })

  it('a currency pair is drawn to every digit it is served with', () => {
    const P = keyOf({ sym: 'XRPUSD', tf: '60', session: 'rth' })
    const pair = (c) => [row(at(9), 2.1, 2.2, 2.0, c), row(at(10), 1.0001, 1.0002, 1, 1.0001)]
    const s1 = reduce(initialState(P, ctx), { type: 'device-hit', payload: { bars: pair(2.1234), grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(pair(2.123412)) }, ctx)
    expect(s2.bars[0].c).toBe(2.123412)
  })

  it('a price under 1 is compared as it is', () => {
    const row1 = (c) => [row(at(9), 0.5, 0.6, 0.4, c), row(at(10), 0.5, 0.6, 0.4, 0.5)]
    const s1 = reduce(initialState(K, ctx), { type: 'device-hit', payload: { bars: row1(0.5123), grid: 'session' } }, ctx)
    const s2 = reduce(s1, { type: 'rest-full', payload: answer(row1(0.512321)) }, ctx)
    expect(s2.bars[0].c).toBe(0.512321)
  })

  it('and the polls after that one draw nothing new either', () => {
    let s = reduce(initialState(K, ctx), { type: 'device-hit', payload: { bars: DEVICE, grid: 'session' } }, ctx)
    const first = drawn(s)
    for (const rev of [1000, 1000, 2000, 3000]) {
      s = reduce(s, { type: 'rest-full', payload: answer(SERVER, { complete_through: null, series_rev: rev }) }, ctx)
      expect(drawn(s)).toEqual(first)
    }
  })
})

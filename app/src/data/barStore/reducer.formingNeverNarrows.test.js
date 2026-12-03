// ⛔ (2026-11-30, close wave run 46506762396: one backward flicker each on NVDA 5m and AEHR 5m, a forming candle's high fell
// mid-bucket; 0 on 1m) S4 — A FORMING BAR'S HIGH NEVER FALLS AND ITS LOW NEVER RISES WHILE IT FORMS.
// The sequence: the push stream is not delivering the key (5m), live ticks fold prints into the forming bar (the candle
// paints them), then an answer for the same bucket lands with a NEWER rev but a snapshot that lags those prints. Merging it
// rebuilt the extremes from the answer's (I7) and the candle shrank back (10.6 -> 10.3 here).
//   F1 ticks, then a lagging contract answer: the painted high/low stand
//   F2 ticks, then a lagging legacy (no-contract) answer: the same
//   F3 ...and a second, still-lagging answer cannot narrow it either (the painted extremes are stamped authoritative)
//   F4 a wider answer still widens (the union, not a freeze)
//   F5 the bucket's FINAL is the server's truth: it may narrow the closed row (at the close, not mid-bucket)
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-24'
const key = keyOf({ sym: 'FVX', tf: '5' })
const dev = etUnix(DAY, 13 * 60 + 5)          // the forming 13:05 bucket
const NOW = (dev + 130) * 1000
const ctx = { nowMs: NOW, streamLive: false }
const rows = () => {
  const out = []
  for (let m = 9 * 60 + 30; m < 13 * 60 + 5; m += 5) out.push({ t: etUnix(DAY, m), o: 10, h: 10.5, l: 9.8, c: 10, v: 900 })
  return out
}
const contractAnswer = (d) => ({ type: 'rest-delta', key, since: dev - 300, payload: { bars: rows().slice(-1), complete_through: dev, verified_through: dev, developing: d } })
const legacyAnswer = (d) => ({ type: 'rest-delta', key, since: dev - 300, payload: { bars: [...rows().slice(-1), d] } })
const tick = (price, sec) => ({ type: 'tick-fallback', event: { price, ts: dev + sec } })

function ticked() {
  let s = reduce(initialState(key, ctx), { type: 'rest-full', key, payload: { bars: rows(), complete_through: dev, verified_through: dev, developing: { t: dev, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 100, rev: 1 } } }, ctx)
  s = reduce(s, tick(10.6, 40), ctx)
  s = reduce(s, tick(9.7, 70), ctx)
  expect(s.developing, 'non-vacuity: the ticks widened the painted bar').toMatchObject({ h: 10.6, l: 9.7 })
  return s
}

describe('a forming bar never narrows while it forms', () => {
  it('F1 ticks, then a lagging contract answer: the painted high and low stand', () => {
    const s = reduce(ticked(), contractAnswer({ t: dev, o: 10, h: 10.3, l: 9.9, c: 10.2, v: 300, rev: 2 }), ctx)
    expect(s.developing).toMatchObject({ t: dev, h: 10.6, l: 9.7, c: 10.2, v: 300 })
  })

  it('F2 ticks, then a lagging legacy answer: the same', () => {
    const s = reduce(ticked(), legacyAnswer({ t: dev, o: 10, h: 10.3, l: 9.9, c: 10.2, v: 300 }), ctx)
    expect(s.developing).toMatchObject({ t: dev, h: 10.6, l: 9.7 })
  })

  it('F3 a second, still-lagging answer cannot narrow it either', () => {
    let s = reduce(ticked(), contractAnswer({ t: dev, o: 10, h: 10.3, l: 9.9, c: 10.2, v: 300, rev: 2 }), ctx)
    s = reduce(s, contractAnswer({ t: dev, o: 10, h: 10.35, l: 9.9, c: 10.25, v: 350, rev: 3 }), ctx)
    expect(s.developing).toMatchObject({ h: 10.6, l: 9.7 })
  })

  it('F4 a wider answer still widens', () => {
    const s = reduce(ticked(), contractAnswer({ t: dev, o: 10, h: 10.9, l: 9.5, c: 10.2, v: 300, rev: 2 }), ctx)
    expect(s.developing).toMatchObject({ h: 10.9, l: 9.5 })
  })

  it('F5 the bucket\'s final is the server\'s truth for the closed row', () => {
    const s = reduce(ticked(), { type: 'push-final', key, event: { sym: 'FVX', bar: { t: dev * 1000, o: 10, h: 10.3, l: 9.9, c: 10.2, v: 999 }, rev: 50 } }, ctx)
    expect(s.developing).toBe(null)
    expect(s.bars.at(-1)).toMatchObject({ t: dev, h: 10.3, l: 9.9 })
  })
})

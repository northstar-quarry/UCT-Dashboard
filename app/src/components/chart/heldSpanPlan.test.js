// ⭐⭐ (2026-11-22) ONE PAGE PER TIMEFRAME VISIT: the held span starts at the depth the chart is about to hold.
// ⚰️ Production trace (1D -> 5m with Fred RS on RDDT): 20 /api/bars requests in one switch, SPX 5m at 2,000 / 600 /
// 5,000 / 10,000 / 40,000 rows, and a Fred RS legend blank for 0.6-1.1 s on every first intraday visit.
import { describe, expect, it } from 'vitest'
import { heldFloorFor, heldRowsFor, heldSpanOn, intradayLikeTf, heldLatchNext, HELD_LATCH_EMPTY } from './heldSpanPlan'
import { heldSpanFor } from './engine/useSecondarySources'
import { heldDepthOf } from './engine/otherSymbols'
import { fullBarsFor } from '../../utils/barsBackfill'

const SECS = 1795000000

describe('the held span starts at the timeframe’s full target', () => {
  it.each([['1', 40000], ['5', 40000], ['15', 40000], ['30', 40000], ['60', 40000], ['D', 20000], ['W', 5000], ['M', 2000], ['240', 10000]])(
    '%s: %i rows from the first render', (tf, span) => {
      expect(heldFloorFor(tf)).toBe(fullBarsFor(tf))
      expect(heldSpanOn(tf, 0, null, 600)).toBe(span)
    })

  it('1D -> 5m: the daily chart’s 12,500 rows never set the 5m page (no 20,000-row page before the right one)', () => {
    expect(heldSpanOn('5', 12500, 'D', 600)).toBe(40000)
    expect(heldSpanFor(12500, 600)).toBe(20000)   // what the old rule asked first
  })

  it('a first intraday visit asks ONE depth through the first paint and the whole deep backfill', () => {
    const spans = new Set()
    for (const loaded of [600, 3000, 5000, 12500, 20008, 27871, 30000]) spans.add(heldSpanOn('5', loaded, '5', 600))
    expect([...spans]).toEqual([40000])
    // CONTROL: the old rule climbed the ladder on the same fill (600 -> 5,000 -> 20,000 -> 40,000: four pages, four runs)
    const old = new Set([600, 3000, 5000, 12500, 20008, 27871, 30000].map((n) => heldSpanFor(n, 600)))
    expect(old.size).toBeGreaterThanOrEqual(4)
  })

  it('a pan beyond the target still raises it (the chart’s own rows, on this timeframe)', () => {
    expect(heldSpanOn('5', 45000, '5', 600)).toBe(60000)
    expect(heldSpanOn('5', 45000, '15', 600)).toBe(40000)       // another timeframe's count never does
  })

  it('⭐ 1m asks ONE page through the backfill AND the live minutes after it (2026-11-23: no second 40,000-row ask)', () => {
    const spans = new Set()
    for (const loaded of [600, 5000, 19990, 20000, 20008, 20057, 20380]) spans.add(heldSpanOn('1', loaded, '1', 600))
    expect([...spans]).toEqual([40000])
    // ⛔ CONTROL: without the headroom the target sat on a rung and the live minutes climbed to the next one
    const noHeadroom = new Set([600, 20000, 20008].map((n) => heldSpanFor(Math.max(n, heldFloorFor('1')), 600)))
    expect([...noHeadroom].sort()).toEqual([20000, 40000])
  })

  it('the headroom moves no other timeframe’s rung', () => {
    for (const tf of ['5', '15', '30', '60', 'D', 'W', 'M', '240']) {
      expect(heldSpanOn(tf, 0, null, 600)).toBe(heldSpanFor(heldFloorFor(tf), 600))
    }
  })

  it('the daily rows read with it are asked at one depth too', () => {
    expect(heldDepthOf(heldSpanOn('5', 600, '5', 600), '5')).toBe(heldDepthOf(heldSpanOn('5', 30000, '5', 600), '5'))
  })
})

describe('only the current timeframe’s own rows count', () => {
  it('intraday rows (unix seconds) count on an intraday code, never on D / W / M; ISO dates the other way', () => {
    expect(heldRowsFor('5', 30000, SECS)).toBe(30000)
    expect(heldRowsFor('D', 30000, SECS)).toBe(0)
    expect(heldRowsFor('D', 12500, '2026-11-20')).toBe(12500)
    expect(heldRowsFor('5', 12500, '2026-11-20')).toBe(0)
    expect(heldRowsFor('240', 900, SECS)).toBe(900)
    expect(heldRowsFor('5', 0, SECS)).toBe(0)
  })

  it('custom timeframes of minutes / hours are intraday; N-day / week / month ones are not', () => {
    expect(['1', '5', '45', '120', '240'].map(intradayLikeTf)).toEqual([true, true, true, true, true])
    expect(['D', 'W', 'M', '2D', '3M'].map(intradayLikeTf)).toEqual([false, false, false, false, false])
  })
})

// ⭐ (2026-12-22, one pass per press) the held depth is decided in the render that binds the rows. StockChart applied
// this rule in an effect, one render late: two state writes after every switch's commit.
describe('heldLatchNext: the held rows and sessions after a render, decided in that render', () => {
  // the effect it replaces, run to its fixed point: what the two pieces of state ended on after the extra renders
  const oldLoop = (state, tf, rows, newestT, rung, barCount) => {
    let { loaded, sessions } = state
    for (let i = 0; i < 4; i++) {
      const n = heldRowsFor(tf, rows, newestT)
      const span = heldSpanOn(tf, loaded.n, loaded.tf, barCount)
      if (n > 0 && heldSpanOn(tf, n, tf, barCount) !== span) loaded = { tf, n }
      if (n > 0 && rung !== sessions) sessions = rung
    }
    return { loaded, sessions }
  }

  it('a chart with no rows keeps what it held (the same object: nothing to write)', () => {
    const held = { loaded: { tf: '5', n: 50000 }, sessions: 512 }
    expect(heldLatchNext(held, '5', 0, null, 0, 600)).toBe(held)
    // the previous timeframe's rows, still on screen, are no rows of this one
    expect(heldLatchNext(held, 'D', 30000, SECS, 512, 600)).toBe(held)
    expect(heldLatchNext(HELD_LATCH_EMPTY, 'D', 0, null, 0, 600)).toBe(HELD_LATCH_EMPTY)
  })

  it('the sessions follow the rows in the same step, and rows that do not move the span leave the count alone', () => {
    const a = heldLatchNext(HELD_LATCH_EMPTY, '60', 1050, SECS, 256, 600)
    expect(a.sessions).toBe(256)
    expect(a.loaded).toBe(HELD_LATCH_EMPTY.loaded)             // 1,050 rows are under the floor's rung: the span did not move
    const b = heldLatchNext(a, '60', 630, SECS, 128, 600)      // another symbol, a shorter history
    expect(b).toEqual({ loaded: a.loaded, sessions: 128 })
    expect(heldLatchNext(b, '60', 640, SECS, 128, 600)).toBe(b)
  })

  it('rows past the rung raise the span once', () => {
    const big = heldFloorFor('5') * 3
    const a = heldLatchNext(HELD_LATCH_EMPTY, '5', big, SECS, 1024, 600)
    expect(a.loaded).toEqual({ tf: '5', n: big })
    expect(heldSpanOn('5', a.loaded.n, a.loaded.tf, 600)).toBeGreaterThan(heldSpanOn('5', 0, null, 600))
    expect(heldLatchNext(a, '5', big + 5, SECS, 1024, 600)).toBe(a)
  })

  it('is the fixed point of the effect it replaces, over a walk of switches and timeframes', () => {
    const steps = [
      ['D', 1200, '2026-11-20', 0, 600], ['D', 720, '2026-11-20', 0, 600], ['60', 1050, SECS, 256, 600], ['60', 0, null, 0, 600],
      ['60', 630, SECS, 128, 600], ['5', 0, null, 0, 600], ['5', 62000, SECS, 1024, 600], ['5', 600, SECS, 64, 600],
      ['D', 600, SECS, 64, 12500], ['D', 12500, '2026-11-20', 0, 12500], ['1', 45000, SECS, 128, 600], ['1', 20500, SECS, 64, 600],
    ]
    let now = HELD_LATCH_EMPTY, old = { loaded: { tf: null, n: 0 }, sessions: 0 }
    for (const [tf, rows, newestT, rung, barCount] of steps) {
      now = heldLatchNext(now, tf, rows, newestT, rung, barCount)
      old = oldLoop(old, tf, rows, newestT, rung, barCount)
      expect(now, `${tf} ${rows}`).toEqual(old)
      expect(heldSpanOn(tf, now.loaded.n, now.loaded.tf, barCount)).toBe(heldSpanOn(tf, old.loaded.n, old.loaded.tf, barCount))
    }
  })
})


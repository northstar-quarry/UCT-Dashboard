import { describe, it, expect } from 'vitest'
import { barsRenderPlan, seriesSig, appendSeriesOps, MAX_APPEND_ROWS, lwcSafePoint, lwcSafeData } from './renderPlan'

// (2026-11-30, rig run 46490868788: "Value is null" thrown inside the library's Line renderer, production)
describe('lwcSafePoint / lwcSafeData: nothing undrawable reaches the library', () => {
  it('a line point with a null / undefined / NaN / Infinity value becomes whitespace ({time} only)', () => {
    for (const v of [null, undefined, NaN, Infinity, '1']) {
      expect(lwcSafePoint({ time: 5, value: v, color: 'red' })).toEqual({ time: 5 })
    }
    expect(lwcSafePoint({ time: 5, open: 1, high: 2, low: null, close: 1 })).toEqual({ time: 5 })
  })
  it('a drawable point and whitespace pass through as the same object', () => {
    const ok = { time: 5, value: 1.5 }, ws = { time: 6 }, bar = { time: 7, open: 1, high: 2, low: 0.5, close: 1.2 }
    expect(lwcSafePoint(ok)).toBe(ok)
    expect(lwcSafePoint(ws)).toBe(ws)
    expect(lwcSafePoint(bar)).toBe(bar)
  })
  it('an array: the same array when clean, else a copy with only the bad points replaced', () => {
    const clean = [{ time: 1, value: 1 }, { time: 2 }, { time: 3, value: 3 }]
    expect(lwcSafeData(clean)).toBe(clean)
    const dirty = [{ time: 1, value: 1 }, { time: 2, value: null }, { time: 3, value: 3 }]
    const out = lwcSafeData(dirty)
    expect(out).not.toBe(dirty)
    expect(out).toEqual([{ time: 1, value: 1 }, { time: 2 }, { time: 3, value: 3 }])
    expect(out[0]).toBe(dirty[0])
    expect(dirty[1]).toEqual({ time: 2, value: null })   // the caller's array is not changed
  })
})

// A tiny bar factory. Bars are {t,o,h,l,c,v}; intraday t is unix seconds,
// daily t is an ISO string — the planner must treat t as an opaque key either way.
const bar = (t, c, over = {}) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 100, ...over })

describe('barsRenderPlan', () => {
  it('full when there is no previous paint (first paint)', () => {
    const next = [bar(1, 10), bar(2, 11)]
    expect(barsRenderPlan(null, next).mode).toBe('full')
    expect(barsRenderPlan([], next).mode).toBe('full')
  })

  it('full when next is empty (clear)', () => {
    expect(barsRenderPlan([bar(1, 10)], []).mode).toBe('full')
    expect(barsRenderPlan([bar(1, 10)], null).mode).toBe('full')
  })

  it('noop when arrays are structurally identical', () => {
    const prev = [bar(1, 10), bar(2, 11)]
    const next = [bar(1, 10), bar(2, 11)]
    expect(barsRenderPlan(prev, next).mode).toBe('noop')
  })

  it('incremental when ONLY the last bar OHLCV changed (developing-bar tick)', () => {
    const prev = [bar(1, 10), bar(2, 11)]
    const next = [bar(1, 10), bar(2, 11.5, { h: 12, v: 250 })]
    const plan = barsRenderPlan(prev, next)
    expect(plan.mode).toBe('incremental')
    expect(plan.lastBar).toEqual(next[1])
  })

  // (2026-11-30, the random-flip run) a bucket roll is an append, never a new chart
  it('append when newer bars are added and nothing older changed (a bucket roll)', () => {
    const prev = [bar(1, 10), bar(2, 11)]
    expect(barsRenderPlan(prev, [bar(1, 10), bar(2, 11), bar(3, 12)])).toEqual({ mode: 'append', added: 1 })
    // the newest held bar may have been finalized in the same step (its values move, its time does not)
    expect(barsRenderPlan(prev, [bar(1, 10), bar(2, 11.4, { h: 13 }), bar(3, 12)])).toEqual({ mode: 'append', added: 1 })
    expect(barsRenderPlan(prev, [bar(1, 10), bar(2, 11), bar(3, 12), bar(4, 12)])).toEqual({ mode: 'append', added: 2 })
    // daily: ISO-date keys
    expect(barsRenderPlan([bar('2026-11-26', 1)], [bar('2026-11-26', 1), bar('2026-11-27', 2)]).mode).toBe('append')
  })

  // (the noon profiles) the feed's final of the minute that just closed restates the row before the forming bar
  it('append (added 0) when only recent rows are restated at their own times', () => {
    const prev = [bar(1, 10), bar(2, 11), bar(3, 12)]
    expect(barsRenderPlan(prev, [bar(1, 10), bar(2, 11.5), bar(3, 12)])).toEqual({ mode: 'append', added: 0 })
    expect(barsRenderPlan(prev, [bar(1, 10), bar(2, 11.5), bar(3, 12.5), bar(4, 1)])).toEqual({ mode: 'append', added: 1 })
  })

  it('full, never append, when the growth is not a plain append', () => {
    const prev = []
    for (let t = 1; t <= MAX_APPEND_ROWS + 3; t++) prev.push(bar(t, 10 + t))
    const deep = prev.map((b, i) => (i === 1 ? bar(b.t, 99) : b))
    expect(barsRenderPlan(prev, [...deep, bar(99, 1)]).mode, 'a bar deeper than the restatable tail changed').toBe('full')
    expect(barsRenderPlan(prev, deep).mode, '...at equal length too').toBe('full')
    const p3 = [bar(1, 10), bar(2, 11), bar(3, 12)]
    expect(barsRenderPlan(p3, [bar(0, 9), bar(1, 10), bar(2, 11), bar(3, 12)]).mode, 'older history joined at the front').toBe('full')
    expect(barsRenderPlan(p3, [bar(1, 10), bar(2, 11), bar(4, 12), bar(5, 1)]).mode, 'the newest held bar moved in time').toBe('full')
    expect(barsRenderPlan(p3, [bar(1, 10), bar(2, 11), bar(3, 12), bar(3.5, 1), bar(3.2, 1)]).mode, 'not in time order').toBe('full')
    const many = [...p3]
    for (let t = 4; t < 4 + MAX_APPEND_ROWS + 1; t++) many.push(bar(t, 1))
    expect(barsRenderPlan(p3, many).mode, 'more than MAX_APPEND_ROWS is a reload').toBe('full')
  })

  it('full when the length shrank (deep backfill replaces window / trim)', () => {
    const prev = [bar(1, 10), bar(2, 11), bar(3, 12)]
    const next = [bar(2, 11), bar(3, 12)]
    expect(barsRenderPlan(prev, next).mode).toBe('full')
  })

  it('an INTERIOR/historical bar changed (reconciliation correction): never the last-bar incremental', () => {
    // Same length + same last bar, but an earlier bar was corrected. An incremental LAST-bar update would leave the
    // wrong interior candle on screen (the exact class of bug we are guarding against). Within the restatable tail it
    // is written in place at its own time ('append', every changed row); deeper it is a full repaint.
    const prev = [bar(1, 10), bar(2, 11), bar(3, 12)]
    const next = [bar(1, 10), bar(2, 99, { h: 100 }), bar(3, 12)]
    expect(barsRenderPlan(prev, next)).toEqual({ mode: 'append', added: 0 })
    const long = []
    for (let t = 1; t <= MAX_APPEND_ROWS + 3; t++) long.push(bar(t, 10))
    expect(barsRenderPlan(long, long.map((b, i) => (i === 0 ? bar(b.t, 99) : b))).mode).toBe('full')
  })

  it('full when the last bar TIMESTAMP changed at equal length (bar rolled over)', () => {
    // Equal length but last t differs → the series shifted; a plain update()
    // targeting the new time would create a phantom, so force full.
    const prev = [bar(1, 10), bar(2, 11)]
    const next = [bar(1, 10), bar(3, 11)]
    expect(barsRenderPlan(prev, next).mode).toBe('full')
  })

  it('incremental detects a change in any single OHLCV field of the last bar', () => {
    const prev = [bar(1, 10), bar(2, 11)]
    for (const field of ['o', 'h', 'l', 'c', 'v']) {
      const next = [bar(1, 10), { ...bar(2, 11), [field]: 999 }]
      expect(barsRenderPlan(prev, next).mode).toBe('incremental')
    }
  })

  it('single-bar series: identical → noop, changed → incremental, new → append', () => {
    expect(barsRenderPlan([bar(1, 10)], [bar(1, 10)]).mode).toBe('noop')
    expect(barsRenderPlan([bar(1, 10)], [bar(1, 12)]).mode).toBe('incremental')
    expect(barsRenderPlan([bar(1, 10)], [bar(1, 10), bar(2, 11)]).mode).toBe('append')
  })
})

describe('appendSeriesOps (one series across a bucket roll)', () => {
  const pt = (time, value) => ({ time, value })
  const base = [pt(1, 10), pt(2, 11), pt(3, 12)]

  it('writes only the new point, with a plain update, when the series holds nothing newer', () => {
    const next = [...base, pt(4, 13)]
    expect(appendSeriesOps(base, next, base)).toEqual([[pt(4, 13), false]])
  })

  it('re-tops a finalized newest point, then appends', () => {
    const next = [pt(1, 10), pt(2, 11), pt(3, 12.5), pt(4, 13)]
    expect(appendSeriesOps(base, next, base)).toEqual([[pt(3, 12.5), false], [pt(4, 13), false]])
  })

  it('the live writer already painted the sealed bucket AND the next one: a historical update of the held time only', () => {
    // held: the base, the sealed minute (4) and the new developing minute (5), both put there by update()
    const held = [...base, pt(4, 12.9), pt(5, 13.1)]
    const next = [...base, pt(4, 13)]
    expect(appendSeriesOps(base, next, held)).toEqual([[pt(4, 13), true]])
    // a time the series does NOT hold, older than its newest: never a historical update (it would overwrite another row)
    expect(appendSeriesOps(base, [...base, pt(4.5, 1)], held)).toBe(null)
  })

  it('a restated recent point is written at its own (held) time', () => {
    expect(appendSeriesOps(base, [pt(1, 10), pt(2, 99), pt(3, 12), pt(4, 1)], base)).toEqual([[pt(2, 99), true], [pt(4, 1), false]])
    // with the live writer's newer point held: the restated one is historical, the newest a plain update
    const held = [...base, pt(4, 0.5)]
    expect(appendSeriesOps(base, [pt(1, 10), pt(2, 11), pt(3, 12.5), pt(4, 1)], held)).toEqual([[pt(3, 12.5), true], [pt(4, 1), false]])
  })

  it('a series whose history moved is set in full (null)', () => {
    const long = []
    for (let t = 1; t <= MAX_APPEND_ROWS + 4; t++) long.push(pt(t, t))
    expect(appendSeriesOps(long, [pt(1, 99), ...long.slice(1)], long), 'deeper than the restatable tail').toBe(null)
    expect(appendSeriesOps(base, [pt(1, 10), pt(2, 11), pt(3.5, 12), pt(4, 1)], base)).toBe(null)
    expect(appendSeriesOps(null, [...base, pt(4, 1)], base), 'no record of what it was handed').toBe(null)
    expect(appendSeriesOps(base, [...base, pt(4, 1)], () => { throw new Error('gone') }), 'cannot read what it holds').toBe(null)
  })

  it('nothing changed: no writes', () => {
    expect(appendSeriesOps(base, base.slice(), base)).toEqual([])
  })
})

describe('seriesSig', () => {
  const pt = (time, value) => ({ time, value })

  it('is stable for identical data + extra', () => {
    const a = [pt(1, 5), pt(2, 6), pt(3, 7)]
    const b = [pt(1, 5), pt(2, 6), pt(3, 7)]
    expect(seriesSig(a, 'x')).toBe(seriesSig(b, 'x'))
  })

  it('changes when the last value changes (developing point)', () => {
    const a = [pt(1, 5), pt(2, 6), pt(3, 7)]
    const b = [pt(1, 5), pt(2, 6), pt(3, 7.5)]
    expect(seriesSig(a)).not.toBe(seriesSig(b))
  })

  it('changes when length changes', () => {
    const a = [pt(1, 5), pt(2, 6)]
    const b = [pt(1, 5), pt(2, 6), pt(3, 7)]
    expect(seriesSig(a)).not.toBe(seriesSig(b))
  })

  it('changes when a sampled midpoint changes', () => {
    const a = [pt(1, 5), pt(2, 6), pt(3, 7), pt(4, 8), pt(5, 9)]
    const b = [pt(1, 5), pt(2, 6), pt(3, 99), pt(4, 8), pt(5, 9)]
    expect(seriesSig(a)).not.toBe(seriesSig(b))
  })

  it('changes when the extra (settings) token changes', () => {
    const a = [pt(1, 5), pt(2, 6)]
    expect(seriesSig(a, 'ma50')).not.toBe(seriesSig(a, 'ma200'))
  })

  it('handles empty series without throwing', () => {
    expect(() => seriesSig([])).not.toThrow()
    expect(seriesSig([])).toBe(seriesSig([]))
  })
})

// ⚡ (2026-12-01, the 9-chart flip) a FROZEN array found drawable is not scanned again (the neighbour frames check what they
// prepare in idle time, so the switch's setData does not)
describe('lwcSafeData keeps its answer for a frozen array', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => Object.freeze({ time: i + 1, value: i }))
  it('C1 (red first) a frozen drawable array is scanned once, then answered from the kept result', async () => {
    const { lwcSafeData, lwcSafeStats } = await import('./renderPlan')
    const a = Object.freeze(rows(500))
    const s0 = lwcSafeStats().scanned
    expect(lwcSafeData(a)).toBe(a)
    expect(lwcSafeStats().scanned - s0).toBe(500)
    expect(lwcSafeData(a)).toBe(a)
    expect(lwcSafeStats().scanned - s0, 'the frozen array was scanned again').toBe(500)
  })
  it('C2 CONTROL an array that can change is scanned every time; an undrawable frozen one is never kept', async () => {
    const { lwcSafeData, lwcSafeStats } = await import('./renderPlan')
    const m = rows(100)
    const s0 = lwcSafeStats().scanned
    lwcSafeData(m); lwcSafeData(m)
    expect(lwcSafeStats().scanned - s0).toBe(200)
    m.push({ time: 999, value: null })          // a change after the check must be seen
    expect(lwcSafeData(m)).not.toBe(m)
    const bad = Object.freeze([...rows(3), Object.freeze({ time: 50, value: null })])
    const out1 = lwcSafeData(bad), out2 = lwcSafeData(bad)
    expect(out1).not.toBe(bad); expect(out2).not.toBe(bad)
    expect(out2[3]).toEqual({ time: 50 })
  })
})

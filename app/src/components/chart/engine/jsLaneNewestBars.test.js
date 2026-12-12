// ⭐⭐ (2026-12-12, lane V) A JavaScript indicator on a chart longer than one run reads: never refused, drawn on the newest
// bars, on the right candles, said so, and unchanged while older bars load. (AAPL daily: 11,588 bars.)
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { SCRIPT_WINDOW_BARS, barDayText } from './jsLane/scriptWindow.js'
import { MAX_BARS } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const DAY = 86400000
const last = Date.UTC(2026, 11, 4)
const dailyBars = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + ((n - 1 - i) * 7) % 50          // a bar's price depends on its date, never on how many are loaded
  return { t: new Date(last - (n - 1 - i) * DAY).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1000 }
})
const LONG = 11588
const SOURCE = `indicator({ outputs: { c: {}, n: {} }, compute(bar) {
  bar.state.n = (bar.state.n || 0) + 1;
  if (bar.isLast) { bar.label('l', bar.index, bar.close, 'now'); bar.line('s', bar.index - 10, 1, bar.index, 2);
    bar.box('b', bar.index - 5, 2, bar.index, 1); }
  return { c: bar.close, n: bar.state.n } } })`
const def = { id: 'u_long', name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_long', rev: 1, source: SOURCE },
  outputs: [{ key: 'c' }, { key: 'n' }], plots: [{ key: 'c', style: 'line' }, { key: 'n', style: 'line' }] }
const run = (bars, d = def) => computeFor(d, bars, {}, { tf: 'D', newestBarIsForming: false })

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a chart longer than one run reads', () => {
  it('draws on the newest bars, each value on its own candle, and nothing before them', () => {
    const bars = dailyBars(LONG)
    const cols = run(bars)
    const by = LONG - SCRIPT_WINDOW_BARS
    expect(columnErrors(cols)).toEqual({})
    expect(cols.c).toHaveLength(LONG)
    expect(cols.c[by - 1]).toBeNaN()
    for (const i of [by, by + 1, 9000, LONG - 1]) expect(cols.c[i]).toBe(bars[i].c)
    expect([cols.n[by], cols.n[LONG - 1]]).toEqual([1, SCRIPT_WINDOW_BARS])
  })
  it('its drawings stand on the same candles', () => {
    const by = Object.fromEntries(runtimeObjectsOf(run(dailyBars(LONG))).live.map((o) => [o.family, o]))
    expect(by.label.props.x).toBe(LONG - 1)
    expect([by.line.props.x1, by.line.props.x2]).toEqual([LONG - 11, LONG - 1])
    expect([by.box.props.left, by.box.props.right]).toEqual([LONG - 6, LONG - 1])
    expect(by.label.createdBar).toBe(LONG - 1)
  })
  it('says where it starts, and a chart that fits says nothing', () => {
    const bars = dailyBars(LONG)
    const notes = externalReadNotices(def, run(bars))
    expect(notes.map((n) => n.code)).toEqual(['script:newest-bars'])
    expect(notes[0].reason).toContain(`calculated from ${barDayText(bars[LONG - SCRIPT_WINDOW_BARS].t)}`)
    expect(notes[0].reason).toContain('the newest 5,000 bars')
    const fits = run(dailyBars(SCRIPT_WINDOW_BARS))
    expect(externalReadNotices(def, fits)).toEqual([])
    expect(fits.n[0]).toBe(1)
  })
  it('never vanishes or moves while older bars load (600, then 6,000, then all)', () => {
    const tail = (cols) => Array.from(cols.c.slice(-600))
    const first = run(dailyBars(600))
    const mid = run(dailyBars(6000))
    const deep = run(dailyBars(LONG))
    expect(tail(mid)).toEqual(tail(first))
    expect(tail(deep)).toEqual(tail(first))
    // past the window the same newest bars answer from the same run: even a running count holds still
    expect(Array.from(deep.n.slice(-SCRIPT_WINDOW_BARS))).toEqual(Array.from(mid.n.slice(-SCRIPT_WINDOW_BARS)))
  })
  it('a failure is still refused by name', () => {
    const bad = { ...def, id: 'u_bad', compute: { ...def.compute, source: 'indicator({ outputs: { c: {}, n: {} }, compute() { return nope } })' } }
    expect(columnErrors(run(dailyBars(LONG), bad)).c).toMatchObject({ guard: 'script:runtime' })
  })
  it('the window is what the sandbox accepts', () => { expect(MAX_BARS).toBe(SCRIPT_WINDOW_BARS) })
  it('the day is the bar\'s own: a date as written, an intraday bar in New York', () => {
    expect(barDayText('2007-01-03')).toBe('Jan 3, 2007')
    expect(barDayText(Date.UTC(2026, 3, 18, 0, 30) / 1000)).toBe('Apr 17, 2026')
  })
})

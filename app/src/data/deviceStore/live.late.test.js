// @vitest-environment node
// A TICKER THAT JOINS THE PACKS AFTER ITS BARS WERE DROPPED (2026-12-29, review of #6720, finding 1; live.js `missed`).
// The overlay keeps the bars of the tickers a held pack names. A night's files land while the feed runs, so a ticker that
// is new in one of them has lost every bar that came before it; handed out, its copy was a day that starts where it
// joined, marked complete through now. Each scenario takes the module, so a changed copy can be put through it.
import { describe, it, expect } from 'vitest'
import * as liveModule from './live'

const DAY = '2026-11-30'           // a Monday
const ASOF = '2026-11-27'          // the session before it: what a seed the overlay continues is as of
const at = (h, m) => Date.UTC(2026, 10, 30, h + 5, m) / 60000                 // the unix minute of hh:mm New York time
const bar = (h, m) => ({ t: at(h, m) * 60, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
/** An overlay over `names` (a Set the test adds to: a pack landed), spelled as engine.seedName spells them. */
function overlayOver(live, names, opts = {}) {
  const nameOf = (sym) => {
    const S = String(sym).toUpperCase()
    if (names.has(S)) return S
    const alt = S.includes('.') ? S.replace(/\./g, '-') : S.includes('-') ? S.replace(/-/g, '.') : null
    return alt && names.has(alt) ? alt : null
  }
  return live.createLiveOverlay({ nameOf, ...opts })
}
/** What the rollup does with one closed 5-minute bucket of `sym`: nothing at all unless the feed's filter takes it. */
const five = (o, sym, h, m) => { if (o.accept(sym)) o.sink.upsert(sym, '5', bar(h, m)) }
const times = (r) => (r?.cols ? [...r.cols.t].map((t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(11, 16)) : r && [])

export const scenarios = {
  'a ticker named only after one of its bars was dropped is handed out by no read; the others are, and it is whole again once the day is replayed': async (live) => {
    const names = new Set(['AAA'])
    const o = overlayOver(live, names)
    o.sink.reset({ day: DAY })
    for (const sym of ['AAA', 'NEWT']) five(o, sym, 9, 30)             // no pack names NEWT: its bar is dropped
    o.sink.frameDone({ day: DAY, minute: at(9, 34) })
    names.add('NEWT')                                                  // the file that brings it lands
    for (const sym of ['AAA', 'NEWT']) five(o, sym, 9, 35)
    o.sink.frameDone({ day: DAY, minute: at(9, 39) })
    expect(times(o.read('AAA', '5', ASOF))).toEqual(['09:30', '09:35'])
    // ⛔ it held 09:35 alone, and that was handed out as its whole day through 09:40
    expect(o.read('NEWT', '5', ASOF)).toBeNull()
    expect(o.why('NEWT', '5', ASOF)).toBe('late')
    expect(o.why('NEWT', 'D', ASOF)).toBe('late')
    expect(o.why('AAA', '5', ASOF)).toBe('ok')
    // the day's bars start again (the replay the worker runs when the night's files have landed): nothing was dropped now
    o.sink.reset({ day: DAY })
    for (const sym of ['AAA', 'NEWT']) { five(o, sym, 9, 30); five(o, sym, 9, 35) }
    o.sink.frameDone({ day: DAY, minute: at(9, 39) })
    expect(times(o.read('NEWT', '5', ASOF))).toEqual(['09:30', '09:35'])
    expect(o.why('NEWT', '5', ASOF)).toBe('ok')
  },

  'a ticker that joined before any of its bars came lost nothing and is handed out; clear() forgets the dropped ones as a new day does': async (live) => {
    const names = new Set(['AAA'])
    const o = overlayOver(live, names)
    o.sink.reset({ day: DAY })
    five(o, 'AAA', 9, 30)                                              // (EARLY has not traded yet: nothing of it came)
    o.sink.frameDone({ day: DAY, minute: at(9, 34) })
    names.add('EARLY')
    for (const sym of ['AAA', 'EARLY', 'GONE']) five(o, sym, 9, 35)
    o.sink.frameDone({ day: DAY, minute: at(9, 39) })
    expect(times(o.read('EARLY', '5', ASOF))).toEqual(['09:35'])
    expect(o.why('EARLY', '5', ASOF)).toBe('ok')
    names.add('GONE')
    expect(o.why('GONE', '5', ASOF)).toBe('late')
    o.clear()                                                          // (a replay drops everything first: liveFeed.resync)
    for (const sym of ['AAA', 'GONE']) five(o, sym, 9, 30)
    o.sink.frameDone({ day: DAY, minute: at(9, 34) })
    expect(o.why('GONE', '5', ASOF)).toBe('ok')
  },

  'a sink fed with no filter before it: a bar it cannot file is remembered all the same': async (live) => {
    const names = new Set(['AAA'])
    const o = overlayOver(live, names)
    o.sink.reset({ day: DAY })
    for (const sym of ['AAA', 'NEWT']) o.sink.upsert(sym, '5', bar(9, 30))
    o.sink.frameDone({ day: DAY, minute: at(9, 34) })
    expect(o.state().series, 'the bar it could not file is not kept under any name').toBe(1)
    names.add('NEWT')
    o.sink.upsert('NEWT', '5', bar(9, 35))
    o.sink.frameDone({ day: DAY, minute: at(9, 39) })
    expect([o.why('NEWT', '5', ASOF), o.why('AAA', '5', ASOF)]).toEqual(['late', 'ok'])
  },

  'the feed spells BRK.B what a pack spells BRK-B: dropped under one spelling, late under the other': async (live) => {
    const names = new Set(['AAA'])
    const o = overlayOver(live, names)
    o.sink.reset({ day: DAY })
    for (const sym of ['AAA', 'BRK.B', 'BF-A']) five(o, sym, 9, 30)
    o.sink.frameDone({ day: DAY, minute: at(9, 34) })
    names.add('BRK-B')
    names.add('BF.A')
    for (const sym of ['AAA', 'BRK.B', 'BF-A']) five(o, sym, 9, 35)
    o.sink.frameDone({ day: DAY, minute: at(9, 39) })
    expect([o.why('BRK-B', '5', ASOF), o.why('BF.A', '5', ASOF), o.why('AAA', '5', ASOF)]).toEqual(['late', 'late', 'ok'])
  },

  'the day row: a ticker whose row was dropped is never told "no row today", nor given a row that came later alone': async (live) => {
    const names = new Set(['AAA', 'QUIET'])
    const o = overlayOver(live, names, { dailyServerRow: true })
    const row = (sym) => ({ sym, o: 10, h: 11, l: 9, c: 10.5, v: 1000 })
    o.sink.reset({ day: DAY })
    o.sink.daily({ day: DAY, full: true, rows: [row('AAA'), row('NEWT')] })       // the server's whole set: NEWT's row finds no pack
    five(o, 'AAA', 9, 30)
    o.sink.frameDone({ day: DAY, minute: at(9, 34), dailyOk: true })
    names.add('NEWT')
    o.sink.frameDone({ day: DAY, minute: at(9, 39), dailyOk: true })
    expect(o.read('AAA', 'D', ASOF)?.cols?.c?.[0]).toBe(10.5)
    // CONTROL: a ticker the packs named all day, with no row and no bar: the server's whole set has none for it, said so
    expect(o.read('QUIET', 'D', ASOF)).toMatchObject({ cols: null, noDayRow: DAY })
    // ⛔ NEWT has a row at the server; here it had neither row nor bar, and that read as "nothing dated today"
    expect(o.read('NEWT', 'D', ASOF)).toBeNull()
    expect(o.why('NEWT', 'D', ASOF)).toBe('late')
  },
}

describe('the overlay and a ticker that joins the packs after its bars were dropped', () => {
  for (const [name, run] of Object.entries(scenarios)) it(name, () => run(liveModule))
})

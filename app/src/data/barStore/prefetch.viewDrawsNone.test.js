// ⛔ (2026-12-09, the 12-09 miss ledger: NDII, JUDB, IQEI "committed fast, never painted") ONE RULE FOR THE ROWS A
// REGULAR-HOURS VIEW DRAWS. The switch committed a copy in 7 ms (route 'now') and the chart drew nothing: the chart's view
// keeps only regular-session rows (chartDerived.sessionBarsOf -> barTime.keepRthBars), while the switch read the store's
// count (prefetch.heldRows) two other ways:
//   - a 5m key holding only pre-market rows counted 0, and the switch reads a 0 as "a source that cannot count" (paintsWholeNow)
//   - the 1h regular-session key (`rth`) counted EVERY row, so pre-market rows read as rows the view would draw
// Now the store counts with the chart's own predicate (barTime.drawnInRth / rthRowCount) and says when a held copy draws
// NOTHING (prefetch.viewDrawsNone), so the two decide alike.
//   V1 (red first) 1h `rth` key, five pre-market rows: the store counts 0 and says the view draws none; the chart's filter
//      keeps 0 rows (it counted 5)
//   V2 (red first) 5m key, five pre-market rows: counted 0, and viewDrawsNone tells that 0 from a key holding nothing
//   V3 the count IS the chart's filter, on mixed rows of both timeframes (pre-market, regular, after-hours)
//   C1 CONTROL: regular-session rows draw: viewDrawsNone false; an extended view draws every row; nothing held: false
// All prices are synthetic.
import { describe, it, expect } from 'vitest'
import { createPrefetch } from './prefetch'
import { parseKey } from './types'
import { keepRthBars, rthRowCount } from '../../components/chart/barTime'
import { sessionBarsOf } from '../../components/chart/chartDerived'

function stubStore() {
  const held = new Map()
  return { held, peek: (key) => held.get(key) ?? null, network: { answered: () => true, filling: () => false } }
}
const et = (hh, mm) => Date.UTC(2026, 11, 8, hh + 5, mm) / 1000   // Tue 2026-12-08, ET (EST: UTC-5)
const bar = (t) => ({ t, o: 10, h: 10.2, l: 9.9, c: 10.1, v: 100 })
/** `n` rows of `step` seconds from (hh:mm ET) */
const rowsFrom = (hh, mm, n, step) => Array.from({ length: n }, (_, i) => bar(et(hh, mm) + i * step))
const view = (rows, tf) => sessionBarsOf(rows, { intradayLike: true, isIntraday: true, showExtended: false, tf })

describe('the store counts the rows a regular-hours view draws, with the chart\'s own rule', () => {
  it('V1 1h regular-session key, five pre-market rows: counted 0 and "draws none", as the chart\'s filter keeps none', () => {
    const store = stubStore()
    const pf = createPrefetch({ store })
    const key = pf.keyFor('IQEI', '60', { showExtended: false })
    expect(parseKey(key).session, 'NON-VACUITY: the 1h regular-hours view reads the `rth` key').toBe('rth')
    const pre = rowsFrom(4, 0, 5, 3600)                               // 04:00-08:00 ET
    store.held.set(key, { bars: pre, developing: null, restSeen: true })
    expect(keepRthBars(pre).length, 'the chart\'s view draws none of them').toBe(0)
    expect(pf.heldRows('IQEI', '60', { showExtended: false })).toBe(0)
    expect(pf.viewDrawsNone('IQEI', '60', { showExtended: false })).toBe(true)
  })

  it('V2 5m key, five pre-market rows: counted 0, and "draws none" tells it from a key holding nothing', () => {
    const store = stubStore()
    const pf = createPrefetch({ store })
    const key = pf.keyFor('NDII', '5', { showExtended: false })
    const pre = rowsFrom(9, 0, 5, 300)                                // 09:00-09:20 ET
    store.held.set(key, { bars: pre, developing: null, restSeen: true })
    expect(view(pre, '5').length, 'NON-VACUITY: the chart\'s view draws none of them').toBe(0)
    expect(pf.heldRows('NDII', '5', { showExtended: false })).toBe(0)
    expect(pf.viewDrawsNone('NDII', '5', { showExtended: false })).toBe(true)
    expect(pf.heldRows('ZZZZ', '5', { showExtended: false }), 'a key holding nothing also counts 0').toBe(0)
    expect(pf.viewDrawsNone('ZZZZ', '5', { showExtended: false }), '...but it is not a copy the view draws none of').toBe(false)
  })

  it('V3 the count is the chart\'s filter, row for row (5m and 1h, mixed sessions, a developing row)', () => {
    const store = stubStore()
    const pf = createPrefetch({ store })
    const cases = [
      ['5', [...rowsFrom(8, 0, 12, 300), ...rowsFrom(9, 30, 7, 300), ...rowsFrom(16, 0, 4, 300)]],
      ['5', [...rowsFrom(9, 25, 2, 300)]],                               // 09:25 (pre), 09:30 (regular)
      ['60', [...rowsFrom(4, 0, 5, 3600), ...rowsFrom(9, 30, 3, 3600), ...rowsFrom(16, 0, 3, 3600)]],
    ]
    for (const [tf, rows] of cases) {
      const key = pf.keyFor('MIX', tf, { showExtended: false })
      store.held.set(key, { bars: rows, developing: null, restSeen: true })
      const drawn = keepRthBars(rows).length
      expect(drawn, `NON-VACUITY ${tf}: some rows drawn, some not`).toBeLessThan(rows.length)
      expect(pf.heldRows('MIX', tf, { showExtended: false }), `${tf}`).toBe(drawn)
      expect(rthRowCount(rows), `${tf}`).toBe(drawn)
      expect(pf.viewDrawsNone('MIX', tf, { showExtended: false })).toBe(drawn === 0)
    }
    const key = pf.keyFor('DEV', '5', { showExtended: false })
    store.held.set(key, { bars: rowsFrom(9, 0, 3, 300), developing: bar(et(9, 30)), restSeen: true })
    expect(pf.heldRows('DEV', '5', { showExtended: false }), 'the developing regular-session row is drawn').toBe(1)
    expect(pf.viewDrawsNone('DEV', '5', { showExtended: false })).toBe(false)
  })

  it('C1 CONTROL: regular-session rows draw; an extended view draws every row', () => {
    const store = stubStore()
    const pf = createPrefetch({ store })
    const rth = rowsFrom(9, 30, 6, 300)
    store.held.set(pf.keyFor('OK', '5', { showExtended: false }), { bars: rth, developing: null, restSeen: true })
    expect(pf.heldRows('OK', '5', { showExtended: false })).toBe(6)
    expect(pf.viewDrawsNone('OK', '5', { showExtended: false })).toBe(false)
    const pre = rowsFrom(9, 0, 5, 300)
    store.held.set(pf.keyFor('EXT', '5', { showExtended: true }), { bars: pre, developing: null, restSeen: true })
    expect(pf.heldRows('EXT', '5', { showExtended: true })).toBe(5)
    expect(pf.viewDrawsNone('EXT', '5', { showExtended: true })).toBe(false)
  })
})

// The first read in drawn rows (drawnRows.js): what its address says, and its switch. The lanes: prefetch.drawnRows.test.js.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { drawnRowsOn, rthRowsOf, RTH_ROWS_LADDER, DRAWN_ROWS_KEY, DRAWN_ROWS_DEFAULT, __resetDrawnRowsForTests } from './drawnRows'
import { barsUrl, barsCountFor } from './network'
import { barsUrlOf } from './barsUrl'
import { keyOf } from './types'
import { COVER_ROWS } from './coverRows'
import { FIRST_PAINT_MAX } from '../../utils/barsBackfill'
import { firstChartBarsUrl } from '../../lib/bootChartBars'

const rowsOf = (url) => { const m = /[?&]rth_rows=(\d+)(&|$)/.exec(String(url)); return m ? Number(m[1]) : null }
const K = (tf, session = 'rth', more = {}) => keyOf({ sym: 'AAPL', tf, session, ...more })

describe('the address', () => {
  it('a regular-hours intraday first read names its view\'s need, at least COVER_ROWS, behind the address it had', () => {
    for (const tf of ['1', '5', '15', '30', '60']) {
      const plain = barsUrl(K(tf))
      expect(rowsOf(plain)).toBe(null)
      for (const none of [0, null, undefined, Number.NaN, -5, '700']) expect(barsUrl(K(tf), { need: none })).toBe(plain)
      expect(barsUrl(K(tf), { need: 1 })).toBe(`${plain}&rth_rows=${COVER_ROWS}`)
      expect(barsUrl(K(tf), { need: 790 })).toBe(`${plain}&rth_rows=800`)
    }
    expect(barsUrl(K('5'), { need: 600 })).toBe('/api/bars/AAPL?tf=5&bars=1152&session=rth&rth_rows=600')
  })

  it('a need is rounded up onto the ladder, never sent as a pane\'s exact width', () => {
    const at = (need) => rowsOf(barsUrl(K('5'), { need }))
    expect([599.2, 600, 600.5, 601, 800, 801, 1000, 1001, 1200, 1500, 2000, 9000].map(at)).toEqual([600, 600, 800, 800, 800, 1000, 1000, 1200, 1200, 1600, 2000, 2000])
    expect(RTH_ROWS_LADDER[0]).toBe(COVER_ROWS)
  })

  it('every other read is spelled as without it', () => {
    const to = Date.UTC(2026, 9, 15, 20) / 1000
    for (const [key, o] of [
      [K('5'), { since: 1765000000 }], [K('5'), { to: '2026-12-01' }], [K('5', 'rth', { window: { to } }), {}],   // a delta, a replay, a dated view
      [K('5'), { session: 'eth' }], [K('60', 'eth'), {}], [K('60', 'eth'), { session: 'rth' }],                     // extended hours
      [K('D'), {}], [K('W'), {}],
      [K('5'), { bars: FIRST_PAINT_MAX + 1 }], [K('60'), { bars: 20_000 }],                                         // a deep read
    ]) {
      const url = barsUrl(key, { ...o, need: 900 })
      expect(url).toBe(barsUrl(key, o))
      expect(rowsOf(url), url).toBe(null)
    }
    expect(rthRowsOf({ tf: '120', bars: 900, need: 900 }), 'a timeframe the server does not count').toBe(0)
    expect(rthRowsOf({ tf: '5', bars: 0, need: 900 })).toBe(0)
    expect(rowsOf(barsUrl(K('5'), { bars: FIRST_PAINT_MAX, need: 900 })), 'the largest first read').toBe(1000)
  })

  it('the page\'s early ask of its first chart, and the one builder both spell it with, name none', () => {
    for (const tf of ['1', '5', '15', '30', '60']) {
      expect(firstChartBarsUrl({ sym: 'AAPL', tf, ext: false })).toBe(barsUrl(K(tf), { bars: barsCountFor(K(tf)) }))
      expect(rowsOf(barsUrlOf({ sym: 'AAPL', tf, intraday: true, bars: 1152, need: 900 }))).toBe(null)
    }
  })
})

describe('the switch', () => {
  it('off until its figures are in: the change that turns it on changes this line too', () => { expect(DRAWN_ROWS_DEFAULT).toBe(false) })

  const kill = () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/` }
  const clear = () => { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/` }
  const load = () => { __resetChartSpeedForTests(); __resetDrawnRowsForTests() }
  beforeEach(() => { clear(); localStorage.removeItem(DRAWN_ROWS_KEY); load() })
  afterEach(() => { vi.restoreAllMocks(); clear(); localStorage.removeItem(DRAWN_ROWS_KEY); load() })

  it.each([[null, DRAWN_ROWS_DEFAULT], ['1', true], ['0', false], ['yes', DRAWN_ROWS_DEFAULT]])('the key %j -> %s', (v, on) => {
    if (v !== null) localStorage.setItem(DRAWN_ROWS_KEY, v)
    expect(drawnRowsOn()).toBe(on)
  })
  it('storage refused: the default', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(drawnRowsOn()).toBe(DRAWN_ROWS_DEFAULT)
  })
  it('the server\'s chart speed kill wins over the member\'s own \'1\'', () => {
    localStorage.setItem(DRAWN_ROWS_KEY, '1'); kill(); load()
    expect(drawnRowsOn()).toBe(false)
  })
  it('read once a page load', () => {
    localStorage.setItem(DRAWN_ROWS_KEY, '1')
    expect(drawnRowsOn()).toBe(true)
    localStorage.setItem(DRAWN_ROWS_KEY, '0')
    expect(drawnRowsOn()).toBe(true)
    load()
    expect(drawnRowsOn()).toBe(false)
  })
})

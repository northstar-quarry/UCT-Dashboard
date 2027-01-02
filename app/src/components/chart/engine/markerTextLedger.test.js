// THE WORDS OF ONE INDICATOR'S MARKS DO NOT LIE ON EACH OTHER, WHICHEVER OUTPUT WROTE THEM (2027-01-01, state_machine-013 of a
// fresh run: "EXP" and "BLD", two outputs three bars apart, printed as one blot).
import { describe, it, expect } from 'vitest'
import { createGlyphPrimitive } from './markerPrimitive.js'
import { createTextLedgers, createTextRows } from './markerTextRows.js'

const ctxOf = (out) => new Proxy({}, {
  get: (t, k) => (k === 'fillText' ? (s, x, y) => out.push({ s, x, y }) : k === 'measureText' ? (s) => ({ width: s.length * 9 }) : k in t ? t[k] : () => {}),
  set: (t, k, v) => { t[k] = v; return true },
})
/** One output's layer on a chart of 10 px bars; `paint()` answers the words it writes. */
function output(marks, { seat = null, spaced = true } = {}) {
  const g = createGlyphPrimitive({ seat })
  g.primitive.attached({
    series: { data: () => [1, 2, 3, 4, 5, 6].map((time) => ({ time, value: 1 })), priceScale: () => ({ options: () => ({ scaleMargins: { top: 0, bottom: 0 } }) }), priceToCoordinate: () => 100 },
    chart: { timeScale: () => ({ timeToCoordinate: (t) => t * 10, getVisibleRange: () => null, options: () => ({ barSpacing: 10 }) }) },
  })
  g.setMarkers(marks, spaced)
  return () => {
    const out = []
    g.primitive.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (f) => f({ context: ctxOf(out), mediaSize: { width: 100, height: 200 } }) })
    return out
  }
}
const word = (time, char, more = {}) => ({ time, shape: 'circle', pine: 'tiny', size: 0.5, char, position: 'aboveBar', color: '#fff', ...more })

describe('words of one indicator keep off each other', () => {
  it('a later output gives way to an earlier one, a row further from the bar, and holds still when painted again', () => {
    const ledgers = createTextLedgers()
    const first = output([word(3, 'EXP')], { seat: ledgers.seat('a|1') })
    const second = output([word(4, 'BLD')], { seat: ledgers.seat('a|1') })
    const [e] = first(); const [b] = second()
    expect(e.y - b.y).toBeGreaterThan(11)                       // above the bar: further up
    expect([first()[0].y, second()[0].y]).toEqual([e.y, b.y])   // a second paint changes nothing
  })
  it('an earlier output never gives way, even when the later one was painted first', () => {
    const ledgers = createTextLedgers()
    const first = output([word(3, 'EXP')], { seat: ledgers.seat('a') }); const second = output([word(4, 'BLD')], { seat: ledgers.seat('a') })
    second()
    expect(first()[0].y).toBe(output([word(3, 'EXP')])()[0].y)
  })
  it('under a bar and along the pane top the row goes the other way', () => {
    for (const more of [{ position: 'belowBar' }, { edge: 'top' }]) {
      const ledgers = createTextLedgers()
      const first = output([word(3, 'EXP', more)], { seat: ledgers.seat('a') }); const second = output([word(4, 'BLD', more)], { seat: ledgers.seat('a') })
      expect(second.length + first()[0].y).toBeLessThan(second()[0].y)
    }
  })
  it('CONTROL: another indicator, words with room, a member who turned spacing off and a Pine script stay where they were', () => {
    const plain = output([word(4, 'BLD')])()[0].y
    const after = (time, key, opts = {}) => {
      const ledgers = createTextLedgers()
      output([word(3, 'EXP')], { seat: ledgers.seat('a') })()
      return output([word(time, 'BLD')], { seat: ledgers.seat(key), ...opts })()[0].y
    }
    expect(after(4, 'b')).toBe(plain)
    expect(after(6, 'a')).toBe(plain)
    expect(after(4, 'a', { spaced: false })).toBe(plain)
    expect(output([word(3, 'EXP'), word(4, 'BLD')])().map((w) => w.y)).toEqual([plain, plain])   // no seat: a pasted Pine script
  })
  it('a word at its own value is never moved off it, and an output taken away leaves its room', () => {
    const ledgers = createTextLedgers(); const seat = ledgers.seat('a')
    output([word(3, 'EXP')], { seat })()
    const at = { position: 'atPriceMiddle', price: 1 }
    expect(output([word(4, 'BLD', at)], { seat: ledgers.seat('a') })()[0].y).toBe(output([word(4, 'BLD', at)])()[0].y)
    seat.leave()
    expect(ledgers.seat('a').before()).toEqual([])
  })
  it('a word stands clear of a strip of symbols drawn before it, and the strip itself never moves', () => {
    for (const edge of ['top', 'bottom']) {
      const ledgers = createTextLedgers()
      const alone = output([word(3, '☁', { edge }), word(4, '☁', { edge })])()
      const strip = output([word(3, '☁', { edge }), word(4, '☁', { edge })], { seat: ledgers.seat('a') })()
      expect(strip.map((w) => w.y)).toEqual(alone.map((w) => w.y))
      const sun = output([word(4, '☀', { edge })], { seat: ledgers.seat('a') })()
      expect(sun[0].y).toBe(strip[0].y)
      const said = output([word(4, 'CLOUD', { edge })], { seat: ledgers.seat('a') })()
      expect(Math.abs(said[0].y - strip[0].y)).toBeGreaterThan(11)
    }
  })
  it('every text of a long row is held for the outputs after it, not only the last few', () => {
    const rows = createTextRows()
    for (let i = 0; i < 120; i += 1) rows.offset(10, i * 20, 50, false)
    expect(rows.placed).toHaveLength(120)
  })
})

// The quote formatter's edge cases (top-tier audit round 2 §1, Lane F): penny, zero, null, negative, huge, rollover.
import { describe, it, expect } from 'vitest'
import {
  ABSENT, MINUS, priceInput, quoteChange, quoteMarketCap, quoteMove, quoteNumber, quotePercent, quotePrice, quoteTone,
  quoteSpoken, quoteVolume, textTone,
} from './quoteFormat'

describe('quoteNumber: a missing value is never a zero', () => {
  it.each([[null], [undefined], [''], ['  '], [NaN], [Infinity], [true], [false], ['abc'], [{}]])('%p -> null', (v) => {
    expect(quoteNumber(v)).toBeNull()
  })
  it('reads numbers and numeric strings', () => {
    expect(quoteNumber(0)).toBe(0)
    expect(quoteNumber('12.5')).toBe(12.5)
    expect(quoteNumber(-3)).toBe(-3)
  })
})

describe('quotePrice', () => {
  it('two decimals from $1 up, with thousands separators', () => {
    expect(quotePrice(1234.56)).toBe('1,234.56')
    expect(quotePrice(1234.5)).toBe('1,234.50')
    expect(quotePrice(5.12)).toBe('5.12') // was "5.1200" in search
    expect(quotePrice(1)).toBe('1.00')
    expect(quotePrice(181.2)).toBe('181.20')
  })
  it('the same stock reads the same on every screen (was "1,234.56" / "$1234.56" / "1,235")', () => {
    expect(quotePrice(1234.56)).toBe('1,234.56')
    expect(quotePrice(1234.56, { dollar: true })).toBe('$1,234.56')
  })
  it('penny stocks: four significant digits, never "0.00" for a real price', () => {
    expect(quotePrice(0.0045)).toBe('0.0045') // was "0.00" in the hub, stats, watchlist and Today
    expect(quotePrice(0.4512)).toBe('0.4512')
    expect(quotePrice(0.5)).toBe('0.50')
    expect(quotePrice(0.04812)).toBe('0.04812')
    expect(quotePrice(0.000003612)).toBe('0.000003612')
    expect(quotePrice(0.99996)).toBe('1.00')
    for (const p of [0.009, 0.0001, 0.00001234, 0.0000001]) expect(quotePrice(p)).not.toMatch(/^0\.0+$/)
  })
  it('zero is "0.00", a negative carries the true minus', () => {
    expect(quotePrice(0)).toBe('0.00')
    expect(quotePrice(-37.63)).toBe(`${MINUS}37.63`)
    expect(quotePrice(-37.63, { dollar: true })).toBe(`${MINUS}$37.63`)
  })
  it('missing is the design system glyph, or the caller sentinel', () => {
    expect(quotePrice(null)).toBe(ABSENT)
    expect(quotePrice(undefined)).toBe('—')
    expect(quotePrice('', { absent: '' })).toBe('')
  })
  it('huge', () => {
    expect(quotePrice(1234567.891)).toBe('1,234,567.89')
    expect(quotePrice(612345)).toBe('612,345.00')
  })
  it('a caller precision (a currency pair) holds from $1 up and is the floor below', () => {
    expect(quotePrice(2.1436, { decimals: 4 })).toBe('2.1436')
    expect(quotePrice(0.0000036, { decimals: 9 })).toBe('0.000003600')
    expect(quotePrice(0.0045, { decimals: 2 })).toBe('0.0045')
  })
  it('does not follow the device locale', () => {
    // The formatter is pinned to en-US: a German phone would read "1.234,56".
    expect(quotePrice(1234.56)).not.toContain('1.234')
  })
})

describe('priceInput: an editable seed is plain digits', () => {
  it('no grouping, no symbol, a hyphen for a negative', () => {
    expect(priceInput(1234.56)).toBe('1234.56')
    expect(priceInput(0.0045)).toBe('0.0045')
    expect(priceInput(-2.5)).toBe('-2.50')
    expect(priceInput(null)).toBe('')
    expect(Number(priceInput(1234.567))).toBe(1234.57)
  })
})

describe('quoteChange', () => {
  it('signed, to the price precision', () => {
    expect(quoteChange(1.234, { price: 181 })).toBe('+1.23')
    expect(quoteChange(-0.453, { price: 50 })).toBe(`${MINUS}0.45`)
    expect(quoteChange(0.123, { price: 50 })).toBe('+0.12') // the strip printed "+0.123"
    expect(quoteChange(0.0003, { price: 0.0045 })).toBe('+0.0003')
    expect(quoteChange(1.5, { dollar: true, price: 10 })).toBe('+$1.50')
    expect(quoteChange(-1.5, { dollar: true, price: 10 })).toBe(`${MINUS}$1.50`)
  })
  it('a change that rounds to zero has no sign', () => {
    expect(quoteChange(0)).toBe('0.00')
    expect(quoteChange(-0.004, { price: 50 })).toBe('0.00')
    expect(quoteChange(0.004, { price: 50 })).toBe('0.00')
  })
  it('missing', () => {
    expect(quoteChange(null)).toBe('—')
  })
})

describe('quotePercent', () => {
  it('signed, two decimals, grouped', () => {
    expect(quotePercent(2.3)).toBe('+2.30%')
    expect(quotePercent(-0.456)).toBe(`${MINUS}0.46%`)
    expect(quotePercent(1234.5)).toBe('+1,234.50%')
    expect(quotePercent(2.3, { signed: false })).toBe('2.30%')
  })
  it('zero, and a value that rounds to zero, are unsigned: never "+0.00%" or "-0.00%"', () => {
    expect(quotePercent(0)).toBe('0.00%')
    expect(quotePercent(-0.001)).toBe('0.00%')
    expect(quotePercent(0.004)).toBe('0.00%')
    expect(quotePercent(-0)).toBe('0.00%')
  })
  it('a missing change is not a number (was a green "+0.00%" from Number(null))', () => {
    expect(quotePercent(null)).toBe('—')
    expect(quotePercent(undefined, { absent: '' })).toBe('')
  })
})

describe('quoteTone: the colour reads the same rounding as the text', () => {
  it('up / down / flat / none', () => {
    expect(quoteTone(1.2)).toBe('up')
    expect(quoteTone(-1.2)).toBe('down')
    expect(quoteTone(0)).toBe('flat')
    expect(quoteTone(0.004)).toBe('flat')
    expect(quoteTone(-0.004)).toBe('flat')
    expect(quoteTone(0.005)).toBe('up')
    expect(quoteTone(null)).toBe('none')
    expect(quoteTone('')).toBe('none')
  })
  it('agrees with quotePercent for every value', () => {
    for (let i = -2000; i <= 2000; i++) {
      const v = i / 100000 // -0.02 .. 0.02, through every rounding boundary
      const text = quotePercent(v)
      const tone = quoteTone(v)
      expect(tone === 'up' ? text.startsWith('+') : tone === 'down' ? text.startsWith(MINUS) : /^0\.00%$/.test(text)).toBe(true)
    }
  })
})

describe('textTone', () => {
  it('reads the sign the formatter wrote', () => {
    expect(textTone(quoteChange(0.004, { price: 50 }))).toBe('flat')
    expect(textTone(quoteChange(0.0003, { price: 0.0045 }))).toBe('up')
    expect(textTone(quoteChange(-2, { price: 50 }))).toBe('down')
    expect(textTone(quoteChange(null))).toBe('none')
    expect(textTone(undefined)).toBe('none')
  })
})

describe('quoteSpoken: one phrasing for a screen reader', () => {
  it('up / down / unchanged / nothing', () => {
    expect(quoteSpoken(2.3)).toBe('up 2.30 percent')
    expect(quoteSpoken(-1.256)).toBe('down 1.26 percent')
    expect(quoteSpoken(0)).toBe('unchanged')
    expect(quoteSpoken(0.001)).toBe('unchanged')
    expect(quoteSpoken(null)).toBeNull()
  })
})

describe('quoteMove', () => {
  it('change and percent on one line, tone from the percent', () => {
    expect(quoteMove({ change: 2.5, pct: 1.4, price: 181 })).toEqual({ text: '+2.50 (+1.40%)', tone: 'up' })
    expect(quoteMove({ change: -0.003, pct: -0.6, price: 0.5 })).toEqual({ text: `${MINUS}0.003 (${MINUS}0.60%)`, tone: 'down' })
    expect(quoteMove({ change: null, pct: 0 })).toEqual({ text: '0.00%', tone: 'flat' })
    expect(quoteMove({ change: 1, pct: null, price: 20 })).toEqual({ text: '+1.00', tone: 'up' })
    expect(quoteMove({})).toEqual({ text: '—', tone: 'none' })
  })
})

describe('quoteVolume: compact numbers roll over', () => {
  it('the ladder', () => {
    expect(quoteVolume(950)).toBe('950')
    expect(quoteVolume(456789)).toBe('457K')
    expect(quoteVolume(12345678)).toBe('12.3M')
    expect(quoteVolume(1.2e9)).toBe('1.20B')
    expect(quoteVolume(2.5e12)).toBe('2.50T')
  })
  it('999,999 is "1.0M", never "1000.0K"; 999.6 is "1K", never "1000"', () => {
    expect(quoteVolume(999999)).toBe('1.0M')
    expect(quoteVolume(999950000)).toBe('1.00B')
    expect(quoteVolume(999.6)).toBe('1K')
  })
  it('zero and missing', () => {
    expect(quoteVolume(0)).toBe('0')
    expect(quoteVolume(null)).toBe('—')
    expect(quoteVolume('12345678')).toBe('12.3M')
  })
})

describe('quoteMarketCap', () => {
  it('a number, with the dollar sign', () => {
    expect(quoteMarketCap(2.91e12)).toBe('$2.91T')
    expect(quoteMarketCap(391.04e9)).toBe('$391.04B')
    expect(quoteMarketCap(45.3e6)).toBe('$45.3M')
    expect(quoteMarketCap(999999)).toBe('$1.0M')
  })
  it('a server string passes through as sent; missing is the glyph', () => {
    expect(quoteMarketCap(' $2.91T ')).toBe('$2.91T')
    expect(quoteMarketCap(null)).toBe('—')
    expect(quoteMarketCap('')).toBe('—')
  })
})

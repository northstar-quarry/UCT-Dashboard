import { describe, it, expect } from 'vitest'
import { isPairShaped, quoteDollarVolume, quoteUnitVolume } from './pairShape'
import { coinRvol } from './volumeCurve'
import { resolveHeaderField } from '../components/chart/headerFields'
import { watchlistRvol } from '../pages/watchlist/watchlistRvol'
import { computeFor, NATIVE_DEFS } from '../components/chart/engine/nativeRegistry'

const flat = Array.from({ length: 25 }, (_, h) => h * 100)       // 100 an hour
const at = (h, m) => new Date(Date.UTC(2026, 11, 26, h, m))

describe('a coin’s volume is in dollars already', () => {
  it('is not multiplied by its price, by its symbol or by its row', () => {
    expect(quoteDollarVolume({ price: 50000, volume: 26e9 }, 'BTCUSD')).toBe(26e9)
    expect(quoteDollarVolume({ price: 50000, volume: 26e9, asset_class: 'crypto' })).toBe(26e9)
    expect(quoteDollarVolume({ price: 100, volume: 1000 }, 'NVDA')).toBe(100000)
    expect(quoteDollarVolume({ price: 100 }, 'NVDA')).toBeNull()
    expect(isPairShaped('NVDA')).toBe(false)
  })
  it('reads so in the header and in the Dollar Volume pane', () => {
    const quote = { price: 50000, volume: 26e9 }
    expect(resolveHeaderField('dolvol', { sym: 'BTCUSD', quote }).value).toBe('$26.0B')
    expect(resolveHeaderField('dolvol', { sym: 'NVDA', quote: { price: 100, volume: 1e7 } }).value).toBe('$1.0B')
    const def = (Array.isArray(NATIVE_DEFS) ? NATIVE_DEFS : Object.values(NATIVE_DEFS)).find((d) => d.id === 'dollarVolume')
    const bars = [{ t: 1, o: 2, h: 2, l: 2, c: 2, v: 10 }]
    expect(computeFor(def, bars, {}, { sym: 'BTCUSD', tf: 'D' }).dv[0]).toBe(10)
    expect(computeFor(def, bars, {}, { sym: 'NVDA', tf: 'D' }).dv[0]).toBe(20)
  })
})

describe('a small coin in the header', () => {
  it('shows its price and its change with the decimals it needs', () => {
    const quote = { price: 0.0000038427, change: -0.0000000412, volume: 1 }
    expect(resolveHeaderField('price', { sym: 'PEPEUSD', quote }).value).toBe('0.000003843')
    expect(resolveHeaderField('dchg', { sym: 'PEPEUSD', quote }).value).toBe('-0.000000041')
    expect(resolveHeaderField('price', { sym: 'F', quote: { price: 9.5 } }).value).toBe('9.50')
  })
})

describe('a coin’s volume against its usual by now', () => {
  it('reads the UTC clock, between the hours, and is blank in the first 15 minutes', () => {
    expect(coinRvol(300, flat, at(1, 30))).toBe(2)
    expect(coinRvol(2400, flat, at(23, 59))).toBeCloseTo(1, 1)
    expect(coinRvol(300, flat, at(0, 10))).toBeNull()
    expect(coinRvol(300, null, at(1, 30))).toBeNull()
  })
  it('is the number the header and the watchlist column both show', () => {
    const meta = { usual_volume_by_hour: flat, avg_vol_30d: 5 }
    expect(resolveHeaderField('rvol', { sym: 'BTCUSD', quote: { volume: 300 }, meta, now: at(1, 30) }).value).toMatch(/^2/)
    expect(watchlistRvol('BTCUSD', meta, { volume: 300 }, null, at(1, 30))).toBe(200)
  })
})

describe('a coin’s session VWAP', () => {
  const midnight = Date.UTC(2026, 11, 15) / 1000
  const bars = [[-2, 100], [-1, 100], [0, 10], [1, 20], [6, 30]].map(([h, p]) => ({ t: midnight + h * 3600, o: p, h: p, l: p, c: p, v: 5 }))
  const def = (Array.isArray(NATIVE_DEFS) ? NATIVE_DEFS : Object.values(NATIVE_DEFS)).find((d) => d.id === 'vwap')
  it('begins at 00:00 UTC; a stock’s at New York’s midnight', () => {
    const coin = computeFor(def, bars, { bands: '1' }, { sym: 'ETHUSD', tf: '60' })
    expect(coin.vwap[2]).toBe(10)
    expect(coin.vwap[4]).toBeCloseTo(20, 9)
    expect(coin.upper1[4]).toBeCloseTo(20 + Math.sqrt(200 / 3), 9)
    expect(computeFor(def, bars, {}, { sym: 'NVDA', tf: '60' }).vwap[4]).toBe(30)
  })
})

describe('indicators that ask what a day or a year is', () => {
  const defOf = (id) => (Array.isArray(NATIVE_DEFS) ? NATIVE_DEFS : Object.values(NATIVE_DEFS)).find((d) => d.id === id)
  it('anchored VWAP: a coin’s day and week begin at 00:00 UTC, a stock’s at New York’s midnight', () => {
    const monday = Date.UTC(2026, 11, 14) / 1000
    const bars = [[-2, 100], [-1, 100], [0, 10], [1, 20], [6, 30]].map(([h, p]) => ({ t: monday + h * 3600, o: p, h: p, l: p, c: p, v: 5 }))
    for (const anchor of ['session', 'week']) {
      expect(computeFor(defOf('avwap'), bars, { anchor }, { sym: 'ETHUSD', tf: '60' }).avwap[4]).toBeCloseTo(20, 9)
      expect(computeFor(defOf('avwap'), bars, { anchor }, { sym: 'NVDA', tf: '60' }).avwap[4]).toBe(30)
    }
  })
  it('historical volatility: a coin’s daily candles are 365 a year, its weekly ones still 52', () => {
    const bars = (step) => Array.from({ length: 60 }, (_, i) => {
      const c = 100 + Math.sin(i) * 5
      return { t: new Date(Date.UTC(2026, 0, 1) + i * step * 86400000).toISOString().slice(0, 10), o: c, h: c, l: c, c, v: 1 }
    })
    const hv = (sym, step) => computeFor(defOf('historicalVolatility'), bars(step), {}, { sym, tf: step === 1 ? 'D' : 'W' }).hv[59]
    expect(hv('ETHUSD', 1) / hv('NVDA', 1)).toBeCloseTo(Math.sqrt(365 / 252), 9)
    expect(hv('ETHUSD', 7)).toBe(hv('NVDA', 7))
  })
})

describe('quoteUnitVolume', () => {
  it('a coin\'s dollars become coins; a stock\'s shares stay as they are', () => {
    expect(quoteUnitVolume({ price: 50000, volume: 26e9 }, 'BTCUSD')).toBe(520000)
    expect(quoteUnitVolume({ price: 50000, volume: 26e9, asset_class: 'crypto' })).toBe(520000)
    expect(quoteUnitVolume({ price: 50000, volume: 125000 }, 'BTCUSD')).toBe(2.5)
    expect(quoteUnitVolume({ price: 100, volume: 1000 }, 'NVDA')).toBe(1000)
  })
  it('no price or no volume: nothing, never dollars', () => {
    expect(quoteUnitVolume({ volume: 26e9 }, 'BTCUSD')).toBeNull()
    expect(quoteUnitVolume({ price: 50000 }, 'BTCUSD')).toBeNull()
    expect(quoteUnitVolume(null, 'BTCUSD')).toBeNull()
  })
})

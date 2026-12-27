import { describe, it, expect } from 'vitest'
import { isPairShaped, quoteDollarVolume } from './pairShape'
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

import { renderHook } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import useJ2ChartMarkers from './useJ2ChartMarkers'

// The two journal reads the hook draws from, held here so each test sets its own rows.
const { rows } = vi.hoisted(() => ({ rows: { positions: [], trades: [] } }))
vi.mock('./useJ2Positions', () => ({ default: () => ({ positions: rows.positions }) }))
vi.mock('./useJ2Trades', () => ({ default: () => ({ trades: rows.trades }) }))

beforeEach(() => { rows.positions = []; rows.trades = [] })

const overlay = (tf, sym = 'NVDA') => renderHook(() => useJ2ChartMarkers(sym, tf)).result.current
const timesOf = (tf) => Object.fromEntries(overlay(tf).markers.map((mk) => [mk.text.split(' ')[0], mk.time]))

// A fill logged with a date and no time is stored as exactly midnight UTC (trades.py, positions.py): 7 or 8 pm
// in New York the evening BEFORE. Read as an instant, its daily marker sat one session early and its intraday
// marker fell where no bar exists, so the chart library moved it onto the first bar of the entry day.
describe('useJ2ChartMarkers — a fill logged with a date and no time', () => {
  // 2026-05-01 is a Friday, 2026-05-04 the Monday after.
  const closed = {
    symbol: 'NVDA', side: 'Long', shares: 100, result: 'Win',
    entryDate: '2026-05-01T00:00:00+00:00', exitDate: '2026-05-04T00:00:00+00:00',
  }
  const open = {
    symbol: 'NVDA', side: 'Long', shares: 50, entryPrice: 50, stopPrice: 47,
    entryDate: '2026-05-05T00:00:00+00:00',
  }

  it('a closed trade lands on its own dates on the daily chart, and its own weeks on the weekly', () => {
    rows.trades = [closed]
    expect(timesOf('D')).toEqual({ BUY: '2026-05-01', SELL: '2026-05-04' })
    expect(timesOf('W')).toEqual({ BUY: '2026-05-01', SELL: '2026-05-08' })
  })

  it('an open position lands on its own date on the daily chart', () => {
    rows.positions = [open]
    expect(timesOf('D')).toEqual({ L: '2026-05-05' })
  })

  it('on an intraday chart neither draws a marker, and the open position keeps its price lines', () => {
    rows.trades = [closed]
    rows.positions = [open]
    for (const tf of ['1', '5', '15', '30', '60']) {
      const { markers, priceLines } = overlay(tf)
      expect(markers, tf).toEqual([])
      expect(priceLines.map((l) => l.title), tf).toEqual(['L Entry', 'Stop'])
    }
  })
})

describe('useJ2ChartMarkers — the stop line stands where the stop is now', () => {
  const at = { symbol: 'NVDA', side: 'Long', shares: 50, entryPrice: 50, stopPrice: 47, entryDate: '2026-05-05T00:00:00+00:00' }
  const moved = (to) => ({ raiseToBreakeven: true, breakevenStop: to })
  it.each([
    ['the first one', {}, [['Stop', 47]]],
    ['raised to breakeven', moved(50), [['BE Stop', 50]]],
    ['in profit', moved(55), [['Stop', 55]]],
    ['moved up, still below the entry', moved(48.5), [['Stop', 48.5]]],
    ['a broker’s position raised to breakeven', { source: 'broker', stopPrice: 50, ...moved(50) }, [['BE Stop', 50]]],
    ['a broker’s position without one', { source: 'broker', stopPrice: 50 }, []],
    ['logged without one', { stopPrice: 0 }, []],
    ['a short in profit', { side: 'Short', stopPrice: 53, ...moved(45) }, [['Stop', 45]]],
  ])('%s', (_name, more, lines) => {
    rows.positions = [{ ...at, ...more }]
    expect(overlay('D').priceLines.slice(1).map((l) => [l.title, l.price])).toEqual(lines)
  })
})

describe('useJ2ChartMarkers — a fill with a time still lands on its own bar', () => {
  // US daylight saving began on 2026-03-08: the Friday before is UTC-5, the Monday after UTC-4. An intraday bar's
  // time is its New York wall clock read as UTC (barTime.js), so 10:31 is the 10:30 bar on both sides of the change.
  const timed = {
    symbol: 'NVDA', side: 'Long', shares: 100, result: 'Win',
    entryDate: '2026-03-06T15:31:00+00:00',   // Fri 10:31 New York (UTC-5)
    exitDate: '2026-03-09T14:31:00+00:00',    // Mon 10:31 New York (UTC-4)
  }

  it('5m: the 10:30 New York bar, before and after the daylight-saving change', () => {
    rows.trades = [timed]
    expect(timesOf('5')).toEqual({ BUY: Date.UTC(2026, 2, 6, 10, 30) / 1000, SELL: Date.UTC(2026, 2, 9, 10, 30) / 1000 })
  })

  it('daily: the New York date', () => {
    rows.trades = [timed]
    expect(timesOf('D')).toEqual({ BUY: '2026-03-06', SELL: '2026-03-09' })
  })

  it('another symbol\'s trades are not drawn', () => {
    rows.trades = [{ ...timed, symbol: 'AMD' }]
    expect(overlay('D').markers).toEqual([])
  })
})

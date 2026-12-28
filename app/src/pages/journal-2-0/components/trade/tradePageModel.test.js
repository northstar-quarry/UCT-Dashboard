import { describe, it, expect } from 'vitest'
import { outcomeModel, buildTradeMarkers, hasDateOnlyFill, neighborIds } from './tradePageModel'
import { tradeInk } from '../../lib/tradeInk'

const emptyFilters = () => ({
  dateFrom: '', dateTo: '', symbol: '', sides: new Set(), setups: new Set(),
})

describe('outcomeModel', () => {
  it('detects the no-stop contract: null R + stop == entry → noStop, special rLabel', () => {
    const m = outcomeModel({
      side: 'Long', entryPrice: 50, originalStop: 50, rMultiple: null,
      pnlDollar: 120, pnlPercent: 0.06, holdDays: 3,
    })
    expect(m.noStop).toBe(true)
    expect(m.r).toBeNull()
    expect(m.rLabel).toBe('R: — (no stop logged)')
  })

  it('a distinct stop with a real R is NOT no-stop', () => {
    const m = outcomeModel({
      side: 'Long', entryPrice: 50, originalStop: 47, rMultiple: 2, pnlDollar: 90,
    })
    expect(m.noStop).toBe(false)
    expect(m.r).toBe(2)
    expect(m.rLabel).toBe('R: +2.0R')
  })

  it('a distinct stop but null R shows R: — (not the no-stop copy)', () => {
    const m = outcomeModel({
      side: 'Long', entryPrice: 50, originalStop: 47, rMultiple: null,
    })
    expect(m.noStop).toBe(false)
    expect(m.rLabel).toBe('R: —')
  })

  it('net P&L falls back pnlDollarNet ?? pnlDollar', () => {
    expect(outcomeModel({ pnlDollarNet: 88, pnlDollar: 100 }).netPnl).toBe(88)
    expect(outcomeModel({ pnlDollar: 100 }).netPnl).toBe(100)
    expect(outcomeModel({ pnlDollarNet: 0, pnlDollar: 100 }).netPnl).toBe(0)
  })

  it('pnlPct is passed through as the raw fraction', () => {
    expect(outcomeModel({ pnlPercent: 0.1234 }).pnlPct).toBe(0.1234)
  })

  it('hold label reads as human days; exitEfficiency slot is null (P2 fills it)', () => {
    expect(outcomeModel({ holdDays: 0 }).holdLabel).toBe('Same day')
    expect(outcomeModel({ holdDays: 1 }).holdLabel).toBe('1 day')
    expect(outcomeModel({ holdDays: 4 }).holdLabel).toBe('4 days')
    expect(outcomeModel({}).holdLabel).toBe('—')
    expect(outcomeModel({ holdDays: 4 }).exitEfficiency).toBeNull()
  })
})

describe('outcomeModel — excursion passthrough (P2)', () => {
  const trade = { side: 'Long', entryPrice: 50, originalStop: 47, rMultiple: 2, pnlDollar: 90 }

  it('fills exitEfficiency + passthrough display fields from a real excursion', () => {
    const m = outcomeModel(trade, {
      exitEfficiency: 0.667, dataQuality: 'intraday_5m', mfeR: 3, maeR: -1, missedR: 1,
    })
    expect(m.exitEfficiency).toBe(0.667)
    expect(m.dataQuality).toBe('intraday_5m')
    expect(m.mfeR).toBe(3)
    expect(m.maeR).toBe(-1)
    expect(m.missedR).toBe(1)
    // core outcome fields still computed
    expect(m.r).toBe(2)
    expect(m.rLabel).toBe('R: +2.0R')
  })

  it('excursion === null → every excursion field is null', () => {
    const m = outcomeModel(trade, null)
    expect(m.exitEfficiency).toBeNull()
    expect(m.mfeR).toBeNull()
    expect(m.maeR).toBeNull()
    expect(m.missedR).toBeNull()
    expect(m.dataQuality).toBeNull()
  })

  it('no 2nd arg → excursion fields default to null (back-compat)', () => {
    const m = outcomeModel(trade)
    expect(m.exitEfficiency).toBeNull()
    expect(m.mfeR).toBeNull()
    expect(m.maeR).toBeNull()
    expect(m.missedR).toBeNull()
    expect(m.dataQuality).toBeNull()
  })

  it('a null-metric (insufficient) excursion keeps exitEfficiency null but passes dataQuality', () => {
    const m = outcomeModel(trade, { exitEfficiency: null, dataQuality: 'insufficient' })
    expect(m.exitEfficiency).toBeNull()
    expect(m.dataQuality).toBe('insufficient')
  })
})

describe('buildTradeMarkers', () => {
  const base = {
    side: 'Long', shares: 100, entryPrice: 50, exitPrice: 60,
    entryDate: '2026-05-01', exitDate: '2026-05-10', originalStop: 47,
  }

  it('emits exactly 2 markers (entry + exit) for one closed trade', () => {
    const { markers } = buildTradeMarkers({ ...base, result: 'Win' }, 'D')
    expect(markers).toHaveLength(2)
  })

  it('colors the exit marker by result', () => {
    const exit = (result) => buildTradeMarkers({ ...base, result }, 'D').markers
      .find((mk) => mk.text.startsWith('SELL'))
    const ink = tradeInk()
    expect(exit('Win').color).toBe(ink.win)
    expect(exit('Loss').color).toBe(ink.loss)
    expect(exit('BE').color).toBe(ink.flat)
    expect(new Set([ink.win, ink.loss, ink.flat]).size).toBe(3)
  })

  it('draws entry + stop price lines; the no-stop case draws only entry', () => {
    const withStop = buildTradeMarkers({ ...base, result: 'Win' }, 'D').priceLines
    expect(withStop.map((l) => l.title).sort()).toEqual(['Entry', 'Stop'])

    const noStop = buildTradeMarkers(
      { ...base, originalStop: 50, result: 'Win' }, 'D',
    ).priceLines
    expect(noStop.map((l) => l.title)).toEqual(['Entry'])
  })

  it('returns empty results when trade or tf is missing', () => {
    expect(buildTradeMarkers(null, 'D')).toEqual({ markers: [], priceLines: [] })
    expect(buildTradeMarkers(base, null)).toEqual({ markers: [], priceLines: [] })
  })

  it('adds "Best price" (MFE) and "Worst price" (MAE) lines when a real excursion is passed', () => {
    const { priceLines } = buildTradeMarkers(
      { ...base, result: 'Win' }, 'D',
      { mfePrice: 65, maePrice: 48, dataQuality: 'intraday_5m' },
    )
    const byTitle = Object.fromEntries(priceLines.map((l) => [l.title, l]))
    expect(byTitle['Best price'].price).toBe(65)
    expect(byTitle['Best price'].color).toBe(tradeInk().best)
    expect(byTitle['Worst price'].price).toBe(48)
    expect(byTitle['Worst price'].color).toBe(tradeInk().worst)
    // entry + stop still present
    expect(priceLines.map((l) => l.title).sort()).toEqual(['Best price', 'Entry', 'Stop', 'Worst price'])
  })

  it('skips the best and worst price for an insufficient excursion (null prices)', () => {
    const { priceLines } = buildTradeMarkers(
      { ...base, result: 'Win' }, 'D',
      { mfePrice: null, maePrice: null, dataQuality: 'insufficient' },
    )
    expect(priceLines.map((l) => l.title).sort()).toEqual(['Entry', 'Stop'])
  })
})

// A fill logged with a date and no time is stored as exactly midnight UTC
// (trades.py _combine_manual_datetime): 7 or 8 pm in New York the evening
// BEFORE. Read as an instant, its daily arrow sat one session early and its
// intraday arrow fell where no bar exists, so the chart library moved it onto
// the first bar of the entry day.
describe('buildTradeMarkers — a fill logged with a date and no time', () => {
  // 2026-05-01 is a Friday, 2026-05-04 the Monday after.
  const stored = {
    side: 'Long', shares: 100, entryPrice: 50, exitPrice: 60, originalStop: 47, result: 'Win',
    entryDate: '2026-05-01T00:00:00+00:00', exitDate: '2026-05-04T00:00:00+00:00',
  }
  const timesOf = (trade, tf) => Object.fromEntries(
    buildTradeMarkers(trade, tf).markers.map((mk) => [mk.text.split(' ')[0], mk.time]),
  )

  it('on the daily chart the entry and the exit land on their own dates', () => {
    expect(timesOf(stored, 'D')).toEqual({ BUY: '2026-05-01', SELL: '2026-05-04' })
  })

  it('a bare date and a Z stamp read the same as the stored +00:00 stamp', () => {
    expect(timesOf({ ...stored, entryDate: '2026-05-01', exitDate: '2026-05-04' }, 'D'))
      .toEqual({ BUY: '2026-05-01', SELL: '2026-05-04' })
    expect(timesOf({ ...stored, entryDate: '2026-05-01T00:00:00Z', exitDate: '2026-05-04T00:00:00Z' }, 'D'))
      .toEqual({ BUY: '2026-05-01', SELL: '2026-05-04' })
  })

  it('on the weekly chart each lands on its own week (bars are labelled by their Friday)', () => {
    // The Monday exit read as Sunday evening New York: the week BEFORE.
    expect(timesOf(stored, 'W')).toEqual({ BUY: '2026-05-01', SELL: '2026-05-08' })
  })

  it('on the monthly chart a first-of-month date stays in its own month', () => {
    expect(timesOf({ ...stored, entryDate: '2026-06-01T00:00:00+00:00', exitDate: '2026-07-01T00:00:00+00:00' }, 'M'))
      .toEqual({ BUY: '2026-06-01', SELL: '2026-07-01' })
  })

  it('on an intraday chart it draws no arrow, and the price lines stay', () => {
    for (const tf of ['1', '5', '15', '30', '60']) {
      const { markers, priceLines } = buildTradeMarkers(stored, tf)
      expect(markers, tf).toEqual([])
      expect(priceLines.map((l) => l.title).sort(), tf).toEqual(['Entry', 'Stop'])
    }
  })

  it('a timed entry with a date-only exit draws only the entry arrow on an intraday chart', () => {
    const mixed = { ...stored, entryDate: '2026-05-01T14:31:00+00:00' }   // 10:31 New York
    expect(timesOf(mixed, '5')).toEqual({ BUY: Date.UTC(2026, 4, 1, 10, 30) / 1000 })
    expect(timesOf(mixed, 'D')).toEqual({ BUY: '2026-05-01', SELL: '2026-05-04' })
  })
})

describe('buildTradeMarkers — a fill with a time still lands on its own bar', () => {
  // US daylight saving began on 2026-03-08: the Friday before is UTC-5, the
  // Monday after UTC-4. An intraday bar's time is its New York wall clock read
  // as UTC (barTime.js), so 10:31 is the 10:30 bar on both sides of the change.
  const timed = {
    side: 'Long', shares: 100, entryPrice: 50, exitPrice: 60, originalStop: 47, result: 'Win',
    entryDate: '2026-03-06T15:31:00+00:00',   // Fri 10:31 New York (UTC-5)
    exitDate: '2026-03-09T14:31:00+00:00',    // Mon 10:31 New York (UTC-4)
  }
  const times = (trade, tf) => buildTradeMarkers(trade, tf).markers.map((mk) => mk.time)

  it('5m and 30m: the 10:30 New York bar, before and after the daylight-saving change', () => {
    const want = [Date.UTC(2026, 2, 6, 10, 30) / 1000, Date.UTC(2026, 2, 9, 10, 30) / 1000]
    expect(times(timed, '5')).toEqual(want)
    expect(times(timed, '30')).toEqual(want)
  })

  it('daily and weekly: the New York date and its week', () => {
    expect(times(timed, 'D')).toEqual(['2026-03-06', '2026-03-09'])
    expect(times(timed, 'W')).toEqual(['2026-03-06', '2026-03-13'])
  })

  it('an after-hours fill past midnight UTC keeps its New York date', () => {
    // 19:45 New York on Thu 2026-01-15 is 00:45 UTC on the 16th: a real time, not a date-only stamp.
    const late = { ...timed, entryDate: '2026-01-16T00:45:00+00:00', exitDate: '2026-01-16T15:00:00+00:00' }
    expect(times(late, 'D')).toEqual(['2026-01-15', '2026-01-16'])
    expect(times(late, '5')).toEqual([Date.UTC(2026, 0, 15, 19, 45) / 1000, Date.UTC(2026, 0, 16, 10, 0) / 1000])
  })
})

describe('hasDateOnlyFill — the chart card caption\'s test', () => {
  it('true when the entry or the exit was logged with a date and no time', () => {
    const timed = '2026-05-01T14:31:00+00:00'
    expect(hasDateOnlyFill({ entryDate: '2026-05-01T00:00:00+00:00', exitDate: '2026-05-04T00:00:00+00:00' })).toBe(true)
    expect(hasDateOnlyFill({ entryDate: '2026-05-01', exitDate: '2026-05-04' })).toBe(true)
    expect(hasDateOnlyFill({ entryDate: '2026-05-01T00:00:00+00:00', exitDate: timed })).toBe(true)
    expect(hasDateOnlyFill({ entryDate: timed, exitDate: '2026-05-04T00:00:00+00:00' })).toBe(true)
  })

  it('false when both carry a time, and for a trade that is not there', () => {
    expect(hasDateOnlyFill({ entryDate: '2026-05-01T14:31:00+00:00', exitDate: '2026-05-04T18:02:00+00:00' })).toBe(false)
    expect(hasDateOnlyFill({})).toBe(false)
    expect(hasDateOnlyFill(null)).toBe(false)
  })
})

describe('neighborIds', () => {
  const trades = [
    { id: 'a', symbol: 'AAA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01' },
    { id: 'b', symbol: 'BBB', side: 'Short', setup: 'HTF', entryDate: '2026-05-02' },
    { id: 'c', symbol: 'CCC', side: 'Long', setup: 'VCP', entryDate: '2026-05-03' },
  ]

  it('returns the neighbors around the current id in array order', () => {
    expect(neighborIds(trades, emptyFilters(), 'b')).toEqual({ prevId: 'a', nextId: 'c' })
  })

  it('returns null at each end', () => {
    expect(neighborIds(trades, emptyFilters(), 'a')).toEqual({ prevId: null, nextId: 'b' })
    expect(neighborIds(trades, emptyFilters(), 'c')).toEqual({ prevId: 'b', nextId: null })
  })

  it('honors active filters so neighbors stay within the filtered set', () => {
    const f = { ...emptyFilters(), setups: new Set(['VCP']) }  // → [a, c]
    expect(neighborIds(trades, f, 'a')).toEqual({ prevId: null, nextId: 'c' })
    expect(neighborIds(trades, f, 'c')).toEqual({ prevId: 'a', nextId: null })
  })

  it('returns nulls when the current id is not in the filtered set', () => {
    const f = { ...emptyFilters(), symbol: 'ZZZ' }
    expect(neighborIds(trades, f, 'a')).toEqual({ prevId: null, nextId: null })
  })
})

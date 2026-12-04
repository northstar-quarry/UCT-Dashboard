import { describe, it, expect } from 'vitest'
import {
  percentileRank, cotIndex, weeklyGrid, readingPositions, cotPositions, compositeSeries,
  compositeNow, compositeZone, compositePhrase, zoneCounts, zoneSentence, extremesOf, changeOver,
  forwardReturns, typicalBand, cotBand, sparkGeometry, cotTier, extremenessOf, biggestMove,
  groupBySector, extremeMarkets, movedMarkets, quantile, yearsBefore,
} from './positioningComposite'

const day = (start, i) => new Date(Date.parse(`${start}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10)
const weekly = (start, vals) => vals.map((v, i) => ({ t: day(start, i * 7), v }))

describe('percentile and index — the backend definitions', () => {
  it('ranks x against the other values, ties split', () => {
    expect(percentileRank([1, 2, 3, 4, 5], 5)).toBe(100)
    expect(percentileRank([1, 2, 3, 4, 5], 1)).toBe(0)
    expect(percentileRank([1, 2, 3, 4, 5], 3)).toBe(50)
    expect(percentileRank([1], 1)).toBe(null)
  })
  it('cotIndex is the min-max position of the last value, 50 when flat', () => {
    expect(cotIndex([0, 10, 5])).toBe(50)
    expect(cotIndex([0, 10, 10])).toBe(100)
    expect(cotIndex([3, 3, 3])).toBe(50)
    expect(cotIndex([1])).toBe(null)
  })
  it('yearsBefore moves the calendar year back', () => {
    expect(yearsBefore('2026-11-30', 3)).toBe('2023-11-30')
  })
})

describe('the weekly composite', () => {
  it('weeklyGrid steps back 7 days from the last date, ascending', () => {
    expect(weeklyGrid('2026-01-29', '2026-01-01')).toEqual(['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-22', '2026-01-29'])
  })

  it('readingPositions ranks each grid date against the 3 years before it; direction -1 flips', () => {
    // a rising weekly series: every new point is the highest so far → 100 (or 0 flipped)
    const pts = weekly('2020-01-06', Array.from({ length: 300 }, (_, i) => i))
    const grid = [pts[100].t, pts[299].t]
    expect(readingPositions(pts, 1, grid)).toEqual([100, 100])
    expect(readingPositions(pts, -1, grid)).toEqual([0, 0])
  })

  it('needs a year of history and a fresh point', () => {
    const pts = weekly('2020-01-06', Array.from({ length: 80 }, (_, i) => i))
    const tooEarly = pts[20].t
    const stale = day(pts[79].t, 60)
    expect(readingPositions(pts, 1, [tooEarly, stale])).toEqual([null, null])
  })

  it('cotPositions uses the last 156 reports on or before each date', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ date: day('2020-01-07', i * 7), large_spec_net: i % 2 ? 10 : 0 }))
    const grid = [rows[10].date, rows[199].date, day(rows[199].date, 3)]
    const out = cotPositions(rows, 'large_spec_net', grid)
    expect(out[0]).toBe(null)          // fewer than 52 reports behind it
    expect(out[1]).toBe(100)           // odd index → 10, the top of a 0..10 range
    expect(out[2]).toBe(100)           // a Friday after the Tuesday report reads that report
  })

  it('compositeSeries averages what is present, with a minimum count', () => {
    expect(compositeSeries([[10, null, 30], [30, 50, null]], 2)).toEqual([20, null, null])
    expect(compositeSeries([[10, null, 30], [30, 50, null]], 1)).toEqual([20, 50, 30])
  })

  it('compositeNow is the mean of the gauges with a position', () => {
    expect(compositeNow([{ position: 20 }, { position: 60 }, { position: null }])).toBe(40)
    expect(compositeNow([])).toBe(null)
  })

  it('zones and phrases', () => {
    expect(compositeZone(10).key).toBe('extreme fear')
    expect(compositeZone(30).key).toBe('fear')
    expect(compositeZone(50).key).toBe('neutral')
    expect(compositeZone(70).key).toBe('greed')
    expect(compositeZone(90).key).toBe('extreme greed')
    expect(compositeZone(null)).toBe(null)
    expect(compositePhrase(35)).toBe('leaning fearful')
    expect(compositePhrase(null)).toBe('no reading')
  })

  it('zone counts and the summary sentence lead with the bigger side', () => {
    const gs = [
      { position: 5, lean: 'extreme fear' }, { position: 20, lean: 'fear' }, { position: 25, lean: 'fear' },
      { position: 80, lean: 'greed' }, { position: 50, lean: 'neutral' }, { position: null, lean: 'unknown' },
    ]
    const c = zoneCounts(gs)
    expect(c).toEqual({ fear: 3, greed: 1, neutral: 1, total: 5 })
    expect(zoneSentence(c)).toBe('3 of 5 readings in the fear zone · 1 in greed')
    expect(zoneSentence({ fear: 0, greed: 2, neutral: 1, total: 3 })).toBe('2 of 3 readings in the greed zone · 0 in fear')
    expect(extremesOf(gs).fear.position).toBe(5)
    expect(extremesOf(gs).greed.position).toBe(80)
  })

  it('changeOver measures from the last non-null value', () => {
    expect(changeOver([10, 20, 30, 40, null], 2)).toBe(20)
    expect(changeOver([10], 4)).toBe(null)
  })
})

describe('what followed', () => {
  it('averages forward returns by the zone of the starting week', () => {
    const grid = weeklyGrid('2026-03-27', '2026-01-02')       // 13 Fridays
    const comp = grid.map((_, i) => (i < 6 ? 10 : 90))           // fear first, then greed
    const bars = grid.map((t, i) => ({ t, c: 100 + i }))         // +1 a week
    const rows = forwardReturns(grid, comp, bars, [4])
    const fear = rows.find(r => r.key === 'extreme fear')
    const greed = rows.find(r => r.key === 'extreme greed')
    const all = rows.find(r => r.key === 'all')
    expect(fear.n).toBe(6)
    expect(greed.n).toBe(7)
    expect(all.n).toBe(13)
    // week 0: 100 → 104 = +4%
    expect(fear.avg[4]).toBeGreaterThan(3.5)
    expect(fear.up[4]).toBe(100)
    // only greed weeks 6..8 have a 4-week outcome inside the grid
    expect(greed.samples[4]).toBe(3)
    expect(rows.find(r => r.key === 'neutral').avg[4]).toBe(null)
  })
})

describe('sparklines', () => {
  it('quantile interpolates between ranks', () => {
    expect(quantile([0, 10], 0.5)).toBe(5)
    expect(quantile([], 0.5)).toBe(null)
  })
  it('typicalBand is the 10th..90th percentile of the trailing 3 years', () => {
    const pts = weekly('2018-01-01', Array.from({ length: 400 }, (_, i) => (i < 200 ? 1000 : i - 200)))
    const b = typicalBand(pts)
    expect(b.lo).toBeGreaterThan(0)
    expect(b.hi).toBeLessThan(200)         // the old 1000s are outside the 3-year window
  })
  it('cotBand is index 10..90 of the min-max range', () => {
    expect(cotBand([0, 100, 50, 20, 80])).toEqual({ lo: 10, hi: 90 })
  })
  it('sparkGeometry draws inside the box and places the last point', () => {
    const g = sparkGeometry([0, 5, 10], { lo: 2, hi: 8 }, 100, 20, 0)
    expect(g.d.startsWith('M0.0 20.0')).toBe(true)
    expect(g.last).toEqual({ x: 100, y: 0 })
    expect(g.band.y).toBeCloseTo(4)
    expect(g.band.h).toBeCloseTo(12)
    expect(sparkGeometry([1], null)).toBe(null)
  })
})

describe('the COT heatmap', () => {
  it('cotTier buckets the index into seven steps', () => {
    expect([95, 80, 65, 50, 30, 15, 5, null].map(cotTier)).toEqual(['u3', 'u2', 'u1', 'mid', 'd1', 'd2', 'd3', null])
    expect(cotTier(90)).toBe('u3')
    expect(cotTier(10)).toBe('d3')
    expect(cotTier(40)).toBe('d1')
    expect(cotTier(60)).toBe('u1')
  })

  const m = (symbol, idx, prev) => ({
    symbol, name: symbol, groups: idx.map((v, i) => ({ key: ['commercials', 'large_specs', 'small_specs'][i], label: ['Commercials', 'Large specs', 'Small specs'][i], index: v, prev: prev?.[i] ?? null })),
  })

  it('extremeness and biggest move', () => {
    expect(extremenessOf(m('A', [50, 97, 40]))).toBe(47)
    expect(biggestMove(m('A', [50, 97, 40], [55, 80, 41]))).toEqual({ key: 'large_specs', label: 'Large specs', change: 17 })
    expect(biggestMove(m('A', [50, 97, 40]))).toBe(null)
  })

  it('groups by the picker sectors, skips "Most watched", puts strays in Other', () => {
    const ms = [m('GC', [1, 2, 3]), m('ZC', [1, 2, 3]), m('XX', [1, 2, 3])]
    const out = groupBySector(ms, { 'MOST WATCHED': ['GC'], METALS: ['GC'], GRAINS: ['ZC'] })
    expect(out.map(b => b.sector)).toEqual(['Metals', 'Grains', 'Other'])
    expect(out[2].markets.map(x => x.symbol)).toEqual(['XX'])
    expect(groupBySector(ms, null).map(b => b.sector)).toEqual(['Other'])
  })

  it('extremes and moves orders', () => {
    const ms = [m('A', [50, 92, 50], [50, 90, 50]), m('B', [2, 50, 50], [30, 50, 50]), m('C', [50, 50, 50], [50, 50, 50])]
    expect(extremeMarkets(ms).map(x => x.symbol)).toEqual(['B', 'A'])
    expect(movedMarkets(ms).map(x => x.symbol)).toEqual(['B', 'A'])
  })
})

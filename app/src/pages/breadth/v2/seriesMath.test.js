import { describe, it, expect } from 'vitest'
import {
  movingAverage, quantile, meanStd, percentileRanks, zScores, transformValues, bandFor,
  changeOver, windowStats, correlation, MIN_CORR_SESSIONS, drawdownEpisodes,
} from './seriesMath'

describe('moving average', () => {
  it('averages the last n readings, absent until n exist', () => {
    expect(movingAverage([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4])
  })
  it('⛔ a gap inside the window makes that point absent, never a short average', () => {
    expect(movingAverage([1, null, 3, 4, 5, 6], 2)).toEqual([null, null, null, 3.5, 4.5, 5.5])
  })
})

describe('distribution helpers ignore absent readings', () => {
  it('quantile', () => {
    expect(quantile([1, 2, 3, 4, 5, null], 0.5)).toBe(3)
    expect(quantile([0, 10], 0.9)).toBeCloseTo(9)
    expect(quantile([null], 0.5)).toBeNull()
  })
  it('mean and std', () => {
    expect(meanStd([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, std: 2, n: 8 })
  })
  it('percentile ranks are 0–100 against the series itself; nulls stay null', () => {
    const r = percentileRanks([10, 20, null, 30, 40])
    expect(r).toEqual([25, 50, null, 75, 100])
  })
  it('z-scores', () => {
    expect(zScores([2, 4, 4, 4, 5, 5, 7, 9])[7]).toBe(2)
    expect(zScores([3, 3, 3])).toEqual([0, 0, 0])
  })
  it('transform by name', () => {
    const v = [1, 2, 3]
    expect(transformValues(v, 'value')).toBe(v)
    expect(transformValues(v, 'pctile')).toEqual(percentileRanks(v))
    expect(transformValues(v, 'z')).toEqual(zScores(v))
  })
  it('bands: 10th–90th percentile, and mean ± 1σ', () => {
    const v = Array.from({ length: 101 }, (_x, i) => i)
    expect(bandFor(v, 'pctile')).toMatchObject({ lo: 10, hi: 90 })
    const s = bandFor([2, 4, 4, 4, 5, 5, 7, 9], 'sigma')
    expect(s).toMatchObject({ lo: 3, hi: 7, mid: 5 })
    expect(bandFor(v, null)).toBeNull()
  })
})

describe('window statistics', () => {
  it('change over n sessions (absolute and %)', () => {
    expect(changeOver([10, 11, 12, 15], 3, 2)).toEqual({ abs: 4, pct: (4 / 11) * 100 })
    expect(changeOver([10, null, 12], 2, 1)).toBeNull()
  })
  it('last, change, range, mean and where the last sits', () => {
    const st = windowStats([5, 1, 2, 3, 4, 9], 1, 4)
    expect(st).toMatchObject({ first: 1, last: 4, change: 3, min: 1, max: 4, mean: 2.5, pctile: 100, n: 4 })
  })
  it('a window with no readings is null', () => {
    expect(windowStats([null, null], 0, 1)).toBeNull()
  })
  it('correlation needs shared sessions, and reads ±1 on a perfect line', () => {
    const a = Array.from({ length: 30 }, (_x, i) => i)
    const b = a.map(x => 2 * x + 1)
    expect(correlation(a, b, 0, 29)).toBeCloseTo(1)
    expect(correlation(a, b.map(x => -x), 0, 29)).toBeCloseTo(-1)
    expect(correlation(a, b, 0, MIN_CORR_SESSIONS - 2)).toBeNull()
  })
})

describe('drawdowns', () => {
  const dates = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7']
  it('peak to trough, at or past the threshold, closed by a new high', () => {
    const p = [100, 110, 90, 80, 95, 120, 110, 115]
    const dd = drawdownEpisodes(p, dates, 0.2)
    expect(dd).toHaveLength(1)
    expect(dd[0]).toMatchObject({ from: 'd1', to: 'd3' })
    expect(dd[0].depth).toBeCloseTo(-27.27, 1)
  })
  it('a shallower pullback is not one; an open episode at the end still counts', () => {
    expect(drawdownEpisodes([100, 90, 101], dates, 0.2)).toEqual([])
    expect(drawdownEpisodes([100, 70, 75], dates, 0.2)).toHaveLength(1)
  })
})

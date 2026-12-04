import { test, expect } from 'vitest'
import {
  subTabOf, fmtReadingDate, fmtGaugeValue, fmtGaugeRank, alignAsOf, valuesOn, unionDates, barDay, ageDays,
} from './positioningFormat'

test('subTabOf', () => {
  expect(subTabOf(null)).toBe('overview')
  expect(subTabOf('COT')).toBe('cot')
  expect(subTabOf('volatility')).toBe('volatility')
  expect(subTabOf('nope')).toBe('overview')
})

test('reading dates: month and day, year only when not this year', () => {
  const today = new Date(Date.UTC(2026, 10, 30))
  expect(fmtReadingDate('2026-11-27', today)).toBe('Nov 27')
  expect(fmtReadingDate('2025-06-17', today)).toBe('Jun 17, 2025')
  expect(ageDays('2026-11-27', today)).toBe(3)
})

test('gauge values and ranks', () => {
  expect(fmtGaugeValue({ key: 'aaii_spread', value: -3.25 })).toBe('−3.3 pts')
  expect(fmtGaugeValue({ key: 'cboe_putcall', value: 0.618 })).toBe('0.62')
  expect(fmtGaugeValue({ key: 'es_large_specs', kind: 'cot_index', value: -12500 })).toBe('−13K net')
  expect(fmtGaugeRank({ percentile: 11 })).toBe('11th percentile')
  expect(fmtGaugeRank({ percentile: 22.4 })).toBe('22nd percentile')
  expect(fmtGaugeRank({ percentile: 85, kind: 'cot_index' })).toBe('COT index 85')
})

test('price aligns as-of (last close on or before each label), unix or ISO t', () => {
  const bars = [{ t: '2026-01-02', c: 1 }, { t: Date.UTC(2026, 0, 9) / 1000, c: 2 }]
  expect(barDay(Date.UTC(2026, 0, 9) / 1000)).toBe('2026-01-09')
  expect(alignAsOf(['2026-01-01', '2026-01-05', '2026-01-09', '2026-02-01'], bars)).toEqual([null, 1, 2, 2])
})

test('valuesOn carries weekly readings only within carryDays', () => {
  const labels = ['2026-01-07', '2026-01-08', '2026-01-20']
  const p = [{ t: '2026-01-07', v: 5 }]
  expect(valuesOn(labels, p, 0)).toEqual([5, null, null])
  expect(valuesOn(labels, p, 8)).toEqual([5, 5, null])
})

test('unionDates merges, sorts and thins keeping the last date', () => {
  const a = { points: [{ t: '2026-01-02' }, { t: '2026-01-05' }] }
  const b = { points: [{ t: '2026-01-03' }, { t: '2026-01-05' }] }
  expect(unionDates([a, b])).toEqual(['2026-01-02', '2026-01-03', '2026-01-05'])
  const many = { points: Array.from({ length: 100 }, (_, i) => ({ t: `d${String(i).padStart(3, '0')}` })) }
  const thin = unionDates([many], 10)
  expect(thin.length).toBeLessThanOrEqual(10)
  expect(thin[thin.length - 1]).toBe('d099')
})

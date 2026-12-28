/**
 * The pivot lines a board's charts are handed (usePivotLines.js usePivotLinesOf). In a session the list is a new array of new rows
 * every 15 s: a new function would render every chart widget on the colour each time.
 *   P1 (red at 69f96d3dfb) the same pivots in new rows: the same function, and the same array for the same stock
 *   P2 a pivot that moved: a new function and a new line for that stock, the other stocks' arrays as they were
 *   P3 a stock with no pivot, one the list does not hold and a list not there yet have none
 */
import { renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { usePivotLinesOf } from '../usePivotLines'

const NAMES = { matched: [], labels: ['Flat Base'] }
const rows = (over = {}) => [
  { ticker: 'AAA', price: 98, base_pivot_px: 100, base_render: 'Flat Base', ...over },
  { ticker: 'BBB', price: 51, base_pivot_px: 50, base_render: 'Flat Base' },
  { ticker: 'CCC', price: 20 },
]
const of = first => renderHook(({ list }) => usePivotLinesOf(list, NAMES), { initialProps: { list: first } })

test('P1 a refresh with the same pivots changes nothing', () => {
  const { result, rerender } = of(rows())
  const linesFor = result.current, line = linesFor('AAA')
  expect(line).toEqual([{ price: 100, color: expect.any(String), title: 'Flat base pivot' }])
  rerender({ list: rows({ price: 99 }) }) // new rows, a new price, the same pivot
  expect(result.current('AAA'), 'the same line, another array').toBe(line)
  expect(result.current, 'another function: every chart on the board renders').toBe(linesFor)
})

test('P2 a pivot that moved is a new line, for that stock alone', () => {
  const { result, rerender } = of(rows())
  const linesFor = result.current, a = linesFor('AAA'), b = linesFor('BBB')
  rerender({ list: rows({ base_pivot_px: 101 }) })
  expect(result.current).not.toBe(linesFor)
  expect(result.current('AAA')).toEqual([{ ...a[0], price: 101 }])
  expect(result.current('BBB')).toBe(b)
})

test('P3 no pivot, no line', () => {
  const { result, rerender } = of(null)
  expect(result.current('AAA')).toBe(null)
  rerender({ list: rows() })
  expect([result.current('CCC'), result.current('ZZZ')]).toEqual([null, null])
  expect(result.current('BBB')).not.toBe(null)
})

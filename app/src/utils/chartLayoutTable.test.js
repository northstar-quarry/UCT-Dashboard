// lightweight-charts lays the chart out in a <table>; unmarked, axe and VoiceOver read it as a
// data table of empty cells ("table, 4 rows" under the TickerPopup and hub sheet meta row).
import { test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { markChartLayoutPresentational } from './chartLayoutTable'

function fakeChart() {
  const root = document.createElement('div')
  const table = document.createElement('table')
  for (let r = 0; r < 4; r += 1) {
    const tr = document.createElement('tr')
    tr.appendChild(document.createElement('td'))
    table.appendChild(tr)
  }
  root.appendChild(table)
  document.body.appendChild(root)
  return { chart: { chartElement: () => root }, table }
}

test('the library layout table is marked presentational', () => {
  const { chart, table } = fakeChart()
  expect(markChartLayoutPresentational(chart)).toBe(true)
  expect(table.getAttribute('role')).toBe('presentation')
})

test('never throws on a chart without chartElement, or one that throws', () => {
  expect(markChartLayoutPresentational(null)).toBe(false)
  expect(markChartLayoutPresentational({})).toBe(false)
  expect(markChartLayoutPresentational({ chartElement: () => { throw new Error('disposed') } })).toBe(false)
  expect(markChartLayoutPresentational({ chartElement: () => document.createElement('div') })).toBe(false)
})

test('the library still builds its layout from a <table> (the premise of the fix)', () => {
  const src = readFileSync(join(process.cwd(), 'node_modules/lightweight-charts/dist/lightweight-charts.development.mjs'), 'utf8')
  expect(src).toMatch(/document\.createElement\('table'\)/)
})

test('StockChart marks it right after creating the chart (the wire)', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
  expect(src).toMatch(/import \{ markChartLayoutPresentational \} from '\.\.\/utils\/chartLayoutTable'/)
  // (2026-11-29) the INTENT, not line adjacency: the chart is marked once, after it is created (chartRef.current =
  // chart) and before its first series is added, so no frame paints the library's layout table unmarked. This read a
  // comment-then-call straight after the assignment, and #3178 (dragStartFollow) put one more hook between them: the
  // order was still right, the rail was reading where the line sat
  const assign = src.search(/chartRef\.current = chart\r?\n/)
  expect(assign, 'NON-VACUITY: the chart creation assignment').toBeGreaterThan(0)
  const calls = [...src.matchAll(/markChartLayoutPresentational\(chart\)/g)].map((m) => m.index)
  expect(calls.length, 'the chart is marked exactly once').toBe(1)
  const firstSeries = src.indexOf('chart.addSeries(', assign)
  expect(firstSeries, 'NON-VACUITY: the first series added after the creation').toBeGreaterThan(assign)
  expect(calls[0] > assign && calls[0] < firstSeries, 'marked after the chart is created and before its first series').toBe(true)
})

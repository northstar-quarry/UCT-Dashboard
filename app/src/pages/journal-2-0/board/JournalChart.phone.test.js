// A phone's Journal chart is the Charts phone chart as one card. Without `embedded` it hides the app's header and tab
// bar, and the member cannot leave the Journal (2026-12-23; the behavior: MobileChartsApp.landing.test.jsx). Its look
// (legend, chips) is written for the Charts page's mark, so every such rule must name the embedded chart too.
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const read = p => fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src', p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

it('the Journal embeds the phone chart', () => {
  expect(read('pages/journal-2-0/board/JournalChart.jsx')).toMatch(/<MobileChartsApp embedded /)
})
it.each(['components/StockChart.module.css', 'components/chart/legend/IndicatorChip.module.css'])('%s dresses an embedded chart as the page\'s', (f) => {
  const rules = read(f).split('html[data-mobile-chart-shell]').length - 1
  const both = read(f).split(':is(html[data-mobile-chart-shell], [data-chart-embedded])').length - 1
  expect(rules).toBeGreaterThan(0)
  expect(both).toBe(rules)
})

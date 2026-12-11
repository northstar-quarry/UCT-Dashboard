// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.bgStatePaints.test.js
//
// ⭐⭐ BG-STATE — A `bgcolor` WHOSE COLOUR READS `var` / `:=` STATE, read from the per-bar run and graded against
// TradingView's own `bg_colorer` rows, bar by bar, on every committed capture whose script paints one.
//
// The host lane cannot carry such a colour as a formula and withholds it (`paint:colour`); DIV-4 already read a
// `barcolor` of that kind from the runtime lane (`memberPaneDefinition.js::runtimeReadPaints`). A Pine v5 / v6
// `bgcolor` has no `transp`: its colour, alpha included, is the whole answer, so the run's packed colour is exact and
// the door reads it the same way. A `bgcolor` with a `transp` (or a v4 default transparency) stays withheld by name.
//
// ⛔ NOTHING IS GRADED ON OUR WORD: every bgcolor the door now draws is compared with the vendor's row (`gradePaints`,
// the B1 grader), and a single differing bar is red. A capture whose paint stays withheld is listed with its reason.
import { describe, it, expect } from 'vitest'
import { loadCapture } from './harness'
import { runOurSide } from './ourSide'
import { gradePaints } from './paintColours'

const CAPTURES = [
  'fvg-trend-rddt-1d-2026-09-27',
  'fvg-trend-rddt-1d-2026-11-17',
  'fvg-trend-spy-1d-2026-11-17',
  'mid_engagement__20-mann-kendall-trend-significance-rddt-1d-2026-11-15',
  'mid_engagement__20-mann-kendall-trend-significance-spy-1d-2026-11-15',
  'open-interest-suite-aggregated-by-leviathan-rddt-1d-2026-11-15',
  'open-interest-suite-aggregated-by-leviathan-spy-1d-2026-11-15',
  'volatility-stop-mtf-rddt-1d-2026-11-15',
  'volatility-stop-mtf-spy-1d-2026-11-15',
  'volatility-trend-score-backquant-rddt-1d-2026-11-14',
  'volume-spikes-growing-volume-signals-with-alerts-scanner-rddt-1d-2026-11-14',
  'volume-spikes-growing-volume-signals-with-alerts-scanner-spy-1d-2026-11-14',
]

const summary = {}
describe('BG-STATE — a bgcolor read from state, graded bar by bar', () => {
  for (const id of CAPTURES) {
    it(`${id}: no drawn bgcolor differs from TradingView`, () => {
      const cap = loadCapture(`${id}.json`)
      const g = gradePaints(cap, runOurSide(cap))
      const bg = (g.rows || []).filter((r) => r.kind === 'bgcolor')
      summary[id] = bg.map((r) => `${r.state}${r.compared ? `:${r.compared}` : ''}${r.reason ? `(${String(r.reason).slice(0, 60)})` : ''}`)
      for (const r of bg) expect(['differ', 'naDiffers'], `${id} bgcolor ${r.index ?? ''}: ${JSON.stringify(r.first)}`).not.toContain(r.state)
    }, 300000)
  }
  it('records what each capture graded (the evidence)', () => {
    // eslint-disable-next-line no-console
    console.log('BG-STATE', JSON.stringify(summary))
    expect(Object.keys(summary).length).toBe(CAPTURES.length)
  })
})

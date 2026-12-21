// app/src/components/chart/engine/__tests__/plainEarlyBarsNote.test.js
//
// An indicator built here from plain words says why its first bars are blank in one plain sentence; a Pine transfer
// keeps the full note against TradingView. ⚰️ A member's ATR alert showed "TradingView's `ta.highest`, `ta.lowest` ...
// captures `vw-cs2-holed-highest-*`" under the chart.
import { describe, it, expect } from 'vitest'
import { plotStripNoticesOf, EARLY_BARS_PLAIN } from '../binder'
import { chartClockSentence } from '../ast/interpret'

const rows = [
  { code: 'window-extreme:left-edge', reason: chartClockSentence('window-extreme:left-edge', 'D', {}), plots: ['low50'] },
  { code: 'running-total:window', reason: chartClockSentence('running-total:window', 'D', {}), plots: ['n'] },
  { code: 'other:code', reason: 'Something else entirely.', plots: [] },
]
const registry = { chartClockReport: () => ({ withheld: rows }) }
const own = { id: 'u_00000000bb01', compute: { kind: 'ast' } }
const pine = { ...own, meta: { recurrenceOrigin: 'pine' } }

describe('the strip under a member\'s own indicator', () => {
  it('says the early bars once, in plain words, and keeps every withheld plot named', () => {
    const out = plotStripNoticesOf(registry, own, {})
    expect(out.map((r) => r.reason)).toEqual([EARLY_BARS_PLAIN, 'Something else entirely.'])
    expect(out[0].plots).toEqual(['low50', 'n'])
    expect(JSON.stringify(out)).not.toMatch(/TradingView|capture|vw-/)
  })
  it('a Pine transfer keeps the full notes, as they were', () => {
    expect(plotStripNoticesOf(registry, pine, {})).toEqual(rows)
    expect(plotStripNoticesOf(registry, { ...own, meta: { importedFrom: 'tc2000' } }, {})).toEqual(rows)
  })
  it('the shared rows are never changed in place', () => {
    plotStripNoticesOf(registry, own, {})
    expect(rows[0].plots).toEqual(['low50'])
    expect(rows[0].reason).toMatch(/TradingView/)
  })
})

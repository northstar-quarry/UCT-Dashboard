// (2026-12-31) A program whose outputs draw nothing and whose only drawing is a table keeps no empty pane under the chart.
import { describe, expect, it } from 'vitest'
import { checkJs, definitionFromScript } from './jsScriptAnswer.js'

const bars = Array.from({ length: 120 }, (_, i) => ({ t: new Date(Date.UTC(2025, 0, 2) + i * 86400000).toISOString().slice(0, 10), o: 10 + (i % 7), h: 13 + (i % 7), l: 9, c: 11 + (i % 5), v: 1000 + i }))
const placed = async (body, outputs = "{ n: { type: 'value', label: 'N' } }") => {
  const source = `indicator({ name: 'Tally', pane: 'own', outputs: ${outputs}, compute(bar) { ${body}; return { n: bar.close } } })`
  const r = await checkJs(source, { bars, symbol: 'TEST' })
  expect(r.ok, r.error).toBe(true)
  return definitionFromScript({ source, name: 'Tally' }, r.meta).placement.target
}
const TABLE = "if (bar.isLast) bar.table('t', 'top_right', [['Up', '4']])"

describe('the pane of a table', () => {
  it('a table alone stands on the price chart, with no pane of its own', async () => {
    expect(await placed(TABLE)).toBe('price')
  })
  it('CONTROL: a line, or another drawing beside the table, keeps the pane', async () => {
    expect(await placed(TABLE, "{ n: { type: 'line', label: 'N' } }")).toBe('pane')
    expect(await placed(`${TABLE}; if (bar.isLast) bar.label('l', bar.index, bar.close, 'x')`)).toBe('pane')
  })
  it('CONTROL: a table that never drew on these bars moves nothing', async () => {
    expect(await placed("if (bar.close > 999) bar.table('t', 'top_right', [['Up', '4']])")).toBe('pane')
  })
})

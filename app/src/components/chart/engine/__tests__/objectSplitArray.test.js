// app/src/components/chart/engine/__tests__/objectSplitArray.test.js
//
// ─── ⭐⭐ CENSUS-WAVE2 — `str.split` OF A FIXED TEXT, READ IN TABLE CELLS ─────
//
// `s = input.string("A,B,C")` / `parts = str.split(s, ",")` / a loop over `array.size(parts)` filling
// cells. Pine splits the text into its pieces; an input's text is the value this translation holds.
// Expectations are Pine's rule by hand; synthetic only.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../objectColumns'
import { evaluateObjects } from '../objectRuntime'
import { translatePine } from '../ast/pine'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => {
  const base = 100 + 10 * Math.sin(i / 5)
  const o = base + 2 * Math.sin(i * 1.7)
  const c = base + 2 * Math.cos(i * 1.3)
  return {
    t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1e6,
  }
})
const Q = String.fromCharCode(34)
const HEAD = `//@version=5\nindicator(${Q}t${Q}, overlay=true, max_labels_count=500)\nplot(close)\n`
const LAST = N - 1

function run(body) {
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_split_array', name: 'splitarr' })
  expect(d.ok, d.reason).toBe(true)
  const diag = d.translation.objectDiagnostics || {}
  const reader = objectReaderFor(d.definition, BARS, { tf: 'D', symbol: 'TEST' })
  if (!reader) return { diag, live: [] }
  const r = evaluateObjects(reader.program, { barCount: N, readNode: reader.readNode, readTime: (i) => BARS[i].t })
  return { diag, live: r.live }
}
const cellText = (live, col, row) => {
  const tbl = live.find((o) => o.family === 'table')
  const c = tbl && (tbl.cells || []).find((x) => x.col === col && x.row === row)
  return c ? (c.props || c).text : undefined
}
const TABLE = 'var table tb = table.new(position.top_right, 2, 12)'
const READ = [TABLE, 'if barstate.islast', '    for i = 0 to array.size(parts) - 1', '        table.cell(tb, 0, i, array.get(parts, i))']
const dropsOf = (body) => (translatePine(HEAD + body.join('\n') + '\n').objectDiagnostics || {}).dropReasons || {}

describe('⭐⭐ `str.split` of a text fixed before bar 0 is an array of its pieces', () => {
  it('an input string split on a comma: one cell per piece, in order', () => {
    const { diag, live } = run([`s = input.string(${Q}SPY,QQQ,IWM${Q})`, `parts = str.split(s, ${Q},${Q})`, ...READ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    // Pine: str.split("SPY,QQQ,IWM", ",") is ["SPY", "QQQ", "IWM"]
    expect([0, 1, 2, 3].map((r) => cellText(live, 0, r))).toEqual(['SPY', 'QQQ', 'IWM', undefined])
  })

  it('a literal split on a two-character separator, and the size read as a number', () => {
    const { diag, live } = run([`parts = str.split(${Q}a::b${Q}, ${Q}::${Q})`, ...READ,
      '    table.cell(tb, 1, 0, str.tostring(array.size(parts)))'].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect([0, 1, 2].map((r) => cellText(live, 0, r))).toEqual(['a', 'b', undefined])
  })

  it('⛔ a text read per bar (`syminfo.ticker`) is refused by name, counted', () => {
    const t = translatePine(HEAD + [`parts = str.split(syminfo.ticker, ${Q},${Q})`, ...READ].join('\n') + '\n')
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons['loop:bounds']).toBe(1)
    expect((d.loopBoundsWhy || []).join(' ')).toMatch(/`parts` splits a text this engine does not hold/)
  })

  it('⛔ an empty piece or an empty separator is not pinned: refused, counted', () => {
    expect(dropsOf([`parts = str.split(${Q}a,,b${Q}, ${Q},${Q})`, ...READ])['loop:bounds']).toBe(1)
    expect(dropsOf([`parts = str.split(${Q}ab${Q}, ${Q}${Q})`, ...READ])['loop:bounds']).toBe(1)
  })

  it('⛔ a `var` split array a push grows is no window over an empty start: refused, counted', () => {
    const d = dropsOf([`var parts = str.split(${Q}a,b${Q}, ${Q},${Q})`, `array.push(parts, ${Q}c${Q})`,
      'if array.size(parts) > 3', '    array.shift(parts)', ...READ])
    expect(Object.values(d).reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
  })
})

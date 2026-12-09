// app/src/components/chart/engine/__tests__/objectTostringOfText.test.js
//
// ─── ⭐ CENSUS-CAUSES (pine:text-value) — `tostring` OF A STRING LITERAL IS THE LITERAL ──
//
// ⚰️ `labeltext = tostring("RSI over EMA")` (v4) handed the literal to `canonicalOf`,
// the numeric reader, which refuses every string: the label dropped
// `create:label <- pine:text-value`. Pine's `str.tostring` / v4 `tostring` of a
// string returns that string. Census run 48127943480: a sole-blocker script.
//
// ⭐ Synthetic fixtures only; expectations are Pine's rule by hand. Member door.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../objectColumns'
import { evaluateObjects } from '../objectRuntime'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => {
  const base = 100 + 10 * Math.sin(i / 5)
  const o = base + 2 * Math.sin(i * 1.7)
  const c = base + 2 * Math.cos(i * 1.3)
  return { t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1e6 }
})
const Q = String.fromCharCode(34)
const upBars = BARS.map((b, i) => (b.c > b.o ? i : -1)).filter((i) => i >= 0)

function run(head, body) {
  const d = memberPaneDefinition({ source: head + body, id: 'u_tostring_text', name: 'tostringtext' })
  expect(d.ok, d.reason).toBe(true)
  const diag = d.translation.objectDiagnostics || {}
  const reader = objectReaderFor(d.definition, BARS, { tf: 'D', symbol: 'TEST' })
  if (!reader) return { diag, labels: [] }
  const r = evaluateObjects(reader.program, { barCount: N, readNode: reader.readNode, readTime: (i) => BARS[i].t })
  return { diag, labels: r.live.filter((o) => o.family === 'label') }
}
const V4 = `//@version=4\nstudy(${Q}t${Q}, overlay=true, max_labels_count=500)\nplot(close)\n`
const V5 = `//@version=5\nindicator(${Q}t${Q}, overlay=true, max_labels_count=500)\nplot(close)\n`

describe('⭐ `tostring` of a string literal is that literal', () => {
  it('v4 `tostring("…")` bound to a block local, read as a label`s text', () => {
    const { diag, labels } = run(V4, ['if close > open', `    t = tostring(${Q}Up bar${Q})`, '    label.new(bar_index, high, t)'].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(labels.map((l) => l.createdBar)).toEqual(upBars)
    expect(new Set(labels.map((l) => l.props.text))).toEqual(new Set(['Up bar']))
  })

  it('v4 inline, concatenated', () => {
    const { diag, labels } = run(V4, ['if close > open', `    label.new(bar_index, high, tostring(${Q}Up${Q}) + ${Q}!${Q})`].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(new Set(labels.map((l) => l.props.text))).toEqual(new Set(['Up!']))
  })

  it('v5 `str.tostring("…")` reads the same', () => {
    const { diag, labels } = run(V5, ['if close > open', `    label.new(bar_index, high, str.tostring(${Q}Up${Q}))`].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(new Set(labels.map((l) => l.props.text))).toEqual(new Set(['Up']))
  })

  it('⛔ CONTROL: a number still formats as a number (not taken as a literal text)', () => {
    const { labels } = run(V5, ['if close > open', '    label.new(bar_index, high, str.tostring(2))'].join('\n') + '\n')
    for (const l of labels) expect(l.props.text).toBe('2')
  })
})

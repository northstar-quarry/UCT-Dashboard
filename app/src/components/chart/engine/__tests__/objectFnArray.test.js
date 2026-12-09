// app/src/components/chart/engine/__tests__/objectFnArray.test.js
//
// ─── ⭐⭐ CENSUS-WAVE2 — A USER FUNCTION THAT RETURNS AN ARRAY IT BUILT ─────
//
// `f(x) =>` / `a = array.new_float(0)` / `array.push(a, x)` / `a`, then `r = f(close)` read by a loop.
// Pine makes a fresh array per call; its slots are that call's pushes. Synthetic only; values by hand.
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
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_fn_array', name: 'fnarr' })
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
const dropsOf = (body) => (translatePine(HEAD + body.join('\n') + '\n').objectDiagnostics || {}).dropReasons || {}
const LOOP = ['for i = 0 to array.size(r) - 1', `    label.new(bar_index, array.get(r, i), ${Q}p${Q})`]

describe('⭐⭐ a user function that builds an array and returns it, read by the caller', () => {
  it('numbers: the argument as written at the call, pushed in order, every bar', () => {
    const { diag, live } = run([
      'f(x) =>',
      '    a = array.new_float(0)',
      '    array.push(a, x)',
      '    a.push(x * 2)',
      '    a',
      'r = f(close)',
      ...LOOP,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const labels = live.filter((o) => o.family === 'label')
    expect(labels.length).toBe(2 * N)
    for (let i = 0; i < N; i += 1) {
      // Pine: f(close) makes a fresh array each call: [close, close * 2]
      const ys = labels.filter((l) => l.createdBar === i).map((l) => l.props.y)
      expect(ys, `bar ${i}`).toEqual([BARS[i].c, BARS[i].c * 2])
    }
  })

  it('two calls are two arrays (each call site its own argument)', () => {
    const { diag, live } = run([
      'f(x) =>', '    a = array.new_float(0)', '    array.push(a, x)', '    a',
      'r = f(high)', 's = f(low)',
      `label.new(bar_index, array.get(r, 0) - array.get(s, 0), ${Q}p${Q})`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const labels = live.filter((o) => o.family === 'label')
    expect(labels.map((l) => l.props.y)).toEqual(BARS.map((b) => b.h - b.l))
  })

  it('⛔ another write in the body (`array.set`) keeps its refusal, counted', () => {
    const d = dropsOf(['f(x) =>', '    a = array.new_float(0)', '    array.push(a, x)', '    array.set(a, 0, 1.0)', '    a',
      'r = f(close)', ...LOOP])
    expect(d['loop:bounds']).toBe(1)
  })

  it('⛔ a named argument or a wrong count keeps its refusal, counted', () => {
    const body = ['f(x) =>', '    a = array.new_float(0)', '    array.push(a, x)', '    a']
    expect(dropsOf([...body, 'r = f(x = close)', ...LOOP])['loop:bounds']).toBe(1)
    expect(dropsOf([...body, 'r = f(close, open)', ...LOOP])['loop:bounds']).toBe(1)
  })
})

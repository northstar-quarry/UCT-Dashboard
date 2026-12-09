// app/src/components/chart/engine/__tests__/objectBlockLocalChain.test.js
//
// ─── ⭐⭐ CENSUS-CAUSES (pine:reassign) — A BLOCK-LOCAL NAME AN `if` CHAIN REASSIGNS ──
//
// ⚰️ A name declared INSIDE a block and reassigned by an `if` / `else if` / `else`
// chain in that block was read opaque `pine:reassign` by every drawing after the
// chain, though the same lines at the top level drew:
//
//     if close > open
//         t = "X"
//         if high > high[1]
//             t := "H"
//         else if low < low[1]
//             t := "L"
//         label.new(bar_index, high, t)     ← dropped `create:label <- pine:reassign`
//
// The harvest's fold (`foldStatements` → `foldIfChain`) BOUND the name and recorded
// nothing for the chain's statements, so `scopeFor` found no record for them.
// Census run 48127943480: the sole blocker of block-local dashboard cells
// (`cell:text <- pine:reassign`).
//
// ⭐ Every expectation is Pine's rule run by hand over the same bars — never our
// runtime read back. Synthetic fixtures only. Each case goes through the MEMBER DOOR.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../objectColumns'
import { evaluateObjects } from '../objectRuntime'

const N = 60
const BARS = Array.from({ length: N }, (_, i) => {
  const base = 100 + 12 * Math.sin(i / 7) + 5 * Math.sin(i / 2.3)
  const o = base + 2 * Math.sin(i * 1.7)
  const c = base + 2 * Math.cos(i * 1.3)
  return {
    t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    o, h: Math.max(o, c) + 1 + Math.abs(Math.sin(i * 0.9)) * 3, l: Math.min(o, c) - 1 - Math.abs(Math.cos(i * 1.1)) * 2, c, v: 1e6,
  }
})
const Q = String.fromCharCode(34)
const HEAD = `//@version=5\nindicator(${Q}t${Q}, overlay=true, max_labels_count=500)\nplot(close)\n`

function run(body) {
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_block_chain', name: 'blockchain' })
  expect(d.ok, d.reason).toBe(true)
  const diag = d.translation.objectDiagnostics || {}
  const reader = objectReaderFor(d.definition, BARS, { tf: 'D', symbol: 'TEST' })
  if (!reader) return { diag, labels: [] }
  const r = evaluateObjects(reader.program, {
    barCount: N, readNode: reader.readNode, readTime: (i) => BARS[i].t,
  })
  return { diag, labels: r.live.filter((o) => o.family === 'label') }
}

// Pine's comparison with an `na` operand is false: bar 0 has no `high[1]` / `low[1]`.
const hh = (i) => i > 0 && BARS[i].h > BARS[i - 1].h
const ll = (i) => i > 0 && BARS[i].l < BARS[i - 1].l
const up = (i) => BARS[i].c > BARS[i].o
const upBars = BARS.map((_, i) => i).filter(up)

describe('⭐⭐ a block-local name an `if` chain reassigns is read after the chain', () => {
  it('text: `if / else if` over a local declared in the block — every up bar, Pine\'s caption', () => {
    const { diag, labels } = run([
      'if close > open',
      `    t = ${Q}X${Q}`,
      '    if high > high[1]',
      `        t := ${Q}H${Q}`,
      '    else if low < low[1]',
      `        t := ${Q}L${Q}`,
      '    label.new(bar_index, high, t)',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(labels.map((l) => l.createdBar)).toEqual(upBars)
    for (const l of labels) {
      const i = l.createdBar
      expect(l.props.text, `bar ${i}`).toBe(hh(i) ? 'H' : ll(i) ? 'L' : 'X')
    }
    // the fixture distinguishes: all three captions occur
    expect(new Set(labels.map((l) => l.props.text))).toEqual(new Set(['H', 'L', 'X']))
  })

  it('text built from the chain and concatenated, with a final `else`', () => {
    const { diag, labels } = run([
      'if close > open',
      `    t = ${Q}N${Q}`,
      '    if high > high[1]',
      `        t := ${Q}Up${Q}`,
      '    else',
      `        t := ${Q}Dn${Q}`,
      `    label.new(bar_index, high, ${Q}T: ${Q} + t)`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(labels.map((l) => l.createdBar)).toEqual(upBars)
    for (const l of labels) expect(l.props.text, `bar ${l.createdBar}`).toBe(hh(l.createdBar) ? 'T: Up' : 'T: Dn')
  })

  it('number: a local the chain reassigns is read in a label`s text', () => {
    const { diag, labels } = run([
      'if close > open',
      '    k = 0',
      '    if high > high[1]',
      '        k := 1',
      '    else if low < low[1]',
      '        k := 2',
      '    label.new(bar_index, high, str.tostring(k))',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(labels.map((l) => l.createdBar)).toEqual(upBars)
    for (const l of labels) {
      const i = l.createdBar
      expect(l.props.text, `bar ${i}`).toBe(hh(i) ? '1' : ll(i) ? '2' : '0')
    }
  })

  it('a chain that changes nothing the drawing reads leaves its other locals as declared', () => {
    const { diag, labels } = run([
      'if close > open',
      `    t = ${Q}A${Q}`,
      `    u = ${Q}B${Q}`,
      '    if high > high[1]',
      `        u := ${Q}C${Q}`,
      '    label.new(bar_index, high, t + u)',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    for (const l of labels) expect(l.props.text, `bar ${l.createdBar}`).toBe(hh(l.createdBar) ? 'AC' : 'AB')
  })

  it('⛔ CONTROL: a local a LOOP reassigns stays refused and counted — never drawn with a guessed text', () => {
    const { diag, labels } = run([
      'if close > open',
      `    t = ${Q}a${Q}`,
      '    for j = 0 to 2',
      `        t := t + ${Q}b${Q}`,
      '    label.new(bar_index, high, t)',
    ].join('\n') + '\n')
    const texts = new Set(labels.map((l) => l.props.text))
    // Pine captions `abbb`; either we draw exactly that or the drop is counted.
    if (labels.length) expect(texts).toEqual(new Set(['abbb']))
    else expect(Object.keys(diag.dropReasons || {}).length).toBeGreaterThan(0)
  })
})

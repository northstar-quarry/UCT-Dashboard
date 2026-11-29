// M1 PR3 — criterion D on GENERATED rows (ledger/__gen__/accountingShapes.js): every requested step ends as one of the four outcomes
// and the block says which, in the template the generator computes from the shape. 0 silent drops on the SILENT-PARTIAL
// shapes (set word in a later clause, instant split dropping one chart's op, one op dropped), pane-multistep and
// exclusion. S2 on every unsaved row; S3: 0 "Not acted on" lines on ideal rows.
import { describe, it, expect } from 'vitest'
import { shapes, VARIANTS } from './__gen__/accountingShapes.js'
import { accountingBlock } from './accounting.js'
import { accountingView } from './accountingView.js'

const OUTCOMES = ['done', 'asked', 'refused', 'unsupported']
const all = [...shapes()]

describe('generated accounting rows', () => {
  it('covers every variant, on 2/3/4-chart boards and a grid, 2 and 3 clauses, every joiner, both orders', () => {
    const by = new Set(all.map(g => g.shape.variant))
    expect([...by].sort()).toEqual([...VARIANTS].sort())
    expect(new Set(all.map(g => g.shape.board)).size).toBe(4)
    expect(new Set(all.map(g => g.shape.joiner)).size).toBe(3)
    expect(all.length).toBeGreaterThan(1000)
  })

  it('every step of every row is accounted: one of the four outcomes, one line each, said exactly as the shape computes', () => {
    const bad = []
    for (const g of all) {
      const block = accountingBlock(g.row, g.words)
      if (!block) { bad.push([g.row.id, 'no block']); continue }
      if (block.lines.length !== g.row.steps.length) bad.push([g.row.id, 'line count'])
      for (const l of block.lines) if (!OUTCOMES.includes(l.outcome)) bad.push([g.row.id, l.step, l.outcome])
      const v = accountingView(block, g.words, g.row, g.labels, g.reasons)
      if (v.summary !== g.expect.summary) bad.push([g.row.id, 'summary', v.summary, g.expect.summary])
      if (JSON.stringify(v.lines) !== JSON.stringify(g.expect.lines)) bad.push([g.row.id, 'lines', v.lines, g.expect.lines])
      // S2: a row holding an unsaved step never says all done, and never says "Done:" for that step
      if (g.row.steps.some(s => s.saved === false)) {
        if (/All \d+ steps done/.test(v.text)) bad.push([g.row.id, 'S2 all done'])
        if (block.final !== 'partial') bad.push([g.row.id, 'S2 final'])
      }
      // S3: an ideal row never gets a "Not acted on" line
      if (g.shape.variant === 'ideal' && /Not acted on/.test(v.text)) bad.push([g.row.id, 'S3'])
    }
    expect(bad.slice(0, 5)).toEqual([])
  })

  it('0 silent drops on the SILENT-PARTIAL, pane-multistep and exclusion shapes: the dropped step is named, never "done"', () => {
    const classes = ['one-op-dropped', 'set-word-partial', 'split-drop', 'pane-multistep', 'exclusion']
    let n = 0
    for (const g of all.filter(x => classes.includes(x.shape.variant))) {
      const v = accountingView(accountingBlock(g.row, g.words), g.words, g.row, g.labels, g.reasons)
      expect(v.summary).not.toMatch(/^All /)
      expect(v.lines.some(l => /^Not done:/.test(l))).toBe(true)
      n += 1
    }
    expect(n).toBeGreaterThan(400)
  })
})

// (2026-12-12, canary BASE: edit_followup-008, stats_table-008) a formula's own table is a fact the self-check's line can say.
import { describe, expect, it } from 'vitest'
import { answer } from './doorVerifyDrawings.js'

const mk = (b) => Array.from({ length: 300 }, (_, i) => ({ t: new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10),
  o: b + i, h: b + 2 + i, l: b - 2 + i, c: b + 1 + i, v: 1e6 }))
const CLOSE = { type: 'series', name: 'close' }
const SPY = { type: 'sym', value: 'SPY', args: [CLOSE] }
const req = (tree, table, more = {}) => ({ lane: 'formula', bars: mk(100), sym: 'AAPL', tf: 'D', cut: 0, ...more, envelope: {
  contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', assumptions: [], reply: 'A table.', ops: [
    { op: 'create', name: 'Stats', placement: 'price', outputs: [{ key: 'a', label: 'Close', hidden: table, tree }] },
    ...(table ? [{ op: 'set_table', position: 'top_right', cells: [{ row: 0, col: 0, text: 'Close' }, { row: 0, col: 1, output: 'a' }] }] : []),
  ] } })

describe('what a formula draws', () => {
  it('a table is counted as it is for a Pine script', () => {
    const a = answer(req(CLOSE, true))
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings.live).toMatchObject({ table: 1, label: 0 })
  })
  it('a table over another symbol is counted once that symbol is supplied', () => {
    const a = answer(req(SPY, true, { chartExchange: 'NASDAQ', otherBars: { SPY: mk(400) }, exchanges: { SPY: 'NYSE Arca' } }))
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.supplied).toEqual(['SPY'])
    expect(a.drawings.live).toMatchObject({ table: 1 })
  })
  it('a build with no drawing program carries no drawing facts', () => {
    const a = answer(req(CLOSE, false))
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings).toBeUndefined()
  })
})

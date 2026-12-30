// What a saved indicator can be asked next (`saveInsight.js`), and that the save receipt carries it.
import { describe, it, expect } from 'vitest'
import { insightOf, columnOutputOf } from './saveInsight'
import { saveReceipt } from './saveOutcomeReceipt'
import { resultIdentity } from '../../engine/definitionSemantics'

const close = { type: 'series', name: 'close' }
const ast = { type: 'op', name: '>', args: [close, { type: 'num', value: 15 }] }
const ID = 'u_0123456789ab'
const formulaDoc = (extra = {}) => ({
  id: ID, version: 1, meta: { name: 'Breakout' },
  compute: { kind: 'ast', ast, fn: 'abc123' },
  plots: [{ key: 'guide', style: 'hlines' }, { key: 'line', style: 'line' }, { key: 'sig', style: 'markers' }],
  ...extra,
})

describe('insightOf', () => {
  it('⭐ a stored formula: its id, its result identity (the stored tree hash) and its signal as a column', () => {
    expect(insightOf(formulaDoc())).toEqual({ defId: ID, defHash: 'abc123', column: `ind:${ID}.sig` })
  })
  it('the hash is derived from the tree when the stored row carries none', () => {
    const doc = formulaDoc({ compute: { kind: 'ast', ast } })
    expect(insightOf(doc).defHash).toBe(resultIdentity(doc))
    expect(insightOf(doc).defHash).toBeTruthy()
  })
  it('a script has no tree to replay: a column, but no evidence', () => {
    const doc = formulaDoc({ compute: { kind: 'script', source: 'return 1' } })
    expect(insightOf(doc)).toEqual({ defId: ID, defHash: null, column: `ind:${ID}.sig` })
  })
  it('(2026-12-29) a program with exactly one output is a screen the server replays: `program`, and still no hash of its own', () => {
    const one = formulaDoc({ compute: { kind: 'script', source: 'x', fn: `script:${ID}` },
      plots: [{ key: 'guide', style: 'hlines' }, { key: 'hit', style: 'line' }] })
    expect(insightOf(one)).toEqual({ defId: ID, defHash: null, column: `ind:${ID}.hit`, program: true })
    // CONTROL: two outputs, none, and a formula with one output carry no such key
    const two = formulaDoc({ compute: { kind: 'script', source: 'x' } })
    expect('program' in insightOf(two)).toBe(false)
    expect('program' in insightOf(formulaDoc({ compute: { kind: 'script', source: 'x' }, plots: [{ key: 'g', style: 'hlines' }] }))).toBe(false)
    expect('program' in insightOf(formulaDoc({ plots: [{ key: 'sig', style: 'markers' }] }))).toBe(false)
  })
  it('CONTROL: a draft id (not the store’s) asks nothing', () => {
    expect(insightOf(formulaDoc({ id: '__studio_preview__' }))).toBeNull()
    expect(insightOf(null)).toBeNull()
  })
  it('the column output: a markers plot first, else the first shown, never a level guide', () => {
    expect(columnOutputOf({ plots: [{ key: 'a', style: 'line', hidden: true }, { key: 'b', style: 'line' }] })).toBe('b')
    expect(columnOutputOf({ plots: [{ key: 'g', style: 'hlines' }] })).toBeNull()
    expect(columnOutputOf({ plots: [{ key: 'bad key', style: 'line' }] })).toBeNull()
  })
})

describe('saveReceipt carries the insight', () => {
  it('⭐ on a stored definition', () => {
    const r = saveReceipt({ storedDoc: formulaDoc(), created: true, outcomes: [] })
    expect(r.insight).toEqual({ defId: ID, defHash: 'abc123', column: `ind:${ID}.sig` })
    expect(r.items[0].kind).toBe('definition')
  })
  it('CONTROL: none without a stored id', () => {
    expect('insight' in saveReceipt({ storedDoc: { meta: { name: 'x' } }, created: true, outcomes: [] })).toBe(false)
  })
})

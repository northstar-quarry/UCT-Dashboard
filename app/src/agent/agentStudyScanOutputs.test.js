// S5 §3.5: a study plan's `top` step feeds the existing `produces: SYMBOLS` / `{ from, top }` chain (charts, watchlists).
import { describe, it, expect } from 'vitest'
import { outputStepOf, symbolsFromStudy } from './capabilities/studyScan'

const PLAN = { v: 1, nodes: [
  { id: 'n1', op: 'scan.find', args: { name: 'momentum' } },
  { id: 'n2', op: 'scan.run', in: { screen: '$n1' }, args: {} },
  { id: 'n3', op: 'rank', in: { t: '$n2' }, args: { by: 'chg_pct_3m' } },
  { id: 'n4', op: 'top', in: { t: '$n3' }, args: { n: 4 } }], show: { tables: ['$n3'], summary: 'tables.v1' } }

const ok = (extra = {}) => ({ status: 'ok', notes: [], data: {
  nodes: [{ id: 'n4', status: 'ok' }], outputs: { n4: { symbols: ['AAA', 'BBB', 'CCC', 'DDD'], ref: 'rs:t:n4' } },
  answer: { text: ['Top 4: AAA, BBB, CCC, DDD.'] }, ...extra } })

describe('study ticker output', () => {
  it('names the last top step of a plan, or none', () => {
    expect(outputStepOf(PLAN)).toBe('n4')
    expect(outputStepOf({ nodes: PLAN.nodes.slice(0, 3) })).toBe(null)
  })
  it('hands the symbols over in order, with the answer as the receipt', () => {
    expect(symbolsFromStudy(ok(), 'n4')).toEqual({ symbols: ['AAA', 'BBB', 'CCC', 'DDD'], count: 4, summary: 'Top 4: AAA, BBB, CCC, DDD.' })
  })
  it('an asked step is the question, never a guessed list', () => {
    const env = ok({ answer: { ask: { text: 'Which screen do you mean: “A” or “B”?', candidates: ['A', 'B'] }, text: [] } })
    expect(() => symbolsFromStudy(env, 'n4')).toThrow('Which screen do you mean: “A” or “B”')
  })
  it('a refused step or a refused study is its own sentence', () => {
    expect(() => symbolsFromStudy({ status: 'refused', notes: ["UCT Agent can't rank by relative strength yet."] }, 'n4')).toThrow("can't rank by relative strength yet")
    const env = ok({ nodes: [{ id: 'n4', status: 'refused', detail: 'first-N needs a ranked table' }] })
    expect(() => symbolsFromStudy(env, 'n4')).toThrow('first-N needs a ranked table')
  })
  it('an empty list is empty (the consumer refuses it as empty), never padded', () => {
    const env = ok({ outputs: { n4: { symbols: [], ref: 'rs:t:n4' } } })
    expect(symbolsFromStudy(env, 'n4').symbols).toEqual([])
  })
})

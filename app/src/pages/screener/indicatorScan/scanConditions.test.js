import { describe, it, expect } from 'vitest'
import {
  newCondition, conditionProblem, toTest, fromTest, describeTest, combineRuns, changedSettings, OP_AND, OP_OR,
} from './scanConditions'
import { cleanSpecs, withColumnSettings, withConditionColumn, withoutConditionColumn, columnsRequestExtra } from './columnSpecs'
import { indicatorColumnsKey } from '../../../hooks/useIndicatorColumns'

const hit = (value, t = '2026-12-11') => ({ state: 'hit', value, t })
const miss = (value) => ({ state: 'miss', value, t: '2026-12-11' })
const ref = (reason, why = `${reason} sentence`) => ({ state: 'refused', reason, why })

describe('scan conditions: the server test shape', () => {
  it('turns each rule into the server shape and back', () => {
    const level = { ...newCondition('rsi'), kind: 'level', condition: 'cross_above', threshold: '70' }
    expect(toTest(level)).toEqual({ kind: 'level', condition: 'cross_above', threshold: 70 })
    const sig = { ...newCondition('buy'), kind: 'signal', policy: 'becomes_true' }
    expect(toTest(sig)).toEqual({ kind: 'signal', policy: 'becomes_true' })
    const cross = { ...newCondition('fast'), kind: 'cross', condition: 'above', other: 'slow' }
    expect(toTest(cross)).toEqual({ kind: 'cross', condition: 'above', other: 'slow' })
    const state = { ...newCondition('trend'), kind: 'state', equals: '-1', mode: 'enters' }
    expect(toTest(state)).toEqual({ kind: 'state', equals: -1, mode: 'enters' })
    expect(toTest(fromTest('trend', { kind: 'state', equals: -1, mode: 'enters' }))).toEqual(toTest(state))
  })

  it('refuses a row the server could not read, in words', () => {
    expect(conditionProblem({ ...newCondition('rsi'), kind: 'level', threshold: '' })).toMatch(/number/)
    expect(conditionProblem({ ...newCondition('a'), kind: 'cross', other: 'a' })).toMatch(/different/)
    expect(conditionProblem({ ...newCondition('a'), kind: 'cross', other: '' })).toMatch(/other output/)
    expect(conditionProblem({ ...newCondition('a'), kind: 'state', equals: '1.5' })).toMatch(/whole number/)
    expect(conditionProblem({ ...newCondition(''), kind: 'signal' })).toMatch(/output/)
    expect(conditionProblem({ ...newCondition('a'), kind: 'signal' })).toBeNull()
  })

  it('says the rule in words with the output labels', () => {
    const labelOf = (k) => ({ fast: 'Fast MA', slow: 'Slow MA' }[k] || k)
    expect(describeTest('fast', { kind: 'cross', condition: 'cross_above', other: 'slow' }, labelOf))
      .toBe('Fast MA crosses above Slow MA')
    expect(describeTest('rsi', { kind: 'level', condition: 'below', threshold: 30 })).toBe('rsi is below 30')
  })
})

describe('combineRuns: AND / OR, where a refusal is never a no', () => {
  const a = { results: { AAA: hit(71), BBB: hit(80), CCC: miss(20), DDD: ref('data-late'), EEE: ref('no-bars') } }
  const b = { results: { AAA: hit(1), BBB: miss(0), CCC: ref('no-value'), DDD: hit(1), EEE: miss(0) } }

  it('AND: a miss decides; else a refusal; else a hit', () => {
    const got = combineRuns([a, b], OP_AND)
    expect(got.hits.map((h) => h.sym)).toEqual(['AAA'])
    expect(got.misses).toEqual(['BBB', 'CCC', 'EEE'])
    expect(got.refused).toEqual([{ code: 'data-late', title: 'Data is late',
      symbols: [{ sym: 'DDD', why: 'data-late sentence', cond: 0 }] }])
    expect(got.counts).toEqual({ universe: 5, hits: 1, misses: 3, refused: 1 })
  })

  it('OR: a hit decides; else a refusal; else a miss', () => {
    const got = combineRuns([a, b], OP_OR)
    expect(got.hits.map((h) => h.sym)).toEqual(['AAA', 'BBB', 'DDD'])
    expect(got.misses).toEqual([])
    expect(got.refused.map((g) => [g.code, g.symbols.map((s) => s.sym)])).toEqual([
      ['no-value', ['CCC']], ['no-bars', ['EEE']],
    ])
    expect(got.counts.hits + got.counts.misses + got.counts.refused).toBe(got.counts.universe)
  })

  it('one condition: every symbol lands in exactly one of the three', () => {
    const got = combineRuns([a])
    expect(got.counts).toEqual({ universe: 5, hits: 2, misses: 1, refused: 2 })
    expect(got.hits[0]).toMatchObject({ sym: 'AAA', t: '2026-12-11', values: [71] })
  })

  it('a symbol a condition did not answer is refused by name, never a miss', () => {
    const got = combineRuns([{ results: { ZZZ: hit(1) } }, { results: {} }], OP_AND)
    expect(got.misses).toEqual([])
    expect(got.refused[0].code).toBe('not-reached')
  })
})

describe('settings and column specs', () => {
  const def = { inputs: [{ key: 'length', type: 'int', default: 14 }, { key: 'src', type: 'enum', default: 'close' }] }
  it('sends only what differs from the defaults', () => {
    expect(changedSettings(def, { length: 14, src: 'hl2' })).toEqual({ src: 'hl2' })
    expect(changedSettings(def, { length: 21, junk: 1 })).toEqual({ length: 21 })
    expect(changedSettings(def, {})).toEqual({})
  })

  it('keeps settings per column and condition columns, and drops a malformed entry', () => {
    let s = withColumnSettings(cleanSpecs(null), 'ind:u_aaaaaaaaaaaa.rsi', { length: 21 })
    s = withConditionColumn(s, { def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 }, params: { length: 21 } })
    s = withConditionColumn(s, { def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 }, params: { length: 21 } })
    expect(s.conditions).toHaveLength(1)
    const extra = columnsRequestExtra(s, ['ind:u_aaaaaaaaaaaa.rsi'])
    expect(extra.settings).toEqual({ 'ind:u_aaaaaaaaaaaa.rsi': { length: 21 } })
    expect(extra.conditions[0]).toMatchObject({ def_id: 'u_aaaaaaaaaaaa', output: 'rsi', params: { length: 21 } })
    expect(extra.conditions[0].key).toMatch(/^cond:/)
    // settings for a column no longer kept are not sent
    expect(columnsRequestExtra(s, []).settings).toBeUndefined()
    expect(withoutConditionColumn(s, s.conditions[0].key).conditions).toEqual([])
    expect(withColumnSettings(s, 'ind:u_aaaaaaaaaaaa.rsi', {}).settings).toEqual({})
    expect(cleanSpecs({ settings: { bad: { a: 1 } }, conditions: [{ key: 'nope', def_id: 'x', output: 'y', test: {} }] }))
      .toEqual({ settings: {}, conditions: [] })
  })

  it('the columns request key carries the settings, and asks for condition columns alone', () => {
    expect(indicatorColumnsKey(['ind:u_aaaaaaaaaaaa.rsi'], ['B', 'A'])).toEqual(['/api/user-definitions/columns', 'ind:u_aaaaaaaaaaaa.rsi', 'A,B'])
    const extra = { conditions: [{ key: 'cond:x', def_id: 'u_a', output: 'o', test: { kind: 'signal', policy: 'is_true' } }] }
    const k = indicatorColumnsKey([], ['A'], extra)
    expect(k).toHaveLength(4)
    expect(JSON.parse(k[3])).toEqual(extra)
    expect(indicatorColumnsKey([], ['A'], {})).toBeNull()
  })
})

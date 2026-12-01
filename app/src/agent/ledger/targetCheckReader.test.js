// M1 · FIX A (AUDIT-1 + AUDIT-2 joint requirement, 11-30): every FAIL-CLOSED path of the instant reader's per-clause items.
// checkRowTargets (targetCheck.js) takes the reader's items ONLY when they account for exactly the ops checked; anything else is
// 'rejected' and the reading is checked the OLD way — one whole-message step: a two-clause reading writing two charts is T3, and an
// instant path DECLINES (the message goes to the model). readerItems (stepTargets.js) returns null on a count it cannot align.
// Unit level: the real capability registry (registerBuiltins) and a fixture host with two charts; no panel.
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from '../builtins'
import { checkRowTargets } from './targetCheck'
import { readerItems } from './stepTargets'

registerBuiltins()

const CHARTS = [{ ref: 'c0', label: 'Chart (SPY)', symbol: 'SPY', position: 'left' }, { ref: 'c1', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'right' }]
const host = { charts: { list: () => CHARTS.map(c => ({ ...c })), read: (r) => CHARTS.find(c => c.ref === r) || null, selected: () => null } }
const M = 'switch SPY to bars and change NVDA to 1h'
const at = (words) => { const i = M.indexOf(words); return { start: i, end: i + words.length } }
const S0 = at('switch SPY to bars')
const S1 = at('change NVDA to 1h')
const fresh = () => {
  const a = { action: 'chart.setType', target: 'c0', args: { type: 'bars' } }
  const b = { action: 'chart.setTimeframe', target: 'c1', args: { timeframe: '60' } }
  return { a, b, ops: [a, b] }
}
const check = (ops, readerItemsArg, extra = {}) => checkRowTargets({ mode: 'on', steps: [] }, ops, { host, instant: true, readerItems: readerItemsArg, ...extra },
  { words: M, stepOf: () => null })
// the OLD way: the same ops, no items — one whole-message step, T3 (two charts, two clauses) → an instant path declines
const OLD = (() => { const { ops } = fresh(); return check(ops, undefined) })()

describe('the old whole check (the fallback every rejection must reach)', () => {
  it('no items: T3 card, an instant decline', () => {
    expect(OLD.reader).toBeNull()
    expect(OLD.hits.T3).toBe('card')
    expect(OLD.verdict).toEqual({ decline: 'step-target' })
  })
})

describe('honest items are used (the control)', () => {
  it('each clause its own ops → used, no T1 / T3, ok', () => {
    const { a, b, ops } = fresh()
    const r = check(ops, [{ span: S0, ops: [a] }, { span: S1, ops: [b] }])
    expect(r.reader).toBe('used')
    expect([r.hits.T1, r.hits.T3]).toEqual([null, null])
    expect(r.verdict.ok).toBe(true)
  })
})

describe('every fail-closed path → rejected, then the OLD whole check (decline under `on`)', () => {
  const expectOld = (r) => {
    expect(r.reader).toBe('rejected')
    expect(r.hits.T3).toBe('card')
    expect(r.verdict).toEqual({ decline: 'step-target' })
  }
  it('A5 / F3: a plan op covered by NO item is never left unjudged', () => {
    const { a, ops } = fresh()
    expectOld(check(ops, [{ span: S0, ops: [a] }, { span: S1, ops: [] }]))
  })
  it('A4: an item op that is NOT in the checked plan (a foreign op)', () => {
    const { a, b, ops } = fresh()
    const foreign = { action: 'chart.setTimeframe', target: 'c0', args: { timeframe: 'W' } }
    expectOld(check(ops, [{ span: S0, ops: [a, foreign] }, { span: S1, ops: [b] }]))
  })
  it('A7: one op owned by TWO items', () => {
    const { a, b, ops } = fresh()
    expectOld(check(ops, [{ span: S0, ops: [a] }, { span: S1, ops: [a, b] }]))
  })
  for (const [why, bad] of [['out of range', { start: 0, end: M.length + 5 }], ['negative start', { start: -1, end: 5 }], ['empty', { start: 4, end: 4 }],
    ['reversed', { start: 9, end: 3 }], ['non-integer', { start: 0.5, end: 6 }], ['missing', null]]) {
    it(`A6: a bad span (${why})`, () => {
      const { a, b, ops } = fresh()
      expectOld(check(ops, [{ span: bad, ops: [a] }, { span: S1, ops: [b] }]))
    })
  }
})

describe('A3: readerItems — a count it cannot align is NO items (null), and the reading is then checked the old way', () => {
  const live = CHARTS
  it('parts ≠ partOps', () => {
    const { a, b } = fresh()
    expect(readerItems(M, ['switch SPY to bars', 'change NVDA to 1h'], [[a], [b], []], { live })).toBeNull()
    expect(readerItems(M, ['switch SPY to bars', 'change NVDA to 1h'], [[a]], { live })).toBeNull()
  })
  it('parts ≠ the typed clause spans (fewer parts than clauses, every part\'s tickers in "its" span)', () => {
    const { a, b } = fresh()
    const m3 = 'switch SPY to bars, then change NVDA to 1h, then make SPY weekly'
    expect(readerItems(m3, ['switch SPY to bars', 'change NVDA to 1h'], [[a], [b]], { live })).toBeNull()
  })
  it('parts ≠ the typed clause spans (more parts than clauses)', () => {
    const { a, b } = fresh()
    expect(readerItems(M, ['switch SPY to bars', 'change NVDA to 1h', 'add rsi'], [[a], [b], []], { live })).toBeNull()
  })
  it('…and with no items the check is the old one: T3, declined', () => {
    const { a, b, ops } = fresh()
    const items = readerItems(M, ['switch SPY to bars', 'change NVDA to 1h'], [[a], [b], []], { live })
    const r = check(ops, items)
    expect(r.reader).toBeNull()
    expect(r.hits.T3).toBe('card')
    expect(r.verdict).toEqual({ decline: 'step-target' })
  })
})

// H6 — why did it fire here: rails by hand on a ten-bar chart.
import { describe, it, expect } from 'vitest'
import { explainBar, explainLines } from './whyFired.js'

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 + i }))
const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
// close > 12 && close < 15
const TREE = op('&&', op('>', close, num(12)), op('<', close, num(15)))

describe('explainBar', () => {
  it('⭐ a bar where it holds: every clause yes, with each side\'s value', () => {
    const r = explainBar(TREE, BARS, 3)                     // close 13
    expect(r.held).toBe(true)
    expect(r.consistent).toBe(true)
    const cmp = r.clauses.filter((c) => c.compare)
    expect(cmp.map((c) => [c.held, c.left.value, c.right.value])).toEqual([[true, 13, 12], [true, 13, 15]])
  })
  it('⭐ a bar where it does not: the failing clause is the one marked no, with what it needed', () => {
    const r = explainBar(TREE, BARS, 5)                     // close 15: the second clause fails
    expect(r.held).toBe(false)
    expect(r.clauses.filter((c) => c.compare).map((c) => c.held)).toEqual([true, false])
    expect(r.clauses[0]).toMatchObject({ words: 'all of', held: false })   // the and itself says no
    expect(r.consistent).toBe(true)
    const lines = explainLines(r)
    expect(lines[0]).toBe('It does not hold on this bar.')
    expect(lines.some((l) => l.includes('no:') && l.includes('below') && l.includes('15'))).toBe(true)
  })
  it('a bar before the history a clause needs: the indicator reads no there, and the line says which side was not known', () => {
    const sma = { type: 'call', name: 'sma', args: [close, num(5)] }
    const r = explainBar(op('>', close, sma), BARS, 2)       // a 5-bar average has no value on the third bar
    expect(r.held).toBe(false)                               // the engine's own value: a comparison with no value is false
    expect(r.clauses[0].right.value).toBe(null)
    expect(explainLines(r).some((l) => l.includes('not known on this bar'))).toBe(true)
  })
  it('an or holds when one side holds; a not inverts', () => {
    const r = explainBar(op('||', op('>', close, num(16)), op('!', op('>', close, num(12)))), BARS, 0)   // close 10
    expect(r.held).toBe(true)
    expect(r.consistent).toBe(true)
  })
})

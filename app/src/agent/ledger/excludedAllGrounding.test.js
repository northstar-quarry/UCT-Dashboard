// AUDIT-1 (12-02) — a SET that excludes EVERY live chart ("all charts except NVDA", NVDA the only chart) grounds to an explicit
// empty set (method 'set', ref null, excludedAll), never [] (groundSpan's "never empty" contract) and never unresolved: T1 JUDGES
// the step, so any write in it lands outside every step — a card (apply / propose), an instant reading declines. Generated over the
// set wordings × ops. Pure.
import { describe, it, expect } from 'vitest'
import { groundSpan, checkSteps } from './stepTargets'

const ONE = [{ ref: 'cN', label: 'Chart (NVDA)', symbol: 'NVDA', position: null }]
const TWO = [{ ref: 'cS', label: 'Chart (SPY)', symbol: 'SPY', position: 'left' }, { ref: 'cN', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'right' }]
const SETS = ['all charts except NVDA', 'every chart but NVDA', 'the charts other than NVDA', 'every chart except the NVDA one']
const OPS = {
  timeframe: { say: (S) => `switch ${S} to weekly`, op: (t) => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: 'W' } }) },
  scale: { say: (S) => `put ${S} on a log scale`, op: (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } }) },
  type: { say: (S) => `switch ${S} to bars`, op: (t) => ({ action: 'chart.setType', target: t, args: { type: 'bars' } }) },
}
const ROWS = Object.entries(OPS).flatMap(([k, o]) => SETS.map(s => [o.say(s), k, o]))
const whole = (m) => ({ start: 0, end: m.length })
const writtenOf = (live) => (ops) => new Set((ops || []).map(o => o.target).filter(t => live.some(c => c.ref === t)))
const check = (m, live, ops, extra = {}) => checkSteps([{ id: 's1', span: whole(m), spanSource: 'compound', ops }], { message: m, live, disposition: 'apply', ...extra }, { writtenOf: writtenOf(live) })

describe('excluded-all set grounding', () => {
  it.each(ROWS)('"%s" (%s), ONE chart (NVDA): a non-empty grounding — the empty set, judged; a write on NVDA → T1 card; instant → decline', (m, _k, o) => {
    for (const sel of [null, 'cN']) {
      const g = groundSpan(whole(m), { message: m, live: ONE, sel })
      expect(g).toHaveLength(1)
      expect(g[0]).toMatchObject({ kind: 'chart', ref: null, method: 'set', excludedAll: true })
      const r = check(m, ONE, [o.op('cN')], { sel })
      expect(r.hits.T1).toBe('card')
      expect(r.verdict.card).toBeTruthy()
      expect(check(m, ONE, [o.op('cN')], { sel, disposition: 'propose' }).verdict.card).toBeTruthy()
      expect(check(m, ONE, [o.op('cN')], { sel, instant: true }).verdict).toEqual({ decline: 'step-target' })
    }
  })
  it.each(ROWS)('"%s" (%s), SPY + NVDA: the set is SPY, as before — SPY ok, NVDA a card', (m, _k, o) => {
    expect(groundSpan(whole(m), { message: m, live: TWO }).map(t => `${t.method}:${t.ref}`)).toEqual(['set:cS'])
    expect(check(m, TWO, [o.op('cS')]).verdict.ok).toBe(true)
    expect(check(m, TWO, [o.op('cN')]).hits.T1).toBe('card')
  })
})

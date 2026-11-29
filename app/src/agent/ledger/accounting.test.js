// M1 PR3 — the accounting rules on hand-built rows (the generated shapes are in accountingShapes.test.jsx).
import { describe, it, expect } from 'vitest'
import { settle, isDone, canRun, finalize, accountingBlock, remainderOf, countsOf, finalOf, dataStepOutcome, runDataStep } from './accounting.js'
import { accountingView } from './accountingView.js'

const span = (text, words) => { const start = text.indexOf(words); return { start, end: start + words.length } }
const step = (id, sp, kinds, extra = {}) => ({ id, kind: 'write', span: sp, spanSource: 'compound', actions: [], targets: [], depends_on: [], status: 'running', outcome: kinds ? { kinds } : undefined, ...extra })
const row = (steps) => ({ v: 1, id: 't1', mode: 'on', entry: 'send', steps, remainder: [] })

describe('settle — kinds → one outcome (worst wins)', () => {
  it('applied → done/applied; applied + refused → refused', () => {
    expect(settle(['applied'])).toMatchObject({ outcome: 'done', cause: 'applied' })
    expect(settle(['applied', 'refused'])).toMatchObject({ outcome: 'refused', cause: 'rail' })
  })
  it('S2: applied-unsaved is done with saved:false, and isDone is false', () => {
    const o = settle(['applied-unsaved'])
    expect(o).toMatchObject({ outcome: 'done', saved: false })
    expect(isDone({ outcome: o })).toBe(false)
  })
  it('the deferred-drop kind (partial) speaks only for its own dropped step, never for the step it was recorded beside', () => {
    expect(settle(['applied', 'partial']).outcome).toBe('done')
    expect(settle(['partial'])).toBe(null)
  })
  it('a loop stop kind never speaks for the step that ran', () => {
    expect(settle(['applied', 'followups-stopped'])).toMatchObject({ outcome: 'done' })
    expect(settle(['split-stopped'])).toBe(null)
  })
  it('an unmapped kind is never guessed', () => {
    expect(settle(['no-such-kind'])).toBe(null)
  })
})

describe('canRun — the dependency stop', () => {
  const t = 'add RSI to NVDA, then make it green'
  it('a consumer whose producer was refused does not run', () => {
    const r = row([step('s1', span(t, 'add RSI to NVDA'), null, { outcome: { outcome: 'refused', cause: 'rail' } }),
      step('s2', span(t, 'make it green'), null, { depends_on: [{ step: 's1', field: 'indicator' }] })])
    expect(canRun(r, 's2')).toEqual({ ok: false, because: { dep: 's1', depOutcome: 'refused', depCause: 'rail' } })
  })
  it('S2: a producer on screen but NOT saved stops its consumer', () => {
    const r = row([step('s1', null, null, { outcome: { outcome: 'done', cause: 'applied', saved: false } }), step('s2', null, null, { depends_on: [{ step: 's1', field: 'done' }] })])
    expect(canRun(r, 's2').ok).toBe(false)
  })
  it('a done producer lets its consumer run; a step with no dependency is never judged', () => {
    const r = row([step('s1', null, null, { outcome: { outcome: 'done', cause: 'applied' } }), step('s2', null, null, { depends_on: [{ step: 's1', field: 'chart' }] }), step('s3', null, null)])
    expect(canRun(r, 's2')).toEqual({ ok: true })
    expect(canRun(r, 's3')).toEqual({ ok: true })
  })
  it('a result with 0 rows stops its top-N consumer', () => {
    const r = row([step('s1', null, null, { kind: 'read', outcome: { outcome: 'done', cause: 'answered' }, output: { type: 'tickerList', ref: 'rs:t1:s1', rowCount: 0 } }),
      step('s2', null, null, { kind: 'compute', depends_on: [{ step: 's1', field: 'result', projection: { top: 4 } }] })])
    expect(canRun(r, 's2')).toEqual({ ok: false, because: { dep: 's1', depOutcome: 'done', depCause: 'answered' } })
  })
  it('a dependency the row does not hold is a stop', () => {
    expect(canRun(row([step('s2', null, null, { depends_on: [{ step: 's9', field: 'done' }] })]), 's2').ok).toBe(false)
  })
})

describe('finalize — every step terminal, none silent', () => {
  it('a step nothing was recorded for is unsupported/not-acted-on, or refused/stopped after a loop stop', () => {
    const a = finalize(row([step('s1', null, ['applied']), step('s2', null, [])]))
    expect(a.steps[1].outcome).toMatchObject({ outcome: 'unsupported', cause: 'not-acted-on' })
    const b = finalize(row([step('s1', null, ['failed', 'compound-stopped']), step('s2', null, [])]))
    expect(b.steps[1].outcome).toMatchObject({ outcome: 'refused', cause: 'stopped' })
    expect(b.steps.every(s => s.status === 'terminal')).toBe(true)
  })
  it('an asked step stays waiting', () => {
    expect(finalize(row([step('s1', null, ['proposed'])])).steps[0].status).toBe('waiting')
  })
})

describe('the block and its words (S2, M1-D12)', () => {
  const t = 'make NVDA weekly and add RSI to AAPL'
  it('one done step: no block (its receipt says it)', () => {
    expect(accountingBlock(finalize(row([step('s1', { start: 0, end: t.length }, ['applied'])])), t)).toBe(null)
  })
  it('two done steps: "All 2 steps done." and a done line each', () => {
    const r = finalize(row([step('s1', span(t, 'make NVDA weekly'), ['applied']), step('s2', span(t, 'add RSI to AAPL'), ['applied'])]))
    const v = accountingView(accountingBlock(r, t), t, r)
    expect(v.summary).toBe('All 2 steps done.')
    expect(v.lines).toEqual(['Done: “make NVDA weekly”.', 'Done: “add RSI to AAPL”.'])
  })
  it('S2: an unsaved step is said as NOT saved and the summary never says all done', () => {
    const r = finalize(row([step('s1', span(t, 'make NVDA weekly'), ['applied']), step('s2', span(t, 'add RSI to AAPL'), ['applied-unsaved'])]))
    const b = accountingBlock(r, t)
    expect(b.counts).toMatchObject({ done: 1, unsaved: 1 })
    expect(b.final).toBe('partial')
    const v = accountingView(b, t, r)
    expect(v.summary).toBe('1 of 2 steps done, 1 on screen but NOT saved.')
    expect(v.lines[1]).toBe('On screen, NOT saved: “add RSI to AAPL”.')
    expect(v.text).not.toMatch(/All \d+ steps done/)
    expect(finalOf(r)).toBe('partial')
    expect(countsOf(r).done).toBe(1)
  })
  it('a single unsaved step still gets a block (not done)', () => {
    const r = finalize(row([step('s1', { start: 0, end: t.length }, ['applied-unsaved'])]))
    expect(accountingView(accountingBlock(r, t), t, r).summary).toBe('0 of 1 step done, 1 on screen but NOT saved.')
  })
  it('the dependency template names the producer by its words', () => {
    const t2 = 'add RSI to NVDA, then make it green'
    const r = row([step('s1', span(t2, 'add RSI to NVDA'), ['failed']), step('s2', span(t2, 'make it green'), null, { depends_on: [{ step: 's1', field: 'indicator' }] })])
    finalize(r)
    const c = canRun(r, 's2')
    r.steps[1].outcome = { outcome: 'refused', cause: 'dependency', kinds: [], dep: c.because.dep }
    finalize(r)
    const v = accountingView(accountingBlock(r, t2), t2, r)
    expect(v.lines[1]).toBe('Not done: “make it green” — it needed “add RSI to NVDA”, which didn’t go through.')
  })
})

describe('the abandoned cause (PR1 rev 6: the panel unmounted mid-request)', () => {
  it('is said as not finished, never done, and counted as not done', () => {
    const t = 'make NVDA weekly and add RSI to AAPL'
    const r = finalize(row([step('s1', span(t, 'make NVDA weekly'), ['applied']), step('s2', span(t, 'add RSI to AAPL'), null, { outcome: { outcome: 'refused', cause: 'abandoned', kinds: [] } })]))
    const v = accountingView(accountingBlock(r, t), t, r)
    expect(v.lines[1]).toBe('Not finished: “add RSI to AAPL” — the panel closed before it ran.')
    expect(v.summary).toBe('1 of 2 steps done, 1 not done.')
  })
})

describe('remainder — report-only, filler-free', () => {
  it('the joiners between clauses are never named', () => {
    const t = 'make NVDA weekly, and then add RSI to AAPL; please'
    const r = row([step('s1', span(t, 'make NVDA weekly'), null), step('s2', span(t, 'add RSI to AAPL'), null)])
    expect(remainderOf(r, t)).toEqual([])
  })
  it('a dropped clause is named', () => {
    const t = 'make NVDA weekly and email me the chart'
    const r = row([step('s1', span(t, 'make NVDA weekly'), null)])
    expect(remainderOf(r, t)).toEqual([span(t, 'email me the chart')])
  })
  it('a step without a span gives no remainder (cannot be told apart)', () => {
    expect(remainderOf(row([step('s1', null, null)]), 'x y z')).toEqual([])
  })
})

describe('data steps (fake provider, §1.6)', () => {
  const env = (o = {}) => ({ source: 'fake', as_of: null, fetched_at: '2026-11-28T00:00:00Z', freshness: 'delayed', stale: false, status: 'ok', coverage: null, rowCount: 0, handle: 'h', checks: {}, ...o })
  it('a refused read is unsupported/data-unavailable; a thrown read too', async () => {
    expect(dataStepOutcome({ handle: null, envelope: env({ status: 'refused' }), refusal: 'no' })).toMatchObject({ outcome: 'unsupported', cause: 'data-unavailable' })
    const s = { id: 's1', kind: 'read', depends_on: [] }
    await runDataStep(s, { kind: 'scan.run', stepKind: 'read', read: async () => { throw new Error('x') } }, {}, {})
    expect(s.outcome).toMatchObject({ outcome: 'unsupported', cause: 'data-unavailable' })
  })
  it('a partial read is done and labelled', () => {
    expect(dataStepOutcome({ handle: { type: 'table', ref: 'rs:t:s1', rowCount: 3 }, envelope: env({ status: 'partial' }) })).toMatchObject({ outcome: 'done', label: 'partial' })
  })
})

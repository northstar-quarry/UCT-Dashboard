// M1 PR1 — the ledger module: the frozen NOOP (S1), the flag (S9), rows and their census, step tags across clones (S7),
// the closed schemas, the content-free statistics and the conversation switch.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NOOP, ledgerFor, ledgerEntry, ledgerCensus, _resetLedger, sigOf, _wordsOf, registerAccounting, registerVerifier } from './ledger'
import { _setLedgerTestMode, ledgerMode, LEDGER_KEY, ACCEPTED_MODES } from './flag'
import { LEDGER_METHODS, STEP_TAG, projectDescribeForModel } from './types'
import { OUTCOME_MAP } from './outcomes'
import { statsOf } from './stats'
import { schemaProblems } from './validate'
import { compoundSeeds, followUpSeeds } from './seeds'

// A row's own random ids (`r-<uuid>`, `<uuid>`) can contain digit runs like "182". Leak checks look at the row's JSON with
// every id-shaped string masked, so a random id can't fail them while a real value anywhere else still does (pinned below).
const ID_SHAPED = /^(?:[a-z]+-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// ⛔ (2026-12-03, every master deploy gate red) THE ROW'S WALL-CLOCK STAMP (`at`, Date.now()) IS MASKED TOO: from
// at=1796318285117 (12-03 17:18Z) the stamp held the digits '182' and the leak check below matched its own clock: a
// ~1% chance on any run (a test that reads the wall clock is a function of the hour). A stamp is no member value.
const leakText = (row) => JSON.stringify(row, (k, v) => (k === 'at' && typeof v === 'number' ? '<at>' : typeof v === 'string' && ID_SHAPED.test(v) ? '<id>' : v))

describe('leakText: random ids are masked, real values are not', () => {
  it('masks the wall-clock stamp that happens to contain "182"', () => {
    const row = { v: 1, at: 1796318285117, steps: [] }
    expect(JSON.stringify(row)).toMatch(/182/)
    expect(leakText(row)).not.toMatch(/NVDA|182|xxxx/)
  })
  it('masks a prefixed or bare id that happens to contain "182"', () => {
    const row = { v: 1, id: 'r-18218218-1821-4182-8182-182182182182', steps: [{ id: '18218218-1821-4182-8182-182182182182' }] }
    expect(JSON.stringify(row)).toMatch(/182/)
    expect(leakText(row)).not.toMatch(/NVDA|182|xxxx/)
  })
  it('CONTROL: "182" or a ticker in any non-id field is still caught', () => {
    expect(leakText({ id: 'r-00000000-0000-4000-8000-000000000000', note: 'NVDA 182.40' })).toMatch(/NVDA|182/)
    expect(leakText({ id: 'r-00000000-0000-4000-8000-000000000000', steps: [{ late: 182.4 }] })).toMatch(/182/)
    expect(leakText({ id: 'x182' })).toMatch(/182/)   // not id-shaped: never masked
  })
})
import { planCompound, stepSpan } from '../compound'
import { turnStart, turnEnd, _resetTurns } from '../trace'
import * as client from '../agentClient'

const L = () => ledgerFor(null)
// (follow-up: deterministic) no accounting / verifier a test (or another PR's module) registered survives into the next test
beforeEach(() => { registerAccounting(null); registerVerifier(null); _resetLedger(); _setLedgerTestMode(null); _resetTurns(); client._resetAgentConfig(); try { localStorage.clear() } catch { /* */ } })

describe('S1 — the NOOP', () => {
  it('is frozen, carries every method, and returns undefined for garbage without touching it', () => {
    expect(Object.isFrozen(NOOP)).toBe(true)
    expect(NOOP.mode).toBe('off')
    expect(NOOP.on).toBe(false)
    for (const m of LEDGER_METHODS) expect(typeof NOOP[m]).toBe('function')
    const garbage = [undefined, null, 0, NaN, '', 'x', [1, { a: 1 }], { role: 'agent', ops: [{ action: 'x' }] }, () => 1, Symbol('s'), new Map([[1, 2]])]
    for (const m of LEDGER_METHODS) {
      for (const g of garbage) {
        const before = typeof g === 'object' && g ? JSON.stringify(g instanceof Map ? [...g] : g) : null
        const syms = g && typeof g === 'object' ? Object.getOwnPropertySymbols(g).length : 0
        expect(NOOP[m](g, g, g)).toBeUndefined()
        if (before != null) expect(JSON.stringify(g instanceof Map ? [...g] : g)).toBe(before)
        if (g && typeof g === 'object') expect(Object.getOwnPropertySymbols(g).length).toBe(syms)
      }
    }
    expect(() => { NOOP.open = () => 1 }).toThrow()
  })
  it('off (the default) is the NOOP: nothing tagged, no row, no orphan counted', () => {
    expect(ledgerMode()).toBe('off')
    expect(L()).toBe(NOOP)
    const op = { action: 'chart.setTimeframe', target: 'c', args: {} }
    L().open('send', 'make it weekly'); L().tag([op], null); L().onPush({ role: 'agent' }); L().onRecord({ outcomeData: { kind: 'applied' } }); L().close()
    expect(Object.getOwnPropertySymbols(op)).toEqual([])
    const c = ledgerCensus()
    expect(c.rows).toEqual([]); expect(c.orphans).toBe(0)
  })
  it('ledgerEntry off is the very function: same value, no row', () => {
    const fn = vi.fn((a) => a * 2)
    expect(ledgerEntry('door', fn)(21)).toBe(42)
    expect(ledgerEntry('dismiss', () => 'x', { voidReturn: true })()).toBeUndefined()
    expect(ledgerEntry('dismiss', fn, { busy: () => true })(1)).toBeUndefined()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(ledgerCensus().rows).toEqual([])
  })
})

describe('S9 / ON-2 — the flag: off / shadow / on, the lower side wins, read per request', () => {
  it('on needs BOTH sides: the browser key alone, or with a server that said shadow or nothing, is never on', async () => {
    expect(ACCEPTED_MODES).toEqual(['off', 'shadow', 'on'])
    localStorage.setItem(LEDGER_KEY, 'on'); expect(ledgerMode()).toBe('off')          // no config answer (a member: absent)
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
    await client.loadAgentConfig(); expect(ledgerMode()).toBe('off')                    // the server never said ledger
    client._resetAgentConfig()
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ledger: 'shadow' }), { status: 200 }))
    await client.loadAgentConfig(); expect(ledgerMode()).toBe('shadow')                 // capped by the server
    client._resetAgentConfig()
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ledger: 'on' }), { status: 200 }))
    await client.loadAgentConfig(); expect(ledgerMode()).toBe('on')                     // the armed admin only
    localStorage.setItem(LEDGER_KEY, 'ON'); expect(ledgerMode()).toBe('on')             // the key is read case-blind
    localStorage.setItem(LEDGER_KEY, 'enforce'); expect(ledgerMode()).toBe('off')       // an unknown key is off
    _setLedgerTestMode('bogus'); expect(ledgerMode()).toBe('off')                       // the seam is capped too
  })
  it('min(browser, server): the browser key alone is off until the server says shadow', async () => {
    localStorage.setItem(LEDGER_KEY, 'shadow')
    expect(ledgerMode()).toBe('off')                       // no config answer = off
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ledger: 'shadow' }), { status: 200 }))
    await client.loadAgentConfig()
    expect(ledgerMode()).toBe('shadow')
    localStorage.removeItem(LEDGER_KEY)
    expect(ledgerMode()).toBe('off')                       // the browser side lowers it, at the next read
    client._resetAgentConfig()
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ledger: 'on' }), { status: 200 }))
    await client.loadAgentConfig()
    localStorage.setItem(LEDGER_KEY, 'shadow')
    expect(ledgerMode()).toBe('shadow')                    // ON-2: a server 'on' with a browser 'shadow' is shadow (min)
  })
  it('the mode is decided once at open: a key change mid-request does not change the open row', () => {
    _setLedgerTestMode('shadow')
    L().open('send', 'add rsi')
    _setLedgerTestMode('off')
    L().onRecord({ outcomeData: { kind: 'applied' }, telemetry: { path: 'fast' } })
    const r = L().close()
    expect(r.mode).toBe('shadow'); expect(r.steps[0].outcome.outcome).toBe('done')
    expect(ledgerFor(null)).toBe(ledgerFor(null))
    L().open('send', 'next')                               // off at the next open: the held rows are dropped
    expect(ledgerCensus().rows).toEqual([])
    expect(ledgerFor(null)).toBe(NOOP)
  })
})

describe('rows (shadow)', () => {
  beforeEach(() => _setLedgerTestMode('shadow'))
  it('one row per member action; the row id is the open turn; words never leave memory', () => {
    turnStart('send')
    L().open('send', 'switch NVDA to weekly')
    L().onPush({ role: 'member' }); L().onPush({ role: 'receipt' })
    L().onRecord({ outcomeData: { kind: 'applied', actions: ['chart.setTimeframe'] }, telemetry: { path: 'fast' } })
    const r = L().close()
    turnEnd()
    expect(r.id).toMatch(/^t-/)
    expect(r.closed).toBe(true)
    expect(r.steps).toHaveLength(1)
    expect(r.steps[0]).toMatchObject({ spanSource: 'whole', span: { start: 0, end: 21 }, status: 'terminal', outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } })
    expect(r.paths).toEqual(['fast'])
    expect(r.final).toEqual({ outcome: 'done', counts: { done: 1, asked: 0, refused: 0, unsupported: 0 } })
    expect(JSON.stringify(r)).not.toMatch(/NVDA|weekly/)
    expect(schemaProblems(r)).toEqual([])
    expect(_wordsOf(r.id)).toBe('switch NVDA to weekly')
  })
  it('a push or record with no row open is an orphan (the census requires 0)', () => {
    L().onPush({ role: 'refusal' }); L().onRecord({ outcomeData: { kind: 'failed' } })
    expect(ledgerCensus().orphans).toBe(2)
    expect(ledgerCensus().orphanKinds).toEqual({ 'push:refusal': 1, 'record:failed': 1 })
  })
  it('nesting: an entry inside an entry is one row', () => {
    const inner = () => { L().open('send', 'yes'); L().onRecord({ outcomeData: { kind: 'clarify-referent' } }); L().close() }
    ledgerEntry('choice', () => { L().onPush({ role: 'member' }); inner(); L().onPush({ role: 'question' }) })()
    const rows = ledgerCensus().rows
    expect(rows).toHaveLength(1)
    expect(rows[0].entry).toBe('choice')
    expect(rows[0].census.pushes).toEqual({ member: 1, question: 1 })
    expect(rows[0].steps[0]).toMatchObject({ spanSource: 'click', span: null, status: 'waiting', outcome: { outcome: 'asked' } })
  })
  it('an async entry closes when it settles', async () => {
    await ledgerEntry('dismiss', async () => { await null; L().onRecord({ outcomeData: { kind: 'dismissed' } }) }, { voidReturn: false })()
    expect(ledgerCensus().rows[0]).toMatchObject({ entry: 'dismiss', closed: true, steps: [{ outcome: { outcome: 'refused', cause: 'member-cancelled' } }] })
  })
  it('busy: a dropped message is one closed refused/busy row; an empty one is none', () => {
    L().busy('send', '')
    expect(ledgerCensus().rows).toEqual([])
    L().open('send', 'first')
    L().busy('send', 'second')
    L().close()
    const [busy, first] = [ledgerCensus().rows.find(r => r.entry === 'busy'), ledgerCensus().rows.find(r => r.entry === 'send')]
    expect(busy).toMatchObject({ closed: true, steps: [{ kind: 'control', outcome: { outcome: 'refused', cause: 'busy' } }] })
    expect(first.closed).toBe(true)
  })
  it('compound steps: seeded with their own offsets; the loop enters each; the not-started ones are refused/stopped', () => {
    const text = 'add rsi to SPY, then make it weekly, then add the 50 sma'
    L().open('send', text)
    const ids = L().seed([{ kind: 'write', span: { start: 0, end: 14 }, spanSource: 'compound' }, { kind: 'write', span: { start: 21, end: 35 }, spanSource: 'compound' }, { kind: 'write', span: { start: 42, end: 56 }, spanSource: 'compound' }])
    expect(ids).toEqual(['s1', 's2', 's3'])
    L().enter('s1'); L().onRecord({ outcomeData: { kind: 'applied' } })
    L().enter('s2'); L().onRecord({ outcomeData: { kind: 'proposed' } }); L().onRecord({ outcomeData: { kind: 'compound-stopped' } })
    const r = L().close()
    expect(r.steps.map(s => [s.outcome?.outcome, s.outcome?.cause, s.status])).toEqual([['done', 'applied', 'terminal'], ['asked', 'card', 'waiting'], ['refused', 'stopped', 'terminal']])
    expect(r.final.outcome).toBe('partial')
    expect(schemaProblems(r)).toEqual([])
  })
  it('a span that does not fit the words becomes the whole message, derived; a null span is the whole message', () => {
    L().open('send', 'short')
    L().seed([{ kind: 'write', span: { start: 0, end: 99 }, spanSource: 'compound' }, { kind: 'write', span: null, spanSource: 'rewrite' }])
    const r = L().close()
    expect(r.steps.map(s => [s.spanSource, s.span])).toEqual([['derived', { start: 0, end: 5 }], ['rewrite', { start: 0, end: 5 }]])
  })
  it('an Apply resumes the row whose card waited: resumes + the waiting step settles', () => {
    L().open('send', 'replace the board')
    const op = { action: 'chartGrid.set', target: 'workspace', args: { symbols: ['A'] } }
    L().tag([op], null)
    L().onRecord({ outcomeData: { kind: 'proposed' } })
    const a = L().close()
    expect(a.steps[0].status).toBe('waiting')
    L().open('approve', null)
    L().tag([op], null); L().onPath('approved', [op])
    L().onRecord({ outcomeData: { kind: 'applied' }, telemetry: { path: 'approved' } })
    const b = L().close()
    expect(b.resumes).toEqual({ row: a.id, steps: ['s1'] })
    expect(b.steps[0]).toMatchObject({ spanSource: 'click', outcome: { outcome: 'done' } })
    expect(ledgerCensus().rows.find(r => r.id === a.id).steps[0].status).toBe('terminal')
  })
  it('late events append to their own row (census.late) and never open one', async () => {
    L().open('send', 'weekly')
    const id = L().rowId()
    L().onRecord({ outcomeData: { kind: 'applied' } })
    L().close()
    L().open('send', 'another request')
    L().late(id, { kind: 'save-late', ok: false })
    L().onPush({ role: 'refusal' })                       // the same tick: the late row's
    await null
    L().onPush({ role: 'agent' })                         // next tick: the open row's
    L().close()
    const rows = ledgerCensus().rows
    const first = rows.find(r => r.id === id)
    expect(first.census.late).toBe(1)
    expect(first.census.pushes).toEqual({ refusal: 1 })
    expect(first.steps[0].saved).toBe(false)
    expect(rows).toHaveLength(2)
    expect(ledgerCensus().orphans).toBe(0)
  })
  it('clear (a conversation switch) drops the rows and their words', () => {
    L().open('send', 'a'); const id = L().rowId(); L().close()
    L().clear()
    expect(ledgerCensus().rows).toEqual([]); expect(_wordsOf(id)).toBeNull()
  })
  it('follow-up (AUDIT 2b): an async tail after the row closed is that row\u2019s LATE event, never an orphan — until the next row', () => {
    L().open('dismiss', null)
    L().onRecord({ outcomeData: { kind: 'dismissed' } })
    const a = L().close()
    L().onPush({ role: 'outcome' })                          // dismiss's un-awaited read-back of a step plan, after close
    let c = ledgerCensus()
    expect(c.orphans).toBe(0)
    const ra = c.rows.find(r => r.id === a.id)
    expect(ra.census.late).toBe(1)
    expect(ra.census.pushes).toEqual({ outcome: 1 })
    L().open('send', 'next request')                       // the next row ends the tail
    L().onPush({ role: 'agent' })
    const b = L().close()
    c = ledgerCensus()
    expect(c.rows.find(r => r.id === a.id).census.late).toBe(1)
    expect(c.rows.find(r => r.id === b.id).census.pushes).toEqual({ agent: 1 })
    for (const r of c.rows) expect(schemaProblems(r)).toEqual([])
  })
  it('follow-up (AUDIT CHANGES): the tail is bound to the closed row\u2019s own turn — another turn stays an ORPHAN', () => {
    turnStart('click')
    L().open('approve', null)
    L().onRecord({ outcomeData: { kind: 'applied' } })
    const a = L().close()
    L().onPush({ role: 'outcome' })                          // the same turn (its read-back): late on that row
    turnEnd()
    turnStart('send')                                        // ANOTHER request's turn, no row of this owner open
    L().onPush({ role: 'agent' })                            // → an orphan, never a silent late event of row a
    turnEnd()
    const c = ledgerCensus()
    expect(c.rows.find(r => r.id === a.id).census.late).toBe(1)
    expect(c.rows.find(r => r.id === a.id).census.pushes).toEqual({ outcome: 1 })
    expect(c.orphans).toBe(1)
    expect(c.orphanKinds).toEqual({ 'push:agent': 1 })
  })
  it('follow-up (AUDIT CHANGES): a turn-less row (dismiss) takes a turn-less tail only within TAIL_MS of its close', async () => {
    const { TAIL_MS } = await import('./ledger')
    expect(TAIL_MS).toBeLessThanOrEqual(2000)
    const t0 = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0)
    L().open('dismiss', null); L().onRecord({ outcomeData: { kind: 'dismissed' } })
    const a = L().close()
    clock.mockReturnValue(t0 + TAIL_MS - 1)
    L().onPush({ role: 'outcome' })                          // the read-back: late
    clock.mockReturnValue(t0 + TAIL_MS + 60_000)
    L().onPush({ role: 'agent' })                            // an idle panel a minute later: an orphan
    clock.mockRestore()
    const c = ledgerCensus()
    expect(c.rows.find(r => r.id === a.id).census.late).toBe(1)
    expect(c.orphans).toBe(1)
  })
  it('follow-up (AUDIT CHANGES): a late event never flips a done step — only a real fault does', () => {
    turnStart('send')
    L().open('send', 'make it weekly')
    L().onRecord({ outcomeData: { kind: 'applied' } })
    const a = L().close()
    L().onPush({ role: 'refusal' })                          // late: counted, the outcome stands
    L().onRecord({ outcomeData: { kind: 'refused' } })
    L().onRecord({ outcomeData: { kind: 'proposed' } })
    let s1 = ledgerCensus().rows.find(r => r.id === a.id).steps[0]
    expect(s1.outcome).toMatchObject({ outcome: 'done', cause: 'applied' })
    L().onRecord({ outcomeData: { kind: 'failed' } })         // a real fault (the chart faulted after the change)
    s1 = ledgerCensus().rows.find(r => r.id === a.id).steps[0]
    expect(s1.outcome).toMatchObject({ outcome: 'refused', cause: 'failed' })
    turnEnd()
  })
  it('assign (PR3) only moves a step toward not-done (AUDIT rev 2)', () => {
    L().open('send', 'a, b, c, d, e')
    L().seed(['s1', 's2', 's3', 's4', 's5'].map(() => ({ kind: 'write', span: null, spanSource: 'derived' })))
    L().enter('s1'); L().onRecord({ outcomeData: { kind: 'refused' } })
    L().enter('s2'); L().onRecord({ outcomeData: { kind: 'failed' } })
    L().enter('s3'); L().onRecord({ outcomeData: { kind: 'noop' } })
    L().enter('s4'); L().onRecord({ outcomeData: { kind: 'applied' } })
    L().enter(null)
    for (const s of ['s1', 's2']) for (const k of ['step-noop', 'step-waits-card', 'applied', 'noop', 'too-many-parts']) L().assign(s, k)
    L().assign('s3', 'step-noop')                       // its own evidence is a recorded noop: allowed (stays done)
    L().assign('s4', 'step-noop')                       // applied is not a noop: refused
    L().assign('s4', 'dependency-stopped')              // toward not-done: allowed
    L().assign('s5', 'step-waits-card')                 // no evidence of its own: the assigned outcome
    const r = L().close()
    expect(r.steps.map(s => [s.id, s.outcome?.outcome, s.outcome?.cause])).toEqual([
      ['s1', 'refused', 'rail'], ['s2', 'refused', 'failed'], ['s3', 'done', 'noop'], ['s4', 'refused', 'dependency'], ['s5', 'asked', 'card']])
  })
  it('rev 5 (worker B): follow-up siblings depend on each other by index within one seed call; the DepRef stays closed', () => {
    L().open('send', 'save it, add it to both charts')
    L().tag([{ action: 'indicator.saveDraft', target: 'd1', args: {} }], null)
    const ids = L().seed(followUpSeeds([{ action: 'indicator.add' }, { action: 'indicator.add' }, { action: 'indicatorStyle.set' }], {
      dependsOn: (i) => (i === 2 ? [{ sibling: 0, field: 'indicator' }, { sibling: 2, field: 'done' }, { sibling: 9, field: 'done' }] : i === 1 ? [{ step: 's1', field: 'done' }] : []) }))
    const r = L().close()
    expect(ids).toEqual(['s2', 's3', 's4'])
    expect(r.steps.find(s => s.id === 's4').depends_on).toEqual([{ step: 's2', field: 'indicator' }])   // itself / out of range dropped
    expect(r.steps.find(s => s.id === 's3').depends_on).toEqual([{ step: 's1', field: 'done' }])
    expect(schemaProblems(r)).toEqual([])
  })
  it('taken-back (worker C): a step that ran and was taken back ends refused/taken-back, never done', () => {
    L().open('send', 'change SPY to 1h and then change it to QQQZ')
    L().seed([{ kind: 'write', span: null, spanSource: 'rewrite' }, { kind: 'write', span: null, spanSource: 'rewrite' }])
    L().enter('s1'); L().onRecord({ outcomeData: { kind: 'applied' } })
    L().enter('s2'); L().onRecord({ outcomeData: { kind: 'refused' } })
    L().assign('s1', 'taken-back')
    const r = L().close()
    expect(r.steps[0].outcome).toMatchObject({ outcome: 'refused', cause: 'taken-back' })
    expect(schemaProblems(r)).toEqual([])
    expect(schemaProblems(statsOf(r), 'stats')).toEqual([])
  })
  it('note() takes the closed NOTE_KINDS enum only (P3)', () => {
    L().open('send', 'x')
    L().note('too-many-parts'); L().note('applied'); L().note('add rsi to NVDA')
    const r = L().close()
    expect(r.steps[0].outcome).toEqual({ outcome: 'refused', cause: 'limit', kinds: ['too-many-parts'] })
  })
  it("IC-5: a child step inherits its parent's span", () => {
    L().open('send', 'run my study, then chart it')
    const [p] = L().seed([{ kind: 'read', span: { start: 0, end: 12 }, spanSource: 'compound' }])
    L().seed([{ kind: 'compute', span: null, spanSource: 'plan', parent: p }, { kind: 'compute', span: null, spanSource: 'plan', parent: 'nope' }])
    const r = L().close()
    expect(r.steps[1]).toMatchObject({ parent: 's1', span: { start: 0, end: 12 }, spanSource: 'plan' })
    expect(r.steps[2].parent).toBeUndefined()
    expect(schemaProblems(r)).toEqual([])
  })
  it('rev 3: annotate keeps targets and verify content-free; a registered verifier’s results land on the steps', async () => {
    const { registerVerifier } = await import('./ledger')
    L().open('send', 'make the NVDA chart weekly')
    L().onRecord({ outcomeData: { kind: 'applied' } })
    L().annotate('s1', { targets: [{ kind: 'chart', ref: 'c0', method: 'named', quote: { start: 9, end: 13 }, text: 'NVDA' }, { kind: 'chart', ref: 'NVDA chart!', method: 'named' }, { kind: 'x', ref: 'c1', method: 'named' }] })
    registerVerifier({ verify: () => [{ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes', data: { source: 'quotes', rows: [182.4] } }] })
    expect(L().verify({})).toBeNull()                    // a plain answer: recorded now, no Promise (no tick, P1 in shadow)
    L().assign('s1', 'verify-mismatch')
    const r = L().close()
    registerVerifier(null)
    expect(r.steps[0].targets).toEqual([{ kind: 'chart', ref: 'c0', method: 'named' }])
    expect(r.steps[0].verify).toEqual({ checked: true, inPlace: false, onTarget: true, saved: 'yes' })
    expect(r.steps[0].outcome).toMatchObject({ outcome: 'refused', cause: 'verify-mismatch' })
    expect(schemaProblems(r)).toEqual([])
    const st = statsOf(r, { visibleMs: 40, verifiedMs: 95 })
    expect(st.verify).toEqual({ verified: 0, mismatch: 1, superseded: 0, unverifiable: 0, not_saved: 0, visible_ms: 40, verified_ms: 95 })
    expect(schemaProblems(st, 'stats')).toEqual([])
    expect(leakText(r) + leakText(st)).not.toMatch(/NVDA|182|quotes/)
  })
  it('rev 3 (AUDIT): annotate keeps only listed keys and closed values; garbage is dropped and counted', () => {
    L().open('send', 'x'); L().onRecord({ outcomeData: { kind: 'applied' } })
    const long = 'x'.repeat(500)
    // (follow-up) a DELTA around exactly these calls, taken before close() (where a registered extension could run): nothing
    // an earlier test left running can count into it
    const d0 = ledgerCensus().annotateDropped
    L().annotate('s1', { targets: [{ kind: 'chart', ref: 'NVDA', method: 'named' }, { kind: 'chart', ref: long, method: 'named' }, { kind: 'chart', ref: { a: 1 }, method: 'named' },
      { kind: 'chart', ref: 7, method: 'named' }, { kind: 'chart', ref: 'c0', method: 'named', quote: 'NVDA 182.40' }, 'junk'], note: 'buy NVDA', nested: { a: { b: 1 } } })
    L().annotate('s1', { verify: { checked: true, inPlace: true, onTarget: true, saved: 'yes', supersededBy: 'NVDA', late: 182.4, data: { x: 1 } } })
    L().annotate('s1', { verify: { checked: 'yes', inPlace: true, onTarget: true, saved: 'yes' } })
    L().annotate('s1', 'NVDA'); L().annotate('nope', { targets: [] })
    const dropped = ledgerCensus().annotateDropped - d0
    const r = L().close()
    expect(r.steps[0].targets).toEqual([{ kind: 'chart', ref: 'c0', method: 'named' }])
    expect(r.steps[0].verify).toEqual({ checked: true, inPlace: true, onTarget: true, saved: 'yes' })
    expect(dropped).toBe(14)   // 6 targets/keys + 2 fact keys + 3 + 1 verify + 1 non-object + 1 unknown step
    expect(leakText(r)).not.toMatch(/NVDA|182|xxxx/)
    expect(schemaProblems(r)).toEqual([])
  })
  it('rev 3: a late save reaches the verifier synchronously and updates verify.saved / verify.late on the closed row', async () => {
    const { registerVerifier } = await import('./ledger')
    const heard = []
    registerVerifier({ late: (row, event) => { heard.push([row.id, event]); return [{ step: 's1', checked: true, inPlace: true, onTarget: true, saved: event ? (event.ok ? 'yes' : 'no') : 'unknown', late: event ? 'save' : 'fault' }] } })
    L().open('send', 'weekly'); const id = L().rowId(); L().onRecord({ outcomeData: { kind: 'applied' } }); L().close()
    L().late(id, { kind: 'save-late', ok: false })
    expect(heard).toEqual([[id, { kind: 'save-late', ok: false }]])                     // no tick: heard before any await
    expect(ledgerCensus().rows[0].steps[0].verify).toEqual({ checked: true, inPlace: true, onTarget: true, saved: 'no', late: 'save' })
    L().late(id)                                                                          // a chart fault: event undefined
    expect(heard[1][1]).toBeUndefined()
    expect(ledgerCensus().rows[0].steps[0].verify.late).toBe('fault')
    registerVerifier(null)
  })
  it('a superseded step is no mismatch: its own closed count', () => {
    const st = statsOf({ mode: 'shadow', entry: 'send', paths: [], steps: [{ verify: { checked: true, inPlace: false, onTarget: true, saved: 'yes', supersededBy: 's2' } }, { verify: { checked: true, inPlace: true, onTarget: true, saved: 'yes' } }], census: { pushes: {}, records: {}, unattributed: 0, late: 0 } })
    expect(st.verify).toMatchObject({ verified: 1, mismatch: 0, superseded: 1 })
    expect(schemaProblems(st, 'stats')).toEqual([])
  })
  it('a row with no verification sends no verify block (master-shaped stats)', () => {
    L().open('send', 'x'); const r = L().close()
    expect('verify' in statsOf(r)).toBe(false)
  })
  it('rev 4 (worker B): seed keeps the automatic whole step as the parent; enter(null) returns to it; a bare parent takes the worst child', () => {
    L().open('send', 'save it and add it to both charts')
    const op = { action: 'indicator.saveDraft', target: 'd1', args: {} }
    L().tag([op], null)                                                     // the whole-message step, before anything was said
    const [a, b] = L().seed(followUpSeeds([{ action: 'indicator.add' }, { action: 'indicator.add' }], { parent: 's1', dependsOn: (i) => (i ? [{ step: 's2', field: 'done' }, { step: 'bad', field: 'x' }] : []) }))
    expect([a, b]).toEqual(['s2', 's3'])
    L().enter(a); L().onRecord({ outcomeData: { kind: 'applied' } })
    L().enter(b); L().onRecord({ outcomeData: { kind: 'refused-excluded' } })
    L().enter(null); L().onPush({ role: 'receipt' })                        // the held receipt: the request's as a whole
    const r = L().close()
    expect(r.steps.map(s => [s.id, s.parent ?? null, s.outcome?.outcome, s.outcome?.cause])).toEqual([
      ['s1', null, 'done', 'applied'], ['s2', 's1', 'done', 'applied'], ['s3', 's1', 'refused', 'excluded']])
    expect(r.steps[2].depends_on).toEqual([{ step: 's2', field: 'done' }])
    expect(schemaProblems(r)).toEqual([])
    L().open('send', 'two steps')
    L().tag([{ action: 'x.y', target: 't', args: {} }], null)
    L().seed([{ kind: 'write', span: null, spanSource: 'derived' }, { kind: 'write', span: null, spanSource: 'derived' }])
    L().enter('s2'); L().onRecord({ outcomeData: { kind: 'applied' } })
    L().enter('s3'); L().onRecord({ outcomeData: { kind: 'failed' } })
    const r2 = L().close()
    expect(r2.steps[0]).toMatchObject({ id: 's1', outcome: { outcome: 'refused', cause: 'failed', kinds: [] } })   // the worst child
    expect(r2.steps.slice(1).every(s => s.parent === 's1')).toBe(true)
  })
  it('stubs for PR2a–PR4 return null / undefined', () => {
    L().open('send', 'x')
    expect(L().checkTargets([], {})).toBeNull(); expect(L().canRun('s1')).toBeNull(); expect(L().accounting()).toBeNull()
    expect(L().verify({})).toBeNull(); expect(L().onLanded({})).toBeUndefined(); expect(L().commitHooks()).toBeUndefined()
    expect(L().on).toBe(false)
    L().close()
  })
})

describe('S7 — STEP_TAG survives every clone the ops go through', () => {
  beforeEach(() => _setLedgerTestMode('shadow'))
  const ops = () => [{ action: 'chart.setTimeframe', target: 'c0', args: { timeframe: '1W' } }, { action: 'indicator.add', target: 'ixe:c1', args: { defId: 'rsi' } }]
  it('spread / Object.assign keep the Symbol; JSON and structuredClone are recovered from the row-side map', () => {
    L().open('send', 'two things')
    const [a, b] = ops()
    L().seed([{ kind: 'write', span: null, spanSource: 'derived' }, { kind: 'write', span: null, spanSource: 'derived' }], [a, b])
    expect(L().stepOf(a)).toBe('s1'); expect(L().stepOf(b)).toBe('s2')
    expect(L().stepOf({ ...a, target: a.target })).toBe('s1')                      // spread (pendingRef choices, re-aims)
    expect(L().stepOf(Object.assign({}, b))).toBe('s2')
    const json = JSON.parse(JSON.stringify([a, b]))                               // stored proposals, the approval binding
    expect(Object.getOwnPropertySymbols(json[0])).toEqual([])
    expect(json.map(o => L().stepOf(o))).toEqual(['s1', 's2'])
    const sc = structuredClone([{ action: a.action, target: a.target, args: a.args }])
    expect(L().stepOf(sc[0])).toBe('s1')
    L().close()
    expect(L().stepOf(JSON.parse(JSON.stringify(b)))).toBe('s2')                  // after the row closed (an Apply later)
  })
  it('a frozen op is tagged on the side; two identical ops in two steps are ambiguous, never guessed', () => {
    L().open('send', 'x')
    const f = Object.freeze({ action: 'chart.setSymbol', target: 'c0', args: { symbol: 'A' } })
    L().seed([{ kind: 'write', span: null, spanSource: 'derived' }], [f])
    expect(L().stepOf(f)).toBe('s1')
    const [x, y] = [{ action: 'noop.x', target: 't', args: {} }, { action: 'noop.x', target: 't', args: {} }]
    L().seed([{ kind: 'write', span: null, spanSource: 'derived' }, { kind: 'write', span: null, spanSource: 'derived' }], [x, y])
    expect(L().stepOf({ ...x })).toBe('s2')                                       // the Symbol travels with the spread
    expect(L().stepOf(JSON.parse(JSON.stringify(x)))).toBeNull()                  // the map cannot tell: null
    L().close()
  })
  it('the tag never reaches the wire', () => {
    L().open('send', 'x')
    const o = ops()[0]
    L().tag([o], null)
    expect(JSON.stringify(o)).toBe('{"action":"chart.setTimeframe","target":"c0","args":{"timeframe":"1W"}}')
    expect(sigOf(o)).toBe('chart.setTimeframe|c0|{"timeframe":"1W"}')
    expect(o[STEP_TAG]).toBeTruthy()
    L().close()
  })
})

describe('compound offsets (additive, non-enumerable)', () => {
  it('each step carries the offsets of its own words; its shape is unchanged', () => {
    const one = { charts: { list: () => [{ ref: 'c', label: 'Chart', symbol: 'QQQ' }], read: () => ({ ref: 'c', symbol: 'QQQ', cs: {} }) } }
    const text = '  Put RSI under price.'
    const r = planCompound(text, { host: one })
    expect(r.steps).toEqual([{ text: 'Put RSI under price', kind: 'pane' }])
    expect(Object.keys(r.steps[0])).toEqual(['text', 'kind'])
    const sp = stepSpan(r.steps[0])
    expect(text.slice(sp.start, sp.end)).toBe('Put RSI under price')
    expect(compoundSeeds(r.steps)).toEqual([{ kind: 'write', span: sp, spanSource: 'compound' }])
    expect(compoundSeeds(r.steps, { whole: true })[0].spanSource).toBe('rewrite')
    expect(stepSpan({ ...r.steps[0] })).toBeNull()                                // a spread drops it (never on a copy)
  })
})

describe('content-free statistics (closed schema)', () => {
  it('a row with words, values and ids becomes a summary of counts and enums only', () => {
    _setLedgerTestMode('shadow')
    L().open('send', 'buy NVDA at 182.40 for account 12345')
    L().onRecord({ outcomeData: { kind: 'answered', lines: ['NVDA 182.40'] }, telemetry: { path: 'local' } })
    L().onRecord({ outcomeData: { kind: 'made-up-kind' } })
    const r = L().close()
    const s = statsOf(r, { elapsedMs: 12.4, ledgerUs: 88, outputMs: 3 })
    expect(schemaProblems(s, 'stats')).toEqual([])
    const flat = JSON.stringify(s)
    expect(flat).not.toMatch(/NVDA|182|12345|t-|r-|made-up/)
    expect(s.kinds).toEqual({ answered: 1 })
    expect(s.outcomes).toEqual({ done: 1, asked: 0, refused: 0, unsupported: 0, unaccounted: 0 })
    expect(Object.keys(s).sort()).toEqual(['causes', 'census', 'entry', 'final', 'kinds', 'mode', 'ms', 'outcomes', 'paths', 'steps', 'unsaved', 'v'])
  })
  it('is sent only when the SERVER said ledger for this admin, never awaited', async () => {
    const spy = vi.spyOn(client, 'agentLedgerStat')
    _setLedgerTestMode('shadow')
    L().open('send', 'x'); L().close()
    expect(spy).not.toHaveBeenCalled()                    // the test seam: no server answer → nothing sent
    _setLedgerTestMode(null)
    localStorage.setItem(LEDGER_KEY, 'shadow')
    const calls = []
    globalThis.fetch = vi.fn(async (url, init) => { calls.push([url, init?.body]); return new Response(JSON.stringify(url === '/api/agent/config' ? { ledger: 'shadow' } : { ok: true }), { status: 200 }) })
    await client.loadAgentConfig()
    L().open('send', 'secret words NVDA'); L().onRecord({ outcomeData: { kind: 'noop' } }); L().close()
    await new Promise(r => setTimeout(r, 0))
    const sent = calls.filter(c => c[0] === '/api/agent/ledger')
    expect(sent).toHaveLength(1)
    expect(sent[0][1]).not.toMatch(/secret|NVDA/)
    expect(schemaProblems(JSON.parse(sent[0][1]), 'stats')).toEqual([])
    spy.mockRestore()
  })
  it('the schema is closed: extra keys, symbols and text are refused', () => {
    expect(schemaProblems({ v: 1 }, 'row').length).toBeGreaterThan(0)
    _setLedgerTestMode('shadow')
    L().open('send', 'x'); const r = L().close()
    expect(schemaProblems({ ...r, text: 'x' })).toContain(': unexpected key text')
    expect(schemaProblems({ ...r, steps: [{ ...r.steps[0], note: 'NVDA' }] })).toContain('.steps[0]: unexpected key note')
    expect(schemaProblems({ ...r, census: { ...r.census, records: { 'NVDA 182': 1 } } }).length).toBeGreaterThan(0)
  })
  it('every OUTCOME_MAP kind is a legal schema kind name', () => {
    for (const k of Object.keys(OUTCOME_MAP)) expect(/^[a-z0-9()-]{1,40}$/.test(k)).toBe(true)
  })
  it('an exported row is a copy: changing it never changes the ledger', () => {
    _setLedgerTestMode('shadow')
    L().open('send', 'x'); L().close()
    const a = window.__uctAgentLedgerRows()
    a[0].steps[0].actions.push('x'); a[0].census.pushes.agent = 9
    const b = window.__uctAgentLedgerRows()
    expect(b[0].steps[0].actions).toEqual([]); expect(b[0].census.pushes).toEqual({})
  })
})

describe('IC-7 — describe for the model default-denies', () => {
  it('none / missing / unknown → { type } only; shape adds columns; full adds the count', () => {
    const d = { type: 'table', rowCount: 37, columns: ['ticker', 'rs'] }
    for (const g of [undefined, null, 'none', 'NONE', 'all', 1]) expect(projectDescribeForModel(d, g)).toEqual({ type: 'table' })
    expect(projectDescribeForModel(d, 'shape')).toEqual({ type: 'table', columns: ['ticker', 'rs'] })
    expect(projectDescribeForModel(d, 'full')).toEqual({ type: 'table', columns: ['ticker', 'rs'], rowCount: 37 })
  })
})

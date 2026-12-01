// M1 · FIX A (AUDIT-1 conditions, 11-30): the v2 INSTANT reader's own per-clause items (stepTargets.readerItems).
// Under `on`, an NLM-1 'clauses' reading of a message of two clauses that writes TWO charts used to reach the step check as ONE
// whole-message step with no items: T3 fired (an unplaceable multi-chart plan), and an instant path declines — every such request
// went to the model (86 G1/G2 rows, routing v2). The reader now hands the check its OWN parse, before anything runs: each clause's
// span in the typed words + the ops it decided for that clause. Pinned here (each mutation-proved, see the PR report):
//   (i)   two clauses, two charts, read instantly: 0 model calls, no T3, no decline, the board as the words say
//   (ii)  CROSSED: the reading puts each clause's value on the OTHER clause's chart (the follow-up reader is made to cross it):
//         T1 judges each clause against its own chart → the instant reading is declined, nothing wrong is written
//   (iii) a single-clause instant request is exactly as before: no reader items, no T3 / decline, no question, no card, no turn
// `on` through the flag's test seam (cap lifted in this file only), routing v2 set explicitly.
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup } from '@testing-library/react'
import { setupPanel, bareSettings } from '../../testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

// (ii) the crossing: the NLM-1 follow-up reader (what reads each clause of a 'clauses' reading on this board) is handed the OTHER
// clause's chart for the same value — "switch SPY to bars" is read as bars on NVDA, "change NVDA to 1h" as 1h on SPY
const CROSS = { current: null }
// (AUDIT R2) a clause the reader reads as a LOOKUP (an op that writes no chart): the clause names a chart nothing writes
const LOOKUP = { current: null }
vi.mock('../../nlm1/followupOps', async (orig) => {
  const m = await orig()
  return { ...m, resolveFollowUpOps: (t, o) => (LOOKUP.current?.[t] ? { ops: [{ action: 'agent.capabilities', target: 'self', args: { topic: 'overview' } }] }
    : m.resolveFollowUpOps(CROSS.current?.[t] ?? t, o)) }
})
// (AUDIT R1) the reader's items MISSING one of the ops it read (its last clause's first op dropped from the items, still in the plan)
const DROP = { current: false }
vi.mock('../stepTargets', async (orig) => {
  const m = await orig()
  return { ...m, readerItems: (...a) => { const got = m.readerItems(...a); if (!got || !DROP.current) return got; const k = got.length - 1; return got.map((x, i) => (i === k ? { ...x, ops: x.ops.slice(1) } : x)) } }
})
vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); CROSS.current = null; LOOKUP.current = null; DROP.current = false; _setLedgerTestMode(null); _resetLedger() })

const SYMS = ['SPY', 'NVDA']
async function run(mode, text, { cross = null, before = null, lookup = null, drop = false } = {}) {
  CROSS.current = cross; LOOKUP.current = lookup; DROP.current = drop
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  localStorage.setItem('uct.agent.routingV2', '1')
  _resetAgentConfig(); await loadAgentConfig()
  const widgets = SYMS.map((s, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, SYMS[i]])))
  if (before) { await m.say(before); await p.idle(); _resetLedger() }        // a prior turn (its own row), then this one alone
  const t0 = p.turns()
  await m.say(text)
  await p.idle()
  const w = (s) => m.board.state.widgets.find(x => x.id === `w${SYMS.indexOf(s)}`)
  const look = (s) => ({ tf: w(s)?.opts?.settings?.tf || w(s)?.opts?.tf || 'D', bars: /"chartType":"bars"/.test(JSON.stringify(w(s))), ema: p.brief(m.board, w(s).id).includes('movingAverage(20 ema)') })
  const c = ledgerCensus()
  const pushes = (role) => c.rows.reduce((a, r) => a + (r?.census?.pushes?.[role] || 0), 0)
  const out = { turns: p.turns() - t0, board: Object.fromEntries(SYMS.map(s => [s, look(s)])), tc: c.targetChecks, questions: pushes('question'), cards: p.proposals().length,
    rsi: Object.fromEntries(SYMS.map(s => [s, p.brief(m.board, w(s).id).some(x => x.startsWith('rsi'))])) }
  cleanup(); _setLedgerTestMode(null)
  return out
}
const PLAIN = { tf: 'D', bars: false, ema: false }

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 fix A · the v2 instant reader\'s own per-clause items (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  it('(i) on: "change SPY to 1h and add a 20 EMA to both" — instant, 0 model calls, no T3, no decline, the board as the words say', async () => {
    const o = await run('on', 'change SPY to 1h and add a 20 EMA to both')
    expect(o.turns).toBe(0)
    expect(o.tc.T3).toEqual({})
    expect(o.tc.decline).toBe(0)
    expect(o.tc.readerItems).toBeGreaterThan(0)
    expect(o.tc.readerItemsRejected).toBe(0)
    expect(o.board).toEqual({ SPY: { tf: '60', bars: false, ema: true }, NVDA: { tf: 'D', bars: false, ema: true } })
  }, 60000)
  it('(i) on: "switch SPY to bars and change NVDA to 1h" — each clause on its own chart, instantly', async () => {
    const o = await run('on', 'switch SPY to bars and change NVDA to 1h')
    expect([o.turns, o.tc.decline, o.tc.T1, o.tc.T3]).toEqual([0, 0, {}, {}])
    expect(o.board).toEqual({ SPY: { tf: 'D', bars: true, ema: false }, NVDA: { tf: '60', bars: false, ema: false } })
  }, 60000)

  const CROSSED = { 'switch SPY to bars': 'switch NVDA to bars', 'change NVDA to 1h': 'change SPY to 1h' }
  it('(ii) on, the reading CROSSED (each clause\'s value on the other clause\'s chart): T1 catches it per clause → declined, nothing wrong written', async () => {
    const o = await run('on', 'switch SPY to bars and change NVDA to 1h', { cross: CROSSED })
    expect(o.board).toEqual({ SPY: PLAIN, NVDA: PLAIN })            // nothing wrong written: never NVDA bars / SPY 1h
    expect(Object.keys(o.tc.T1)).toEqual(['ask'])                 // caught by T1 (the per-clause check), not T3
    expect(o.tc.T3).toEqual({})
    expect(o.tc.decline).toBeGreaterThan(0)
    expect(o.turns).toBe(1)                                         // the message went to the model (which answers with no plan here)
  }, 60000)
  it('(ii) shadow, the same crossed reading: counted only (master\'s instant write) — the check sees the crossing', async () => {
    const o = await run('shadow', 'switch SPY to bars and change NVDA to 1h', { cross: CROSSED })
    expect(Object.keys(o.tc.T1)).toEqual(['ask'])
    expect(o.turns).toBe(0)
    expect(o.board).toEqual({ SPY: { tf: '60', bars: false, ema: false }, NVDA: { tf: 'D', bars: true, ema: false } })
  }, 60000)

  // (AUDIT R1) items that do not account for every op checked are REJECTED: an op outside every item is never left unjudged —
  // the reading is checked whole, as before (a 2-chart reading of 2 clauses: T3 → declined under on, the model is asked)
  it('(R1) on: the reader items MISSING one op → rejected (+1), the old whole check runs: T3, declined, nothing written instantly', async () => {
    const ok = await run('on', 'change SPY to 1h and add a 20 EMA to both')
    const o = await run('on', 'change SPY to 1h and add a 20 EMA to both', { drop: true })
    expect(o.board).toEqual({ SPY: PLAIN, NVDA: PLAIN })            // nothing written instantly: the op outside every item never ran unjudged
    expect(o.tc.readerItemsRejected - ok.tc.readerItemsRejected).toBe(1)
    expect(o.tc.readerItemsRejected).toBe(1)
    expect(o.tc.T3).toEqual({ card: 1 })
    expect(o.tc.decline).toBe(1)
    expect(o.turns).toBe(1)
  }, 60000)
  // (AUDIT R2) the instant COVERAGE check (every chart the words point at is written) still runs on a whole reading made of reader
  // items: a clause that names NVDA, read as a lookup that writes no chart, leaves NVDA unserved → T1 'uncovered', declined
  it('(R2) on: a reader clause that names a chart its ops never write → T1 uncovered, declined, nothing written instantly', async () => {
    const o = await run('on', 'switch SPY to bars and change NVDA to 1h', { lookup: { 'change NVDA to 1h': true } })
    expect(o.board).toEqual({ SPY: PLAIN, NVDA: PLAIN })            // nothing written instantly (never SPY bars alone)
    expect(o.tc.T1).toEqual({ uncovered: 1 })
    expect(o.tc.decline).toBe(1)
    expect(o.turns).toBe(1)
    expect(o.tc.readerItems).toBe(1)                                // the reading WAS checked as reader items
  }, 60000)
  // (AUDIT A12) a part NOT judged now — "…and make it 1-hour" leans on the chart the part before it changes; it is judged when it runs
  // (runCompound's gate) — carries NO ops in the pre-run items: those items are exactly the checked plan, so they are used, never
  // rejected (an item op outside the plan would be), and the reading runs instantly, each part on its chart
  it('(A12) on: "switch NVDA to bars and make it 1-hour" — the later part carries no ops before it runs: items used, none rejected, instant', async () => {
    const o = await run('on', 'switch NVDA to bars and make it 1-hour')
    expect(o.tc.readerItemsRejected).toBe(0)
    expect(o.tc.readerItems).toBe(3)                                // the pre-run check + each part's own run-time check
    expect([o.turns, o.tc.decline, o.tc.T1, o.tc.T3]).toEqual([0, 0, {}, {}])
    expect(o.board).toEqual({ SPY: PLAIN, NVDA: { tf: '60', bars: true, ema: false } })
  }, 60000)
  // …and with a live subject from a prior turn (SPY), where the later part DOES read now (on the subject) but is not judged now:
  // its pre-run reading never enters the items — at run time "it" is the chart the part before it changed (NVDA)
  it('(A12) on, after "make SPY weekly": "switch NVDA to bars and make it 1-hour" — the later part\'s pre-run reading is not in the items', async () => {
    const o = await run('on', 'switch NVDA to bars and make it 1-hour', { before: 'make SPY weekly' })
    expect(o.tc.readerItemsRejected).toBe(0)
    expect(o.tc.readerItems).toBe(3)
    expect([o.turns, o.tc.decline, o.tc.T1, o.tc.T3]).toEqual([0, 0, {}, {}])
    expect(o.board).toEqual({ SPY: { ...PLAIN, tf: 'W' }, NVDA: { tf: '60', bars: true, ema: false } })
  }, 60000)

  for (const text of ['make SPY weekly', 'add a 20 EMA to NVDA']) {
    it(`(iii) on: a single-clause instant request "${text}" is as before — no reader items, no check verdict, no question, no card, no turn`, async () => {
      const o = await run('on', text)
      expect(o.turns).toBe(0)
      expect([o.tc.readerItems, o.tc.readerItemsRejected, o.tc.decline]).toEqual([0, 0, 0])
      expect(o.tc.T3).toEqual({})
      expect([o.questions, o.cards]).toEqual([0, 0])
      const want = text === 'make SPY weekly' ? { SPY: { ...PLAIN, tf: 'W' }, NVDA: PLAIN } : { SPY: PLAIN, NVDA: { ...PLAIN, ema: true } }
      expect(o.board).toEqual(want)
    }, 60000)
  }
  it('(iii) on: a single-clause NLM-1 rewrite through the instant gate (after "make SPY weekly": "add rsi to it") — checked as before: one reading, no reader items, no verdict', async () => {
    const o = await run('on', 'add rsi to it', { before: 'make SPY weekly' })
    expect(o.tc.calls).toBeGreaterThan(0)                          // it DID go through the step check (the gate)
    expect(o.turns).toBe(0)
    expect([o.tc.readerItems, o.tc.readerItemsRejected, o.tc.decline]).toEqual([0, 0, 0])
    expect([o.tc.T1, o.tc.T3]).toEqual([{}, {}])
    expect([o.questions, o.cards]).toEqual([0, 0])
    expect(o.rsi).toEqual({ SPY: true, NVDA: false })
  }, 60000)
})

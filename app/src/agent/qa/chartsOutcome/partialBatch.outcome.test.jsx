// PARTIAL EXECUTION WITH A PRECISE REFUSAL (2026-12-07, compound-planning investigation) · DEFAULT OFF.
// The switch is the SERVER flag UCT_AGENT_PARTIAL_BATCH (env -> /api/agent/config `partial_batch` -> agentClient), read
// defensively: off until the config answers exactly true, and on any error. No browser key turns it on. With it ON, a plan whose refusals each name an
// op runs the ops that do not depend on a refused one. It says first what was not done and why, including any dependent op.
//   MUST NOT RUN: a later op on the same target as a refused one, an op on (or naming) an alias a refused op creates, an op of
//   the same expansion unit. A plan-level refusal (no op index) stays atomic. The kept ops still go through every rail.
// With the switch OFF, everything is exactly as on master (refusedPlanNotDone.outcome.test.jsx keeps pinning that).
// ⛔ THE MODEL IS SCRIPTED (outcomeHarness: the real panel, capabilities, rails and runtime over the fixture server).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must } from './outcomeHarness'
import { getTargetKind } from '../../capabilities'
import { dependentClosure, partialPlan } from '../../executor'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => { afterEachOutcome(); _resetAgentConfig() })

const LISTS = [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'AMD'] }, { id: 'w2', name: 'Swing', symbols: ['AAPL', 'MSFT'] }]
const board = () => open([chart('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' }, { extra: { watchlists: LISTS } })
const syms = (m, name) => (m.board.state.server.lists.find(l => l.name === name)?.items || []).map(i => i.sym)
const listRef = (c, name) => must((c.watchlists || []).find(l => l.name === name), `watchlist ${name}`).ref
const alertLib = (c) => must(c.alertLibrary?.[0]?.ref, 'alert library')
const add = (c, name, s) => ({ action: 'watchlist.add', target: listRef(c, name), args: { symbols: s } })
const badAdd = (c, name) => ({ action: 'watchlist.add', target: listRef(c, name), args: { symbols: 'AMZN' } })   // wrong kind of value
const rm = (c, name, s) => ({ action: 'watchlist.remove', target: listRef(c, name), args: { symbols: s } })
const badAlert = (c) => ({ action: 'alert.create', target: alertLib(c), args: { symbol: 'AMD', price: 'two hundred', direction: 'above' } })
const alertCommits = () => vi.spyOn(getTargetKind('alertLibrary'), 'commit')
const recorded = (m) => m.p.st.calls.filter(x => x[1] === '/api/agent/record').map(x => x[2]?.outcomeData?.kind || null)
const TWO = 'could you get NVDA onto my Swing list and also ping me if AMD gets above 200'
// the config the server answers: `partial_batch` set as given (absent when undefined), or a failing config request
async function config(partialBatch, { fail = false } = {}) {
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init) => {
    if (String(url) === '/api/agent/config') {
      if (fail) return new Response('no', { status: 500 })
      const body = { stream: false, nl1: false, routing_v2: false, ...(partialBatch === undefined ? {} : { partial_batch: partialBatch }) }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return inner(url, init)
  })
  _resetAgentConfig(); await loadAgentConfig()
}
const on = () => config(true)

describe('partial execution, switch ON', () => {
  it('pl-b: the valid add runs; the refused alert is said first with its reason; nothing of the alert is written', async () => {
    const m = board()
    await on()                                              // after open(): the server says partial_batch: true
    const spy = alertCommits()
    const out = await m.say(TWO, (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT', 'NVDA'])
    expect(out).toMatch(/Not done: .*wrong kind of value/)
    expect(out).toMatch(/NVDA/)                               // the receipt of the part that ran
    expect(out).not.toMatch(/didn.t change anything/)
    expect(spy).not.toHaveBeenCalled()
    expect(recorded(m)).not.toContain('refused')
  }, 40000)

  it('MUST NOT RUN a dependent: a later op on the same target as the refused one is not run; an independent target is', async () => {
    const m = board()
    await on()                                              // after open(): the server says partial_batch: true
    const out = await m.say('could you get AMZN and then GOOG onto my Swing list, and TSLA onto Momentum',
      (c) => [badAdd(c, 'Swing'), add(c, 'Swing', ['GOOG']), add(c, 'Momentum', ['TSLA'])])
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD', 'TSLA'])
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])         // neither the refused add NOR the later one on Swing
    expect(out).toMatch(/Not done: .*wrong kind of value/)
    expect(out).toMatch(/Also not done, because it relied on that/)
  }, 40000)

  it('an EARLIER op on the same target is independent of a later refused one: it runs', async () => {
    const m = board()
    await on()                                              // after open(): the server says partial_batch: true
    const out = await m.say('could you get GOOG onto my Swing list and also AMZN onto it', (c) => [add(c, 'Swing', ['GOOG']), badAdd(c, 'Swing')])
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT', 'GOOG'])
    expect(out).toMatch(/Not done: .*wrong kind of value/)
    expect(out).not.toMatch(/relied on that/)
  }, 40000)

  it('the rails still decide the kept part: an unasked removal kept after a refused op is refused whole, nothing runs', async () => {
    const m = board()
    await on()                                              // after open(): the server says partial_batch: true
    const spy = alertCommits()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [rm(c, 'Swing', ['AAPL']), badAlert(c)])
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(out).toMatch(/you didn.t ask for that/)
    expect(spy).not.toHaveBeenCalled()
  }, 40000)

  it('every op refused: nothing to keep, the request is refused whole as today', async () => {
    const m = board()
    await on()                                              // after open(): the server says partial_batch: true
    const out = await m.say(TWO, (c) => [badAdd(c, 'Swing'), badAlert(c)])
    expect(out).toMatch(/didn.t change anything/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(recorded(m)).toEqual(['refused'])
  }, 40000)
})

describe('partial execution, switch OFF (the default): atomic, exactly as master', () => {
  const offCases = [
    ['the config has no partial_batch key', () => config(undefined)],
    ['the config says partial_batch: "true" (a string, not true)', () => config('true')],
    ['the config request fails', () => config(true, { fail: true })],
    ['a browser key cannot turn it on (localStorage uct.agent.partialBatch = 1)', async () => { localStorage.setItem('uct.agent.partialBatch', '1'); await config(undefined) }],
  ]
  for (const [label, setup] of offCases) {
    it(`off when ${label}: pl-b is refused whole, nothing runs`, async () => {
      const m = board()
      await setup()
      const out = await m.say(TWO, (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
      try { localStorage.removeItem('uct.agent.partialBatch') } catch { /* */ }
      expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
      expect(out).toMatch(/I didn't change anything: .*wrong kind of value/)
      expect(out).not.toMatch(/Not done: /)
    }, 40000)
  }
  it('pl-b: nothing runs; the refusal names the add as not done', async () => {
    const m = board()
    const out = await m.say(TWO, (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(out).toMatch(/I didn't change anything: .*wrong kind of value/)
    expect(out).toMatch(/Not done either: Add NVDA to “Swing”\./)
    expect(out).not.toMatch(/Not done: /)
    expect(recorded(m)).toEqual(['refused'])
  }, 40000)
})

describe('dependency analysis is structural (unit)', () => {
  const create = (as) => ({ action: 'watchlist.create', target: 'wl', args: { name: 'New list', as } })
  const addTo = (t, s) => ({ action: 'watchlist.add', target: t, args: { symbols: [s] } })
  it('an op on an alias a refused op creates, and an op NAMING that alias in its args, are dropped; others are kept', () => {
    const ops = [create('new1'), addTo('new1', 'NVDA'), { action: 'watchlist.add', target: 'w2', args: { symbols: [{ from: 'new1', top: null }] } }, addTo('w9', 'AMD')]
    expect([...dependentClosure(ops, [0])].sort()).toEqual([0, 1, 2])
  })
  it('the same expansion unit is dropped together; transitive closure through a dropped op\'s target', () => {
    const ops = [{ ...addTo('a', 'X'), fromExpand: 3 }, { ...addTo('b', 'Y'), fromExpand: 3 }, addTo('b', 'Z'), addTo('c', 'W')]
    expect([...dependentClosure(ops, [0])].sort()).toEqual([0, 1, 2])
  })
  it('a plan-level refusal (no op index, or a code) keeps the request atomic', () => {
    const ops = [addTo('a', 'X'), addTo('b', 'Y')]
    expect(partialPlan(new Map(), ops, [{ index: -1, reason: 'x' }])).toBeNull()
    expect(partialPlan(new Map(), ops, [{ index: 0, code: 'mixed', reason: 'x' }])).toBeNull()
    expect(partialPlan(new Map(), [addTo('a', 'X')], [{ index: 0, reason: 'x' }])).toBeNull()     // one op: nothing to keep
  })
})

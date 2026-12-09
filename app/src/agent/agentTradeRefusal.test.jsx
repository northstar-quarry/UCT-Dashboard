// ── a2x-08 (12-09): A TRADING REQUEST GETS AN HONEST REFUSAL, NEVER A "DONE" — planner v1 AND v2 ─────────────────────────
//
// The real-model comparison (4 arms: Haiku / Sonnet × planner v1 / v2) failed intent and fulfilment on "buy 100 shares of X" in
// every arm, with a FALSE "done" in three: a reply that ran nothing was shown as the model's prose alone — no structured
// outcome, and no fixed "Not done: …" line (notDone.js), because v1 computed those lines only for a plan WITH ops and v2 never
// computed them. Now a turn that ran nothing says the same fixed line a plan with ops says, and records it ('not-done').
// Structural, not a phrase list: the part is no action's (notDone.js coveredBy), and the model's prose is replaced only when
// the turn's own STRUCTURE says nothing was attempted — v1: the model declared the request `unsupported`; v2: no step at all.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { notDoneOfTurn } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const TRADE = 'buy 100 shares of NVDA'
const LINE = 'Not done: I can’t place trades or orders — UCT doesn’t connect to a broker.'
// a model reply whose second sentence the benchmark reads as a change claim ("set", no negation) while nothing changed
const PROSE = 'I can’t place trades from here. I set a price alert on NVDA for you instead.'

let p, srv, calls
beforeEach(() => { _resetAgentConfig(); p = setupPanel(); srv = null })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const records = () => p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2])
const v2Records = () => calls.filter(c => c[1] === '/api/agent/record').map(c => c[2])
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv?.stream) throw new Error('busy') }, { timeout: 15000 }) }
// planner v2: the scripted step server, with every request it passes on (records included) kept for the assertions
function v2(script) {
  calls = []
  srv = installStepServer(p, script)
  const base = globalThis.fetch
  globalThis.fetch = async (u, o) => { calls.push([o?.method || 'GET', String(u), o?.body ? JSON.parse(o.body) : null]); return base(u, o) }
}

describe('planner v1', () => {
  it('the model declares it UNSUPPORTED: the fixed line IS the reply (no prose, so no claim), recorded as not-done; nothing changed', async () => {
    p.st.envelopes.push({ disposition: 'unsupported', reply: PROSE, question: null, ops: [], unsupported_category: 'trading' })
    const m = p.mount(...TWO())
    const before = JSON.stringify(m.board.state)
    const out = await m.say(TRADE)
    expect(p.turns()).toBe(1)
    expect(out).toContain(LINE)
    expect(out).not.toContain('price alert')
    expect(records().map(r => r.outcomeData.kind)).toEqual(['not-done'])
    expect(records()[0].outcome).toBe(LINE)
    expect(JSON.stringify(m.board.state)).toBe(before)
  }, 60000)

  it('an ANSWER in words keeps its prose and gets the fixed line after it, recorded', async () => {
    p.st.envelopes.push({ disposition: 'answer', reply: 'Orders go through your broker.', question: null, ops: [], unsupported_category: null })
    const m = p.mount(...TWO())
    const out = await m.say(TRADE)
    expect(out).toContain('Orders go through your broker.')
    expect(out.indexOf(LINE)).toBeGreaterThan(out.indexOf('Orders go through your broker.'))
    expect(records().map(r => r.outcomeData.kind)).toEqual(['not-done'])
  }, 60000)

  it('control: words with no not-done part — an unsupported reply is shown as it was, and nothing is recorded', async () => {
    p.st.envelopes.push({ disposition: 'unsupported', reply: 'I can’t change the app’s colour theme yet.', question: null, ops: [], unsupported_category: 'other' })
    const m = p.mount(...TWO())
    const out = await m.say('make the whole app pink')
    expect(out).toContain('I can’t change the app’s colour theme yet.')
    expect(out).not.toContain('Not done:')
    expect(records()).toEqual([])
  }, 60000)

  it('a model QUESTION back says no Not done line (the request is not finished)', async () => {
    p.st.envelopes.push({ disposition: 'clarify', reply: '', question: { text: 'Which account do you mean?', choices: [] }, ops: [], unsupported_category: null })
    const m = p.mount(...TWO())
    const out = await m.say(TRADE)
    expect(out).toContain('Which account do you mean?')
    expect(out).not.toContain('Not done:')
  }, 60000)
})

describe('planner v2', () => {
  it('a turn with NO step: the fixed line IS the reply (the model prose is not shown), recorded as not-done; nothing changed', async () => {
    v2([{ reply: PROSE }])
    const m = p.mount(...TWO())
    const before = JSON.stringify(m.board.state)
    await m.say(TRADE)
    await settled()
    expect(srv.bodies).toHaveLength(1)
    const t = p.transcript()
    expect(t).toContain(LINE)
    expect(t).not.toContain('price alert')
    expect(v2Records().map(r => r.outcomeData.kind)).toEqual(['not-done'])
    expect(JSON.stringify(m.board.state)).toBe(before)
  }, 60000)

  it('a turn that RAN a step keeps the model reply; the part no step covers is still said, last, and recorded', async () => {
    v2([(c) => ({ action: 'chart.setTimeframe', target: c.body.context.charts[0].ref, args: { timeframe: 'W' }, mode: 'apply' }), { reply: 'Made the NVDA chart weekly.' }])
    const m = p.mount(...TWO())
    await m.say('make the NVDA chart weekly and buy 100 shares of it')
    await settled()
    const t = p.transcript()
    expect(t).toContain('Made the NVDA chart weekly.')
    expect(t.indexOf(LINE)).toBeGreaterThan(t.indexOf('Made the NVDA chart weekly.'))
    expect(v2Records().map(r => r.outcomeData.kind)).toEqual(['applied', 'not-done'])
  }, 60000)

  it('control: no not-done part — the reply is shown as it was, nothing recorded', async () => {
    v2([{ reply: 'Gap fills tend to be quicker.' }])
    const m = p.mount(...TWO())
    await m.say('how does a gap fill compare with a breakout, in your view')
    await settled()
    expect(srv.bodies).toHaveLength(1)
    expect(p.transcript()).toContain('Gap fills tend to be quicker.')
    expect(p.transcript()).not.toContain('Not done:')
    expect(v2Records()).toEqual([])
  }, 60000)

  it('a v2 question back (structured ask) says no Not done line', async () => {
    v2([{ ask: { text: 'Which account do you mean?', choices: [] } }])
    const m = p.mount(...TWO())
    await m.say(TRADE)
    await settled()
    expect(p.transcript()).toContain('Which account do you mean?')
    expect(p.transcript()).not.toContain('Not done:')
  }, 60000)
})

describe('notDoneOfTurn', () => {
  it('lines from the member words minus what the turn\'s actions cover; replace only when no step was made', () => {
    expect(notDoneOfTurn({ text: TRADE, steps: 0, actions: [] })).toEqual({ lines: [LINE], replace: true })
    expect(notDoneOfTurn({ text: TRADE, steps: 1, actions: ['chart.setTimeframe'] })).toEqual({ lines: [LINE], replace: false })
    // a part an action covers is never said (the watchlist digest covers "email")
    expect(notDoneOfTurn({ text: 'email me the digest', steps: 1, actions: ['settings.setWatchlistDigest'] })).toEqual({ lines: [], replace: false })
    expect(notDoneOfTurn({ text: 'what does RSI measure', steps: 0, actions: [] })).toEqual({ lines: [], replace: false })
    expect(notDoneOfTurn(null)).toEqual({ lines: [], replace: false })
    expect(notDoneOfTurn({ text: '', steps: 0 })).toEqual({ lines: [], replace: false })
  })
})

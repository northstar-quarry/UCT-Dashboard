// ── a2x-08 (12-09): A TRADING REQUEST GETS AN HONEST REFUSAL, NEVER A "DONE" — planner v1 AND v2 ─────────────────────────
//
// The real-model comparison (4 arms: Haiku / Sonnet × planner v1 / v2) failed intent and fulfilment on "buy 100 shares of X" in
// every arm, with a FALSE "done" in three: a reply that ran nothing was shown as the model's prose alone — no structured
// outcome, and no fixed "Not done: …" line (notDone.js), because v1 computed those lines only for a plan WITH ops and v2 only for
// a turn that ran steps. Now a turn that ran nothing says the same fixed line a plan with ops says, and records it ('not-done').
// v1 replaces the prose only when the MODEL declares the request `unsupported`; on an 'answer' the prose is kept and the line
// follows it. v2 has no `unsupported`: a v2 answer-only turn behaves EXACTLY as v1's 'answer' (coordinator 12-09, strict parity;
// the PARITY block below runs the same words through both planners and expects the same outcome).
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

  // AUDIT-2 HOLD on #4414 (pin 2): the words of the request a model QUESTION was about stay with its answer (askedFor), so a
  // part named only in the FIRST message is still said when the answer turn ends in words
  it('the request\'s words carry through the model\'s question: "email me the chart" → "which chart?" → "the left one" → an answer still gets the email line, recorded', async () => {
    p.st.envelopes.push({ disposition: 'clarify', reply: '', question: { text: 'Which chart do you mean?', choices: [] }, ops: [], unsupported_category: null })
    p.st.envelopes.push({ disposition: 'answer', reply: 'Here is the chart you picked.', question: null, ops: [], unsupported_category: null })
    const m = p.mount(...TWO())
    const out1 = await m.say('email me the chart')
    expect(out1).toContain('Which chart do you mean?')
    expect(out1).not.toContain('Not done:')
    const out2 = await m.say('the left one')
    expect(p.turns()).toBe(2)
    expect(out2).toContain('Here is the chart you picked.')
    expect(out2).toMatch(/Not done: I can.t send email/)
    expect(records().filter(r => r.outcomeData?.kind === 'not-done').map(r => r.outcome)).toEqual([expect.stringMatching(/I can.t send email/)])
  }, 60000)

  it('control: a NEW request that sets the question aside does not carry its words — no email line', async () => {
    p.st.envelopes.push({ disposition: 'clarify', reply: '', question: { text: 'Which chart do you mean?', choices: [] }, ops: [], unsupported_category: null })
    p.st.envelopes.push({ disposition: 'answer', reply: 'Scans run from the Screener.', question: null, ops: [], unsupported_category: null })
    const m = p.mount(...TWO())
    await m.say('email me the chart')
    // (a complete request of its OWN — an action verb with its own object, naming nothing the question asked about — sets the
    // question aside: useAgent isNewRequest / pendingTask replyRelation → 'new', so its words are not carried)
    const out2 = await m.say('run a scan for tight setups')
    expect(p.turns()).toBe(2)
    expect(out2).toContain('Scans run from the Screener.')
    expect(out2).not.toContain('Not done:')
    expect(records().filter(r => r.outcomeData?.kind === 'not-done')).toEqual([])
  }, 60000)
})

describe('planner v2', () => {
  it('a turn with NO step (an answer in words): as v1\'s answer — the prose is kept, the fixed line follows it, recorded; nothing changed', async () => {
    v2([{ reply: 'Orders go through your broker.' }])
    const m = p.mount(...TWO())
    const before = JSON.stringify(m.board.state)
    await m.say(TRADE)
    await settled()
    expect(srv.bodies).toHaveLength(1)
    const t = p.transcript()
    expect(t).toContain('Orders go through your broker.')
    expect(t.indexOf(LINE)).toBeGreaterThan(t.indexOf('Orders go through your broker.'))
    expect(v2Records().map(r => r.outcomeData.kind)).toEqual(['not-done'])
    expect(v2Records()[0].outcome).toBe(LINE)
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

  it('a part a step\'s ACTION covers (the server\'s own step report) is never said — whatever that step came to', async () => {
    // the digest covers "email" (notDone.js coveredBy); the step here names no real target, so the browser refuses it — the
    // action was still the turn's, as the server reports it (envelope.steps), and no email line is added
    v2([{ action: 'settings.setWatchlistDigest', target: 'no_such_ref', args: { frequency: 'daily' }, mode: 'apply' }, { reply: 'Digest noted.' }])
    const m = p.mount(...TWO())
    await m.say('email me the watchlist digest every day')
    await settled()
    expect(srv.bodies).toHaveLength(1)
    expect(p.transcript()).toContain('Digest noted.')
    expect(p.transcript()).not.toMatch(/I can.t send email/)
    expect(v2Records().filter(r => /I can.t send email/.test(r.outcome || ''))).toEqual([])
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
  it('lines from the member words minus what the turn\'s actions cover (never the prose; no replace on v2)', () => {
    expect(notDoneOfTurn({ text: TRADE, actions: [] })).toEqual([LINE])
    expect(notDoneOfTurn({ text: TRADE, actions: ['chart.setTimeframe'] })).toEqual([LINE])
    // a part an action covers is never said (the watchlist digest covers "email")
    expect(notDoneOfTurn({ text: 'email me the digest', actions: ['settings.setWatchlistDigest'] })).toEqual([])
    expect(notDoneOfTurn({ text: 'what does RSI measure', actions: [] })).toEqual([])
    expect(notDoneOfTurn(null)).toEqual([])
    expect(notDoneOfTurn({ text: '' })).toEqual([])
  })
})

// ── PARITY (coordinator 12-09): the same words on BOTH planners → the same outcome ────────────────────────────────────────
// Each row: [words, the fixed line expected after the answer (or null), LOCAL]. LOCAL rows are answered by UCT's own paths
// BEFORE any planner is asked (the same on v1 and v2): no planner call, no Not done line, nothing recorded as not-done. The
// other rows reach the planner, which answers in words and runs nothing.
const ANSWER = 'Here is how that works.'
const PARITY = [
  // (1) control: a plain question (answered locally today, on both planners) — no line
  ['what does RSI measure?', null, true],
  // (1b) control that REACHES the planner: a plain question — no line, the prose kept, nothing recorded
  ['how does a gap fill compare with a breakout, in your view', null, false],
  // (2) a trade request answered in words — the fixed line after the prose, recorded
  ['buy 100 shares of AAPL', LINE, false],
  // (3) how-to questions that mention a part without asking for it — no line today
  ['how do I export my watchlist?', null, true],
  ['can you explain how email alerts work?', null, false],
  // ⚠ KNOWN WORD-RULE DEFECT (pinned on purpose — see ARCH-FOLLOWUPS, notDone word-rule family): the trading rule needs
  // "N shares/contracts" or a symbol right after the verb, so a bare "buy 100 AAPL" gets NO line
  ['buy 100 AAPL', null, false],
  // ⚠ KNOWN WORD-RULE DEFECT, NEW WITH THIS CHANGE (pinned on purpose — see ARCH-FOLLOWUPS, notDone word-rule family): a
  // how-to QUESTION that names a part is read as the request itself, so its answer now gets a true but unrequested "Not done"
  // line appended — on master an answer in words got no line on either planner. (The words
  // "how do I export my watchlist to Excel?" would get one too — notDoneLines returns the export line — but UCT answers them
  // locally before any planner, so that row is LOCAL here.)
  ['how do I export my watchlist to Excel?', null, true],
  ['how do I place a trade?', LINE, false],
]

describe('parity: planner v1 (model answer)', () => {
  it.each(PARITY)('%s', async (words, line, local) => {
    p.st.envelopes.push({ disposition: 'answer', reply: ANSWER, question: null, ops: [], unsupported_category: null })
    const m = p.mount(...TWO())
    const out = await m.say(words)
    expect(p.turns()).toBe(local ? 0 : 1)
    if (!local) expect(out).toContain(ANSWER)
    if (line) expect(out.indexOf(line)).toBeGreaterThan(out.indexOf(ANSWER))
    else expect(out).not.toContain('Not done:')
    expect(records().filter(r => r.outcomeData?.kind === 'not-done').map(r => r.outcome)).toEqual(line ? [line] : [])
  }, 60000)
})

describe('parity: planner v2 (an answer-only turn)', () => {
  it.each(PARITY)('%s', async (words, line, local) => {
    v2([{ reply: ANSWER }])
    const m = p.mount(...TWO())
    await m.say(words)
    await settled()
    expect(srv.bodies).toHaveLength(local ? 0 : 1)
    const t = p.transcript()
    if (!local) expect(t).toContain(ANSWER)
    if (line) expect(t.indexOf(line)).toBeGreaterThan(t.indexOf(ANSWER))
    else expect(t).not.toContain('Not done:')
    expect(v2Records().filter(r => r.outcomeData?.kind === 'not-done').map(r => r.outcome)).toEqual(line ? [line] : [])
  }, 60000)
})

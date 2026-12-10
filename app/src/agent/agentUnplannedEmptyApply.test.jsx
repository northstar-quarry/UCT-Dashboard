// PR-A (prose-only omission, design C:/w/DESIGN-PROSE-ONLY-OMISSION-1206.md, case (a)): when the model itself makes a turn
// apply/propose and no op is left, the server serves its reply MARKED `unplanned` (turn.py sanitize_envelope), and the panel
// says UCT's fixed sentence after it — "UCT Agent couldn't complete that request. No changes were made." — unless the reply
// already says nothing was done (`unplanned_said`). The ledger accounts the request's own step from the envelope
// (ENVELOPE_MAP.unplanned → unsupported/not-planned), never done/answered. Shown only, never recorded: no outcome row, so
// nothing new reaches the model's history. Through the REAL panel; the model is scripted (CAPABILITY scope, no model call).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE, TWO, bareSettings } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig, FAILED } from './agentClient'
import { ledgerCensus, _resetLedger } from './ledger/ledger.js'
import { _clearAccountingSide, accountingSide } from './ledger/accountingRun.js'
import { _setLedgerTestMode } from './ledger/flag.js'
import { ENVELOPE_MAP, NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE } from './ledger/outcomes'
import { CAUSES } from './ledger/types'
import { templateOf } from './ledger/accounting'
import { lineText } from './ledger/accountingView'
import { BARE_ACK } from './useAgent'
import { routingV2Active } from './nlm1/flag'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
vi.mock('./ledger/flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
registerBuiltins()

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.join(HERE, '..', '..', '..')
// the server's sentences (turn.py), as the browser receives them in `reply`
const NOTHING_DONE = 'I didn\u2019t do that \u2014 no action was planned, so nothing in UCT changed. Ask again a little more specifically (for example, \u201cscreen for the highest RS Rank stocks\u201d).'
const MODEL_ONLY = 'tidy up my setup for swing trading please'      // no instant reader claims it: the model path

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel(); _resetLedger(); _clearAccountingSide(); _setLedgerTestMode('shadow') })
afterEach(() => { srv?.uninstall?.(); srv = null; _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

const plain = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '')
const count = (hay, needle) => plain(hay).split(needle).length - 1
const rows = () => ledgerCensus().rows
const stepsOf = () => rows().flatMap(r => r.steps.map(s => [s.outcome?.outcome || null, s.outcome?.cause || null]))
const recorded = () => p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2])
const unplanned = (reply, extra = {}) => ({ ...p.env('answer', [], reply), unplanned: true, ...extra })

describe('PR-A: an apply/propose the model left empty is said, and accounted not-planned', () => {
  it('pin unplanned-line: the reply, then UCT\u2019s fixed sentence once; the step is unsupported/not-planned (shadow), nothing recorded', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(unplanned('Sure.'))
    await say(MODEL_ONLY)
    const t = p.transcript()
    expect(plain(t)).toContain('Sure.')
    expect(count(t, FAILED)).toBe(1)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
    expect(recorded().some(b => String(b?.outcome || '').includes(FAILED))).toBe(false)   // never an outcome row: not model-visible
  })

  it('pin unplanned-shadow-attribution (AUDIT-2 ii): the shadow accounting names the step by the not-planned template', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(unplanned('Sure.'))
    await say(MODEL_ONLY)
    const r = rows().find(x => x.paths.includes('model'))
    expect(accountingSide(r.id)?.view?.templates).toEqual(['not-planned'])
  })

  it('pin unplanned-said (AUDIT-2 iii): the reply already says nothing was done (NOTHING_DONE) \u2192 exactly one such sentence, no FAILED line', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(unplanned(NOTHING_DONE, { unplanned_said: true }))
    await say(MODEL_ONLY)
    const t = p.transcript()
    expect(count(t, 'nothing in UCT changed')).toBe(1)
    expect(count(t, FAILED)).toBe(0)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])      // still accounted: nothing was done
  })

  it('pin answer-no-line (AUDIT-1 1): a genuine answer is not flagged \u2192 no line, the step is done/answered', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('answer', [], 'RSI is a momentum oscillator.'))
    await say('what is rsi, in a sentence')
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf()).toEqual([['done', 'answered']])
  })

  it('pin ask-no-line (AUDIT-1 1): a question back to the member \u2192 no line', async () => {
    const { say } = p.mount(...TWO())
    p.st.envelopes.push({ ...p.env('clarify', [], ''), question: { text: 'Which chart do you mean?', choices: [] } })
    await say(MODEL_ONLY)
    expect(count(p.transcript(), FAILED)).toBe(0)
  })

  it('pin no-double-line-with-notDone (AUDIT-1 4): a partly-possible request left empty says ONE sentence; the Not-done line is for plans with ops', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push({ ...unplanned('Sure.'), unsupported_category: null })
    await say('switch it to weekly and email me a screenshot of it')
    const t = plain(p.transcript())
    expect(count(t, FAILED)).toBe(1)
    expect(t).not.toMatch(/Not done: I can\u2019t send email/)
    // and the other way round: a plan WITH ops keeps its Not-done line and gets no FAILED line
    p.st.envelopes.push(p.env('apply', [{ action: 'chart.setTimeframe', target: p.lastTurnBody().context.charts[0].ref, args: { timeframe: 'W' } }]))
    const before = count(p.transcript(), FAILED)
    await say('switch it to weekly and email me a screenshot of it')
    expect(plain(p.transcript())).toMatch(/Not done: I can\u2019t send email/)
    expect(count(p.transcript(), FAILED)).toBe(before)
  })

  it('pin already-satisfied (AUDIT-2 i): the chart is already daily, "make it daily" left empty \u2192 the sentence is true (nothing changed), accounted not-planned, never failed', async () => {
    const w = [{ id: 'c', type: 'chart', x: 0, y: 0, w: 24, h: 10, color: 'N', opts: { tf: 'D', settings: bareSettings() } }]
    const { say, board } = p.mount(w, { 'N:c': 'SPY' })
    const before = JSON.stringify(board.state.widgets)
    p.st.envelopes.push(unplanned('Sure.'))
    await say('keep that one on the daily timeframe for me')
    expect(JSON.stringify(board.state.widgets)).toBe(before)          // "No changes were made" holds
    expect(count(p.transcript(), FAILED)).toBe(1)
    const st = stepsOf()
    expect(st).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
    expect(st.flat()).not.toContain('failed')
    expect(st.flat()).not.toContain('refused')
  })

  it('pin v2-unchanged: planner v2 has no disposition (case (a) has no v2 form) \u2014 a prose-only v2 turn shows its reply and no FAILED line', async () => {
    srv = installStepServer(p, [{ reply: 'Happy to help with your setup.' }])   // (a bare "Sure." is dropped by steps.js BARE_ACK: PR-B scope)
    const { say } = p.mount(...ONE())
    await say(MODEL_ONLY)
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    expect(p.turns()).toBe(0)
    expect(plain(p.transcript())).toContain('Happy to help with your setup.')
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf()).toEqual([['done', 'answered']])
  })
})

describe('PR-A (AUDIT-2): planner v2 — a turn that ends with only a bare acknowledgement and nothing landed is said', () => {
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
  const tfOf = (board) => board.state.widgets[0]?.opts?.tf || 'D'

  it('pin v2-bare-ack: a bare "Sure." with no step → UCT\u2019s fixed sentence once (it showed NOTHING before); ONE not-planned step', async () => {
    srv = installStepServer(p, [{ reply: 'Sure.' }])
    const { say } = p.mount(...ONE())
    await say(MODEL_ONLY)
    await settled()
    expect(p.turns()).toBe(0)
    expect(count(p.transcript(), FAILED)).toBe(1)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
    const r = rows().find(x => x.paths.includes('v2'))
    expect(accountingSide(r.id)?.view?.templates).toEqual(['not-planned'])          // shadow attribution
    expect(recorded().some(b => String(b?.outcome || '').includes(FAILED))).toBe(false)
  })

  it('pin v2-bare-ack-after-landed (control): a bare "Sure." after a step that DID land stays as today: no sentence, the change stands', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: c.body.context.charts[0].ref, args: { timeframe: 'W' } }),
      { reply: 'Sure.' },
    ])
    const { say, board } = p.mount(...ONE())
    await say(MODEL_ONLY)
    await settled()
    expect(tfOf(board)).toBe('W')
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf().flat()).not.toContain(NOT_PLANNED_CAUSE)
  })

  it.each([['do it', 'approved'], ['no', 'refused (said on its card)']])('pin v2-bare-ack-after-card (control): "%s" on a card, then a bare "Sure." → no sentence (the card’s outcome was %s)', async (answer) => {
    const LISTS = [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }]
    srv = installStepServer(p, [
      (c) => ({ action: 'watchlist.create', target: [].concat(c.body.context.watchlistLibrary)[0].ref, args: { name: 'Momentum Review', as: null }, mode: 'propose' }),
      { reply: 'Sure.' },
    ])
    const { say } = p.mount(...TWO(), { watchlists: LISTS })
    await say('curate a momentum review collection')
    await settled()
    expect(p.proposals()).toHaveLength(1)
    await say(answer)
    await settled()
    expect(srv.resumes).toHaveLength(1)
    expect(count(p.transcript(), FAILED)).toBe(0)
  }, 30000)

})

describe('PR-A (AUDIT-1, W4): a card answered on a turn REBUILT by resumedTurn is never "nothing was done"', () => {
  it('pin v2-card-after-failed-pause: pause on a card → the response fails (!res.ok: finish clears active) → "do it" (afterCard → resumedTurn) → a bare "Sure." → no sentence, no not-planned; the card\u2019s outcome recorded', async () => {
    const LISTS = [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }]
    const STOPPED = 'The step server stopped after the card.'
    srv = installStepServer(p, [
      (c) => ({ action: 'watchlist.create', target: [].concat(c.body.context.watchlistLibrary)[0].ref, args: { name: 'Momentum Review', as: null }, mode: 'propose' }),
      { reply: 'Sure.' },                                                        // the resumed turn's end: a bare acknowledgement
    ])
    // the paused response FAILS: after `paused`, an error event instead of the paused final → agentTurnV2 { ok: false } →
    // finish() pushes the error and clears `active`, while `paused` (set by runGroup on 'proposed') stays
    const base = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      if (String(url) === '/api/agent/turn/step' && init.body && JSON.parse(init.body).status === 'proposed' && srv.stream) {
        const st = srv.stream, emit = st.emit
        st.emit = (ev) => (ev.t === 'final' ? emit({ t: 'error', status: 500, detail: STOPPED }) : emit(ev))
      }
      return base(url, init)
    }
    const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
    await say('curate a momentum review collection')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    expect(p.proposals()).toHaveLength(1)
    expect(plain(p.transcript())).toContain(STOPPED)                             // the failed response, said
    await say('do it')                                                           // afterCard → resumedTurn (active was cleared)
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    expect(srv.resumes).toHaveLength(1)
    expect(srv.resumes[0]).toMatchObject({ status: 'done' })                    // the card's outcome recorded and sent
    expect(board.state.server.lists.map(l => l.name)).toEqual(['Swing', 'Momentum Review'])
    expect(count(p.transcript(), FAILED)).toBe(0)                                // never "nothing was done" after a card they acted on
    expect(stepsOf().flat()).not.toContain(NOT_PLANNED_CAUSE)
  }, 40000)
})

describe('PR-A (AUDIT-2 a/b/c): a v2 turn with no step that SAYS something is never the sentence, never not-planned', () => {
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
  const shownOnly = async (reply, { routingV2 = false } = {}) => {
    srv = installStepServer(p, [{ reply }])
    if (routingV2) {
      // the NLM-1 read-back path (steps.js finish: turn.stepRefs) is armed only with routing v2 on: config + this browser
      const base = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        const r = await base(url, init)
        if (url !== '/api/agent/config') return r
        return new Response(JSON.stringify({ ...(await r.json()), routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      localStorage.setItem('uct.agent.routingV2', '1')
    }
    const { say } = p.mount(...ONE())
    await say(MODEL_ONLY)
    await settled()
    if (routingV2) expect(routingV2Active()).toBe(true)
    expect(p.turns()).toBe(0)
    expect(plain(p.transcript())).toContain(reply)
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf()).toEqual([['done', 'answered']])          // v2 arming blocker #3: ONE step, answered (as v1's talk answer)
  }
  afterEach(() => { localStorage.removeItem('uct.agent.routingV2') })

  it('pin v2-information-answer (a): an explanation answered in real text, no step → shown; no sentence, no not-planned', async () => {
    await shownOnly('RSI is a momentum oscillator that runs from 0 to 100; above 70 is usually called overbought.')
  })

  it('pin v2-readback-path-no-step (b): routing v2 on (the NLM-1 read-back path armed), no step, a real reply → shown; no sentence, no not-planned', async () => {
    await shownOnly('Your board has one daily SPY chart with no indicators on it.', { routingV2: true })
  })

  it('pin v2-short-substantive (c): a short substantive answer is not a bare acknowledgement → shown; no sentence, no not-planned', async () => {
    await shownOnly('Yes, it’s above its 50-day.')
  })

  it('pin bare-ack-pattern (c): useAgent.BARE_ACK (the ONE pattern steps.js finish uses) matches pure acknowledgements only', () => {
    expect(String(BARE_ACK)).toBe('/^(?:on it|sure(?: thing)?|ok(?:ay)?|got it|will do|doing (?:it|that)(?: now)?|right away|coming (?:right )?up|done|one moment|one sec)[.!…]*$/i')
    for (const t of ['Sure.', 'sure thing!', 'OK', 'Okay.', 'Got it.', 'On it.', 'Will do!', 'Doing it now.', 'Right away.', 'Coming right up.', 'Done.', 'One moment…', 'One sec.'])
      expect(BARE_ACK.test(t), t).toBe(true)
    for (const t of ['Yes, it’s above its 50-day.', 'Yes.', 'No.', 'Sure, NVDA is above its 50-day.', 'Done: RSI is 55.', 'OK, the 20 EMA is above the 50.',
      'It is above its 50-day.', 'Above.', 'Sure — it closed higher.', 'Got it, 3 charts are open.'])
      expect(BARE_ACK.test(t), t).toBe(false)
  })
})

describe('v2 arming blocker #3: a v2 turn with no step is accounted by what the server saw', () => {
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
  const turn = async (item) => {
    srv = installStepServer(p, [item])
    const { say } = p.mount(...ONE())
    await say(MODEL_ONLY)
    await settled()
    expect(p.turns()).toBe(0)
  }

  it('pin v2-unplanned-refused-call: the server refused the model’s change (unplanned) → the sentence once, ONE not-planned step, never answered', async () => {
    await turn({ reply: 'I couldn’t make that change.', unplanned: true })
    expect(count(p.transcript(), FAILED)).toBe(1)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
  })

  it('pin v2-unplanned-said: the server replaced a claim with NOTHING_DONE (unplanned_said) → no second sentence, ONE not-planned step', async () => {
    await turn({ reply: NOTHING_DONE, unplanned: true, unplanned_said: true })
    expect(count(p.transcript(), 'nothing in UCT changed')).toBe(1)
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
  })

  it('pin v2-stop-not-answered: a turn the server stopped before any step (no `answered`) is never accounted answered', async () => {
    await turn({ reply: 'I stopped there: that request reached one turn’s AI budget. What is done is shown above; ask for the rest on its own.', stop: true })
    expect(count(p.transcript(), FAILED)).toBe(0)
    expect(stepsOf().flat()).not.toContain('answered')
  })

  it('pin v2-bare-ack-still-not-planned: a bare acknowledgement is not-planned even though it carries no server flag of its own', async () => {
    await turn({ reply: 'Okay.' })
    expect(count(p.transcript(), FAILED)).toBe(1)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
  })
})

describe('PR-A: the not-planned cause is in every list that counts or renders a cause (no drift)', () => {
  it('ENVELOPE_MAP.unplanned, CAUSES under its outcome, the row schema, the server\u2019s accepted causes, the template and its line', () => {
    expect(NOT_PLANNED_OUTCOME).toBe('unsupported')
    expect(NOT_PLANNED_CAUSE).toBe('not-planned')
    expect(ENVELOPE_MAP.unplanned).toEqual({ outcome: NOT_PLANNED_OUTCOME, cause: NOT_PLANNED_CAUSE })
    expect(CAUSES[NOT_PLANNED_OUTCOME]).toContain(NOT_PLANNED_CAUSE)
    const schema = JSON.parse(fs.readFileSync(path.join(HERE, 'ledger', 'row.schema.json'), 'utf8'))
    expect(JSON.stringify(schema)).toContain(`"${NOT_PLANNED_CAUSE}"`)
    const stats = fs.readFileSync(path.join(REPO, 'api', 'services', 'uct_agent', 'ledger_stats.py'), 'utf8')
    const causes = stats.match(/\nCAUSES = \(([^)]*)\)/)
    expect(causes && causes[1]).toContain(`"${NOT_PLANNED_CAUSE}"`)
    const step = { outcome: { outcome: NOT_PLANNED_OUTCOME, cause: NOT_PLANNED_CAUSE } }
    expect(templateOf(step)).toBe('not-planned')
    expect(lineText({ step: 's1', span: null, template: 'not-planned' }, '', null, new Map([['s1', 'that request']]))).toBe('Not done: that request \u2014 no change was planned for it.')
  })

  it('the shadow report prints the not-planned count on its own line, beside the accounted rate (AUDIT-2)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unplanned-a30c-'))
    const step = (o, c) => ({ spanSource: 'whole', outcome: { outcome: o, cause: c } })
    fs.writeFileSync(path.join(dir, 'f.json'), JSON.stringify({ file: 'f', tests: 1, orphans: 0, unmapped: 0, openAtEnd: 0, schemaProblems: 0,
      rows: [{ entry: 'send', final: { outcome: 'unsupported' }, census: { unattributed: 0, late: 0 }, paths: ['model'],
        steps: [step('unsupported', 'not-planned'), step('unsupported', 'not-planned'), step('done', 'answered')] }] }))
    const out = execFileSync(process.execPath, [path.join(HERE, 'ledger', '__census__', 'shadowReport.mjs'), dir], { encoding: 'utf8' })
    fs.rmSync(dir, { recursive: true, force: true })
    expect(out).toMatch(/\n {2}not-planned \(a plan with no op left; counted not done\) 2 · accounted 1\n/)
  })
})

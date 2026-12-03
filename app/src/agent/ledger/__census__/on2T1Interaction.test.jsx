// M1 ON-2 × T1-choice — the INTERACTION, through the REAL switch path. No mock of ledgerMode or of the flag module and no
// _setLedgerTestMode: the mode comes only from the browser key 'uct.agent.ledger' and GET /api/agent/config `ledger` (as the
// server answers a listed admin), read per request by flag.js and agentClient.withTurnLedger.
//   * key on + config on (planner v1): the crossed two-chart plan is ASKED ("Apply as I read it"); Apply writes the reading
//     (NVDA weekly, AMD monthly); the v1 turn body carries ledger:'on'.
//   * CONTROL — key on + config shadow: effective shadow → master's write (the crossed plan as the model sent it), no question,
//     and the turn body has no `ledger` key.
// Mutant (hand-run): drop 'on' from flag.js ACCEPTED_MODES → the key and the config both read off → never asked → this fails.
// The plan: "switch NVDA to weekly and AMD to monthly", the model's ops crossed (AMD weekly, NVDA monthly), honest items
// (the setup of t1Choice.test.jsx).
import { describe, it, expect, afterEach } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { LEDGER_KEY, ledgerMode } from '../flag'
import { _resetLedger, ledgerCensus } from '../ledger'
import * as client from '../../agentClient'

afterEach(() => { cleanup(); _resetLedger(); client._resetAgentConfig(); try { localStorage.clear() } catch { /* */ } })

const TEXT = 'switch NVDA to weekly and AMD to monthly'
async function run(serverLedger, pick = null) {
  _resetLedger()
  const p = setupPanel()                                         // (clears localStorage and installs its fetch)
  const harnessFetch = globalThis.fetch
  const config = { ledger: serverLedger, planner: 'v1' }        // what /api/agent/config answers a listed admin (stream off: /turn)
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === '/api/agent/config') {
      p.st.calls.push([init.method || 'GET', String(url), null])
      return new Response(JSON.stringify(config), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return harnessFetch(url, init)
  }
  client._resetAgentConfig()
  localStorage.setItem(LEDGER_KEY, 'on')                         // the admin's own browser key
  await client.loadAgentConfig()
  const mode = ledgerMode()
  const m = p.mount(...TWO())
  p.st.envelopes.push((b) => {
    const ref = (label) => b.context.charts.find(c => c.label === label).ref
    const tf = (r, t) => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: t } })
    const env = p.env('apply', [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')])          // crossed
    env.items = [
      { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    return env
  })
  await m.say(TEXT)
  await p.idle()
  const tfOf = (id) => { const w = m.board.state.widgets.find(x => x.id === id); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const asked = !!screen.queryByRole('button', { name: 'Apply as I read it' })
  const text = screen.getByTestId('agent-transcript').textContent
  const before = [tfOf('cl'), tfOf('cr')]
  if (pick && asked) { await m.click(pick); await p.idle() }
  const out = { mode, asked, text, before, board: [tfOf('cl'), tfOf('cr')], cards: p.proposals().length, turns: p.turns(),
    body: p.lastTurnBody(), configAsked: p.st.calls.some(c => c[1] === '/api/agent/config'), tc: ledgerCensus().targetChecks }
  cleanup()
  return out
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 ON-2 × T1 · the switch reaches the "Apply as I read it" choice (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  it('key on + config on: effective on, the crossed plan is ASKED, nothing written yet, and the v1 turn body carries ledger:on', async () => {
    const o = await run('on')
    expect(o.configAsked).toBe(true)
    expect(o.mode).toBe('on')
    expect(o.asked).toBe(true)
    expect(o.text).toMatch(/I read each part of your request as being about these charts:/)
    expect(o.before).toEqual(['D', 'D'])
    expect(o.cards).toBe(0)
    expect(o.tc.T1).toEqual({ ask: 1 })
    expect(o.turns).toBe(1)
    expect(o.body.ledger).toBe('on')
  }, 60000)
  it('key on + config on: "Apply as I read it" writes the reading — NVDA weekly, AMD monthly — with no second model call', async () => {
    const o = await run('on', 'Apply as I read it')
    expect(o.asked).toBe(true)
    expect(o.board).toEqual(['W', 'M'])
    expect(o.turns).toBe(1)
    expect(o.body.ledger).toBe('on')
  }, 60000)
  it('CONTROL — key on + config shadow: effective shadow, master\'s write (the crossed plan), no question, no ledger key on the body', async () => {
    const o = await run('shadow', 'Apply as I read it')
    expect(o.configAsked).toBe(true)
    expect(o.mode).toBe('shadow')
    expect(o.asked).toBe(false)
    expect(o.text).not.toMatch(/I read each part of your request as being about these charts:/)
    expect(o.board).toEqual(['M', 'W'])
    expect(o.cards).toBe(0)
    expect(o.turns).toBe(1)
    expect('ledger' in o.body).toBe(false)
  }, 60000)
})

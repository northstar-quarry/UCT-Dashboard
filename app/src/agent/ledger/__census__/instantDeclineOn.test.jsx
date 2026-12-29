// M1 PR2b — under `on`, the NLM-1 INSTANT gate HONOURS a step-target decline (AUDIT-2 round 2: the line
// `if (rails.steps(…instant…)?.decline) return 'step-target'` had no test — a mutant removing it survived every ledger test).
// The instant coverage case (deixis#60, routing v2): "make TSLA 60m, also switch this to 1M" with a chart clicked — the instant
// reader writes TSLA alone (with the other clause's value) and never the clicked chart. Under `on` the step check DECLINES that
// reading: the message goes to the MODEL (one turn) and NOTHING is written instantly. The model here answers with no plan, so the
// board is exactly as it was. Shadow: the decline is counted only — the instant write is master's.
// `on` through the flag's test seam, cap lifted in this file only.
// #4096 (backlog #3): spelled "switch" (was the corpus's "swtich") — a misspelling now goes to the model before any instant
// reading, so the gate's decline is exercised on the correctly spelled phrasing (the same instant reading).
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup } from '@testing-library/react'
import { setupPanel, bareSettings } from '../../testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const SYMS = ['SPY', 'QQQ', 'NVDA', 'TSLA']
const TEXT = 'make TSLA 60m, also switch this to 1M'
async function run(mode) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  localStorage.setItem('uct.agent.routingV2', '1')
  _resetAgentConfig(); await loadAgentConfig()
  const widgets = SYMS.map((s, i) => ({ id: `w${i}`, x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, SYMS[i]])))
  p.select('w2')                                                  // NVDA clicked: "this"
  await m.say(TEXT)
  await p.idle()
  const tfOf = (s) => { const w = m.board.state.widgets.find(x => x.id === `w${SYMS.indexOf(s)}`); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const out = { turns: p.turns(), board: Object.fromEntries(SYMS.map(s => [s, tfOf(s)])), tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}
const UNCHANGED = { SPY: 'D', QQQ: 'D', NVDA: 'D', TSLA: 'D' }

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 PR2b · the instant gate honours a step-target decline under `on` (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
describe('under `on` the instant gate honours a step-target decline: the model is asked, nothing is written instantly', () => {
  it('on: declined — one model turn, the board exactly as it was (no instant write of TSLA)', async () => {
    const o = await run('on')
    expect(o.tc.decline).toBe(1)
    expect(o.tc.T1).toEqual({ uncovered: 1 })
    expect(o.turns).toBe(1)
    expect(o.board).toEqual(UNCHANGED)
  }, 60000)
  it('shadow: the decline is only counted — the instant reading is written as master writes it, no model turn', async () => {
    const o = await run('shadow')
    expect(o.tc.decline).toBe(1)
    expect(o.turns).toBe(0)
    expect(o.board).toEqual({ ...UNCHANGED, TSLA: '1' })
  }, 60000)
  it('off: master\'s — the instant write, no check, no model turn', async () => {
    const o = await run('off')
    expect(o.tc.calls).toBe(0)
    expect(o.turns).toBe(0)
    expect(o.board).toEqual({ ...UNCHANGED, TSLA: '1' })
  }, 60000)
})
})

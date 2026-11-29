// M1 PR1 — a step a whole reading RAN and then TOOK BACK is never "done" (worker C, 11-28): G1/G2 F2 on routing v2 — NLM-1
// reads "Change SPY to the 1-hour timeframe and then change it to QQQZ" as two steps, step 1 commits, step 2 refuses, step 1 is
// taken back and the message goes on to the planner whole. The row: s1 refused/taken-back, the re-read a fresh whole step.
// Off and shadow: the same transcript and request bodies.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, bareSettings } from '../../testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { routingV2Active } from '../../nlm1/flag'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import { schemaProblems } from '../validate'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })
const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
const wire = (calls) => JSON.stringify(calls.filter(c => c[0] === 'POST' && String(c[1]).startsWith('/api/agent/')), (k, v) => (TIMINGS.has(k) ? undefined : v))

async function run(mode, text) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  localStorage.setItem('uct.agent.routingV2', '1')
  _resetAgentConfig(); await loadAgentConfig()
  expect(routingV2Active()).toBe(true)
  const widgets = ['SPY', 'NVDA'].map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, { 'N:w0': 'SPY', 'N:w1': 'NVDA' })
  await m.say(text)
  const out = { transcript: p.transcript().replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>'), calls: wire(p.st.calls), census: ledgerCensus(), tf: m.board.state.widgets.map(w => w.opts?.tf) }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe('taken back is never done', () => {
  it.each(['Change SPY to the 1-hour timeframe and then change it to QQQZ', 'Switch SPY to bars and change it to XYZQ'])('%s', async (text) => {
    const off = await run('off', text)
    const sh = await run('shadow', text)
    expect(sh.transcript).toBe(off.transcript)
    expect(sh.calls).toBe(off.calls)
    expect(sh.tf).toEqual(['D', 'D'])                                     // the board is as it was
    const [r] = sh.census.rows
    expect(sh.census.rows).toHaveLength(1)
    expect(schemaProblems(r)).toEqual([])
    const s1 = r.steps.find(s => s.spanSource === 'rewrite')
    expect(s1, JSON.stringify(r.steps)).toBeTruthy()
    expect(s1.outcome).toMatchObject({ outcome: 'refused', cause: 'taken-back' })
    expect(r.steps.some(s => s.spanSource === 'whole')).toBe(true)      // the planner's re-read, a step of its own
    expect(r.steps.filter(s => s.spanSource === 'rewrite').every(s => s.outcome?.outcome !== 'done')).toBe(true)
  }, 60000)
})

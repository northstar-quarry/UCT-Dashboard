// V2 FAST-PATH YIELD and the coach: a coach message is never v2's (the server serves the coach on planner v1), so with
// planner v2 AND the yield on, the coach's instant answer stays instant: no model turn, no step request.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { _resetAgentConfig, noteConversation } from './agentClient'
import './terminalWaves'
import { _resetCoachForTest } from './capabilities/coach'
import { loadConcepts, _resetConceptsForTest } from './coach/concepts'
import { _resetConsentForTest } from './coach/consent'
import { _resetObserveForTest } from './coach/observe'
import { FOOTER } from './coach/guard'
import { setupPanel, ONE } from './testing/panelHarness'

vi.mock('./trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't-coach' }))
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const CONCEPTS = [
  { id: 'breakouts-and-failure', title: 'Breakouts and failed breakouts', aliases: ['breakout', 'failed breakout'], observe: 'none', text: 'Breakouts and failed breakouts. A move through a level. Uncertainty: it may fail.', sections: {} },
]
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  _resetAgentConfig(); _resetConceptsForTest(); _resetObserveForTest(); _resetCoachForTest(); _resetConsentForTest()
  noteConversation('ac_1')
})

describe.each([
  ['flag absent', {}],
  ['yield on', { v2_fastpath: 'yield', v2_ask: true }],
])('planner v2, coach served, %s', (_, extra) => {
  it('a coach message is answered instantly by the coach: no model turn, no step request', async () => {
    const p = setupPanel()
    const calls = []
    const base = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = String(url)
      calls.push(u)
      if (u === '/api/agent/config') return json({ stream: false, data: false, data_kinds: [], coach: true, planner: 'v2', ...extra })
      if (u === '/api/agent/coach/concepts') return json({ concepts: CONCEPTS, footer: FOOTER })
      if (/\/state\/coachConsent$/.test(u)) return json({ key: 'coachConsent', value: null })
      return base ? base(url, init) : json({})
    })
    const { say } = p.mount(...ONE('NVDA'))
    await loadConcepts()
    const before = p.turns()
    const out = await say('coach me on a failed breakout')
    expect(out).toContain('A move through a level.')
    expect(p.turns()).toBe(before)
    expect(calls.filter(u => u.startsWith('/api/agent/turn'))).toEqual([])
  }, 30000)
})

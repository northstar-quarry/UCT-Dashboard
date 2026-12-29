// M1 PR2a — THE INSTANT-PATH COVERAGE GAP, PINNED (NL corpus 11-29, deixis#60; evidence for the instant coverage rule).
// "make TSLA 60m, also switch this to 1M" on a 4-chart board with a chart clicked, routing v2: the instant reader takes it and
// writes ONE chart — TSLA, with the other clause's value — and never writes the clicked chart the second clause points at.
// Nothing is asked: master writes it silently. The PR2a check, as it stood, could not see it: the reading is one whole-message
// step (T1 never judges that in a two-clause message — the WHOLE_SPAN false-hit fix) and only one chart is written (T3 needs 2).
// This file pins master's behaviour and what the check WOULD do (shadow: counted, nothing changes): with the instant coverage
// rule (stepTargets.js checkSteps) it declines — the reading leaves a clause that points at a chart unserved.
// #4096 (backlog #3): the corpus phrasing was misspelled ("swtich"); a misspelling now goes to the model before any instant
// reading, so the gap is pinned on the correctly spelled phrasing (same instant reading, same write), and the misspelled one
// is pinned below as the model's.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, bareSettings } from '../../testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const SYMS = ['SPY', 'QQQ', 'NVDA', 'TSLA']
export const GAP_TEXT = 'make TSLA 60m, also switch this to 1M'

export async function runGap(mode, { v2 = true, click = 'NVDA', text = GAP_TEXT } = {}) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: v2 }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  localStorage.setItem('uct.agent.routingV2', v2 ? '1' : '0')
  _resetAgentConfig(); await loadAgentConfig()
  const widgets = SYMS.map((s, i) => ({ id: `w${i}`, x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, SYMS[i]])))
  if (click) p.select(`w${SYMS.indexOf(click)}`)
  await m.say(text)
  await p.idle()
  const tfOf = (s) => { const w = m.board.state.widgets.find(x => x.id === `w${SYMS.indexOf(s)}`); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const out = { model: p.turns() > 0, board: Object.fromEntries(SYMS.map(s => [s, tfOf(s)])), asked: /\?/.test(p.transcript().split(text).pop() || ''), tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe('the instant coverage gap (deixis#60, routing v2): master writes ONE chart silently; the check now WOULD decline it to the model', () => {
  for (const click of ['NVDA', 'SPY', 'QQQ']) {
    it(`click ${click}: "${GAP_TEXT}"`, async () => {
      const off = await runGap('off', { click })
      expect(off.model).toBe(false)                                              // the instant reader took it (no model call)
      expect(off.asked).toBe(false)                                              // nothing asked
      expect(off.board).toEqual({ SPY: 'D', QQQ: 'D', NVDA: 'D', TSLA: '1' })     // MASTER: TSLA gets the other clause's 1 minute;
                                                                                 // its own 60m is dropped; the clicked chart untouched
      const sh = await runGap('shadow', { click })
      expect(sh.board).toEqual(off.board)                                        // shadow changes nothing
      expect(sh.tc.byPath).toEqual({ fast: 1 })                                  // the NLM-1 instant gate's check ran
      // before the instant coverage rule: NO hit (one whole-message step; one chart written). With it: the clause pointing at the
      // clicked chart is unserved → the instant reading WOULD decline (under `on`: the message goes to the model as v1 sends it)
      expect([sh.tc.decline, sh.tc.T1, sh.tc.T3]).toEqual([1, { uncovered: 1 }, {}])
    }, 60000)
  }
  it('the misspelled corpus phrasing ("swtich", #4096) goes to the model: no instant write, the board exactly as it was', async () => {
    const off = await runGap('off', { text: GAP_TEXT.replace('switch', 'swtich') })
    expect(off.model).toBe(true)
    expect(off.board).toEqual({ SPY: 'D', QQQ: 'D', NVDA: 'D', TSLA: 'D' })
  }, 60000)
})

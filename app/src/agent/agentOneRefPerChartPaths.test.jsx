// ONE REF PER CHART (#3996) — the two remaining `host` call sites, pinned (AUDIT O4, O6). Through the REAL panel; the model is
// scripted (no paid call).
//
// O4 — steps.js, the v2 step LOG's fallback (a plan group whose screened ops no longer pair 1:1 with its steps: here an unasked
// indicator.previewDraft dropped by screenModelOps M1). The log entry is re-resolved with translateRefs(…, host); NLM-1's
// read-back reads that entry's chart. An indicator.add addressed by its chart's `indicators` ref (the ref that LISTS the ids):
// without the host the log keeps the indicators ref, the read-back finds no chart for it and reports a step that RAN as
// "Not in place". (A chart's own c# ref reads the same either way — chartOfIndicatorEdits(c) falls back to the chart ref
// itself — so the kill uses the indicators ref; named reason, not "a sibling catches it".)
//
// O6 — useAgent.js, NL-1's repair preflight: the first plan is checked through translateRefs(…, host). An indicator write on
// a chart's c# ref is valid (fix 3); without the host it reads as refused and the plan goes back to the model for a needless
// repair call. Pinned: ONE model call, and the write lands.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase, chartsOf } from './qa/capabilityRegression/testing/harness'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { buildContext } from './capabilities'
import { planOps, collectTargets, prepareOps } from './executor'
import { commitPlan } from './runtime'
import { setOwnedDefinitionSource, _resetProposedPlans } from './capabilities/indicatorEdits'
import { AuthContext } from '../context/AuthContext'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { adoptOverlayAverages } from '../components/chart/maAdoption'
import { NL1_KEY } from './nl1/interpreter'
import AgentPanel from './AgentPanel'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); try { localStorage.removeItem(NL1_KEY) } catch { /* */ } })

const RSI14 = { defId: 'rsi', inputs: [{ key: 'period', value: 14 }] }

describe('O4: the v2 step log’s fallback resolves an indicators ref to its chart (steps.js, host)', () => {
  it('group [unasked preview (dropped), RSI on NVDA by its indicators ref] + RSI on AMD → both read back as in place', async () => {
    const indRef = (c, sym) => (c.body.context.indicators || []).find(e => e.symbol === sym)?.ref
    const script = [
      (c) => ({ group: [
        { action: 'indicator.previewDraft', target: (c.body.context.charts || [])[0]?.ref, args: { chart: (c.body.context.charts || [])[0]?.ref } },
        { action: 'indicator.add', target: indRef(c, 'NVDA'), args: RSI14 },
      ] }),
      (c) => ({ action: 'indicator.add', target: indRef(c, 'AMD'), args: RSI14 }),
      { reply: '' },
    ]
    const m = mountCase('TWO', { seed: { nlm1: true }, stepScript: script })
    _resetAgentConfig()
    await loadAgentConfig()
    await m.say('«scripted v2 turn»')            // the step server's words (an instant reader would take a plain sentence)
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || m.srv.stream) throw new Error('busy') }, { timeout: 15000 })
    const said = String(m.p.transcript())
    const rsiOn = (sym) => { const w = chartsOf(m.board).find(x => m.h.charts.read(x.id)?.symbol === sym); return (m.h.charts.read(w.id)?.cs?.indicatorInstances || []).filter(i => i.defId === 'rsi').length }
    expect(rsiOn('NVDA'), said).toBe(1)
    expect(rsiOn('AMD'), said).toBe(1)
    expect(said).toMatch(/Checked on your board: all \d+ checked steps/)
    expect(said).not.toMatch(/Not in place/)
  }, 60000)
})

// ── O6: NL-1's repair preflight (the panel + NL-1 ON exactly as agentNl1PreflightDefer.test.jsx mounts it) ─────────────
const CTX = { surface: 'charts' }
const load = (cs) => { const x = mergeChartSettings(JSON.stringify(cs || {})); return adoptOverlayAverages(x) || x }
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))
function board() {
  const s = { c1: { settings: {}, tf: 'D' }, c2: { settings: {}, tf: 'D' } }
  const META = { c1: ['Left chart (QQQ)', 'left', 'QQQ'], c2: ['Right chart (SPY)', 'right', 'SPY'] }
  const read = (ref) => (ref in s ? { ref, label: META[ref][0], position: META[ref][1], symbol: META[ref][2], tf: s[ref].tf, stored: s[ref].settings, cs: load(s[ref].settings), linkedCount: 0 } : null)
  return { s, host: {
    charts: { list: () => Object.keys(s).map(read), read, commit: (ref, p) => { if ('settings' in p) s[ref].settings = clone(p.settings); if ('tf' in p) s[ref].tf = p.tf; return true },
      canManageIndicators: () => true, canCreateIndicator: () => true },
    persist: async () => ({ ok: true }), widgetInSync: async () => ({ ok: true }), otherWidgets: () => [],
  } }
}
const rsiOf = (b, ref) => (load(b.s[ref].settings).indicatorInstances || []).find(i => i.defId === 'rsi')

describe('O6: NL-1’s repair preflight reads a chart’s c# ref as that chart (useAgent, host) — no needless repair', () => {
  let turns, script
  beforeEach(async () => {
    setOwnedDefinitionSource(() => []); _resetProposedPlans()
    turns = []
    try { localStorage.clear() } catch { /* */ }
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json' } })
      if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { const body = JSON.parse(init.body); turns.push(body); return json(await script(body, turns.length)) }
      if (url === '/api/agent/record') return json({ conversationId: 'c1' })
      if (url === '/api/agent/config') return json({ stream: false, nl1: true })
      if (String(url).startsWith('/api/user-definitions')) return json({ definitions: [] })
      if (String(url).startsWith('/api/live-prices')) return json({})
      return json({ conversations: [] })
    })
    localStorage.setItem(NL1_KEY, '1'); _resetAgentConfig(); await loadAgentConfig()
  })

  it('“set the RSI length on SPY to 21”, planned on SPY’s chart ref → ONE model call; the RSI is 21; QQQ’s untouched', async () => {
    const b = board()
    for (const ref of ['c1', 'c2']) {        // an RSI 14 on each chart (the same instance id shape on both)
      buildContext(b.host, CTX)
      const ops = [{ action: 'indicator.add', target: `ixe:${ref}`, args: RSI14 }]
      const env = await prepareOps(ops)
      const p = planOps(collectTargets(b.host, ['indicatorEdits']), ops, env, CTX)
      expect(p.ok, JSON.stringify(p.refusals)).toBe(true)
      expect((await commitPlan(b.host, p, { env, ctx: CTX })).ok).toBe(true)
    }
    _resetProposedPlans()
    const spyId = rsiOf(b, 'c2').instanceId
    script = (body) => {
      const chart = (body.context.charts || []).find(c => c.symbol === 'SPY')?.ref
      return { conversationId: 'c1', usage: {}, envelope: { disposition: 'apply', reply: 'Done.', question: null, unsupported_category: null, correction: null,
        ops: [{ action: 'indicator.update', target: chart, args: { instance: spyId, inputs: [{ key: 'period', value: 21 }] } }] } }
    }
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AuthContext.Provider value={{ isPaid: true, user: { id: 1, role: 'admin' }, loading: false }}><AgentPanel host={b.host} onClose={() => {}} /></AuthContext.Provider></SWRConfig>)
    const box = screen.getByLabelText('Message UCT Agent')
    const idle = async () => { await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 }); await new Promise(r => setTimeout(r, 300)) }
    await idle()
    fireEvent.change(box, { target: { value: 'set the RSI length on SPY to 21' } }); fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await idle()
    for (let k = 0; k < 3; k++) {          // indicator.update may be a card: approve it
      const card = [...document.querySelectorAll('[data-testid=agent-proposal][data-status=pending]')].pop()
      if (!card) break
      fireEvent.click([...card.querySelectorAll('button')].find(x => x.textContent === 'Apply'))
      await idle()
    }
    const said = screen.getByTestId('agent-transcript').textContent
    expect(turns.filter(t => t.repair).length, said).toBe(0)
    expect(turns.length, said).toBe(1)
    expect(Number(rsiOf(b, 'c2')?.inputs?.period), said).toBe(21)
    expect(Number(rsiOf(b, 'c1')?.inputs?.period), said).toBe(14)
  }, 60000)
})

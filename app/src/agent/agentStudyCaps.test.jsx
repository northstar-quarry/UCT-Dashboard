// Research S4-3 (DRAFT; design C:/w/RESEARCH-S4-BROWSER-DESIGN.md): study.catalog + study.run.
//  • registered ONLY when /config says `study: true` AND both kinds are served: otherwise the manifest is exactly as before;
//  • study.run is localOnly (and in the server's LOCAL_ONLY_ACTIONS: qa/modelIsolation.test.jsx); study.catalog is not;
//  • end to end (scripted gateway, planner v1, an armed admin): the request carries study.* AFTER its budgeted routing
//    (option B 11-30: qa/capabilityRegression/plannerV1StudyOutsideBudget.test.jsx); the model plans study.catalog then study.run; the member sees the study; the outcome row
//    carries only the rs: refs (S4-2); no member value reaches any model-bound request.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability, manifestFor } from './capabilities'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest, studyServed } from './capabilities/study'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve']
const MEMBER_ONLY = '987654.32'
const REF = 'rs:t_e2e:n1'

async function withConfig(cfg) {
  _unregisterStudyForTest()
  _resetAgentConfig()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(cfg), { status: 200, headers: { 'content-type': 'application/json' } }))
  await loadAgentConfig()
  registerServerGatedBuiltins()
  globalThis.fetch = saved
  return [...allCapabilityNames()].filter(n => n.startsWith('study.')).sort()
}

describe('registered only when /config says study, with both kinds served', () => {
  afterEach(() => { _unregisterStudyForTest(); _resetAgentConfig() })
  it('off (no study key, or study false, or a kind missing): nothing registers; the manifest is as before', async () => {
    const base = { stream: false, data: true, data_kinds: KINDS, planner: 'v1' }
    expect(await withConfig(base)).toEqual([])
    expect(await withConfig({ ...base, study: false })).toEqual([])
    expect(await withConfig({ ...base, study: 'yes' })).toEqual([])
    expect(await withConfig({ ...base, study: true, data_kinds: ['study.run'] })).toEqual([])
    expect(await withConfig({ ...base, study: true, data: false })).toEqual([])
    expect(studyServed()).toBe(false)
  })
  it('on: study.catalog (not local) and study.run (localOnly)', async () => {
    expect(await withConfig({ stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true })).toEqual(['study.catalog', 'study.run'])
    expect(getCapability('study.run').localOnly).toBe(true)
    expect(getCapability('study.catalog').localOnly).toBeFalsy()
    for (const n of ['study.catalog', 'study.run']) {
      expect(getCapability(n).fast, n).toBeFalsy()                        // no fast path: the model chooses it
      expect(getCapability(n).query, n).toBe(true)
    }
  })
  it('(2026-12-05) study.run declares its plan a JSON OBJECT (jsonObject: the plan’s own keys) and the manifest carries it; others carry no such key', async () => {
    await withConfig({ stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true })
    const m = manifestFor({ surface: 'charts' })
    expect(m.find(c => c.name === 'study.run').jsonObject).toEqual({ plan: ['v', 'nodes', 'show', 'dates'] })
    expect(m.filter(c => 'jsonObject' in c).map(c => c.name)).toEqual(['study.run'])
  })
})

describe('end to end: catalog, then a study; the member sees it, the model never gets a value', () => {
  let envelopes, records, turnBodies
  beforeEach(async () => {
    envelopes = []; records = []; turnBodies = []
    try { localStorage.clear() } catch { /* */ }
    await withConfig({ stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true })
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
      const body = init.body ? JSON.parse(init.body) : null
      if (url === '/api/agent/turn') { turnBodies.push(init.body); return json({ conversationId: 'c1', envelope: envelopes.shift()(body), usage: {} }) }
      if (url === '/api/agent/record') { records.push(body); return json({ conversationId: 'c1' }) }
      if (url === '/api/agent/data' && body?.kind === 'catalog.describe') {
        return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], data: { datasets: [{ id: 'fundamentals.quarterly', fields: [{ key: 'revenue', model: 'values' }] }] } })
      }
      if (url === '/api/agent/data' && body?.kind === 'study.run') {
        const iso = (o) => ({ ...o, isolated: true })
        return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
          data: iso({ nodes: [iso({ id: 'n1', status: 'ok', handle: iso({ type: 'table', ref: REF }) })],
            answer: iso({ header: 'Source: UCT financial statements.', text: `NVDA revenue ${MEMBER_ONLY}`, notes: [],
              tables: [iso({ columns: [{ key: 'symbol' }, { key: 'revenue' }], rows: [iso({ symbol: 'NVDA', revenue: MEMBER_ONLY })] })] }) }) })
      }
      if (String(url).startsWith('/api/live-prices')) return json({})
      if (url === '/api/agent/config') return json({ stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true })
      return json({ conversations: [] })
    })
  })
  afterEach(() => { vi.restoreAllMocks(); _unregisterStudyForTest(); _resetAgentConfig() })
  const mount = () => {
    const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'AAPL' })
    render(<AgentPanel host={board.host} onClose={() => {}} />)
    const box = screen.getByLabelText('Message UCT Agent')
    return async (t) => { await waitFor(() => expect(box.disabled).toBe(false), { timeout: 6000 }); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }) }
  }

  it('the study answer is shown, its row carries only the ref, and the next model request holds no value', async () => {
    const say = mount()
    const plan = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'read_periods', in: {}, args: { ds: 'fundamentals.quarterly', symbols: ['NVDA'], fields: ['revenue'], last: 8 } }], show: { tables: ['$n1'], summary: 'tables.v1' } })
    envelopes.push((b) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: 'study.catalog', target: b.context.stockData[0].ref, args: { ids: null, match: 'revenue' } },
        { action: 'study.run', target: b.context.stockData[0].ref, args: { plan } }] }))
    await say('NVDA revenue for the last 8 quarters')
    await waitFor(() => expect(records.some(r => r.outcomeData?.kind === 'answered')).toBe(true), { timeout: 6000 })
    // option B: the v1 request offers study.* to this armed admin, appended at its END (after the budgeted routing)
    const sent = JSON.parse(turnBodies[0]).capabilities.map(c => c.name)
    expect(sent.slice(-2)).toEqual(['study.catalog', 'study.run'])
    expect(sent.filter(n => n.startsWith('study.'))).toHaveLength(2)
    const row = records.find(r => r.outcomeData?.kind === 'answered')
    expect(row.outcomeData).toMatchObject({ actions: ['study.catalog', 'study.run'], local: true, study_refs: [REF] })
    expect(JSON.stringify(row.outcomeData.study_refs)).not.toContain(MEMBER_ONLY)
    await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toContain(MEMBER_ONLY), { timeout: 6000 })
    // the next turn: the model-bound request carries no value of the study (its history / context never hold it)
    envelopes.push(() => ({ disposition: 'answer', reply: 'ok', question: null, unsupported_category: null, ops: [] }))
    await say('thanks')
    await waitFor(() => expect(turnBodies.length).toBe(2), { timeout: 6000 })
    expect(turnBodies[1]).not.toContain(MEMBER_ONLY)
  }, 30000)
})

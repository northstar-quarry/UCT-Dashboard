// ⛔ RESEARCH-TO-EXECUTION HAS ITS OWN SERVER GATE (#3779 review, 2026-12-03). Read-only studies (study.catalog / study.run,
// and the server's study.explain) are ARMED in production for one admin; merging research-to-execution must not switch its
// WRITES on with them. Its gate is the existing kind allowlist: `study.openCharts` in /config data_kinds (the server's
// UCT_AGENT_DATA_KINDS; default off) — capabilities/study.js EXEC_KIND / studyExecArmed. It gates BOTH:
//   • study.openCharts' registration (so it is in no registry, manifest or model-bound capability list), and
//   • the kept study result SOURCE FAMILY (studyResults.js: lookup, available, resolve, hasStudyResult), so no ref-taking write
//     (widget.addCharts {from: <study>}, watchlist.add, …) can be fed by a study result.
// Study ARMED + gate OFF: (1) openCharts not registered; (2) addCharts {from: <study result>} refused by checkRefs, the board
// byte-identical; (3) study.run / study.catalog exactly as before. Gate ON: both work as today.
// Synthetic data only (made-up ZQ* symbols; a sentinel stands in for every value). The server half:
// tests/test_uct_agent_study_exec_gate.py.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability, getOutputSource, manifestFor, plannerV1Manifest, withOutsideBudget } from './capabilities'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest, studyArmed, studyExecArmed, EXEC_KIND } from './capabilities/study'
import { _clearStudyResultsForTest, keepStudyResult, studySource, hasStudyResult, studyRowsOf } from './capabilities/studyResults'
import { _resetStudyProvenanceForTest } from './studyProvenance'
import { _resetStudyLedgerForTest } from './studyLedger'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const STUDY_KINDS = ['catalog.describe', 'study.run', 'instrument.resolve']
// production's shape (2026-12-02): study armed for this admin, the research-to-execution gate NOT listed
const READ_ONLY = { stream: false, data: true, data_kinds: STUDY_KINDS, planner: 'v1', study: true }
const EXEC = { ...READ_ONLY, data_kinds: [...STUDY_KINDS, 'study.openCharts'] }
const MEMBER_ONLY = '424242.17'
const iso = (o) => ({ ...o, isolated: true })
const SCAN = iso({ columns: [{ key: 'symbol' }, { key: 'score' }], rows: ['ZQC', 'ZQD', 'ZQE'].map(symbol => iso({ symbol, score: MEMBER_ONLY })),
  model: 'values', lineage: ['fmp/fundamentals'] })
const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'scan', op: 'read', in: {}, args: {} }], show: { tables: ['$scan'] } })

let envelopes, bodies, dataCalls, cfg
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
async function loadConfig(c) {
  cfg = c
  _resetAgentConfig()
  await loadAgentConfig()
  registerServerGatedBuiltins()
}

beforeEach(() => {
  envelopes = []; bodies = []; dataCalls = []
  try { localStorage.clear() } catch { /* */ }
  _unregisterStudyForTest()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/config') return json(cfg)
    if (url === '/api/agent/turn') {
      bodies.push(init.body)
      const next = envelopes.shift() || (() => ({ disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null }))
      return json({ conversationId: 'c1', envelope: { question: null, unsupported_category: null, reply: '', ...next(body) }, usage: {} })
    }
    if (url === '/api/agent/record') return json({ conversationId: 'c1' })
    if (url === '/api/agent/data' && body?.kind === 'study.run') {
      dataCalls.push(body)
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [iso({ id: 'scan', status: 'ok', handle: iso({ type: 'table', ref: 'rs:t1:scan' }) })],
          answer: iso({ header: 'Synthetic study (fixture).', text: 'Study scan: 3 rows.', notes: [], tables: [SCAN] }) }) })
    }
    if (String(url).startsWith('/api/live-prices')) return json({})
    if (String(url).startsWith('/api/ticker-search')) return json({ results: [] })
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest(); _resetAgentConfig() })

const studyNames = () => [...allCapabilityNames()].filter(n => n.startsWith('study.')).sort()
const CTX = { surface: 'charts', createIndicator: true, manageIndicators: true }
/** Every list the model could be sent: the manifest, planner v1's study extras, and the whole v1 request (pool + extras). */
function modelBound() {
  const manifest = manifestFor(CTX)
  const { pool, extras } = plannerV1Manifest(manifest, { armed: studyArmed() })
  const whole = withOutsideBudget({ manifest: pool, routing: null }, extras, Infinity).manifest
  return { manifest: manifest.map(c => c.name), extras: extras.map(c => c.name), whole: whole.map(c => c.name) }
}

describe('(1) armed study WITHOUT the gate: study.openCharts is in no registry, manifest or model-bound list', () => {
  it('the gate is its own kind name, read from /config data_kinds', () => {
    expect(EXEC_KIND).toBe('study.openCharts')
  })
  it('READ-ONLY: not registered, not offered; study.catalog / study.run registered exactly as the read-only form', async () => {
    await loadConfig(READ_ONLY)
    expect(studyArmed()).toBe(true)
    expect(studyExecArmed()).toBe(false)
    expect(studyNames()).toEqual(['study.catalog', 'study.run'])
    expect(getCapability('study.openCharts')).toBe(null)
    const m = modelBound()
    for (const [where, names] of Object.entries(m)) expect(names.includes('study.openCharts'), where).toBe(false)
    expect(m.extras).toEqual(['study.catalog', 'study.run'])
    // (3) study.run is the read-only capability: a plan, nothing kept to reference, no hint of what a result could feed
    const run = getCapability('study.run')
    expect(run.args).toEqual({ type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false })
    expect(run.keeps).toBeUndefined()
    expect(`${run.summary} ${run.hints}`).not.toMatch(/openCharts|"from"|addCharts|watchlist/)
    expect(getCapability('study.catalog')).not.toBe(null)
  })
  it('WITH the gate: registered and offered, study.run takes `as` (as today)', async () => {
    await loadConfig(EXEC)
    expect(studyExecArmed()).toBe(true)
    expect(studyNames()).toEqual(['study.catalog', 'study.openCharts', 'study.run'])
    const m = modelBound()
    for (const [where, names] of Object.entries(m)) expect(names.includes('study.openCharts'), where).toBe(true)
    expect(getCapability('study.run').args.properties.as).toEqual({ type: ['string', 'null'] })
  })
  it('a /config reload that changes the gate re-registers study.* in the other form (on → off → on)', async () => {
    await loadConfig(EXEC)
    expect(studyNames()).toContain('study.openCharts')
    await loadConfig(READ_ONLY)
    expect(studyNames()).toEqual(['study.catalog', 'study.run'])
    expect(modelBound().whole.includes('study.openCharts')).toBe(false)
    await loadConfig(EXEC)
    expect(studyNames()).toEqual(['study.catalog', 'study.openCharts', 'study.run'])
  })
  it('without study at all, the gate alone registers nothing, and no study result is reachable', async () => {
    const { study: _s, ...noStudy } = EXEC
    await loadConfig(noStudy)
    expect(studyNames()).toEqual([])
    expect(studyExecArmed()).toBe(false)
    keepStudyResult('k', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }] })
    expect(getOutputSource('k')).toBe(null)
    expect(getOutputSource('lastStudy')).toBe(null)
    expect(hasStudyResult('k')).toBe(false)
  })
  // review condition 2 (12-03): data_kinds ALONE never arms it — studyExecArmed requires studyArmed, the server's per-user
  // `study` answer, at REQUEST time (a registration made while both held does not outlive the per-user answer)
  it('registered with the gate, then /config drops `study` (data_kinds still lists the gate): nothing is armed, offered or reachable', async () => {
    await loadConfig(EXEC)
    keepStudyResult('k', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }] })
    expect(getOutputSource('k')?.available()).toBe(true)
    const { study: _s, ...noStudy } = EXEC
    await loadConfig(noStudy)
    expect(cfg.data_kinds).toContain('study.openCharts')
    expect(studyArmed()).toBe(false)
    expect(studyExecArmed()).toBe(false)
    const m = modelBound()
    for (const [where, names] of Object.entries(m)) expect(names.includes('study.openCharts'), where).toBe(false)
    expect(getOutputSource('k')).toBe(null)
    expect(getOutputSource('lastStudy')).toBe(null)
    expect(hasStudyResult('k')).toBe(false)
    expect(studyRowsOf('k')).toBe(null)
  })
})

describe('(2) the kept-result SOURCE FAMILY answers nothing while the gate is off (lookup, available, resolve, hasStudyResult)', () => {
  const T = { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }, { symbol: 'ZQB' }] }
  it('READ-ONLY: a kept result is unreachable by every door', async () => {
    await loadConfig(READ_ONLY)
    keepStudyResult('k', T)
    expect(getOutputSource('k')).toBe(null)
    expect(getOutputSource('lastStudy')).toBe(null)
    expect(hasStudyResult('k')).toBe(false)
    expect(studyRowsOf('k')).toBe(null)
    expect(studySource('k').available()).toBe(false)
    expect(() => studySource('k').resolve(null, 'symbols')).toThrow(/isn't a result I can use/)
  })
  it('WITH the gate: the same result is reachable', async () => {
    await loadConfig(EXEC)
    keepStudyResult('k', T)
    expect(getOutputSource('k')?.available()).toBe(true)
    expect(hasStudyResult('k')).toBe(true)
    expect(studySource('k').resolve(null, 'symbols').symbols).toEqual(['ZQA', 'ZQB'])
  })
})

// ── the REAL panel (AgentPanel → useAgent → compose → board), scripted model ──
function mount() {
  const widgets = [{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 10 }]
  const b = makeBoard(widgets, { A: 'ZQZ' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['ZQD'] }] })
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
  const charted = () => b.state.widgets.filter(w => w.type === 'chart' && w.id !== 'c1').map(w => b.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color])
  return { ...b, say, charted, snap: () => JSON.stringify(b.state) }
}
const refs = (body) => ({ m: body.context.stockData[0].ref, ws: body.context.workspace[0].ref, list: (n) => body.context.watchlists?.find(l => l.name === n)?.ref })
const apply = (ops) => (body) => ({ disposition: 'apply', ops: ops(body) })
const transcript = () => screen.getByTestId('agent-transcript').textContent
const sentNames = (i) => JSON.parse(bodies[i]).capabilities.map(c => c.name)
const addFromStudy = (b) => ({ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastStudy', top: 2 }, timeframe: null, chart_type: null, exact: null } })

describe('(2)+(3) through the panel: armed study, gate OFF — the study runs; nothing it found can be written', () => {
  it('study.run answers as before; addCharts {from: <study>} is refused by checkRefs and the board is byte-identical', async () => {
    await loadConfig(READ_ONLY)
    const m = mount()
    envelopes.push(apply(b => [{ action: 'study.run', target: refs(b).m, args: { plan: PLAN } }]))
    await m.say('run my scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 3 rows.'), { timeout: 6000 })   // (3) read-only study unaffected
    expect(dataCalls.length).toBe(1)
    expect(sentNames(0)).toEqual(expect.arrayContaining(['study.catalog', 'study.run']))
    expect(sentNames(0)).not.toContain('study.openCharts')
    const before = m.snap()
    envelopes.push(apply(b => [addFromStudy(b)]))
    await m.say('chart the top two of it')
    await waitFor(() => expect(transcript()).toContain('“lastStudy” isn\'t a result I can use here.'), { timeout: 6000 })
    expect(sentNames(1)).not.toContain('study.openCharts')
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(screen.queryByTestId('agent-receipt')).toBeNull()
    expect(m.snap()).toBe(before)
    expect(m.charted()).toEqual([])
    for (const body of bodies) expect(body).not.toContain(MEMBER_ONLY)
  }, 40000)

  it('a list write and a study.openCharts op fed by the study are refused too; the board is byte-identical', async () => {
    await loadConfig(READ_ONLY)
    const m = mount()
    envelopes.push(apply(b => [{ action: 'study.run', target: refs(b).m, args: { plan: PLAN } }]))
    await m.say('run my scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 3 rows.'), { timeout: 6000 })
    const before = m.snap()
    envelopes.push(apply(b => [{ action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: { from: 'lastStudy', top: null } } }]))
    await m.say('add everything it found to Momentum')
    await waitFor(() => expect(transcript()).toContain('“lastStudy” isn\'t a result I can use here.'), { timeout: 6000 })
    envelopes.push(apply(b => [{ action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'lastStudy', top: 2 }, symbol: null, timeframe: 'D' } }]))
    await m.say('open charts at those dates')
    await waitFor(() => expect(bodies.length).toBe(3), { timeout: 6000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(screen.queryByTestId('agent-receipt')).toBeNull()
    expect(m.snap()).toBe(before)
  }, 40000)
})

describe('gate ON: research-to-execution works as today', () => {
  it('the same two turns chart the study\'s top two at Apply', async () => {
    await loadConfig(EXEC)
    const m = mount()
    envelopes.push(apply(b => [{ action: 'study.run', target: refs(b).m, args: { plan: PLAN, as: null } }]))
    await m.say('run my scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 3 rows.'), { timeout: 6000 })
    expect(sentNames(0)).toContain('study.openCharts')
    envelopes.push(apply(b => [addFromStudy(b)]))
    await m.say('chart the top two of it')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(m.charted()).toEqual(['ZQC', 'ZQD'])
    for (const body of bodies) expect(body).not.toContain(MEMBER_ONLY)
  }, 40000)
})

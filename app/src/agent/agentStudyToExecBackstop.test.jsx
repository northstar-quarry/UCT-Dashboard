// RESEARCH → EXECUTION (#3779) — the APPLY-time exclusion backstop and the set-aside reader's sentence bound, through the REAL
// panel with a SCRIPTED model and SYNTHETIC study results (made-up symbols ZQ*; never a market value), as
// agentStudyToExecInteractions (same fixtures).
//   C5  the study source's resolve FAILS ONCE at preview (compose.studySetAsidePreview skips a source that throws → null): no ask
//       at preview, a card is shown. On Apply only useAgent's backstop (`unreadNow`, read on the words the approval carries)
//       stops "chart all four, not ZQC or ZQD" from charting ZQD: asked, nothing written, recorded as clarify-excluded.
//       C5a: the exclusion is in the request the card was proposed from; approved with a plain "do it".
//       C5b: the exclusion is in the ORIGINAL request carried into an answered question (the card's proposed words, #988's
//            refWords): neither the answer nor the approval names it.
//   S1  the set-aside reader reads an exclusion cue's object only up to the END OF ITS SENTENCE: "chart all except ZQC. Also
//       add ZQD" sets aside ZQC only — ZQD is proposed and charted.
// Each case runs with the request ledger at its default and `on` (the shadow census runs this file under `shadow`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest, studyArmed } from './capabilities/study'
import { _clearStudyResultsForTest } from './capabilities/studyResults'
import { _resetStudyProvenanceForTest } from './studyProvenance'
import { _resetStudyLedgerForTest } from './studyLedger'
import { _setLedgerTestMode } from './ledger/flag.js'
import { _resetLedger } from './ledger/ledger.js'
import { makeBoard } from './__fixtures__/board'

// the study source's resolve fails `failNext` times (a transient error), then resolves as usual; fixed sources are never touched
const hook = vi.hoisted(() => ({ failNext: 0, failed: 0 }))
vi.mock('./capabilities', async (importOriginal) => {
  const m = await importOriginal()
  return {
    ...m,
    getOutputSource: (ref) => {
      const s = m.getOutputSource(ref)
      if (!s || m.isFixedOutputSource(ref)) return s
      return { ...s, resolve: async (...a) => {
        if (hook.failNext > 0) { hook.failNext -= 1; hook.failed += 1; throw new Error('a transient failure (fixture)') }
        return s.resolve(...a)
      } }
    },
  }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

// study.openCharts: research-to-execution's OWN server gate (study.js EXEC_KIND, default off), armed here with the study kinds
const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve', 'study.openCharts']
const ARMED = { stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true }
const DAY = 86400000
const LAST_MS = Date.UTC(2026, 10, 27)
const FIRST_MS = Date.UTC(1995, 0, 3)
const MEMBER_ONLY = '424242.17'

const iso = (o) => ({ ...o, isolated: true })
const table = (columns, rows, extra = {}) => iso({ columns: columns.map(key => ({ key })), rows: rows.map(iso), ...extra })
const VALUES = { model: 'values', lineage: ['fmp/fundamentals'] }
const STUDIES = {
  scan: table(['symbol', 'score'], ['ZQC', 'ZQD', 'ZQE', 'ZQF'].map(symbol => ({ symbol, score: MEMBER_ONLY })), VALUES),
}
const planOf = (id, args = {}) => JSON.stringify({ v: 1, nodes: [{ id, op: 'read', in: {}, args }], show: { tables: [`$${id}`] } })

let envelopes, bodies, records
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  envelopes = []; bodies = []; records = []
  hook.failNext = 0; hook.failed = 0
  try { localStorage.clear() } catch { /* */ }
  _unregisterStudyForTest()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/config') return json(ARMED)
    if (url === '/api/agent/turn') {
      bodies.push(init.body)
      const next = envelopes.shift() || (() => ({ disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null }))
      return json({ conversationId: 'c1', envelope: { question: null, unsupported_category: null, reply: '', ...next(body) }, usage: {} })
    }
    if (url === '/api/agent/record') { records.push(body); return json({ conversationId: 'c1' }) }
    if (url === '/api/agent/data' && body?.kind === 'study.run') {
      const id = body.params?.nodes?.[0]?.id
      const t = STUDIES[id]
      if (!t) return json({ contract: 'MD-1.0', kind: body.kind, status: 'error', notes: ['That study could not run'], data: null })
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [iso({ id, status: 'ok', handle: iso({ type: 'table', ref: `rs:t1:${id}` }) })],
          answer: iso({ header: 'Synthetic study (fixture).', text: `Study ${id}: ${t.rows.length} rows.`, notes: [], tables: [t] }) }) })
    }
    if (String(url).startsWith('/api/live-prices')) return json({})
    // the synthetic ZQ* tickers are KNOWN symbols (so a model plan that names them is judged on the exclusion, not as unknown)
    const q = /ticker-search\?q=([^&]+)/.exec(String(url))
    if (q) { const t = decodeURIComponent(q[1]).toUpperCase(); return json({ results: /^ZQ[A-Z]$/.test(t) ? [{ ticker: t }] : [] }) }
    return json({ conversations: [] })
  })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest()
  _resetAgentConfig(); _setLedgerTestMode(null)
})

function mount() {
  const b = makeBoard([], { A: 'ZQZ' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['ZQD'] }] })
  const gotos = {}
  const view = (ref) => { const r = gotos[ref] ?? LAST_MS; return { rightMs: r, lastMs: LAST_MS, firstMs: FIRST_MS, fullyLoaded: true, loading: false,
    anchor: { date: new Date(r).toISOString().slice(0, 10), width: 165 }, range: { from: r - 230 * DAY, to: r + 3 * DAY } } }
  const read0 = b.host.charts.read
  const list0 = b.host.charts.list
  b.host.charts.read = (ref) => { const c = read0(ref); return c ? { ...c, view: view(ref) } : null }
  b.host.charts.list = () => list0().map(c => ({ ...c, view: view(c.ref) }))
  b.host.charts.goTo = (ref, ms) => { gotos[ref] = Math.floor(ms / DAY) * DAY; return true }
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
  const charted = () => b.state.widgets.filter(w => w.type === 'chart')
    .map(w => ({ symbol: b.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color], tf: w.opts?.tf || 'D' }))
  const board = () => JSON.stringify({ widgets: b.state.widgets, groupSyms: b.state.groupSyms })
  return { ...b, say, charted, board }
}

const refs = (body) => ({ m: body.context.stockData[0].ref, ws: body.context.workspace[0].ref })
const studyOp = (body, id, as, args) => ({ action: 'study.run', target: refs(body).m, args: { plan: planOf(id, args), as } })
const addAll = (b) => ({ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 4 }, timeframe: null, chart_type: null, exact: null } })
const apply = (ops) => (body) => ({ disposition: 'apply', ops: ops(body) })
const transcript = () => screen.getByTestId('agent-transcript').textContent
const noValueSent = () => { for (const b of bodies) expect(b).not.toContain(MEMBER_ONLY) }
// every record but the study's own LOCAL `answered` row (the member's table, never replayed to a model) is model-bound
const modelBound = () => JSON.stringify(records.filter(r => r.outcomeData?.local !== true).map(({ member: _m, ...r }) => r))
const ASKED = "I couldn't tell whether you want"

describe.each([['default', null], ['on', 'on']])('research → execution: Apply backstop + sentence bound (ledger %s)', (_label, mode) => {
  beforeEach(async () => {
    _resetLedger(); _setLedgerTestMode(mode)
    _resetAgentConfig(); await loadAgentConfig(); registerServerGatedBuiltins()
    expect(studyArmed()).toBe(true)
  })

  // the card was shown because the preview could not read the result; the member approves it; only the Apply backstop stands
  const applyBackstop = async (m, before) => {
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(hook.failed).toBe(1)                                                         // the preview's resolve threw (once)
    expect(transcript()).not.toContain(ASKED)                                           // …so no ask at preview: a card instead
    expect(card.textContent).not.toMatch(/ZQC|ZQD|ZQE|ZQF/)
    const n0 = records.length
    await m.say('do it')
    await waitFor(() => expect(transcript()).toContain(`${ASKED} ZQD left out of your study's results.`), { timeout: 6000 })
    expect(records.slice(n0).some(r => r.outcomeData?.kind === 'clarify-excluded')).toBe(true)
    expect(records.some(r => /^(applied|applied-unsaved)$/.test(r.outcomeData?.kind || ''))).toBe(false)
    expect(screen.queryByTestId('agent-receipt')).toBeNull()
    expect(m.board()).toBe(before)                                                      // nothing written: the board byte-identical
    expect(m.charted()).toEqual([])
    expect(Object.values(m.state.groupSyms)).not.toContain('ZQD')
    expect(modelBound()).not.toContain(MEMBER_ONLY)                                     // no study value in anything model-bound
    noValueSent()
  }

  it('C5a: resolve fails once at preview → a card; Apply of "chart all four, not ZQC or ZQD" is ASKED (the backstop), never charts ZQD', async () => {
    const m = mount()
    const before = m.board()
    envelopes.push(apply(b => [studyOp(b, 'scan', 'found', { screen: 'x' }), addAll(b)]))
    hook.failNext = 1
    await m.say('run my breakout scan study and chart all four, not ZQC or ZQD')
    await applyBackstop(m, before)
  }, 40000)

  it('C5b: the exclusion reaches Apply ONLY through the card\'s proposed words (refWords): carried from the request an answered question held', async () => {
    const m = mount()
    const before = m.board()
    // turn 1: the model asks first; the request (with its exclusion) is carried into the answer
    envelopes.push(() => ({ disposition: 'clarify', reply: 'Which timeframe?', ops: [], question: { text: 'Which timeframe?', choices: [] } }))
    await m.say('run my breakout scan study and chart all four, not ZQC or ZQD')
    await waitFor(() => expect(transcript()).toContain('Which timeframe?'), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    // turn 2: the answer names no ticker; the plan comes now. The preview's resolve fails once → a card
    envelopes.push(apply(b => [studyOp(b, 'scan', 'found', { screen: 'x' }), addAll(b)]))
    hook.failNext = 1
    await m.say('daily')
    await applyBackstop(m, before)
  }, 40000)

  it('S1: "chart all except ZQC. Also add ZQD" — the exclusion ends with its sentence: ZQC left out, ZQD proposed and charted', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'scan', 'found', { screen: 'x' }), addAll(b)]))
    await m.say('run my breakout scan study and chart all except ZQC. Also add ZQD')
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(transcript()).not.toContain(ASKED)
    expect(card.textContent).toContain('Left out ZQC, as you asked. That leaves 3 of the 4.')
    expect(card.textContent).not.toContain('ZQD')
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(receipt.textContent).toContain('Left out ZQC, as you asked.')
    expect(receipt.textContent).not.toMatch(/Left out[^.]*ZQD/)
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQD', 'ZQE', 'ZQF'])
    noValueSent()
  }, 40000)

  // R1: a card for ALL FOUR is pending; the member types "do it, but not ZQD". The typed confirm is anchored (fastPath
  // `^(do it|yes|…)$`), so this is NOT an approval: it is a NEW turn to the model while the card is still pending. Whatever the
  // model plans — re-proposing without ZQD, or re-running the study and planning all four from it — ZQD is never charted, nothing is written before a
  // new approval, and approving whatever is then shown (the Apply button, when there is one) still never charts ZQD.
  const MODEL_TURNS = {
    'a1: re-proposes the study reference (UCT reads the set-aside)': (b) => ({ disposition: 'propose', reply: 'Leaving ZQD out.',
      ops: [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastStudy', top: 4 }, timeframe: null, chart_type: null, exact: null } }] }),
    'a2: re-proposes the named tickers WITHOUT ZQD': (b) => ({ disposition: 'propose', reply: 'Leaving ZQD out.',
      ops: [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: ['ZQC', 'ZQE', 'ZQF'], timeframe: null, chart_type: null, exact: null } }] }),
    'b2: re-runs the study and plans all four from it (apply)': (b) => ({ disposition: 'apply', reply: 'Charting them now.',
      ops: [studyOp(b, 'scan', 'found', { screen: 'x' }), addAll(b)] }),
  }
  it.each(Object.keys(MODEL_TURNS))('R1 "do it, but not ZQD" while a card is pending — model %s: ZQD is never charted', async (name) => {
    const m = mount()
    const before = m.board()
    envelopes.push(apply(b => [studyOp(b, 'scan', 'found', { screen: 'x' }), addAll(b)]))
    await m.say('run my breakout scan study and chart them all')
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(card.textContent).not.toContain('Left out')                                 // the card is for all four
    const b0 = bodies.length
    envelopes.push(MODEL_TURNS[name])
    await m.say('do it, but not ZQD')
    await waitFor(() => expect(bodies.length).toBe(b0 + 1), { timeout: 6000 })        // it went to the model: a new turn
    expect(m.board()).toBe(before)                                                      // nothing written before a new approval
    expect(m.charted().map(c => c.symbol)).not.toContain('ZQD')
    // approve whatever is shown now (the Apply of a pending card, if any)
    const btn = screen.queryAllByRole('button', { name: 'Apply' })
    if (btn.length) {
      const r0 = records.length
      fireEvent.click(btn[btn.length - 1])
      await waitFor(() => expect(records.slice(r0).some(r => r.outcomeData?.kind && r.outcomeData.kind !== 'answered')).toBe(true), { timeout: 8000 })
      await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
    }
    expect(m.charted().map(c => c.symbol)).not.toContain('ZQD')
    expect(Object.values(m.state.groupSyms)).not.toContain('ZQD')
    noValueSent()
  }, 40000)
})

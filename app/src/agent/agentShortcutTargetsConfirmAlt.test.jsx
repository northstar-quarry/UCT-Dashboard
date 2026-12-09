// SHORTCUT TARGETS — the CONFIRM-ALTERNATE gate site (useAgent: "Apply it." with NO proposal waiting is read by a capability's
// own phrase — indicator.saveDraft adds the ready draft to the chart). Its own pin, with the Create Indicator harness of
// agentIndicatorCreate.test.jsx: a ready draft that stops for the member (a name they already have), then "apply it".
//   not forced: the alternate reading runs (the draft's Save card appears) and no planner turn is made — master's fast path;
//   forced "not sure" (the deictic rail says ask), flag on: no card, nothing written, exactly ONE planner turn;
//   forced, flag OFF: the gate is never consulted — master's card.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setAuthoringSources, _resetAuthoring } from './capabilities/indicatorAuthoring'
import { _resetProposedPlans } from './capabilities/indicatorEdits'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { storeConversation } from '../components/chart/builder/conversationSave'
import { _simulateReload, STORAGE_KEY } from '../components/chart/builder/authoring/conversationSessions'
import { _resetDraftPreview } from '../components/chart/builder/agentAuthoring'
import { CREATE_INDICATOR_FLAG_KEY } from '../components/chart/builder/studio/createIndicatorFlag'
import { AuthContext } from '../context/AuthContext'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
vi.mock('./deixis', async (importOriginal) => {
  const m = await importOriginal()
  const forced = () => globalThis.__SHORTCUT_FORCE_DECLINE === true
  return {
    ...m,
    screenDeicticOps: (...a) => (forced() ? { ask: { text: 'forced' } } : m.screenDeicticOps(...a)),
    wordsGroundWrites: (...a) => (forced() ? false : m.wordsGroundWrites(...a)),
    anaphorsOnSubject: (...a) => (forced() ? false : m.anaphorsOnSubject(...a)),
  }
})
import AgentPanel from './AgentPanel'

registerBuiltins()

const PATCH = 'uct.authoring.patch/1'
const close = { type: 'series', name: 'close' }
const call = (name, ...args) => ({ type: 'call', name, args })
const num = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const E9 = call('ema', close, num(9)), E20 = call('ema', close, num(20))
const PCT = op('*', op('/', op('-', E9, E20), E20), num(100))
const converse = ({ state }) => ({ ok: true, disposition: 'change', turn: 'patch', reply: '', envelope: { contract: PATCH, baseRevision: state.revision, assumptions: [], disposition: 'change',
  ops: [{ op: 'create', name: 'EMA 9/20 % Diff', placement: 'pane', outputs: [{ key: 'diff', label: 'EMA 9/20 % Diff', tree: PCT }] }] } })
let server, envelopes, calls, shortcutOn
const fakeSave = async (doc, defId, _x, opts) => {
  const id = defId || `u_aaaaaaaaae${String(server.size + 10).padStart(2, '0')}`
  const version = defId ? (opts?.baseVersion || 0) + 1 : 1
  server.set(id, { def_id: id, version, rev: 1, definition: { ...doc, id, version } })
  return { ok: true, row: { def_id: id, version, rev: 1 } }
}
const env = (disposition, ops, reply = '') => ({ disposition, reply, question: null, ops, unsupported_category: null })
beforeEach(() => {
  globalThis.__SHORTCUT_FORCE_DECLINE = false
  server = new Map(); envelopes = []; calls = []
  _simulateReload()
  try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* */ }
  try { localStorage.clear() } catch { /* */ }
  localStorage.setItem(CREATE_INDICATOR_FLAG_KEY, '1')
  _resetAuthoring(); _resetDraftPreview(); _resetProposedPlans()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([init.method || 'GET', String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') return json({ stream: false, planner: 'v1', routing_v2: true, ...(shortcutOn ? { shortcut_targets: true } : {}) })
    if (url === '/api/agent/turn') { const e = envelopes.shift() || env('answer', [], 'planner reply'); return json({ conversationId: 'ac_1', envelope: typeof e === 'function' ? e(body) : e, usage: { research_calls: 0, citations: [] } }) }
    if (url === '/api/agent/record') return json({ conversationId: 'ac_1' })
    if (String(url).startsWith('/api/user-definitions')) return json({ definitions: [...server.values()] })
    const q = /ticker-search\?q=([^&]+)/.exec(String(url))
    if (q) return json({ results: [{ ticker: decodeURIComponent(q[1]).toUpperCase() }] })
    if (String(url).startsWith('/api/live-prices')) return json({})
    return json({ conversations: [] })
  })
})
afterEach(() => { globalThis.__SHORTCUT_FORCE_DECLINE = false; vi.restoreAllMocks(); cleanup() })

const turns = () => calls.filter(c => c[1] === '/api/agent/turn').length
const transcript = () => screen.getByTestId('agent-transcript').textContent
const proposals = () => screen.queryAllByTestId('agent-proposal')
const idle = () => waitFor(() => expect(screen.queryByTestId('agent-typing')).toBeNull(), { timeout: 10000 })
const ONE = () => [[{ id: 'c', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: { settings: mergeChartSettings(null) } }], { 'N:c': 'QQQ' }]
const label1 = (s) => (s ? { ...s, label: `Chart (${s.symbol})` } : s)
const ASK = 'Create a custom indicator that shows the difference between the 9ema and 20ema as a percentage. Put it in a separate pane.'
const DRAFT_NAME = 'EMA 9 vs EMA 20 %'
const newRef = (b) => b.context.indicatorDrafts.find(e => e.new).ref
const build = (b) => env('propose', [{ action: 'indicator.draft', target: newRef(b), args: { message: ASK, chart: b.context.charts[0].ref, edit: null } }])

async function readyDraft() {
  _resetAgentConfig(); await loadAgentConfig()
  // a name the member already has: the draft stops READY (nothing saved, nothing on the chart, no card waiting)
  server.set('u_existing0001', { def_id: 'u_existing0001', version: 1, rev: 1, definition: { id: 'u_existing0001', version: 1, meta: { name: DRAFT_NAME } } })
  const board = makeBoard(...ONE())
  const base = board.host.charts
  const h = { ...board.host, charts: { ...base, list: () => base.list().map(label1), read: (ref) => label1(base.read(ref)), canManageIndicators: () => true, canCreateIndicator: () => true, previewHost: () => null, selected: () => null }, persist: async () => ({ ok: true }) }
  render(<AuthContext.Provider value={{ user: { id: 1, role: 'admin' } }}><AgentPanel host={h} onClose={() => {}} /></AuthContext.Provider>)
  setAuthoringSources({ extra: { converse, readBack: async (id) => server.get(id) || null, store: (s, o) => storeConversation(s, { ...o, save: fakeSave }) } })
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => { await idle(); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }); await idle() }
  envelopes.push(build)
  await say(ASK)
  await waitFor(() => expect(transcript()).toMatch(/Not saved or applied yet/), { timeout: 12000 })
  expect(proposals()).toHaveLength(0)
  return { say, board }
}

describe('SHORTCUT TARGETS — the confirm-alternate site', () => {
  it('not forced, flag on: "apply it" is read by the draft\'s own phrase (its card), no planner turn — master\'s fast path', async () => {
    shortcutOn = true
    const { say } = await readyDraft()
    const t0 = turns()
    await say('apply it')
    await waitFor(() => expect(proposals()).toHaveLength(1), { timeout: 8000 })
    expect(turns()).toBe(t0)
  }, 40000)
  it('forced "not sure", flag on: no card, nothing written, exactly one planner turn', async () => {
    shortcutOn = true
    const { say, board } = await readyDraft()
    const before = JSON.stringify(board.state.widgets)
    const t0 = turns()
    globalThis.__SHORTCUT_FORCE_DECLINE = true
    await say('apply it')
    globalThis.__SHORTCUT_FORCE_DECLINE = false
    expect(proposals()).toHaveLength(0)
    expect(JSON.stringify(board.state.widgets)).toBe(before)
    expect(turns()).toBe(t0 + 1)
  }, 40000)
  it('forced, flag OFF: the gate is never consulted (master\'s card)', async () => {
    shortcutOn = false
    const { say } = await readyDraft()
    const t0 = turns()
    globalThis.__SHORTCUT_FORCE_DECLINE = true
    await say('apply it')
    globalThis.__SHORTCUT_FORCE_DECLINE = false
    await waitFor(() => expect(proposals()).toHaveLength(1), { timeout: 8000 })
    expect(turns()).toBe(t0)
  }, 40000)
})

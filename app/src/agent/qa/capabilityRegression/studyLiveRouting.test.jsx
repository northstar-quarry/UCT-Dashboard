// LIVE 2026-12-02 (production web b2e1e0ec11, an ARMED admin, planner v1): (a) "What data can you study?" got a vague
// paraphrase instead of the armed datasets; (b) "How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a
// day, since 2015?" was declined as not available / on the roadmap. The browser half of the cause, on the REAL panel
// (AgentPanel -> useAgent's effect -> loadAgentConfig -> registerServerGatedBuiltins), production's kinds plus the study
// kinds, scripted model, no network:
//   • a capability's own limitation text ("Breadth / earnings-date studies: NOT available") and fixed decline words
//     (history.afterEvent BREADTH_DECLINE) shadowed the armed study surface (capabilities.js `yields`);
//   • agent.capabilities answered "Not yet ... Planned for UCT Agent (Stage 3 ...)" for historical questions while
//     study.run was armed (discovery.js `doneBy`) — the "roadmap" wording;
//   • study.catalog's index answer was a JSON dump; it now names EXACTLY the datasets the server lists, one per line.
// The server half (the model never saw a dataset, field, operator or plan format: study/guide.py) is pinned by
// tests/test_uct_agent_study_guide.py. Unarmed (the same config without `study`), everything is as before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from '../../builtins'
import '../../terminalWaves'
import { allCapabilityNames, manifestFor, plannerV1Manifest, withOutsideBudget } from '../../capabilities'
import { _resetAgentConfig } from '../../agentClient'
import { _unregisterStudyForTest, studyArmed } from '../../capabilities/study'
import { BREADTH_DECLINE } from '../../capabilities/history'
import { makeBoard } from '../../__fixtures__/board'
import { PROD_KINDS } from './testing/registry'
import { pinClock } from './testing/clock'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from '../../AgentPanel'
registerBuiltins()
pinClock()

const ARMED = { stream: false, nl1: false, news: true, data: true, scan: true, planner: 'v1', coach: false, routing_v2: true, members: false,
  data_kinds: [...PROD_KINDS, 'catalog.describe', 'study.run', 'study.explain'], study: true }
const { study: _s, ...UNARMED } = ARMED
// the server's catalog.describe index for the live env (UCT_AGENT_STUDY_DATASETS = these six, every gate open):
// study.kinds._describe -> policy.project_for_model, schema only (tests/test_uct_agent_study_guide.py pins the ids)
const SIX = [
  ['breadth.daily', 'Daily market breadth by universe (finalized sessions)'],
  ['cot.positioning', 'Futures positioning by trader group (CFTC, weekly)'],
  ['earnings.dates', 'Next earnings date and session per stock'],
  ['fundamentals.annual', 'Company results by fiscal year (financial statements)'],
  ['fundamentals.quarterly', 'Company results by fiscal quarter (statements and SEC filings)'],
  ['price.daily', 'Daily prices and technicals per symbol (completed sessions)'],
]
// + one LISTED dataset whose gate is closed (describe says available: false): never in the member's list
const DESCRIBE = { datasets: [...SIX.map(([id, title]) => ({ id, grain: 'series', title, available: true })),
  { id: 'econ.series', grain: 'series', title: 'Economic series (gate closed)', available: false }] }
const A = 'What data can you study?'
const B = 'How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a day, since 2015?'
const BREADTH_STUDY = 'How does SPY do after breadth thrusts?'

let cfg, turns, script
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const answer = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
beforeEach(() => {
  turns = []; script = () => answer()
  _unregisterStudyForTest()
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(body); return json(script(body)) }
    if (url === '/api/agent/config') return json(cfg)
    if (url === '/api/agent/data' && body?.kind === 'catalog.describe') return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], data: DESCRIBE })
    if (url === '/api/agent/record') return json({ conversationId: 'c1' })
    if (String(url).startsWith('/api/live-prices')) return json({})
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _resetAgentConfig() })

/** The panel as the app mounts it: /config answers `c`, and useAgent registers the server-gated capabilities itself. */
async function mount(c) {
  cfg = c
  const b = makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'NVDA' })
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  await waitFor(() => expect(allCapabilityNames().includes('history.afterEvent')).toBe(true), { timeout: 8000 })
  if (c.study) await waitFor(() => expect(studyArmed()).toBe(true), { timeout: 8000 })
  const box = screen.getByLabelText('Message UCT Agent')
  return async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
}
const transcript = () => screen.getByTestId('agent-transcript').textContent
const ABOUT_STUDIES = /\bstud(?:y|ies)\b|\bhistor(?:y|ical)\b|\bbreadth\b/i
const ref = (body, key) => (body.context?.[key] || [])[0]?.ref

describe('(b) an armed study surface is never shadowed by a fixed "not available"', () => {
  it('the research question reaches the model with study.* offered, and NO offered action says such a study is unavailable', async () => {
    const say = await mount(ARMED)
    await say(B)
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    const names = turns[0].capabilities.map(c => c.name)
    expect(names.slice(-2), 'study.* appended to the request').toEqual(['study.catalog', 'study.run'])
    // the request a message routing EVERY group would send (the whole pool + study.* appended), not only this routing: any
    // capability's text in it that says a study is not available shadows study.run
    const { pool, extras } = plannerV1Manifest(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }), { armed: studyArmed() })
    const whole = withOutsideBudget({ manifest: pool, routing: null }, extras, Infinity).manifest
    expect(whole.slice(-2).map(c => c.name)).toEqual(['study.catalog', 'study.run'])
    const shadows = whole.filter(c => !c.name.startsWith('study.'))
      .filter(c => { const t = `${c.summary} ${c.hints || ''}`; return ABOUT_STUDIES.test(t) && /\bnot available\b/i.test(t) })
    expect(shadows.map(c => c.name), 'actions whose text declares a study unavailable while study.run is armed').toEqual([])
  }, 30000)

  it('agent.capabilities about historical questions / breadth: no "not yet", "planned" or roadmap words while armed', async () => {
    const say = await mount(ARMED)
    for (const topic of ['history', 'breadth']) {       // the model routes the question to agent.capabilities
      script = (body) => answer({ disposition: 'apply', reply: '', ops: [{ action: 'agent.capabilities', target: ref(body, 'agent'), args: { topic } }] })
      const k = turns.length
      await say(B)
      await waitFor(() => expect(turns.length).toBe(k + 1), { timeout: 8000 })
    }
    await say('Can you answer historical market questions?')   // the fast path (discovery.fastDiscovery), no model
    await say('What can you do?')                              // the overview, fast path
    const text = transcript()
    expect(text, 'the "roadmap" answer: planned for a later stage').not.toMatch(/Planned for UCT Agent \(Stage 3/)
    expect(text, 'historical questions answered as not doable').not.toMatch(/Not yet\. Historical market questions/)
    const later = (text.match(/Not yet \(planned, not available today\):([^.]*)\./) || [])[1] || ''
    expect(later, 'the overview lists historical questions as planned').not.toMatch(/historical market questions|market breadth/i)
    expect(text).toMatch(/Yes — Historical market questions: I can run a study over UCT’s own data/)
  }, 40000)

  it('a breadth-conditioned study is the model\'s to plan while armed, never the fixed decline', async () => {
    const say = await mount(ARMED)
    await say(BREADTH_STUDY)
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    expect(transcript()).not.toContain(BREADTH_DECLINE.slice(0, 60))
  }, 30000)

  it('control, UNARMED: the fixed decline and the history action text are exactly as before', async () => {
    const say = await mount(UNARMED)
    await say(BREADTH_STUDY)
    await waitFor(() => expect(transcript()).toContain(BREADTH_DECLINE.slice(0, 60)), { timeout: 8000 })
    expect(turns.length, 'the decline is answered without a model call').toBe(0)
    const h = manifestFor({ surface: 'charts' }).find(c => c.name === 'history.afterEvent')
    expect(h.summary).toContain('Breadth / earnings-date studies: NOT available (hints).')
    expect(h.hints).toContain('is NOT available: plan nothing and say so in one line')
  }, 30000)
})

describe('(a) "What data can you study?" names EXACTLY the armed datasets', () => {
  it('study.catalog\'s index answer lists the six datasets the server describes, one per line, and nothing else', async () => {
    const say = await mount(ARMED)
    script = (body) => answer({ disposition: 'apply', reply: '', ops: [{ action: 'study.catalog', target: ref(body, 'stockData'), args: { ids: null, match: null } }] })
    await say(A)
    await waitFor(() => expect(transcript()).toContain('UCT can study these datasets:'), { timeout: 8000 })
    const shown = transcript().split('UCT can study these datasets:').pop()    // the answer's full text (its Details)
    const listed = [...shown.matchAll(/•[^•]*\(([a-z]+\.[a-z]+)\)/g)].map(m => m[1])
    expect(listed).toEqual(SIX.map(([id]) => id))
    expect(transcript()).not.toContain('{"datasets"')
  }, 30000)
})

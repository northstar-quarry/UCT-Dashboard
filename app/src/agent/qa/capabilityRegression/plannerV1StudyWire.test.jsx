// Research S4-3 — OWNER OPTION B (11-30), ON THE WIRE: the requests the REAL panel sends (AgentPanel → useAgent →
// agentClient → fetch), with a SCRIPTED model (no paid call, no network). plannerV1StudyOutsideBudget.test.jsx proves the
// routing half over the whole corpus (route.js); this file proves the request bodies useAgent actually sends:
//   • REROUTE (legacy routed v1 request, an ARMED admin): the model answers need_groups, useAgent re-routes ONCE — the
//     second request still carries study.* appended at its END (contiguous, last), exactly like the first. Catches a
//     reroute that calls the bare router (study.* silently gone from the second call) and a reroute that appends the
//     extras anywhere but the end.
//   • NL-1 UNARMED (study registered, /config no longer says `study`): the NL-1 interpreter request carries no study.*
//     and no truthy `armed` field. Catches an interpreter built with `armed: true` (study.* offered to a caller the gate
//     refused) — the armed control beside it shows the same request DOES carry them when the gate is on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from '../../builtins'
import { allCapabilityNames } from '../../capabilities'
import { loadAgentConfig, _resetAgentConfig } from '../../agentClient'
import { _unregisterStudyForTest, studyArmed } from '../../capabilities/study'
import { NL1_KEY } from '../../nl1/interpreter'
import { makeBoard } from '../../__fixtures__/board'
import { pinClock } from './testing/clock'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from '../../AgentPanel'
registerBuiltins()

pinClock()                   // one fixed instant (testing/clock.js): the market clock never depends on when CI runs

// study.openCharts: research-to-execution's OWN server gate (study.js EXEC_KIND, default off), armed here with the study kinds
const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve', 'study.openCharts']
const ARMED = { stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true }
const { study: _s, ...UNARMED } = ARMED                       // every other key the same: only the gate reads off
const STUDY = ['study.catalog', 'study.run', 'study.openCharts']   // registration order (research-to-execution adds openCharts)
const isStudy = (n) => String(n).split('.')[0] === 'study'
const names = (body) => body.capabilities.map(c => c.name)

let cfg, turns, script
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const reply = (o, usage = { model_calls: 1 }) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage })
const needs = (groups) => reply({ disposition: 'clarify', reply: '', question: { text: 'Looking at more of UCT…', choices: [] }, need_groups: groups })

/** /config answers `c`; study is (re)registered when `c` serves it (registerServerGatedBuiltins, as the app does). */
async function loadConfig(c) {
  cfg = c
  _resetAgentConfig()
  await loadAgentConfig()
  registerServerGatedBuiltins()
}

beforeEach(() => {
  turns = []
  script = () => reply({})
  _unregisterStudyForTest()
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(body); return json(script(body, turns.length)) }
    if (url === '/api/agent/record') return json({ conversationId: 'c1' })
    if (url === '/api/agent/config') return json(cfg)
    if (String(url).startsWith('/api/live-prices')) return json({})
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _resetAgentConfig() })

function mount() {
  const b = makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'NVDA' })
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  const box = screen.getByLabelText('Message UCT Agent')
  return async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
}

/** study.* present, contiguous, and LAST in the request's capabilities. */
function expectStudyLast(body, label) {
  const n = names(body)
  const at = n.map((x, i) => (isStudy(x) ? i : -1)).filter(i => i >= 0)
  expect(at.length, `${label}: study.* entries in the request (got ${n.slice(-4).join(',')})`).toBe(STUDY.length)
  expect(n.slice(-STUDY.length), `${label}: study.* appended at the END`).toEqual(STUDY)
  expect(at, `${label}: study.* contiguous`).toEqual(STUDY.map((_, k) => n.length - STUDY.length + k))
  expect(n.length, `${label}: within the per-request limit`).toBeLessThanOrEqual(60)
}

describe('planner v1 on the wire: the REROUTE request keeps study.* outside the budget (armed admin)', () => {
  it('need_groups → the second (reroute) request still carries study.* contiguous and LAST', async () => {
    await loadConfig(ARMED)
    expect(studyArmed()).toBe(true)
    expect([...allCapabilityNames()].filter(isStudy).sort()).toEqual([...STUDY].sort())
    const say = mount()
    let need = null
    script = (body, k) => {
      if (k > 1) return reply({})
      // a group the first routed request was NOT given (so useAgent re-routes rather than stopping)
      need = ['charts', 'alerts', 'workspace', 'lists'].find(g => !body.routing?.selected?.includes(g))
      return needs([need])
    }
    await say('Rename my Momentum watchlist to Leaders')
    await waitFor(() => expect(turns.length).toBe(2), { timeout: 8000 })
    const [first, second] = turns
    expect(first.routing, 'the first request is routed (a reroute is possible)').toBeTruthy()
    expect(first.interpreter ?? null, 'the legacy routed request, not NL-1').toBe(null)
    expectStudyLast(first, 'first request')
    expect(second.reroute).toBe(true)
    expect(second.routing.selected).toContain(need)
    expect(first.routing.selected).not.toContain(need)
    expectStudyLast(second, 'reroute request')
    // the budgeted part of the reroute is the router's own selection: no study.* inside it
    expect(names(second).slice(0, -STUDY.length).some(isStudy)).toBe(false)
  }, 30000)
})

describe('NL-1 on the wire: the interpreter request is UNARMED unless the gate is on', () => {
  const nl1On = async (c) => { localStorage.setItem(NL1_KEY, '1'); await loadConfig({ ...c, nl1: true }) }

  it('study registered, /config without `study`: the NL-1 request carries no study.* and no armed field', async () => {
    await nl1On(ARMED)                                       // registers study.catalog + study.run
    expect([...allCapabilityNames()].filter(isStudy).sort()).toEqual([...STUDY].sort())
    await nl1On(UNARMED)                                     // the gate reads off; the capabilities stay registered
    expect(studyArmed()).toBe(false)
    expect([...allCapabilityNames()].filter(isStudy).sort()).toEqual([...STUDY].sort())
    const say = mount()
    await say('Rename my Momentum watchlist to Leaders')
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    const body = turns[0]
    expect(body.interpreter, 'the request is the NL-1 interpreter request').toBe('nl1')
    expect(names(body).filter(isStudy), 'unarmed NL-1 request offers study.*').toEqual([])
    expect(JSON.stringify(body)).not.toMatch(/"study\.(catalog|run)"/)
    expect(body.armed ?? false, 'unarmed NL-1 request carries a truthy armed field').toBe(false)
  }, 30000)

  it('control: armed, the same NL-1 request carries study.* contiguous and LAST', async () => {
    await nl1On(ARMED)
    expect(studyArmed()).toBe(true)
    const say = mount()
    await say('Rename my Momentum watchlist to Leaders')
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    expect(turns[0].interpreter).toBe('nl1')
    expectStudyLast(turns[0], 'armed NL-1 request')
  }, 30000)
})

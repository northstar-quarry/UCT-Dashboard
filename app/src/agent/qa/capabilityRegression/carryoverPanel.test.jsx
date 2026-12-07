// CARRY-OVER TOOLS through the REAL panel (AgentPanel → useAgent → planner v1, routing as production, study ARMED as an
// admin has it), scripted model, no network. carryover.js's owner requirements (12-07), on the real request bodies:
//   (i)   a follow-up after a study turn keeps the study tool in its request;
//   (ii)  a SUBJECT CHANGE routes exactly as the same message would on a fresh panel (no extra tool crowds the needed ones);
//   (iii) carry-over adds TOOLS only: the request's context (refs, targets, memory) is byte-identical with it on or off;
//   bounded: the turn after an unrelated turn carries nothing from two turns back.
// ⛔ Carry-over is behind UCT_AGENT_CARRYOVER (default OFF): these run with the config's `carryover: true`; the first case
// runs the server default (no key) and pins that nothing is carried.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from '../../builtins'
import '../../terminalWaves'
import { allCapabilityNames, registerCapability } from '../../capabilities'
import { _resetAgentConfig } from '../../agentClient'
import { _unregisterStudyForTest, studyArmed } from '../../capabilities/study'
import { _setCarryoverForTest } from '../../carryover'
import { makeBoard } from '../../__fixtures__/board'
import { PROD_KINDS } from './testing/registry'
import { pinClock } from './testing/clock'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from '../../AgentPanel'
registerBuiltins()
pinClock()

const ARMED = { stream: false, nl1: false, news: true, data: true, scan: true, planner: 'v1', coach: false, routing_v2: true, members: false,
  data_kinds: [...PROD_KINDS, 'catalog.describe', 'study.run', 'study.explain'], study: true, carryover: true }
// the server's default: UCT_AGENT_CARRYOVER unset, so the config has NO `carryover` key
const { carryover: _c, ...DEFAULT_OFF } = ARMED
let config = ARMED
const PLAN = JSON.stringify({ v: 1, dates: { from: '2015-01-01', to: null }, nodes: [{ id: 'n1', op: 'find', in: {}, args: {} }], show: { tables: ['$n1'] } })
const STUDY_Q = 'How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a day, since 2015?'
const FOLLOW_UP = 'redo that but since 2010'
const OTHER = 'help me think about where I should put my alerts on this chart'

let turns, script
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const answer = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const ref = (body, key) => (body.context?.[key] || [])[0]?.ref
beforeEach(() => {
  turns = []; script = () => answer(); config = ARMED
  _unregisterStudyForTest(); _resetAgentConfig(); _setCarryoverForTest(true)
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(body); return json(script(body)) }
    if (url === '/api/agent/config') return json(config)
    if (url === '/api/agent/data' && body?.kind === 'catalog.describe') return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], data: { datasets: [] } })
    if (url === '/api/agent/data' && body?.kind === 'study.run') {
      const iso = (o) => ({ ...o, isolated: true })
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [], answer: iso({ header: 'Source: test.', text: 'Study summary.', notes: [], tables: [] }) }) })
    }
    if (url === '/api/agent/record') return json({ conversationId: 'c1' })
    if (String(url).startsWith('/api/live-prices')) return json({})
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _resetAgentConfig(); _setCarryoverForTest(true) })

async function mount() {
  const b = makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'NVDA' })
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  await waitFor(() => expect(allCapabilityNames().includes('history.afterEvent')).toBe(true), { timeout: 8000 })
  await waitFor(() => expect(studyArmed()).toBe(true), { timeout: 8000 })
  const box = screen.getByLabelText('Message UCT Agent')
  return async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
}
const names = (b) => b.capabilities.map(c => c.name)
/** a study turn (the model runs study.run), then `next` */
async function afterStudy(next) {
  const say = await mount()
  script = (body) => (turns.length === 1 ? answer({ disposition: 'apply', reply: '', ops: [{ action: 'study.run', target: ref(body, 'stockData'), args: { plan: PLAN } }] }) : answer())
  await say(STUDY_Q)
  await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toContain('Study summary.'), { timeout: 8000 })
  await say(next)
  await waitFor(() => expect(turns.length).toBe(2), { timeout: 8000 })
  return { say, first: turns[0], next: turns[1] }
}

describe('UCT_AGENT_CARRYOVER off (the server default: no `carryover` key)', () => {
  it('the follow-up request carries nothing and is the request a panel with carry-over disabled outright sends', async () => {
    config = DEFAULT_OFF
    const off = (await afterStudy(FOLLOW_UP)).next
    expect(off.routing?.carried).toBeUndefined()
    cleanup(); turns = []; _unregisterStudyForTest(); _resetAgentConfig(); _setCarryoverForTest(false)
    const disabled = (await afterStudy(FOLLOW_UP)).next
    const { conversationId: _a, ...x } = off
    const { conversationId: _b, ...y } = disabled
    expect(JSON.stringify(x)).toBe(JSON.stringify(y))
  }, 60000)
})

describe('carry-over through the real panel (UCT_AGENT_CARRYOVER on)', () => {
  it('(i) a follow-up after a study turn keeps study.run in its request', async () => {
    const { next } = await afterStudy(FOLLOW_UP)
    expect(names(next)).toContain('study.run')
  }, 40000)

  it('(iii) tools only: the follow-up\'s context is byte-identical with carry-over on or off; carry-over only adds tools', async () => {
    const on = (await afterStudy(FOLLOW_UP)).next
    cleanup(); turns = []; _unregisterStudyForTest(); _resetAgentConfig(); _setCarryoverForTest(false)
    const off = (await afterStudy(FOLLOW_UP)).next
    expect(JSON.stringify(on.context)).toBe(JSON.stringify(off.context))
    expect(on.pending ?? null).toEqual(off.pending ?? null)
    expect(on.message).toBe(off.message)
    for (const n of names(off)) expect(names(on)).toContain(n)
    expect(names(on).filter(n => !names(off).includes(n)).sort()).toEqual([...(on.routing?.carried || [])].sort())
  }, 60000)

  it('(ii) a SUBJECT CHANGE routes as the same message on a fresh panel: the same groups selected, every fresh tool present', async () => {
    const changed = (await afterStudy(OTHER)).next
    cleanup(); turns = []; _unregisterStudyForTest(); _resetAgentConfig()
    const say = await mount()
    await say(OTHER)
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    const fresh = turns[0]
    expect(changed.routing?.selected || null).toEqual(fresh.routing?.selected || null)
    for (const n of names(fresh)) expect(names(changed)).toContain(n)
    expect(names(changed).length).toBeLessThanOrEqual(60)
  }, 60000)

  it('bounded: after an unrelated turn, the next request carries nothing from two turns back', async () => {
    const { say } = await afterStudy(OTHER)
    await say(FOLLOW_UP)
    await waitFor(() => expect(turns.length).toBe(3), { timeout: 8000 })
    expect(turns[2].routing?.carried || []).not.toContain('study.run')
  }, 60000)
})

// ── the CLIENT half of "default OFF = master" (review of 7cdf6139): a NON-EMPTY carry, and the `choose` lines ──────────────
// "open the screener" runs app.open on the instant path: it is RECORDED as run, but routing never pins it for the next
// message, so with the flag on the next request carries it (`routing.carried: ['app.open']`). With the server default (no
// `carryover` key) the same two turns must send exactly what a panel with the carry-over seam disabled outright sends.
const SEAM_TURN1 = 'open the screener'
const bodyOf = ({ conversationId: _c, ...b }) => JSON.stringify(b)
async function twoTurns(cfg, seamOn = true) {
  cleanup(); turns = []; _unregisterStudyForTest(); _resetAgentConfig(); _setCarryoverForTest(seamOn); config = cfg
  const say = await mount()
  script = () => answer()
  await say(SEAM_TURN1)
  await say(OTHER)
  await waitFor(() => expect(turns.length).toBeGreaterThanOrEqual(1), { timeout: 8000 })
  return turns[turns.length - 1]
}

describe('flag OFF with a NON-EMPTY carry: the request is the seam-disabled request, byte for byte', () => {
  it('control (flag on): the instant-path app.open IS carried into the next request', async () => {
    const on = await twoTurns(ARMED)
    expect(on.routing?.carried).toEqual(['app.open'])
  }, 60000)
  it('server default (no `carryover` key): nothing carried, no extra name, the body equals the seam-disabled body', async () => {
    const off = await twoTurns(DEFAULT_OFF)
    const disabled = await twoTurns(DEFAULT_OFF, false)
    expect(off.routing?.carried).toBeUndefined()
    expect(off.capabilities.map(c => c.name)).toEqual(disabled.capabilities.map(c => c.name))
    expect(bodyOf(off)).toBe(bodyOf(disabled))
  }, 60000)
})

// UCT_AGENT_CHOOSE_LINES: a test-only capability that DECLARES `choose` (ungrouped, so it is in every routed request)
describe('flag OFF (no `choose_lines`): the planner-v1 request carries no choose text', () => {
  let undo = null
  beforeAll(() => {
    undo = registerCapability({ name: 'zzprobe.choose', surfaces: ['*'], target: 'market', query: true, summary: 'Test-only capability.',
      args: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false },
      choose: { words: ['zzprobeword'], when: 'a test-only question.', notWhen: {} }, answer: () => ({ text: 'x' }) })
  })
  afterAll(() => { if (typeof undo === 'function') undo() })
  const sent = async (cfg) => {
    cleanup(); turns = []; _unregisterStudyForTest(); _resetAgentConfig(); config = cfg
    const say = await mount()
    script = () => answer()
    await say(OTHER)
    await waitFor(() => expect(turns.length).toBe(1), { timeout: 8000 })
    return turns[0]
  }
  it('server default: no entry has `choose` and no request text says "Use it for:"', async () => {
    const b = await sent(DEFAULT_OFF)
    expect(b.capabilities.map(c => c.name)).toContain('zzprobe.choose')
    expect(b.capabilities.filter(c => 'choose' in c).map(c => c.name)).toEqual([])
    expect(JSON.stringify(b)).not.toContain('Use it for:')
  }, 60000)
  it('control (`choose_lines: true`): the declaring capability carries its line', async () => {
    const b = await sent({ ...DEFAULT_OFF, choose_lines: true })
    expect(b.capabilities.find(c => c.name === 'zzprobe.choose')?.choose).toBe('Use it for: a test-only question.')
  }, 60000)
})

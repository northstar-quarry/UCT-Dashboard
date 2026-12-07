// RESEARCH BOUNDS (#4163, blind review R1 / R3). R1: a capability's declared `dateWindow` rides in the manifest ONLY while the
// server config says `research_bounds` (UCT_AGENT_RESEARCH_BOUNDS); off (absent), no entry carries it, so every planner request
// is byte for byte master's. R3: the declared set across ALL registered capabilities, the server-gated ones included, is
// exactly the PR's table.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import './terminalWaves'
import { allCapabilityNames, getCapability, manifestFor } from './capabilities'
import { loadAgentConfig, _resetAgentConfig, serverResearchBounds } from './agentClient'
import { researchBoundsOn } from './carryover'

registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); _resetAgentConfig() })

// the PR's table: the research ops whose date edges the server checks (stock.dailyBars is NOT here: its `from` takes words)
const TABLE = {
  'breadth.show': { lo: 'start', hi: 'end' },
  'breadth.history': { lo: 'start', hi: 'end' },
  'periodSort.run': { lo: 'start', hi: 'end' },
  'history.afterEvent': { lo: 'since', hi: null },
  'stock.periodChange': { lo: 'start', hi: 'end' },
  'stock.callSearch': { lo: 'since', hi: null },
}
const KINDS = ['history.eventStudy', 'instrument.resolve', 'market.periodChange', 'earnings.callSearch']

async function withConfig(extra = {}) {
  _resetAgentConfig()
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ stream: false, data: true, data_kinds: KINDS, ...extra }),
    { status: 200, headers: { 'content-type': 'application/json' } }))
  await loadAgentConfig()
  registerServerGatedBuiltins()
}
const ctx = (on) => ({ surface: 'charts', createIndicator: true, manageIndicators: true, dateWindows: on })

describe('R1: dateWindow is sent only while the server says research_bounds', () => {
  it('config without research_bounds (absent): off, and NO manifest entry carries dateWindow', async () => {
    await withConfig({})
    expect(serverResearchBounds()).toBe(false)
    expect(researchBoundsOn()).toBe(false)
    const m = manifestFor(ctx(researchBoundsOn()))
    expect(m.filter(c => 'dateWindow' in c)).toEqual([])
    expect(JSON.stringify(m)).not.toContain('dateWindow')
  })
  it('config research_bounds: true: on, and exactly the declared entries carry their window', async () => {
    await withConfig({ research_bounds: true })
    expect(researchBoundsOn()).toBe(true)
    const sent = Object.fromEntries(manifestFor(ctx(researchBoundsOn())).filter(c => c.dateWindow).map(c => [c.name, c.dateWindow]))
    for (const [name, w] of Object.entries(sent)) expect(TABLE[name], name).toEqual(w)
    expect(Object.keys(sent).length).toBeGreaterThan(0)
  })
  it('research_bounds not exactly true (a string, false) is off', async () => {
    for (const v of ['true', 1, false]) {
      await withConfig({ research_bounds: v })
      expect(researchBoundsOn(), String(v)).toBe(false)
    }
  })
})

describe('R3: the declared set across ALL registered capabilities is the PR table', () => {
  it('every capability declaring a dateWindow, server-gated ones included, equals TABLE', async () => {
    await withConfig({ research_bounds: true })
    const declared = Object.fromEntries([...allCapabilityNames()].map(n => [n, getCapability(n)?.dateWindow]).filter(([, w]) => w))
    for (const n of ['history.afterEvent', 'stock.periodChange', 'stock.callSearch']) expect(allCapabilityNames(), n).toContain(n)
    expect(declared).toEqual(TABLE)
    expect(getCapability('stock.dailyBars')?.dateWindow).toBeUndefined()
  })
})

// R1 at the REQUEST: the real panel's /api/agent/turn body (setupPanel) carries no dateWindow while the config is off
import { cleanup } from '@testing-library/react'
import { setupPanel, ONE } from './testing/panelHarness'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

describe('R1 at the request: the planner request body', () => {
  afterEach(() => { cleanup() })
  async function bodyWith(cfg) {
    const p = setupPanel()
    const inner = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => (url === '/api/agent/config'
      ? new Response(JSON.stringify({ stream: false, ...cfg }), { status: 200, headers: { 'content-type': 'application/json' } })
      : inner(url, init)))
    _resetAgentConfig()
    await loadAgentConfig()
    const { say } = p.mount(...ONE())
    await say('show me US breadth since 2015 and rank stocks since 2015')
    return JSON.stringify(p.lastTurnBody() || {})
  }
  it('off (config without research_bounds): no dateWindow anywhere in the request', async () => {
    const body = await bodyWith({})
    expect(body.length).toBeGreaterThan(100)
    expect(body).not.toContain('dateWindow')
  }, 30000)
  it('on (research_bounds: true): the request carries the declared windows of the actions it sends', async () => {
    const body = await bodyWith({ research_bounds: true })
    expect(body).toContain('"dateWindow"')
  }, 30000)
})

// R1 for planner v2 (blind review J4): the v2 request builder (steps.js) also sends dateWindow ONLY while research_bounds is on
import { installStepServer } from './testing/stepServer'
import { TWO } from './testing/panelHarness'

describe('R1, planner v2: the v2 manifest / request', () => {
  let srv
  afterEach(() => { srv?.uninstall?.(); cleanup() })
  async function v2BodyWith(cfg) {
    _resetAgentConfig()
    const p = setupPanel()
    srv = installStepServer(p, [{ reply: 'Nothing to change.' }])
    const inner = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/agent/config') {
        const r = await inner(url, init)
        return new Response(JSON.stringify({ ...(await r.json()), ...cfg }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return inner(url, init)
    })
    const { say } = p.mount(...TWO())
    await say('show me US breadth since 2015 and rank stocks since 2015')
    expect(srv.bodies.length).toBeGreaterThan(0)
    expect(srv.bodies[0]).toMatchObject({ planner: 'v2' })
    return srv.bodies[0]
  }
  it('off (config without research_bounds): no dateWindow in the v2 manifest or anywhere in the v2 request', async () => {
    const body = await v2BodyWith({})
    expect((body.capabilities || []).filter(c => 'dateWindow' in c)).toEqual([])
    expect(JSON.stringify(body)).not.toContain('dateWindow')
  }, 30000)
  it('on (research_bounds: true): the v2 manifest carries the declared windows', async () => {
    const body = await v2BodyWith({ research_bounds: true })
    const sent = (body.capabilities || []).filter(c => c.dateWindow)
    expect(sent.length).toBeGreaterThan(0)
    for (const c of sent) expect(TABLE[c.name], c.name).toEqual(c.dateWindow)
  }, 30000)
})

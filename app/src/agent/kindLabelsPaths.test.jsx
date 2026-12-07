// KIND LABELS (#4205 blind review): EVERY path that builds the context honours the server's config, both ways — config off → no
// `targets` built or sent; on → present. One test per path, each driven through its real flow:
//   useAgent's reroute rebuild (need_groups), steps.js's v2 build (planner v2), steps.js newRefs, nl1/interpreter (NL-1).
// Each asserts on what the path BUILT (a pass-through spy on buildContext: every call's ctx.kindLabels and its returned context)
// and, where the path sends one, on the request body. Plus: labels go on a COPY (a provider's held objects stay untouched), and a
// compacted section keeps its labels. Fixture board only; the model is scripted.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, waitFor, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as caps from './capabilities'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { newRefs } from './steps'
import { NL1_KEY } from './nl1/interpreter'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = ''; _resetAgentConfig(); try { localStorage.clear() } catch { /* */ } })

const hasTargets = (v) => Array.isArray(v) ? v.some(hasTargets) : !!v && typeof v === 'object' && ('targets' in v || Object.values(v).some(hasTargets))
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
async function withConfig(cfg) {
  const base = globalThis.fetch
  globalThis.fetch = (u, o) => (String(u).endsWith('/api/agent/config') ? Promise.resolve(json(cfg)) : base(u, o))
  _resetAgentConfig()
  await loadAgentConfig()
}
// every buildContext call this flow made: its ctx said kindLabels === on, and what it built has targets exactly when on
function expectBuilds(spy, on) {
  expect(spy).toHaveBeenCalled()
  for (const [i, call] of spy.mock.calls.entries()) {
    expect(call[1]?.kindLabels === true, `call ${i} ctx.kindLabels`).toBe(on)
    expect(hasTargets(spy.mock.results[i].value.context), `call ${i} built`).toBe(on)
  }
}

describe.each([[true], [false]])('kind_labels %s', (on) => {
  it('useAgent REROUTE (need_groups): the rebuilt context and the reroute request', async () => {
    const p = setupPanel()
    await withConfig(on ? { kind_labels: true } : {})
    const spy = vi.spyOn(caps, 'buildContext')
    p.st.envelopes.push({ disposition: 'clarify', reply: '', ops: [], unsupported_category: null, question: { text: 'Looking at more of UCT…', choices: [] }, need_groups: ['charts'] })
    p.st.envelopes.push(p.env('answer', [], 'ok'))
    const m = p.mount(...FOUR())
    await m.say('Rename my Growth watchlist to Leaders')
    const turnsOf = () => p.st.calls.filter(c => c[1] === '/api/agent/turn').map(c => c[2])
    await waitFor(() => expect(turnsOf().length).toBe(2), { timeout: 10000 })
    const turns = turnsOf()
    expect(turns[0].routing?.selected || []).not.toContain('charts')
    expect(turns[1].reroute).toBe(true)
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2)                  // the first build and the reroute's rebuild
    expectBuilds(spy, on)
    for (const b of turns) expect(hasTargets(b.context)).toBe(on)
  }, 60000)

  it('steps.js v2 build (planner v2): what the v2 request carries', async () => {
    const p = setupPanel()
    const srv = installStepServer(p, [{ reply: 'Done.' }], { config: on ? { kind_labels: true } : {} })
    _resetAgentConfig()
    await loadAgentConfig()
    const spy = vi.spyOn(caps, 'buildContext')
    const { say } = p.mount(...FOUR())
    await say('tell me something about the spy chart please')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    const body = srv.bodies[0]
    expect(body?.planner).toBe('v2')
    expectBuilds(spy, on)
    expect(hasTargets(body.context)).toBe(on)
    srv.uninstall?.()
  }, 60000)

  it('steps.js newRefs: the context it builds to find new targets', async () => {
    const p = setupPanel()
    await withConfig(on ? { kind_labels: true } : {})
    const m = p.mount(...FOUR())
    const spy = vi.spyOn(caps, 'buildContext')
    const added = await newRefs(m.h, { surface: 'charts', createIndicator: true }, {})
    expect(Array.isArray(added) && added.length).toBeGreaterThan(0)
    expect(spy).toHaveBeenCalledTimes(1)
    expectBuilds(spy, on)
  }, 60000)

  it('nl1/interpreter (NL-1): the NL-1 request', async () => {
    const p = setupPanel()
    localStorage.setItem(NL1_KEY, '1')
    await withConfig(on ? { nl1: true, kind_labels: true } : { nl1: true })
    const spy = vi.spyOn(caps, 'buildContext')
    p.st.envelopes.push(p.env('answer', [], 'ok'))
    const m = p.mount(...FOUR())
    await m.say('make the spy chart weekly and the qqq chart daily and tell me when done')
    const b = p.lastTurnBody()
    expect(b?.interpreter).toBe('nl1')
    expectBuilds(spy, on)
    expect(hasTargets(b.context)).toBe(on)
  }, 60000)
})

describe('labels go on a copy; a compacted section keeps them', () => {
  it('a provider\'s held objects are never touched (no Object.assign in place)', () => {
    const p = setupPanel()
    const m = p.mount(...FOUR())
    let held = null
    const off = caps.registerContextProvider({ key: 'zzHeld', build: (host, refFor) => { held = [{ ref: refFor('chart', 'c0'), label: 'held' }]; return held } })
    try {
      const { context } = caps.buildContext(m.h, { surface: 'charts', createIndicator: true, kindLabels: true })
      expect(context.zzHeld[0].targets).toContain('chart')
      expect('targets' in held[0]).toBe(false)
    } finally { off() }
  })
  it('a section its provider COMPACTS (over the budget) still carries its labels', () => {
    const p = setupPanel()
    const m = p.mount(...FOUR())
    const off = caps.registerContextProvider({
      key: 'zzBig',
      build: (host, refFor) => Array.from({ length: 400 }, (_, i) => ({ ref: refFor('chart', 'c0'), label: `item ${i}`, filler: 'x'.repeat(60) })),
      compact: (sec) => sec.map(e => ({ ref: e.ref })),                     // drops every other field, as a compactor may
    })
    try {
      const { context } = caps.buildContext(m.h, { surface: 'charts', createIndicator: true, kindLabels: true })
      expect(context.zzBig.length).toBe(400)
      expect(Object.keys(context.zzBig[0]).sort()).toEqual(['ref', 'targets'])  // compacted …
      for (const e of context.zzBig) expect(e.targets).toContain('chart')        // … and labelled
    } finally { off() }
  })
})

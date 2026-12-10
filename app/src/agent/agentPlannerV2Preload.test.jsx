// V2 PRELOAD (pl-notes V2-LATENCY-1210 (c1); DARK: UCT_AGENT_V2_PRELOAD_ENABLED, default off; cap UCT_AGENT_V2_PRELOAD_MAX). With the config's
// `v2_preload` cap, the browser sends the action names its EXISTING router picks for a planner-v2 message (`preload`), so
// the server loads them before round 1 and an acting turn acts in its first round. Pins:
//   - OFF (no `v2_preload`, or a value that is not an integer 1..12): the v2 turn body has NO `preload` key: master's body;
//   - the SAME router the v1 planner uses (pickRouter) picks the names, in its priority order; the always-on group is left
//     out; every name is one the router offered; at most the served cap; nothing for a message it does not recognise;
//   - a pending proposal's actions come first (structural);
//   - the real panel sends it with the v2 request only when on.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { manifestFor, MANIFEST_CONTRACT } from './capabilities'
import { routeManifest, groupOfAction } from './routing'
import { routeManifestV2 } from './nlm1/routingV2'
import * as flag from './nlm1/flag'
import { preloadNames, requestPreload, PRELOAD_MAX } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const FULL = () => manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
const OPTS = { limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold }
const ACT = 'make the left chart weekly'

afterEach(() => { vi.restoreAllMocks(); cleanup() })

describe.each([['v1 router', routeManifest], ['routing v2', routeManifestV2]])('preloadNames with the %s', (_, router) => {
  beforeEach(() => { vi.spyOn(flag, 'pickRouter').mockReturnValue(router) })

  it('names the routed action for an acting message, never the always-on group, only what the router offered', () => {
    const full = FULL()
    const names = preloadNames(full, ACT)
    expect(names).toContain('chart.setTimeframe')
    expect(names.length).toBeLessThanOrEqual(PRELOAD_MAX)
    expect(names.some(n => groupOfAction(n) === 'agent')).toBe(false)
    const offered = new Set(router(full, ACT, OPTS).manifest.map(c => c.name))
    expect(names.every(n => offered.has(n))).toBe(true)
    expect(new Set(names).size).toBe(names.length)
  })

  it('sends nothing for a message the router does not recognise (its fallback is the whole catalog)', () => {
    expect(preloadNames(FULL(), 'hello there, how are you')).toBeNull()
  })

  it("a pending proposal's actions come first", () => {
    const names = preloadNames(FULL(), ACT, { pendingActions: ['watchlist.create'] })
    expect(groupOfAction(names[0])).toBe(groupOfAction('watchlist.create'))
    expect(names).toContain('watchlist.create')
  })

  it('respects the cap (clamped to 0..PRELOAD_MAX) and never throws', () => {
    expect(preloadNames(FULL(), ACT, { max: 2 })).toHaveLength(2)
    expect(preloadNames(FULL(), ACT, { max: 1 })).toHaveLength(1)
    expect(preloadNames(FULL(), ACT, { max: 0 })).toBeNull()
    expect(preloadNames(FULL(), ACT, { max: 'x' })).toBeNull()
    expect(preloadNames(FULL(), ACT, { max: 99 }).length).toBeLessThanOrEqual(PRELOAD_MAX)
    expect(preloadNames(null, ACT, { max: 6 })).toBeNull()
  })
})

describe('requestPreload: the last change is the router recentActions (structural)', () => {
  beforeEach(() => { agentClient._resetAgentConfig() })

  // routing v2 (the production default) scores a short follow-up by the last change's groups; the v1 router (its kill-switch
  // fallback) reads recentActions only to ORDER a message it already recognised, so there it adds nothing to a bare follow-up
  it('routing v2: a follow-up preloads the last change actions', () => {
    vi.spyOn(flag, 'pickRouter').mockReturnValue(routeManifestV2)
    vi.spyOn(agentClient, 'serverV2Preload').mockReturnValue(6)
    const full = FULL()
    expect(requestPreload(full, 'same for the other one', null, [])).toBeNull()            // no words name an action group
    const names = requestPreload(full, 'same for the other one', null, ['chart.setTimeframe'])
    expect(names).toContain('chart.setTimeframe')
    expect(names).toEqual(preloadNames(full, 'same for the other one', { recentActions: ['chart.setTimeframe'], max: 6 }))
    expect(requestPreload(full, 'same for the other one', null, [7, null])).toBeNull()       // only action names are read
  })
})

describe('requestPreload follows the served cap', () => {
  beforeEach(() => { agentClient._resetAgentConfig() })

  it('no cap served (the default): null, whatever the message', () => {
    expect(agentClient.serverV2Preload()).toBe(0)
    expect(requestPreload(FULL(), ACT, null)).toBeNull()
    expect(requestPreload(FULL(), ACT, { ops: [{ action: 'watchlist.create', target: 'x', args: {} }] })).toBeNull()
  })

  it('a served cap: the router\'s names, at most the cap, a pending proposal first', () => {
    vi.spyOn(agentClient, 'serverV2Preload').mockReturnValue(3)
    const full = FULL()
    const pending = { ops: [{ action: 'watchlist.create', target: 'x', args: {} }] }
    expect(requestPreload(full, ACT, null)).toEqual(preloadNames(full, ACT, { max: 3 }))
    expect(requestPreload(full, ACT, null).length).toBeLessThanOrEqual(3)
    expect(requestPreload(full, ACT, pending)).toEqual(preloadNames(full, ACT, { pendingActions: ['watchlist.create'], max: 3 }))
  })
})

let p, srv
const chart = (c, i = 0) => c.body.context.charts[i].ref
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
/** The step server, with the config also serving `v2_preload` (absent when `cap` is undefined); `extra` adds config keys. */
function serve(script, cap, extra = {}) {
  srv = installStepServer(p, script)
  const inner = globalThis.fetch
  globalThis.fetch = async (url, init) => (String(url) === '/api/agent/config'
    ? json({ stream: false, nl1: false, data: false, scan: false, data_kinds: [], news: false, planner: 'v2', ...extra, ...(cap === undefined ? {} : { v2_preload: cap }) })
    : inner(url, init))
  return srv
}
const ACTING = [(c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }), { reply: 'Done.' }]
const LONG = 'switch the timeframe of the left chart over to weekly for me please'

describe('the real panel', () => {
  beforeEach(() => { agentClient._resetAgentConfig(); p = setupPanel() })
  afterEach(() => { srv?.uninstall?.() })

  it.each([[undefined], [0], [13], ['6'], [2.5], [null]])('config v2_preload %s: the v2 body has no preload key (master\'s body)', async (cap) => {
    serve(ACTING, cap)
    const { say } = p.mount(...TWO())
    await say(LONG)
    await settled()
    const body = srv.bodies[0]
    expect(body).toMatchObject({ planner: 'v2', routing: null, stepGroups: true })
    expect('preload' in body).toBe(false)
    expect(agentClient.serverV2Preload()).toBe(0)
  }, 30000)

  it('config v2_preload 6: an acting message carries the router\'s names, at most 6', async () => {
    serve(ACTING, 6)
    const { say } = p.mount(...TWO())
    await say(LONG)
    await settled()
    const body = srv.bodies[0]
    expect(agentClient.serverV2Preload()).toBe(6)
    expect(body.preload).toEqual(preloadNames(body.capabilities, LONG, { max: 6 }))
    expect(body.preload).toContain('chart.setTimeframe')
    expect(body.preload.length).toBeLessThanOrEqual(6)
  }, 30000)

  it('config v2_preload 6: a follow-up turn preloads the last change actions', async () => {
    // with the fast-path yield served (it needs the structured ask), so the follow-up reaches v2 instead of a local reader,
    // and routing v2 on (the production default)
    serve([...ACTING, (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }), { reply: 'Done.' }], 6,
      { v2_ask: true, v2_fastpath: 'yield', routing_v2: true })
    const { say } = p.mount(...TWO())
    await say(LONG)
    await settled()
    await say('same for the other one')
    await settled()
    expect(srv.bodies).toHaveLength(2)
    expect(srv.bodies[1].context.conversation_memory?.last_change).toEqual(['chart.setTimeframe'])
    expect(srv.bodies[1].preload).toContain('chart.setTimeframe')
  }, 30000)

  it('config v2_preload 6: an unrecognised message sends no preload key', async () => {
    serve([{ reply: 'Hi.' }], 6)
    const { say } = p.mount(...TWO())
    await say('hello there, how are you')
    await settled()
    expect('preload' in srv.bodies[0]).toBe(false)
  }, 30000)
})

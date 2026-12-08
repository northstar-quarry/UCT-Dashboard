// V2 DISCOVERY (V2-FUNDAMENTALS-1208 gap 4a): the browser sends the actions its router picks for a planner-v2 message
// (`preload`), so the server loads them before round 1 and an acting turn acts in its first round. Pins: the SAME router
// as v1 (pickRouter: v1's routeManifest, or routing v2 when on) picks them; the router's priority order; the always-on
// group (agent) is left out; at most PRELOAD_MAX; nothing for a message the router does not recognise; every name is one
// the router offered; the real panel sends it with the v2 request (and v1's request is untouched).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { manifestFor, MANIFEST_CONTRACT } from './capabilities'
import { routeManifest, groupOfAction } from './routing'
import { routeManifestV2 } from './nlm1/routingV2'
import * as flag from './nlm1/flag'
import { preloadNames, requestPreload, PRELOAD_MAX } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const FULL = () => manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
const OPTS = { limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold }

afterEach(() => { vi.restoreAllMocks(); cleanup() })

describe.each([['v1 router', routeManifest], ['routing v2', routeManifestV2]])('preloadNames with the %s', (_, router) => {
  beforeEach(() => { vi.spyOn(flag, 'pickRouter').mockReturnValue(router) })

  it('names the routed action for an acting message, never the always-on group, at most PRELOAD_MAX', () => {
    const full = FULL()
    const names = preloadNames(full, 'make the left chart weekly')
    expect(names).toContain('chart.setTimeframe')
    expect(names.length).toBeLessThanOrEqual(PRELOAD_MAX)
    expect(names.some(n => groupOfAction(n) === 'agent')).toBe(false)
    const offered = new Set(router(full, 'make the left chart weekly', OPTS).manifest.map(c => c.name))
    expect(names.every(n => offered.has(n))).toBe(true)                     // only what the router itself offers
    expect(new Set(names).size).toBe(names.length)
  })

  it('sends nothing for a message the router does not recognise (its fallback is the whole catalog)', () => {
    expect(preloadNames(FULL(), 'hello there, how are you')).toBeNull()
  })

  it("a pending proposal's actions (the router's follow-ups) come first", () => {
    const names = preloadNames(FULL(), 'make the left chart weekly', { pendingActions: ['watchlist.create'] })
    expect(groupOfAction(names[0])).toBe(groupOfAction('watchlist.create'))
    expect(names).toContain('watchlist.create')
  })

  it('respects a smaller cap and never throws', () => {
    expect(preloadNames(FULL(), 'make the left chart weekly', { max: 2 })).toHaveLength(2)
    expect(preloadNames(null, 'make the left chart weekly')).toBeNull()
  })

  it("a v2 request's pending proposal routes its actions first (requestPreload)", () => {
    const full = FULL()
    const pending = { ops: [{ action: 'watchlist.create', target: 'x', args: {} }] }
    expect(requestPreload(full, 'make the left chart weekly', pending)).toEqual(preloadNames(full, 'make the left chart weekly', { pendingActions: ['watchlist.create'] }))
    expect(groupOfAction(requestPreload(full, 'make the left chart weekly', pending)[0])).toBe(groupOfAction('watchlist.create'))
    expect(requestPreload(full, 'make the left chart weekly', null)).toEqual(preloadNames(full, 'make the left chart weekly'))
  })
})

describe('preloadNames follows the router it is given', () => {
  it('routing v2 recognises what v1 does not, so its own selection (not v1\'s) decides', () => {
    vi.spyOn(flag, 'pickRouter').mockReturnValue(routeManifestV2)
    const full = FULL()
    const names = preloadNames(full, 'give me the cot positioning for gold')            // v1: unrecognised; v2: recognised
    expect(names).not.toBeNull()
    const offered = new Set(routeManifestV2(full, 'give me the cot positioning for gold', OPTS).manifest.map(c => c.name))
    expect(names.every(n => offered.has(n))).toBe(true)
    vi.spyOn(flag, 'pickRouter').mockReturnValue(routeManifest)
    expect(preloadNames(FULL(), 'give me the cot positioning for gold')).toBeNull()
  })

  it('never names an action the router left out of its request', () => {
    const cut = (m, t, o) => { const r = routeManifest(m, t, o); return { ...r, manifest: r.manifest.filter(c => c.name !== 'chart.setTimeframe') } }
    vi.spyOn(flag, 'pickRouter').mockReturnValue(cut)
    const names = preloadNames(FULL(), 'make the left chart weekly')
    expect(names).not.toContain('chart.setTimeframe')
    expect(names.length).toBeGreaterThan(0)
  })
})

let p, srv
const chart = (c, i = 0) => c.body.context.charts[i].ref
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }

describe('the real panel sends the preload with the v2 request', () => {
  beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
  afterEach(() => { srv?.uninstall?.() })

  it('an acting message carries the routed names; the request is otherwise as before', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }),
      { reply: 'Done.' },
    ])
    const { say } = p.mount(...TWO())
    await say('switch the timeframe of the left chart over to weekly for me please')
    await settled()
    const body = srv.bodies[0]
    expect(body).toMatchObject({ planner: 'v2', routing: null, stepGroups: true })
    expect(body.preload).toEqual(preloadNames(body.capabilities, 'switch the timeframe of the left chart over to weekly for me please'))
    expect(body.preload).toContain('chart.setTimeframe')
  }, 30000)

  it('an unrecognised message sends preload null', async () => {
    srv = installStepServer(p, [{ reply: 'Hi.' }])
    const { say } = p.mount(...TWO())
    await say('hello there, how are you')
    await settled()
    expect(srv.bodies[0].preload).toBeNull()
  }, 30000)
})

// ROUTING BUDGET 59 (UCT_AGENT_ROUTING_59_ENABLED -> /api/agent/config `routing_59`, routing59.js; owner 12-07 S4, #4153),
// pinned in BOTH directions:
//   flag OFF (the server default: no `routing_59` key): the gated actions (chart.setETF, chart.setHeaderStatLook) are in no registry, catalog, manifest,
//     route or typo lexicon, the budget is the contract's, and the 8 SAT-1 discovery questions that reach v1's unrecognised-
//     message fill (d04 d08 d13 d17 d19 d20 d21 r05) send EXACTLY the request the base recorded
//     (api/services/uct_agent/scan/sat/section_b_requests.json, byte-identical to the PR base);
//   flag ON: the action is registered and routed, the budget is 59, and on those 8 questions chartGrid.set AND calendar.day
//     are still on the first call (with both gated actions).
// One pin per call site of the gate: the config read (agentClient), the registration gate and the base registration's
// exclusion (capabilities/chart.js), the gated-builtins call (builtins.js), and the budget at useAgent (real panel),
// testing/capture.js (captureCase) and the capability-regression router (qa/capabilityRegression/testing/route.js).
// Request ids and action names only; no request text is printed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import { setupPanel, ONE } from './testing/panelHarness'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability, manifestFor, MANIFEST_CONTRACT } from './capabilities'
import { _resetChartRouting59ForTest } from './capabilities/chart'
import { _resetScreenerCache, loadMeta } from './capabilities/screener'
import { _resetAgentConfig, loadAgentConfig, serverRouting59 } from './agentClient'
import { _resetTurns } from './trace'
import { routing59On, routingBudget, ROUTING_59_BUDGET, ROUTING_59_ACTIONS } from './routing59'
import { lexiconFor } from './nl/lexicon'
import { routedNames } from './qa/capabilityRegression/testing/route'
import { captureCase } from './testing/capture'
import { TOPICS } from './discovery'
import { LINK_FOLLOWING } from './chartLanding'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'

registerBuiltins()
// the registry as the page builds it BEFORE /api/agent/config answers (and before any test seam unregisters anything)
const AT_LOAD = allCapabilityNames()
const REPO = path.resolve(__dirname, '../../..')
const CORPUS = JSON.parse(fs.readFileSync(path.join(REPO, 'api/services/uct_agent/scan/eval/discovery.json'), 'utf8'))
const RECORDED = JSON.parse(fs.readFileSync(path.join(REPO, 'api/services/uct_agent/scan/sat/section_b_requests.json'), 'utf8'))
const META = JSON.parse(fs.readFileSync(path.join(REPO, 'app/src/agent/__fixtures__/program/scores/screener-fields.json'), 'utf8'))
const NL_SPEC = JSON.parse(fs.readFileSync(path.join(REPO, 'app/src/agent/__fixtures__/nlIntent/corpus.json'), 'utf8'))
const FILL = ['d04', 'd08', 'd13', 'd17', 'd19', 'd20', 'd21', 'r05']
const QUESTION = Object.fromEntries(CORPUS.questions.map(q => [q.id, q.question]))
const KEPT = ['chartGrid.set', 'calendar.day']
const BASE_CONFIG = { stream: false, nl1: false, data: false, scan: false }      // the SAT-1 capture's config (production flags)
const ON = { ...BASE_CONFIG, routing_59: true }

const answer = (body) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
/** the browser as it would be after /api/agent/config answered `config` (the gated builtins registered as useAgent does) */
async function serve(config) {
  _resetAgentConfig(); _resetChartRouting59ForTest()
  const saved = globalThis.fetch
  globalThis.fetch = answer(config)
  await loadAgentConfig()
  registerServerGatedBuiltins()
  globalThis.fetch = saved
}
const names = (m) => m.map(c => c.name)

describe('the flag itself: off unless the config says routing_59: true', () => {
  it('no key, false, "1" or anything but true is OFF; the budget is the contract\'s; 59 fits under the server ceiling', async () => {
    for (const c of [BASE_CONFIG, { ...BASE_CONFIG, routing_59: false }, { ...BASE_CONFIG, routing_59: 'true' }, { ...BASE_CONFIG, routing_59: 1 }]) {
      await serve(c)
      expect(serverRouting59()).toBe(false)
      expect(routing59On()).toBe(false)
      expect(routingBudget()).toBe(MANIFEST_CONTRACT.routingThreshold)
    }
    await serve(ON)
    expect(serverRouting59()).toBe(true)
    expect(routingBudget()).toBe(ROUTING_59_BUDGET)
    expect(MANIFEST_CONTRACT.routingThreshold).toBeLessThan(ROUTING_59_BUDGET)
    expect(ROUTING_59_BUDGET).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxCapabilities)
    expect(ROUTING_59_ACTIONS).toEqual(['chart.setETF', 'chart.setHeaderStatLook'])
  })
})

describe('flag OFF: the gated action does not exist anywhere the model or the router can see', () => {
  it('the built-in registration (registerBuiltins, before any config) holds none of the gated actions', () => {
    for (const a of ROUTING_59_ACTIONS) expect(AT_LOAD).not.toContain(a)
    expect(AT_LOAD).toContain('chart.setSymbol')                                   // non-vacuity: the chart actions are there
  })

  it('not registered, not in the Charts manifest, not routed, no lexicon word of its own', async () => {
    await serve(ON)
    const lexOn = lexiconFor(null).words
    const own = ROUTING_59_ACTIONS.map((a) => {
      const cap = getCapability(a)
      return [a.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\./g, ' '), cap.summary, cap.hints, ...Object.values(cap.args.properties).flatMap(x => x.enum || []),
        typeof cap.fast === 'function' ? cap.fast.toString() : ''].join(' ')
    }).join(' ').toLowerCase()
    await serve(BASE_CONFIG)
    for (const a of ROUTING_59_ACTIONS) {
      expect(allCapabilityNames()).not.toContain(a)
      expect(getCapability(a)).toBeFalsy()
      expect(names(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }))).not.toContain(a)
    }
    for (const id of FILL) {
      for (const v2 of [false, true]) for (const a of ROUTING_59_ACTIONS) expect(routedNames(QUESTION[id], { v2 }).names, `${id} v2=${v2}`).not.toContain(a)
    }
    // the typo lexicon is the registry's words: off, it holds nothing only the gated action brings
    const lexOff = lexiconFor(null).words
    expect([...lexOff].filter(w => !lexOn.has(w))).toEqual([])
    for (const w of [...lexOn].filter(w => !lexOff.has(w))) expect(own, w).toContain(w)
  })

  // (the router-level pins below take no member board, so their packing is not the panel's: they pin the BUDGET each call
  // site packs under; the panel cases at the end pin what the member's request carries)
  it('the capability-regression router packs under the contract budget on the 8 v1-fill questions', async () => {
    await serve(BASE_CONFIG)
    for (const id of FILL) {
      for (const v2 of [false, true]) {
        const r = routedNames(QUESTION[id], { outside: false, v2 }).names
        expect(r.length, `${id} v2=${v2}`).toBeLessThanOrEqual(MANIFEST_CONTRACT.routingThreshold)
      }
    }
  })

  it('testing/capture.js (the eval capture) packs under the contract budget, without the gated action', async () => {
    await serve(BASE_CONFIG)
    for (const id of FILL) {
      const [legacy] = captureCase(NL_SPEC, { id: 'x', fx: 'one_chart', text: QUESTION[id], expect: { kind: 'act' } }, 'legacy')
      const n = names(legacy.body.capabilities)
      for (const a of ROUTING_59_ACTIONS) expect(n, id).not.toContain(a)
      expect(n.length, id).toBeLessThanOrEqual(MANIFEST_CONTRACT.routingThreshold)
    }
  })
})

describe('discovery topics and the link-following set name a gated action only while it is registered', () => {
  it('flag OFF: no topic `caps` names a gated action (agentBatch4: every topic cap is registered); LINK_FOLLOWING is the base set', async () => {
    await serve(BASE_CONFIG)
    for (const a of ROUTING_59_ACTIONS) expect(TOPICS.filter(t => (t.caps || []).includes(a)).map(t => t.id), a).toEqual([])
    for (const a of ROUTING_59_ACTIONS) expect(LINK_FOLLOWING.has(a), a).toBe(false)
  })
  it('flag ON: every gated action is offered by a discovery topic (`flagCaps`), and chart.setETF follows the link group', async () => {
    await serve(ON)
    for (const a of ROUTING_59_ACTIONS) expect(TOPICS.filter(t => (t.flagCaps || []).includes(a)).length, a).toBe(1)
    expect(LINK_FOLLOWING.has('chart.setETF')).toBe(true)
    await serve(BASE_CONFIG)
    expect(LINK_FOLLOWING.has('chart.setETF')).toBe(false)
  })
})

describe('flag ON: the gated action is registered and routed under 59, and chartGrid.set + calendar.day still route', () => {
  it('registered on Charts; the capability-regression router packs past the contract budget, up to 59, with the gated actions', async () => {
    await serve(ON)
    for (const a of ROUTING_59_ACTIONS) {
      expect(allCapabilityNames()).toContain(a)
      expect(names(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }))).toContain(a)
    }
    for (const id of FILL) {
      // v1's unrecognised-message fill packs to the budget (v2 scores and does not fill, so it is only held under 59)
      const r = routedNames(QUESTION[id], { outside: false }).names
      expect(r.length, id).toBeGreaterThan(MANIFEST_CONTRACT.routingThreshold)
      expect(r.length, id).toBeLessThanOrEqual(ROUTING_59_BUDGET)
      for (const a of ROUTING_59_ACTIONS) expect(r, `${id} ${a}`).toContain(a)
      expect(routedNames(QUESTION[id], { outside: false, v2: true }).names.length, `${id} v2`).toBeLessThanOrEqual(ROUTING_59_BUDGET)
    }
  })

  it('testing/capture.js packs past the contract budget, up to 59, with the gated actions', async () => {
    await serve(ON)
    for (const id of FILL) {
      const [legacy] = captureCase(NL_SPEC, { id: 'x', fx: 'one_chart', text: QUESTION[id], expect: { kind: 'act' } }, 'legacy')
      const n = names(legacy.body.capabilities)
      expect(n.length, id).toBeGreaterThan(MANIFEST_CONTRACT.routingThreshold)
      expect(n.length, id).toBeLessThanOrEqual(ROUTING_59_BUDGET)
      for (const a of ROUTING_59_ACTIONS) expect(n, `${id} ${a}`).toContain(a)
    }
  })
})

// THE REAL PANEL (useAgent's budget and its own config read): the planner request a member's browser sends, set up exactly
// as agentScanSat1Requests.test.jsx captures it
describe('the real panel on the 8 v1-fill SAT-1 questions', () => {
  let p
  let config
  beforeEach(async () => {
    _resetScreenerCache(); _resetAgentConfig(); _resetTurns(); _resetChartRouting59ForTest()
    p = setupPanel()
    const harness = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = String(url)
      const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
      if (u === '/api/agent/config') return json(config)
      if (u.startsWith('/api/screener/fields')) return json(u.includes('options') ? { options: {} } : { fields: META.fields })
      if (u === '/api/screener/saved-screens') return json({ saved: [], starters: [] })
      if (u.startsWith('/api/screener/scan')) return json({ total: 0, rows: [], snapshot_date: '2026-10-31', snapshot: {} })
      return harness(url, init)
    })
    await loadMeta()
  })
  afterEach(() => { _resetTurns(); vi.restoreAllMocks() })

  for (const id of FILL) {
    it(`${id} flag OFF: exactly the base's recorded request (manifest and routing), 57 actions with chartGrid.set and calendar.day`, async () => {
      config = BASE_CONFIG
      const { say } = p.mount(...ONE())
      await say(QUESTION[id])
      const body = p.lastTurnBody()
      const rec = RECORDED.requests[id]
      expect(body.capabilities).toEqual(RECORDED.manifests[rec.capabilities_ref])
      expect(body.routing).toEqual(rec.routing)
      const n = names(body.capabilities)
      expect(n).toHaveLength(MANIFEST_CONTRACT.routingThreshold)
      for (const a of ROUTING_59_ACTIONS) expect(n).not.toContain(a)
      for (const k of KEPT) expect(n).toContain(k)
    }, 30000)

    it(`${id} flag ON: 59 actions, both gated actions AND chartGrid.set AND calendar.day; everything the base sent is still sent`, async () => {
      config = ON
      const { say } = p.mount(...ONE())
      await say(QUESTION[id])
      const n = names(p.lastTurnBody().capabilities)
      expect(n).toHaveLength(ROUTING_59_BUDGET)
      for (const k of [...KEPT, ...ROUTING_59_ACTIONS]) expect(n).toContain(k)
      const base = names(RECORDED.manifests[RECORDED.requests[id].capabilities_ref])
      expect(base.filter(a => !n.includes(a))).toEqual([])
    }, 30000)
  }
  // useAgent's own budget call: an ARMED admin (study.* outside the budget) with the flag on packs the routed selection under
  // 60 − 2 = 58, so study.catalog + study.run ride along instead of being dropped whole (#4153 joint NO-GO, 12-07)
  const ARMED = { ...BASE_CONFIG, data: true, data_kinds: [...PROD_KINDS, 'catalog.describe', 'study.run', 'study.explain'], study: true }
  for (const id of ['d04', 'd13']) {
    it(`${id} flag ON + an armed admin: 58 routed actions with the gated actions, then study.catalog + study.run (60)`, async () => {
      config = { ...ARMED, routing_59: true }
      const { say } = p.mount(...ONE())
      await say(QUESTION[id])
      const n = names(p.lastTurnBody().capabilities)
      expect(n.filter(a => a.startsWith('study.'))).toEqual(['study.catalog', 'study.run'])
      expect(n.filter(a => !a.startsWith('study.'))).toHaveLength(58)
      expect(n.length).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxCapabilities)
      for (const k of ROUTING_59_ACTIONS) expect(n).toContain(k)
    }, 30000)
  }
})

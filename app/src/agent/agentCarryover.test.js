// CARRY-OVER TOOLS (carryover.js, 2026-12-07): on the REAL routing code, both routers (v1 routing.routeManifest and the
// ROUTING_V2 router nlm1/routingV2.routeManifestV2), composed exactly as useAgent composes them (router → outside-budget
// append → carry-over), with the production per-request limit and budget:
//   (a) what the last turn planned or ran is GUARANTEED in the next request, outside the budget — also when the
//       outside-budget append itself had to drop it (the #3975 class: study.run never reaching the follow-up);
//   (b) every drop for size is RECORDED as a content-free code (usageCodes.js), never silent;
//   bounded (owner 12-07): the last turn only, tools only, marked `routing.carried`, the first to drop on a NEW subject, and a
//   subject change routes exactly as a fresh request (the router's selection is never touched while there is room).
// Planner v2 sends the WHOLE manifest (steps.js): every carried tool is in it by construction (pinned last).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { manifestFor, plannerV1Manifest, withOutsideBudget, registerCapability, MANIFEST_CONTRACT } from './capabilities'
import { routeManifest, routingNames, groupOfAction, selectGroups, GROUPS } from './routing'
import { routeManifestV2 } from './nlm1/routingV2'
import { correctTypos, lexiconFor } from './nl/lexicon'
import { createCarryover, withCarryover, isNewSubject, routeWith, CARRY_CODES } from './carryover'
import { usageCounts, _resetUsage } from './usageCodes'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'

await registerCatalog()

// an outside-budget capability, as study.run is (domain `study`: capabilities.OUTSIDE_BUDGET_DOMAINS), test-only
const STUDY = 'study.zzCarryTest'
beforeAll(() => {
  registerCapability({
    name: STUDY, surfaces: ['*'], target: 'market', query: true, localOnly: true,
    summary: 'Test-only outside-budget study (stands in for study.run).', args: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false },
    answer: () => ({ text: 'shown to the member only' }),
  })
})
beforeEach(() => _resetUsage())

const LIMIT = MANIFEST_CONTRACT.limits.maxCapabilities
const names = routingNames(null)
const lex = lexiconFor(null)
const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
const OPTS = { enabled: true, recentActions: [], pendingActions: [], limit: LIMIT, budget: MANIFEST_CONTRACT.routingThreshold, names, correct }
const split = () => plannerV1Manifest(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }), { armed: true })
/** useAgent's composition (useAgent.js `route`): router → withOutsideBudget → withCarryover */
function request(router, text, carried, { limit = LIMIT } = {}) {
  const { pool, extras } = split()
  const newSubject = isNewSubject(text, carried, { names, correct })
  return withCarryover(withOutsideBudget(router(pool, text, { ...OPTS, limit }), extras, limit), { available: [...pool, ...extras], carried, newSubject, limit, message: text })
}
const ROUTERS = [['v1', routeManifest], ['v2', routeManifestV2]]
/** the router's own request, no extras: its length is a limit the outside-budget append can no longer fit */
const routedOnly = (router, text) => router(split().pool, text, OPTS).manifest.length
const FOLLOW_UP = 'same thing again but since 2010'                  // words that select no group: an elliptical follow-up
const NEW_SUBJECT = 'add RSI to this chart'                          // words that select the indicators group(s)

describe('the carry: the LAST turn only, the actions it planned or ran, never accumulated', () => {
  it('begin() makes the ended turn the carry; an older turn is gone after the next one', () => {
    const c = createCarryover()
    const planned1 = ['chart.setTimeframe']
    c.begin([]); c.note([STUDY]); c.begin(planned1)                    // turn 1 ran the study and planned a timeframe change
    expect(c.carried().sort()).toEqual(['chart.setTimeframe', STUDY].sort())
    c.begin(planned1)                                                   // turn 2 planned and ran nothing: the same (old) array
    expect(c.carried()).toEqual([])
    c.note(['watchlist.add']); c.begin(planned1)
    expect(c.carried()).toEqual(['watchlist.add'])
  })
})

describe.each(ROUTERS)('(a) router %s: a carried tool is in the next request', (_r, router) => {
  it('a follow-up keeps the carried tool, marked `routing.carried` when the router did not select it', () => {
    const fresh = request(router, FOLLOW_UP, [])
    expect(fresh.routing, 'a routed request').not.toBeNull()
    // the last turn ran a tool of a group this message's routing did NOT select (its words name none)
    const unselected = split().pool.find(c => groupOfAction(c.name) && !fresh.routing.selected.includes(groupOfAction(c.name)))
    const carried = [unselected.name]
    expect(fresh.manifest.map(c => c.name)).not.toContain(unselected.name)
    const r = request(router, FOLLOW_UP, [...carried, STUDY])
    const got = r.manifest.map(c => c.name)
    expect(got).toContain(STUDY)
    for (const n of carried) expect(got).toContain(n)
    expect(r.routing.carried).toEqual(r.carried)
    expect(r.carried).toContain(unselected.name)
    expect(r.manifest.length).toBeLessThanOrEqual(LIMIT)
    // nothing the router selected is lost while there is room
    for (const c of fresh.manifest) expect(got).toContain(c.name)
    expect(r.codes).toEqual([])
  })

  it('the outside-budget append had to drop the study tool (over the limit): the carry brings it back by dropping a FILL group, and both drops are recorded', () => {
    const limit = routedOnly(router, FOLLOW_UP)              // no room at all: the outside-budget append must drop
    const fresh = request(router, FOLLOW_UP, [], { limit })
    expect(fresh.manifest.map(c => c.name)).not.toContain(STUDY)
    const r = request(router, FOLLOW_UP, [STUDY], { limit })
    expect(r.codes).toContain(CARRY_CODES.OUTSIDE_DROPPED)
    expect(r.manifest.map(c => c.name)).toContain(STUDY)
    expect(r.manifest.length).toBeLessThanOrEqual(limit)
    expect(fresh.routing, 'a routed request (the catalogue is past one request)').not.toBeNull()
    {
      expect(r.codes).toContain(CARRY_CODES.DROPPED_GROUP)
      const gone = fresh.routing.selected.filter(id => !r.routing.selected.includes(id))
      expect(gone.length).toBeGreaterThan(0)
      const always = GROUPS.filter(g => g.always).map(g => g.id)
      for (const id of gone) {
        expect(always).not.toContain(id)
        expect(r.routing.groups.map(g => g.id), 'a dropped group stays NAMED (unselected): the model may still ask for it').toContain(id)
      }
    }
    const u = usageCounts()
    expect(u[CARRY_CODES.OUTSIDE_DROPPED]).toBeGreaterThanOrEqual(1)
  })
})

describe.each(ROUTERS)('bounded, router %s: a NEW subject routes as a fresh request', (_r, router) => {
  it('isNewSubject is structural: the message\'s own groups share nothing with the carried tool\'s', () => {
    expect(isNewSubject(NEW_SUBJECT, [STUDY], { names, correct })).toBe(true)
    expect(isNewSubject(FOLLOW_UP, [STUDY], { names, correct })).toBe(false)          // selects nothing: a follow-up
    const always = new Set(GROUPS.filter(g => g.always).map(g => g.id))
    const own = selectGroups(NEW_SUBJECT, { names, correct }).priority.filter(id => !always.has(id))
    const same = split().pool.find(c => own.includes(groupOfAction(c.name)))
    expect(isNewSubject(NEW_SUBJECT, [same.name], { names, correct })).toBe(false)    // the same subject
  })
  it('with room: the router\'s selection and every routed tool are exactly the fresh request\'s; the carry only appends', () => {
    const fresh = request(router, NEW_SUBJECT, [])
    const r = request(router, NEW_SUBJECT, [STUDY])
    expect(r.routing?.selected || null).toEqual(fresh.routing?.selected || null)
    expect(r.manifest.slice(0, fresh.manifest.length).map(c => c.name)).toEqual(fresh.manifest.map(c => c.name))
  })
  it('over the limit: the carried tool is the FIRST to drop (recorded); the fresh request\'s tools all stay', () => {
    const limit = routedOnly(router, NEW_SUBJECT)
    const fresh = request(router, NEW_SUBJECT, [], { limit })
    const r = request(router, NEW_SUBJECT, [STUDY], { limit })
    expect(r.manifest.map(c => c.name)).toEqual(fresh.manifest.map(c => c.name))
    expect(r.routing?.selected || null).toEqual(fresh.routing?.selected || null)
    expect(r.codes).toContain(CARRY_CODES.DROPPED_CARRIED)
    expect(usageCounts()[CARRY_CODES.DROPPED_CARRIED]).toBe(1)
  })
})

describe('tools only: no context, ref or target from the carry', () => {
  it.each(ROUTERS)('router %s: the carried request differs from the router\'s ONLY in tools and their marks', (_r, router) => {
    const { pool, extras } = split()
    const base = withOutsideBudget(router(pool, FOLLOW_UP, OPTS), extras, LIMIT)
    const r = withCarryover(base, { available: [...pool, ...extras], carried: [STUDY, 'chart.setTimeframe'], newSubject: false, limit: LIMIT, message: FOLLOW_UP })
    const strip = (x) => { const { manifest: _m, carried: _c, codes: _k, routing, ...rest } = x; return { rest, routing: routing ? (({ carried: _rc, selected: _s, ...g }) => g)(routing) : null } }
    expect(strip(r)).toEqual(strip(base))
    // each appended tool IS a catalogue capability (the same object), never anything built from the last turn
    const byName = new Map([...pool, ...extras].map(c => [c.name, c]))
    for (const c of r.manifest.slice(base.manifest.length)) expect(c).toBe(byName.get(c.name))
  })
  it('a carried name no capability of this request has (another surface, unregistered) adds nothing', () => {
    const { pool, extras } = split()
    const base = withOutsideBudget(routeManifest(pool, FOLLOW_UP, OPTS), extras, LIMIT)
    const r = withCarryover(base, { available: [...pool, ...extras], carried: ['no.suchCapability'], limit: LIMIT, message: FOLLOW_UP })
    expect(r.manifest).toBe(base.manifest)
    expect(r.carried).toEqual([])
  })
})

describe('planner v2: the whole manifest, so a carried tool is always there', () => {
  it('the v2 request (steps.js: manifestFor, routing null) holds every registered tool, under the v2 server limit', () => {
    const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
    expect(full.map(c => c.name)).toContain(STUDY)
    expect(full.length).toBeLessThanOrEqual(MANIFEST_CONTRACT.catalog.maxRegistered)
  })
})

// useAgent: `available: carryOn ? [...full, ...outside] : []`, where `full` / `outside` = plannerV1Manifest(manifestFor(ctx),
// { armed: studyArmed() }). So the carry can only bring a tool this member's request could carry anyway: study.* is in
// `outside` only for an ARMED admin, and never in the routed pool.
describe('the carry never offers a tool the member could not otherwise be offered', () => {
  it('an unarmed member: the carried study tool is not available, so it is never appended (v1 and v2 routers)', () => {
    const { pool, extras } = plannerV1Manifest(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }), { armed: false })
    expect(extras).toEqual([])
    expect(pool.some(c => c.domain === 'study')).toBe(false)
    for (const [, router] of ROUTERS) {
      for (const text of [FOLLOW_UP, NEW_SUBJECT]) {
        const r = routeWith({ router, append: (x) => withOutsideBudget(x, extras, LIMIT), limit: LIMIT, on: true, carried: [STUDY, 'study.run'],
          available: [...pool, ...extras], newSubject: isNewSubject(text, [STUDY], { names, correct }) })(pool, text, OPTS)
        expect(r.manifest.some(c => c.domain === 'study')).toBe(false)
        expect(r.carried).toEqual([])
      }
    }
  })
  it('a tool of another surface (not in this request’s manifest) is never appended', () => {
    const { pool, extras } = plannerV1Manifest(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }), { armed: true })
    const all = manifestFor({ surface: 'terminal', createIndicator: true, manageIndicators: true }).map(c => c.name)
    const elsewhere = all.filter(n => ![...pool, ...extras].some(c => c.name === n))
    expect(elsewhere.length).toBeGreaterThan(0)
    const r = withCarryover(withOutsideBudget(routeManifest(pool, FOLLOW_UP, OPTS), extras, LIMIT), { available: [...pool, ...extras], carried: elsewhere.slice(0, 5), limit: LIMIT, message: FOLLOW_UP })
    expect(r.carried).toEqual([])
  })
})

// NOT ENABLED fail-safe (2026-12-05 live, owner tests a and j): a member who asks for a server-gated capability whose kind
// this server does not serve hears plainly that it is not enabled, never "couldn't find" or a generic error.
//
// Before: with production's /config (data on, scans on, data_kinds without screen.explain / study.run) neither capability
// was registered, so the model had no route and a plan naming one was refused as "UCT Agent can't “screener.explain”
// here." (shapeError's unknown-action words). Now a DORMANT stand-in answers one fixed sentence and reads nothing; the
// real capability replaces it the moment the kind is served; with the gateway off nothing changes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, allCapabilityNames, shapeError, isOutsideBudget, domainArmed, registerCapability, SYMBOLS, plannerV1Manifest, withOutsideBudget, MANIFEST_CONTRACT } from './capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { turnStart, turnEnd, _resetTurns } from './trace'
import { EXPLAIN_KIND, _resetScanExplainForTest } from './capabilities/scanExplain'
import { _unregisterStudyForTest, studyArmed } from './capabilities/study'
import { notEnabledLine, NOT_ENABLED_DOMAIN, registerNotEnabled } from './capabilities/notEnabled'
import { plannedDone, topicStatus, TOPICS } from './discovery'

registerBuiltins()

const EXPLAIN_LINE = notEnabledLine('Checking why a stock is or isn’t in a screen’s results')
const STUDY_LINE = notEnabledLine('Running a study over UCT’s historical data')

let cfg, calls
beforeEach(() => {
  _resetAgentConfig(); _resetTurns(); _resetScanExplainForTest(); _unregisterStudyForTest()
  calls = []
  cfg = { stream: false, nl1: false, data: true, scan: true, data_kinds: ['screen.run', 'screen.count', 'screen.saved', 'quote'] }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push([String(url), init.body ? JSON.parse(init.body) : null])
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') return json(cfg)
    return json({})
  })
})
afterEach(() => { _resetScanExplainForTest(); _unregisterStudyForTest(); _resetTurns(); vi.restoreAllMocks() })

async function arm(over = {}) {
  _resetAgentConfig(); cfg = { ...cfg, ...over }
  await loadAgentConfig()
  registerServerGatedBuiltins()
}
async function ask(name, args) {
  turnStart('send')
  try { return await getCapability(name).answer(null, args, null, { surface: 'charts' }) } finally { turnEnd() }
}
const dataReads = () => calls.filter(c => c[0] === '/api/agent/data')

describe('screener.explain while screen.explain is not served', () => {
  it('production /config (data + scans on, kind not listed): a route exists, valid for the real args, and it says "not enabled"', async () => {
    await arm()
    const args = { symbol: 'ZQAA', screen: null }
    // before: undefined, and shapeError said "UCT Agent can't “screener.explain” here."
    expect(shapeError('screener.explain', args, { surface: 'charts' })).toBe(null)
    const cap = getCapability('screener.explain')
    expect(cap.dormant).toBe(true)
    expect(cap.query).toBe(true)
    expect(cap.summary).toMatch(/^NOT ENABLED/)
    expect(await ask('screener.explain', args)).toBe(EXPLAIN_LINE)
    expect(dataReads()).toEqual([])
  })

  it('scans off with the kind listed: the same plain line', async () => {
    await arm({ scan: false, data_kinds: ['screen.run', EXPLAIN_KIND] })
    expect(getCapability('screener.explain')?.dormant).toBe(true)
    expect(await ask('screener.explain', { symbol: 'ZQAA', screen: 'ZQ Momentum' })).toBe(EXPLAIN_LINE)
    expect(dataReads()).toEqual([])
  })

  it('the words: says not enabled, never "couldn\'t find", an error, or a value', () => {
    expect(EXPLAIN_LINE).toMatch(/isn't enabled for UCT Agent here yet/)
    expect(EXPLAIN_LINE).not.toMatch(/couldn.t find|error|failed|\d/i)
  })

  it('served: the REAL capability (not dormant), even after a stand-in was registered', async () => {
    await arm()
    expect(getCapability('screener.explain').dormant).toBe(true)
    await arm({ data_kinds: ['screen.run', EXPLAIN_KIND] })
    const cap = getCapability('screener.explain')
    expect(cap.dormant).toBeUndefined()
    expect(cap.summary).toMatch(/^Check ONE stock/)
  })

  it('gateway off or /config unread: nothing registered, the manifest is exactly as before', async () => {
    await arm({ data: false })
    expect(allCapabilityNames()).not.toContain('screener.explain')
    _resetScanExplainForTest(); _resetAgentConfig()
    registerServerGatedBuiltins()
    expect(allCapabilityNames()).not.toContain('screener.explain')
  })
})

describe('study.run while study.run is not served', () => {
  it('a listed admin (/config study) whose server does not serve the study kinds: study.run says "not enabled"', async () => {
    await arm({ study: true })
    expect(studyArmed()).toBe(false)
    const cap = getCapability('study.run')
    expect(cap.dormant).toBe(true)
    // its own domain: never an outside-budget domain (so routing can reach it) and never an armed study gate
    expect(cap.domain).toBe(NOT_ENABLED_DOMAIN)
    expect(isOutsideBudget(cap)).toBe(false)
    expect(domainArmed(cap.domain)).toBe(false)
    expect(shapeError('study.run', { plan: '{}' }, { surface: 'charts' })).toBe(null)
    expect(await ask('study.run', { plan: '{"v": 1}' })).toBe(STUDY_LINE)
    expect(dataReads()).toEqual([])
    expect(allCapabilityNames()).not.toContain('study.catalog')
  })

  it('anyone /config does not mark as a study admin: no study.* at all (the manifest is exactly as before)', async () => {
    await arm()
    expect(allCapabilityNames().filter(n => n.startsWith('study.'))).toEqual([])
  })

  it('both kinds served: the REAL study capabilities replace the stand-in', async () => {
    await arm({ study: true })
    expect(getCapability('study.run').dormant).toBe(true)
    await arm({ study: true, data_kinds: ['screen.run', 'catalog.describe', 'study.run'] })
    expect(getCapability('study.run').dormant).toBeUndefined()
    expect(getCapability('study.run').localOnly).toBe(true)
    expect(allCapabilityNames()).toContain('study.catalog')
    expect(studyArmed()).toBe(true)
  })
})

describe('discovery never counts a stand-in as something the Agent can do', () => {
  it('a study topic planned work is not "delivered now" while study.run is only a stand-in', async () => {
    await arm({ study: true })
    const ts = TOPICS.filter(x => x.planned?.doneBy?.includes('study.run'))
    expect(ts.length).toBeGreaterThan(0)
    for (const t of ts) expect(plannedDone(t)).toBe(false)
    expect(allCapabilityNames()).toContain('study.run')
  })
})

// #3990 AUDIT N2/N4/N5 + D3 pins
const EXPLAIN_ARGS = { type: 'object', properties: { symbol: { type: 'string' }, screen: { type: ['string', 'null'] } }, required: ['symbol', 'screen'], additionalProperties: false }
const RUN_ARGS = { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false }
const KINDS_OF = {
  'screener.explain': { notServed: {}, served: { data_kinds: ['screen.run', EXPLAIN_KIND] },
    stale: () => registerNotEnabled({ name: 'screener.explain', target: 'screener', surfaces: ['*'], args: EXPLAIN_ARGS, absentAsNull: ['screen'], what: 'x', when: 'y' }) },
  'study.run': { notServed: { study: true }, served: { study: true, data_kinds: ['screen.run', 'catalog.describe', 'study.run'] },
    stale: () => registerNotEnabled({ name: 'study.run', target: 'market', surfaces: ['charts', 'terminal'], args: RUN_ARGS, what: 'x', when: 'y' }) },
}

describe('a stand-in replaced by the real capability (N2/N4: the unregister is identity-checked)', () => {
  it.each(Object.keys(KINDS_OF))('%s: not served → stand-in → served → ONE real capability; the old stand-in unregister leaves it registered', async (name) => {
    const k = KINDS_OF[name]
    await arm(k.notServed)
    expect(getCapability(name).dormant).toBe(true)
    // a stand-in registration whose handle outlives it (the hazard: the same name registered again later)
    const staleOff = k.stale()
    await arm(k.served)
    const real = getCapability(name)
    expect(real.dormant).toBeUndefined()
    expect(allCapabilityNames().filter(n => n === name)).toHaveLength(1)
    staleOff()                                            // the old stand-in's unregister: a no-op now
    expect(getCapability(name)).toBe(real)
  })
  it('the registry rule itself: an earlier registration unregister never removes a later one of the same name', () => {
    const base = { target: 'market', query: true, summary: 's', args: { type: 'object', properties: {}, required: [], additionalProperties: false }, answer: () => 'a' }
    const off1 = registerCapability({ ...base, name: 'zzTest.same' })
    const off2 = registerCapability({ ...base, name: 'zzTest.same', summary: 'second' })
    off1()
    expect(getCapability('zzTest.same')?.summary).toBe('second')
    off2()
    expect(getCapability('zzTest.same')).toBe(null)
  })
})

describe('discovery and the stand-in (N5)', () => {
  it('a topic whose ONLY capability is a stand-in is not "available": the stand-in is not counted', async () => {
    await arm()
    expect(getCapability('screener.explain').dormant).toBe(true)
    const t = { id: 'zzExplain', title: 'Checking a stock against a screen', words: [], caps: ['screener.explain'], productHas: false }
    expect(topicStatus(t)).toBe('unsupported')
  })
  it('plannedDone is false for the study topics while only the study.run stand-in is registered', async () => {
    await arm({ study: true })
    for (const t of TOPICS.filter(x => x.planned?.doneBy?.includes('study.run'))) expect(plannedDone(t)).toBe(false)
  })
})

describe('a stand-in is never a producer or a consumer (AUDIT D3)', () => {
  it('registerCapability refuses a dormant capability that declares produces or inputs', () => {
    const base = { name: 'zzTest.dormant', target: 'market', query: true, dormant: true, summary: 's', args: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'string' } } }, required: ['symbols'], additionalProperties: false }, answer: () => 'a' }
    expect(() => registerCapability({ ...base, produces: SYMBOLS })).toThrow(/never declares produces/)
    expect(() => registerCapability({ ...base, inputs: { symbols: SYMBOLS } })).toThrow(/never declares produces/)
    expect(getCapability('zzTest.dormant')).toBe(null)
  })
  it('every registered stand-in declares neither', async () => {
    await arm({ study: true })
    const dormant = allCapabilityNames().map(getCapability).filter(c => c.dormant === true)
    expect(dormant.map(c => c.name).sort()).toEqual(['screener.explain', 'study.run'])
    for (const c of dormant) { expect(c.produces, c.name).toBeUndefined(); expect(c.inputs, c.name).toBeUndefined() }
  })
})

// #3990 CI (2026-12-05): the stand-in carries the REAL name (screener.explain), so inside the budgeted pool it joined the
// `screener` routing group, and the bigger group cut another one on ordinary requests ("add the short float to the info
// row" lost chart.setSetting; "NVDA price" lost stock.quote under v2). It is outside the budget: never packed, appended
// only beside its host's routed actions and only under the routing budget.
describe('a stand-in never takes a routing slot', () => {
  const m = (name, domain = name.split('.')[0]) => ({ name, domain, summary: 's' })
  const stand = m('screener.explain', NOT_ENABLED_DOMAIN)
  it('is never in the budgeted pool; it is an extra whatever the study gate', () => {
    const { pool, extras } = plannerV1Manifest([m('chart.setSetting'), m('screener.run'), stand], { armed: false })
    expect(pool.map(c => c.name)).toEqual(['chart.setSetting', 'screener.run'])
    expect(extras.map(c => c.name)).toEqual(['screener.explain'])
  })
  it('is appended beside its host group only, and never past the routing budget', () => {
    const routed = (names) => ({ manifest: names.map(n => m(n)), routing: {} })
    expect(withOutsideBudget(routed(['screener.run']), [stand]).manifest.map(c => c.name)).toEqual(['screener.run', 'screener.explain'])
    expect(withOutsideBudget(routed(['chart.setSetting']), [stand]).manifest.map(c => c.name)).toEqual(['chart.setSetting'])
    const full = Array.from({ length: MANIFEST_CONTRACT.routingThreshold }, (_, i) => `screener.x${i}`)
    expect(withOutsideBudget(routed(full), [stand]).manifest).toHaveLength(MANIFEST_CONTRACT.routingThreshold)
  })
  it('never costs the armed study block its room', () => {
    const study = [m('study.run'), m('study.catalog')]
    const near = Array.from({ length: MANIFEST_CONTRACT.limits.maxCapabilities - 2 }, (_, i) => `screener.x${i}`)
    const out = withOutsideBudget({ manifest: near.map(n => m(n)), routing: {} }, [...study, stand]).manifest.map(c => c.name)
    expect(out.slice(-2)).toEqual(['study.run', 'study.catalog'])
    // and with room for both, the study block stays contiguous and LAST (plannerV1StudyWire)
    const both = withOutsideBudget({ manifest: [m('screener.run')], routing: {} }, [...study, stand]).manifest.map(c => c.name)
    expect(both).toEqual(['screener.run', 'screener.explain', 'study.run', 'study.catalog'])
  })
  // AUDIT R3 (#3990 97213ac881f): the stand-in's room is what is left AFTER the armed block's reserved room — at the boundary
  // (routed + armed == limit, the stand-in's host routed) it is left out, the armed block stays whole, the total ≤ limit
  it('at the limit boundary: the stand-in is left out, the armed block stays whole, the total never passes the limit', () => {
    const study = [m('study.run'), m('study.catalog')]
    const limit = 10                                  // below the routing threshold, so only `limit` decides
    const routed = (k) => ({ manifest: Array.from({ length: k }, (_, i) => m(`screener.x${i}`)), routing: {} })
    const at = withOutsideBudget(routed(limit - study.length), [...study, stand], limit).manifest.map(c => c.name)
    expect(at).toHaveLength(limit)
    expect(at).not.toContain('screener.explain')
    expect(at.slice(-2)).toEqual(['study.run', 'study.catalog'])
    // control, one below the boundary: the stand-in fits beside its host, before the whole armed block
    const below = withOutsideBudget(routed(limit - study.length - 1), [...study, stand], limit).manifest.map(c => c.name)
    expect(below).toHaveLength(limit)
    expect(below.slice(-3)).toEqual(['screener.explain', 'study.run', 'study.catalog'])
  })
})

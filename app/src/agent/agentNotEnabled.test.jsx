// NOT ENABLED fail-safe (2026-12-05 live, owner tests a and j): a member who asks for a server-gated capability whose kind
// this server does not serve hears plainly that it is not enabled, never "couldn't find" or a generic error.
//
// Before: with production's /config (data on, scans on, data_kinds without screen.explain / study.run) neither capability
// was registered, so the model had no route and a plan naming one was refused as "UCT Agent can't “screener.explain”
// here." (shapeError's unknown-action words). Now a DORMANT stand-in answers one fixed sentence and reads nothing; the
// real capability replaces it the moment the kind is served; with the gateway off nothing changes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, allCapabilityNames, shapeError, isOutsideBudget, domainArmed } from './capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { turnStart, turnEnd, _resetTurns } from './trace'
import { EXPLAIN_KIND, _resetScanExplainForTest } from './capabilities/scanExplain'
import { _unregisterStudyForTest, studyArmed } from './capabilities/study'
import { notEnabledLine, NOT_ENABLED_DOMAIN } from './capabilities/notEnabled'
import { plannedDone, TOPICS } from './discovery'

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

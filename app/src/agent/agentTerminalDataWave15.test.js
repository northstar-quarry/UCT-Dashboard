// Terminal data wave 15 (gap audit N-A4 / N-A5) — three LOCAL-ONLY capabilities over three model-isolated kinds (MD-1 §4.24):
//   stock.ftdMarket ← market.failsToDeliver · stock.oiChangeMarket ← options.oiChangeMarket · stock.relatedPeers ← peers.related.
// Each is registered ONLY while the server serves its own kind, makes ONE read of it, is shown to the member only, says the
// DATA'S OWN date, never calls a missing number 0, says when a list is cut, never calls "not held" or a failed read "none",
// never names a vendor and never echoes an envelope note. Routing: no new group (all 56 are in use); all three join wave 11's
// EXISTING words-only `marketTables` by action and their words are armed there only while each is registered.
// Also here: the two widened kinds' capabilities (stock.analystActions `date`, stock.insiderBuying `side` / `window`) send
// exactly the request they always sent when the new arguments are not used.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import './terminalWaves'
import { getCapability, allCapabilityNames, manifestFor, MANIFEST_CONTRACT } from './capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { turnStart, turnEnd, _resetTurns } from './trace'
import { GROUPS, groupOfAction, routeManifest, selectGroups, wordsSelect } from './routing'
import { routeManifestV2 } from './nlm1/routingV2'
import { correctTypos, lexiconFor } from './nl/lexicon'
import { allPhrasings } from './qa/capabilityRegression/testing/corpus'
import collisions from './qa/capabilityRegression/baseline/routingCollisions.json'
import handshake from './__fixtures__/program/isolation.json'
import { LIVE_WORDS } from './capabilities/terminalDataFormat'
import { _resetCotForTest, COT_ROUTE_WORDS } from './capabilities/cot'
import { _resetHistoryForTest } from './capabilities/history'
import { _resetDescribeForTest } from './capabilities/chartDescribe'
import { _resetTerminalDataForTest } from './capabilities/terminalData'
import { _resetTerminalLocalForTest, TERMINAL_ROUTE_WORDS } from './capabilities/terminalDataLocal'
import { _resetTerminalWave2ForTest, WAVE2_ROUTE_WORDS } from './capabilities/terminalDataWave2'
import { _resetTerminalWave3ForTest, WAVE3_ROUTE_WORDS } from './capabilities/terminalDataWave3'
import { _resetTerminalWave4ForTest, WAVE4_ROUTE_WORDS } from './capabilities/terminalDataWave4'
import { _resetTerminalWave5ForTest, WAVE5_ROUTE_WORDS } from './capabilities/terminalDataWave5'
import { _resetTerminalWave6ForTest, WAVE6_ROUTE_WORDS } from './capabilities/terminalDataWave6'
import { _resetTerminalWave7ForTest, WAVE7_ROUTE_WORDS } from './capabilities/terminalDataWave7'
import { _resetTerminalWave8ForTest, WAVE8_ROUTE_WORDS } from './capabilities/terminalDataWave8'
import { _resetTerminalWave9ForTest, WAVE9_ROUTE_WORDS } from './capabilities/terminalDataWave9'
import { _resetTerminalWave10ForTest, WAVE10_ROUTE_WORDS } from './capabilities/terminalDataWave10'
import { _resetTerminalWave11ForTest, WAVE11_ROUTE_WORDS } from './capabilities/terminalDataWave11'
import { _resetTerminalWave12ForTest, WAVE12_ROUTE_WORDS } from './capabilities/terminalDataWave12'
import { _resetTerminalWave13ForTest, WAVE13_ROUTE_WORDS } from './capabilities/terminalDataWave13'
import { _resetTerminalWave14ForTest, WAVE14_ROUTE_WORDS } from './capabilities/terminalDataWave14'
import {
  KINDS, CAPABILITIES, ROUTE_GROUP, FTD_DEFAULT_ROWS, FTD_MAX_ROWS, OIC_DEFAULT_ROWS, OIC_MAX_ROWS, PEERS_DEFAULT_ROWS, PEERS_MAX_ROWS,
  FTD_RECORD, OIC_RECORD, PEERS_RECORD, answerFromFtdMarket, answerFromOiMarket, answerFromPeers,
  registerTerminalWave15Capabilities, _resetTerminalWave15ForTest, WAVE15_ROUTE_WORDS, GUEST_PHRASES,
} from './capabilities/terminalDataWave15'

registerBuiltins()

const REPO = path.resolve(__dirname, '..', '..', '..')
const py = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const adapter = (name) => py(`api/services/uct_agent/marketdata/${name}.py`)
const pyInt = (src, name) => Number(new RegExp(`^${name} = (\\d+)\\b`, 'm').exec(src)[1])
const pyKind = (src) => /^KIND = "([\w.]+)"/m.exec(src)[1]
const FETCHED = '2031-06-04T15:30:00Z'
const NOTE = 'a provider note that must never be echoed 987654'
const envelope = (kind, data, over = {}) => ({
  contract: 'MD-1.0', kind, params_echo: {}, status: 'ok', freshness: 'periodic', as_of: null, fetched_at: FETCHED, delay_s: null,
  stale: false, source: 'fixture', coverage: null, notes: [NOTE], provider_calls: 0, isolated: true, data: { ...data, isolated: true }, ...over,
})
const REFUSED = { status: 'refused', data: null, notes: ['this turn already made 8 data reads'] }
const UNAVAILABLE = { status: 'unavailable', data: null, notes: [NOTE] }
const VENDORS = /\b(?:massive|polygon|finnhub|fmp|financial modeling prep|yahoo|unusual whales|quiver)\b/i
function honest(a) {
  expect(a.text).not.toMatch(LIVE_WORDS)
  expect(a.text).not.toContain('987654')
  expect(a.text).not.toContain('8 data reads')
  expect(a.text).not.toMatch(VENDORS)
  expect(a.text).not.toMatch(/\bas of today\b|\btoday's\b|Jun 4, 2031|2031-06-04/i)
  return a
}

const ftdData = (over = {}) => ({ rank: 'shares', state: 'ok', file: 'cnsfails203105b.zip', period: { from: '2031-05-16', through: '2031-05-30' },
  read_at: '2031-06-03T10:00:00Z', count_mismatch: false, securities: 800, settle_dates: 10, no_price: 2, total: 800, shown: 2, cut: true,
  rows: [{ symbol: 'QZFT', description: 'MADE-UP FAILS INC', days_listed: 8, peak: { settle_date: '2031-05-20', quantity: 1500000, price: 2, value: 3000000 },
    peak_value: { settle_date: '2031-05-20', quantity: 1500000, price: 2, value: 3000000 }, latest: { settle_date: '2031-05-30', quantity: 10, price: null, value: null } },
  { symbol: 'QZFU', description: null, days_listed: 1, peak: { settle_date: '2031-05-21', quantity: 900, price: null, value: null }, peak_value: null, latest: null }], ...over })
const oicData = (over = {}) => ({ view: 'stocks', side: 'any', session: '2031-06-03', prior_session: '2031-06-02', skipped_sessions: [], shown: 1, matched: 40,
  left_out: 39, read_at: '2031-06-03T12:00:00Z', rows: [{ symbol: 'QZOI', contracts: 10, oi: 900, prior_oi: 0, change: 900, change_pct: null, call_change: 1000, put_change: -100 }], ...over })
const peersData = (over = {}) => ({ symbol: 'QZPE', peers: ['QZPA', 'QZPB', 'QZPC'], shown: 3, source_name: 'x', group_name: 'Related companies', asked_at: '2031-05-30T02:00:00Z', ...over })

describe('the answers', () => {
  it('fails to deliver: the biggest balance by shares, the cut from the small end, no price is never $0, a balance never a sum', () => {
    const a = honest(answerFromFtdMarket(envelope(KINDS.ftd, ftdData())))
    expect(a.text).toMatch(/^The biggest fails to deliver in the SEC's file for May 16, 2031 to May 30, 2031, by the largest single-day balance in shares:/)
    expect(a.text).toContain('• QZFT (MADE-UP FAILS INC): 1,500,000 shares on May 20, 2031, listed on 8 settlement dates')
    expect(a.text).toContain('800 securities are ranked and the biggest 2 are in this answer: the small end is cut.')
    expect(a.text).toContain('2 securities carry no price in the file, so no value (never $0).')
    expect(a.text).toContain('never a sum of days')
    expect(a.text).toContain(FTD_RECORD)
    const v = honest(answerFromFtdMarket(envelope(KINDS.ftd, ftdData({ rank: 'value' }))))
    expect(v.text).toContain('• QZFU: no value on a day it does not give')
    expect(v.table.rows[1]).toMatchObject({ symbol: 'QZFU', value: 'n/a' })
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromFtdMarket({ ...envelope(KINDS.ftd, {}), ...e })).text).toMatch(/That is not the same as no fails\.$/)
  })
  it('open-interest changes: signed, a percent with nothing to divide by is not stated, the cut, the session pair and the build time', () => {
    const a = honest(answerFromOiMarket(envelope(KINDS.oic, oicData())))
    expect(a.text).toMatch(/^The biggest open-interest changes across UCT's options log, by stock, calls and puts: the log of Jun 3, 2031 against Jun 2, 2031 \(worked out/)
    expect(a.text).toContain('• QZOI: +900 contracts; calls +1,000, puts -100')
    expect(a.text).toContain('40 stocks changed and the biggest 1 are in this answer: the small end is cut.')
    expect(a.table.rows[0].pct).toBe('n/a')
    expect(a.text).toContain(OIC_RECORD)
    const c = honest(answerFromOiMarket(envelope(KINDS.oic, oicData({ view: 'contracts', side: 'put', matched: 1, rows: [
      { contract: 'O:QZOI310620P00010000', symbol: 'QZOI', expiration: '2031-06-20', strike: 10, type: 'put', oi: 50, prior_oi: 100, change: -50, change_pct: -50, volume: null }] }))))
    expect(c.text).toContain('by contract, puts only')
    expect(c.text).toContain('• QZOI Jun 20, 2031 $10.00 put: -50 (-50.0%)')
    expect(honest(answerFromOiMarket(envelope(KINDS.oic, oicData(), { stale: true }))).text).toContain('never looks for one')
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromOiMarket({ ...envelope(KINDS.oic, {}), ...e })).text).toMatch(/That is not the same as no change\.$/)
  })
  it('licensed peers: the vendor\'s order, when it was asked, never "no peers" when nothing is held', () => {
    const a = honest(answerFromPeers(envelope(KINDS.peers, peersData())))
    expect(a.text).toMatch(/^QZPE's related companies as the market-data vendor lists them, closest first, cut to stocks UCT can chart \(asked .*\): QZPA, QZPB, QZPC\./)
    expect(a.text).toContain(PEERS_RECORD)
    expect(a.table.rows.map(r => r.symbol)).toEqual(['QZPA', 'QZPB', 'QZPC'])
    const none = honest(answerFromPeers({ ...envelope(KINDS.peers, {}), ...UNAVAILABLE, params_echo: { symbol: 'QZPE' } }))
    expect(none.text).toMatch(/^I couldn't read QZPE's related companies/)
    expect(none.text).toMatch(/That is not the same as no peers\.$/)
  })
  it('the limits and kind names are the adapters\' own', () => {
    const files = { ftd: 'ftd_market_read', oic: 'oi_market_read', peers: 'related_peers_read' }
    for (const [k, f] of Object.entries(files)) expect(pyKind(adapter(f)), k).toBe(KINDS[k])
    expect([pyInt(adapter('ftd_market_read'), 'DEFAULT_ROWS'), pyInt(adapter('ftd_market_read'), 'MAX_ROWS')]).toEqual([FTD_DEFAULT_ROWS, FTD_MAX_ROWS])
    expect([pyInt(adapter('oi_market_read'), 'DEFAULT_ROWS'), pyInt(adapter('oi_market_read'), 'MAX_ROWS')]).toEqual([OIC_DEFAULT_ROWS, OIC_MAX_ROWS])
    expect([pyInt(adapter('related_peers_read'), 'DEFAULT_ROWS'), pyInt(adapter('related_peers_read'), 'MAX_ROWS')]).toEqual([PEERS_DEFAULT_ROWS, PEERS_MAX_ROWS])
  })
})

let calls = []
const ENVS = {}
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
function wire(kinds) {
  calls = []
  for (const k of Object.keys(ENVS)) delete ENVS[k]
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    const body = init?.body ? JSON.parse(init.body) : null
    calls.push([u, body])
    if (u === '/api/agent/config') return json({ stream: false, nl1: false, data: kinds !== null, scan: false, data_kinds: kinds || [] })
    if (u === '/api/agent/data') { const e = ENVS[body.kind]; return json((typeof e === 'function' ? e(body.params) : e) || { status: 'refused', data: null, notes: ['refused'] }) }
    return json({}, 404)
  })
}
const reads = () => calls.filter(c => c[0] === '/api/agent/data').map(c => c[1])
async function inTurn(fn) { turnStart('send'); try { return await fn() } finally { turnEnd() } }
const KEYS = Object.keys(KINDS)
const ALL = Object.values(CAPABILITIES)
const PAIRS = KEYS.map(k => [KINDS[k], CAPABILITIES[k]])
const reset = () => { _resetAgentConfig(); _resetTurns(); _resetCotForTest(); _resetTerminalDataForTest(); _resetTerminalLocalForTest(); _resetTerminalWave2ForTest(); _resetTerminalWave3ForTest(); _resetTerminalWave4ForTest();
  _resetTerminalWave5ForTest(); _resetTerminalWave6ForTest(); _resetTerminalWave7ForTest(); _resetTerminalWave8ForTest(); _resetTerminalWave9ForTest(); _resetTerminalWave10ForTest(); _resetTerminalWave11ForTest();
  _resetTerminalWave12ForTest(); _resetTerminalWave13ForTest(); _resetTerminalWave14ForTest(); _resetTerminalWave15ForTest(); _resetHistoryForTest(); _resetDescribeForTest() }

describe('served vs dark', () => {
  const realFetch = globalThis.fetch
  beforeEach(() => { reset(); vi.restoreAllMocks() })
  afterEach(() => { reset(); globalThis.fetch = realFetch })

  it.each([[null, 'data off'], [[], 'nothing activated'], [['quote', 'stock.failsToDeliver', 'options.oiChange', 'group.drill'], 'other kinds only']])('dark (%j, %s): none of the three is registered', async (kinds) => {
    wire(kinds)
    await loadAgentConfig()
    expect(registerTerminalWave15Capabilities()).toEqual([])
    registerServerGatedBuiltins()
    for (const n of ALL) expect(allCapabilityNames(), n).not.toContain(n)
  })

  it.each(PAIRS)('served %s alone: only %s is registered, once, and it unregisters cleanly', async (kind, capability) => {
    wire([kind])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    expect(allCapabilityNames().filter(n => ALL.includes(n))).toEqual([capability])
    expect(registerTerminalWave15Capabilities()).toEqual([])
    reset()
    expect(allCapabilityNames().filter(n => ALL.includes(n))).toEqual([])
  })

  it('all three served: local-only on BOTH sides, in marketTables, no enum, inside the manifest text limits', async () => {
    wire(PAIRS.map(p => p[0]))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    const turnPy = py('api/services/uct_agent/turn.py')
    const dataReads = /^DATA_READ_ACTIONS = frozenset\(\{([\s\S]*?)^\}\)/m.exec(turnPy)[1]
    for (const key of KEYS) {
      const [kind, name] = [KINDS[key], CAPABILITIES[key]]
      const cap = getCapability(name)
      expect(cap.query && cap.localOnly, name).toBe(true)
      expect(groupOfAction(name), name).toBe(ROUTE_GROUP)
      expect(cap.summary.length, name).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxSummary)
      expect(cap.hints.length, name).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxHints)
      expect(cap.hints, name).toMatch(/never today/)
      expect(cap.hints, name).toMatch(/reply: one short line, no figures\.$/)
      for (const p of Object.values(cap.args.properties)) expect(p.enum, name).toBeUndefined()
      expect(handshake.isolated_kinds, kind).toContain(kind)
      expect(handshake.local_only_actions, name).toContain(name)
      expect(dataReads.includes(`"${name}"`), name).toBe(false)
    }
  })

  it('each answer makes ONE read of its own kind, arguments normalised and rows clamped; a word it cannot read asks', async () => {
    wire(PAIRS.map(p => p[0]))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    ENVS[KINDS.ftd] = () => envelope(KINDS.ftd, ftdData())
    ENVS[KINDS.oic] = () => envelope(KINDS.oic, oicData())
    ENVS[KINDS.peers] = () => envelope(KINDS.peers, peersData())
    const run = (name, args) => inTurn(() => getCapability(name).answer(null, args, null))
    expect((await run(CAPABILITIES.ftd, { rank: 'Dollars', rows: 999 })).text).toMatch(/^The biggest fails/)
    expect((await run(CAPABILITIES.oic, { view: 'contract', side: 'Calls', rows: 0 })).text).toMatch(/^The biggest open-interest/)
    expect((await run(CAPABILITIES.peers, { symbol: '$brk.b', rows: null })).text).toMatch(/related companies/)
    expect((await run(CAPABILITIES.ftd, { rank: 'volume', rows: null })).text).toMatch(/^Should I rank/)
    expect((await run(CAPABILITIES.oic, { view: 'strikes', side: null, rows: null })).text).toMatch(/^Should I read it by stock/)
    expect((await run(CAPABILITIES.peers, { symbol: 'not a ticker', rows: null })).text).toMatch(/^Which stock's related companies/)
    expect(reads().map(r => [r.kind, r.params, r.purpose])).toEqual([
      [KINDS.ftd, { rank: 'value', rows: 50 }, 'answer'],
      [KINDS.oic, { view: 'contracts', side: 'call', rows: 1 }, 'answer'],
      [KINDS.peers, { symbol: 'BRK-B', rows: 10 }, 'answer'],
    ])
    for (const name of ALL) expect((await getCapability(name).answer(null, { symbol: 'QZPE', rows: null }, null)).text, name).toMatch(/needs the Agent's turn/)
  })

  it('the widened kinds: analyst actions and insider trades send the request they always sent unless a day, a side or a window is named', async () => {
    wire(['analyst.actions', 'insider.market'])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    const run = (name, args) => inTurn(() => getCapability(name).answer(null, args, null))
    await run('stock.analystActions', { side: 'upgrades' })
    await run('stock.analystActions', { side: null, date: '2031-05-28' })
    expect((await run('stock.analystActions', { side: null, date: '2031-02-30' })).text).toMatch(/is not a date I can read/)
    await run('stock.insiderBuying', { rows: null })
    await run('stock.insiderBuying', { rows: 5, side: 'selling', window: 30 })
    await run('stock.insiderBuying', { rows: null, side: 'both', window: null })
    expect((await run('stock.insiderBuying', { rows: null, side: null, window: 14 })).text).toMatch(/7, 30 or 90 days/)
    expect(reads().map(r => [r.kind, r.params])).toEqual([
      ['analyst.actions', { side: 'upgrades' }],
      ['analyst.actions', { side: 'all', date: '2031-05-28' }],
      ['insider.market', { rows: 10 }],
      ['insider.market', { rows: 5, side: 'sells', window: 30 }],
      ['insider.market', { rows: 10, side: 'both' }],
    ])
    expect(getCapability('stock.analystActions').absentAsNull).toEqual(['date'])
    expect(getCapability('stock.insiderBuying').absentAsNull).toEqual(['side', 'window'])
  })
})

const groupWords = () => GROUPS.find(g => g.id === ROUTE_GROUP).words
const ROUTE_OPTS = () => ({ enabled: true, limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold })
const namedBy = (words) => (text) => Object.keys(words).filter(k => words[k].some(re => re.test(String(text).toLowerCase())))
const wordKeys = namedBy(WAVE15_ROUTE_WORDS)
const ASKS = {
  ftd: ['biggest FTDs', 'top FTDs across the market', 'largest FTD balances in the market', 'which stocks have the largest FTD balances'],
  oic: ['biggest OI increases', 'largest OI increases across the market', 'top OI jumps today', 'biggest OI builds across the market'],
  peers: ['related companies for NVDA', "AMD's peers", 'companies similar to TSLA', 'peers of AAPL', 'competitors of MSFT'],
}
const NOT_OURS = ['NVDA fails to deliver', 'fails to deliver for TSLA', 'what is a fail to deliver', 'NVDA open interest change',
  'open interest change for AAPL', 'what is open interest', 'stocks inside the semis theme', 'NVDA theme', 'screen for fails to deliver', 'FTD', 'OIC', 'PEER']
const EARLIER = [TERMINAL_ROUTE_WORDS, WAVE2_ROUTE_WORDS, WAVE3_ROUTE_WORDS, WAVE4_ROUTE_WORDS, WAVE5_ROUTE_WORDS, WAVE6_ROUTE_WORDS, WAVE7_ROUTE_WORDS, WAVE8_ROUTE_WORDS,
  WAVE9_ROUTE_WORDS, WAVE10_ROUTE_WORDS, WAVE11_ROUTE_WORDS, WAVE12_ROUTE_WORDS, WAVE13_ROUTE_WORDS, WAVE14_ROUTE_WORDS, { cot: COT_ROUTE_WORDS }].map(namedBy)

describe('routing words', () => {
  const realFetch = globalThis.fetch
  beforeEach(() => { reset(); vi.restoreAllMocks() })
  afterEach(() => { reset(); globalThis.fetch = realFetch })

  // (AUDIT of #3066, the same rule as wave 14) a GUEST of marketTables only while registered: dark the group is wave 11's own
  // (seven actions, its own title) and no group lists any of the three; served, each is on marketTables only, and goes back
  it("no new group; dark no group lists the three and marketTables keeps wave 11's size; served each is on it only", async () => {
    const max = Number(/^MAX_GROUPS\s*=\s*(\d+)\s*$/m.exec(py('api/services/uct_agent/turn.py'))[1])
    expect([GROUPS.length, max]).toEqual([56, 56])
    const g = GROUPS.find(x => x.id === ROUTE_GROUP)
    expect(g.wordsOnly && g.fillLast).toBe(true)
    const title = g.title
    for (const n of ALL) for (const other of GROUPS) expect(other.actions || [], `${other.id}: ${n}`).not.toContain(n)
    expect(g.actions).toHaveLength(7)
    wire(Object.values(KINDS))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const [key, n] of Object.entries(CAPABILITIES)) {
      expect(g.actions).toContain(n)
      expect(groupOfAction(n), n).toBe(ROUTE_GROUP)
      expect(g.title, n).toContain(`; ${GUEST_PHRASES[key]}`)
      for (const other of GROUPS.filter(x => x.id !== g.id)) expect(other.actions || [], `${other.id}: ${n}`).not.toContain(n)
    }
    expect(g.actions).toHaveLength(10)
    reset()
    expect(g.actions).toHaveLength(7)
    expect(g.title).toBe(title)
  })

  it.each([[null, 'data off'], [[], 'nothing activated']])('dark (%j, %s): the group carries none of these words', async (kinds) => {
    wire(kinds)
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const re of Object.values(WAVE15_ROUTE_WORDS).flat()) expect(groupWords()).not.toContain(re)
    for (const asks of Object.values(ASKS)) for (const q of asks) expect(wordsSelect(ROUTE_GROUP, q), q).toBe(false)
  })

  it.each(KEYS)('served %s alone: only its own words are armed, and they are taken back', async (key) => {
    wire([KINDS[key]])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const k of KEYS) for (const re of WAVE15_ROUTE_WORDS[k]) expect(groupWords().includes(re), `${key}: ${k}`).toBe(k === key)
    reset()
    for (const re of WAVE15_ROUTE_WORDS[key]) expect(groupWords()).not.toContain(re)
  })

  it('each ask is named by its own capability\'s words only, and never another capability\'s language', () => {
    for (const [key, asks] of Object.entries(ASKS)) for (const q of asks) expect(wordKeys(q), q).toEqual([key])
    for (const q of NOT_OURS) expect(wordKeys(q), q).toEqual([])
  })

  it('served: each ask routes its capability under v1 and v2, and the budget never cuts its group', async () => {
    wire(PAIRS.map(p => p[0]))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
    for (const [key, asks] of Object.entries(ASKS)) {
      for (const q of asks) {
        expect(selectGroups(q).selected, q).toContain(ROUTE_GROUP)
        for (const route of [routeManifest, routeManifestV2]) {
          const r = route(full, q, ROUTE_OPTS())
          expect(r.manifest.map(c => c.name), `${route.name}: ${q}`).toContain(CAPABILITIES[key])
          expect(r.overBudget || [], `${route.name}: ${q}`).not.toContain(ROUTE_GROUP)
        }
      }
    }
  })

  it('the earlier waves\' words (and COT\'s) name none of these asks', () => {
    for (const asks of Object.values(ASKS)) for (const q of asks) expect(EARLIER.flatMap(f => f(q)), q).toEqual([])
    // "fails to deliver" said in full names the market list AND wave 12's one-stock FTD (both groups go; the model picks)
    expect(wordKeys('the biggest fails to deliver across the market')).toEqual(['ftd'])
    expect(EARLIER.flatMap(f => f('the biggest fails to deliver across the market'))).toEqual(['ftd'])
  })

  it('no OTHER capability\'s capreg corpus phrasing or routing-collision row is named by these words', () => {
    const others = [...new Set(allPhrasings().filter(p => !ALL.includes(p.intent.id)).map(p => p.ph.text))]
    expect(others.length).toBeGreaterThan(500)
    expect(others.filter(t => wordKeys(t).length)).toEqual([])
    const key = Object.fromEntries(KEYS.map(k => [CAPABILITIES[k], k]))
    const own = allPhrasings().filter(p => ALL.includes(p.intent.id))
    expect(own).toHaveLength(12)                                                         // four corpus phrasings per capability
    for (const p of own) {
      expect(wordKeys(p.ph.text), p.ph.text).toEqual([key[p.intent.id]])
      expect(EARLIER.flatMap(f => f(p.ph.text)), p.ph.text).toEqual([])
    }
    expect(collisions.rows.filter(r => wordKeys(r.text).length).map(r => r.text)).toEqual([])
  })

  it('the typo lexicon: registering the three changes no correction of any capreg corpus phrasing', async () => {
    wire([])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    const texts = [...new Set(allPhrasings().filter(p => !ALL.includes(p.intent.id)).map(p => p.ph.text)), 'show me the leeders', 'markt', 'histroy']
    const fix = (t, lex) => JSON.stringify((correctTypos(t, lex) || []).map(v => v.text))
    const read = (xs) => { const lex = lexiconFor(null); return xs.map(t => fix(t, lex)) }
    const before = read(texts)
    const known = new Set(lexiconFor(null).words)
    _resetAgentConfig(); wire(PAIRS.map(p => p[0])); await loadAgentConfig(); registerServerGatedBuiltins()
    const after = read(texts)
    expect(texts.map((t, i) => (before[i] !== after[i] ? `${t}: ${before[i]} -> ${after[i]}` : null)).filter(Boolean)).toEqual([])
    expect([...lexiconFor(null).words].filter(w => !known.has(w)).sort()).toEqual(LEXICON_ADDS)
  })
})
/** the name words the three add to the typo lexicon (pinned: a new one changes what a misspelling may be corrected to) */
const LEXICON_ADDS = ['ftd', 'peers', 'related']

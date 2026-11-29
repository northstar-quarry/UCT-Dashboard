// Terminal data wave 16 (gap audit A1 / A2) — four LOCAL-ONLY capabilities over four model-isolated kinds (MD-1 §4.25):
//   stock.optionsVolatility ← options.volatility · stock.edgarSearch ← filings.search · stock.edgarChanges ← filings.blackline ·
//   stock.fundamentalsHistory ← fundamentals.history.
// Each is registered ONLY while the server serves its own kind, makes ONE read of it, is shown to the member only, says the
// DATA'S OWN date, never calls a missing number 0, says when a list is cut, never calls "not held" or a failed read "none",
// never names a vendor and never echoes an envelope note. Routing: no new group (all 56 are in use); the volatility answer
// joins wave 3's EXISTING words-only `marketBoards` and the three filing answers wave 12's `stockResearch`, by action, and
// their words are armed there only while each is registered.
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
import { _resetTerminalWave15ForTest, WAVE15_ROUTE_WORDS } from './capabilities/terminalDataWave15'
import {
  KINDS, CAPABILITIES, ROUTE_GROUPS, SEARCH_DEFAULT_ROWS, SEARCH_MAX_ROWS, CHANGES_DEFAULT_ROWS, CHANGES_MAX_ROWS, FUND_DEFAULT_ROWS, FUND_MAX_ROWS,
  VOL_RECORD, SEARCH_RECORD, CHANGES_RECORD, FUND_RECORD, METRIC_WORDS, metricsOf,
  answerFromVolatility, answerFromFilingSearch, answerFromFilingChanges, answerFromFundamentals,
  registerTerminalWave16Capabilities, _resetTerminalWave16ForTest, WAVE16_ROUTE_WORDS, GUEST_PHRASES,
} from './capabilities/terminalDataWave16'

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

const volData = (over = {}) => ({ symbol: 'QZVL', iv_days: 30,
  stats: { state: 'held', realized: { state: 'held', hv10: 0.2512, hv20: null, hv30: 0.3, through: '2031-06-03', sessions: 49 }, iv30: 0.35, iv30_state: 'held',
    iv30_built_at: '2031-06-03T19:59:00Z', vrp_points: 0.05 },
  term: { state: 'held', built_at: '2031-06-03T19:59:00Z', spot: 100, count: 2, total: 14, cut: true, missing: 0,
    points: [{ expiration: '2031-06-20', dte: 17, atm_iv: 0.31, atm_strike: 100, reason: null }, { expiration: '2031-07-18', dte: 45, atm_iv: null, atm_strike: null, reason: 'only 3 valid strikes (needs 5)' }] },
  skew: { state: 'held', built_at: '2031-06-03T19:59:00Z', spot: 100, count: 1, total: 1, cut: false,
    tenors: [{ expiration: '2031-06-20', dte: 17, atm_iv: 0.31, rr_25d: -0.042, bf_25d: 0.011, rr_10d: null, bf_10d: null }] }, ...over })
const searchData = (over = {}) => ({ query: 'tariff', symbol: 'QZFS', form: null, section: null, count: 2, cut: true, indexed_at: '2031-05-30T10:00:00Z',
  hits: [{ symbol: 'QZFS', form: '10-K', accession: 'x', filed: '2031-02-01', url: null, section: 'risk_factors', section_label: 'Risk Factors', snippet: 'new tariffs could raise our costs' },
    { symbol: 'QZFS', form: '10-Q', accession: 'y', filed: '2031-05-01', url: null, section: 'mdna', section_label: 'MD&A', snippet: 'tariff costs rose' }], documents: [], corpus_documents: null, ...over })
const changesData = (over = {}) => ({ symbol: 'QZBL', form: '10-K', state: 'partial', read_at: '2031-06-01T10:00:00Z',
  newer: { form: '10-K', accession: 'a', filing_date: '2031-02-01' }, older: { form: '10-K', accession: 'b', filing_date: '2030-02-01' },
  sections: [{ key: 'risk_factors', label: 'Item 1A. Risk Factors', state: 'ok', counts: { added: 4, removed: 1, changed: 3, boilerplate_changed: 1, moved: 0, unchanged: 40 },
    added: ['A made-up new risk.'], removed: ['A made-up retired risk.'] },
  { key: 'mdna', label: 'Item 7. MD&A', state: 'not_found', counts: null, reason: 'newer filing: no heading matched' }], ...over })
const fundData = (over = {}) => ({ symbol: 'QZFU', name: 'Made-up Fundamentals Inc', missing: ['fcf_ttm'], withheld_split_sensitive: false, store_version: 'v4',
  metrics: [{ id: 'revenue_ttm', name: 'Revenue (TTM)', unit: 'usd', fmt: 'compact_usd', count: 2, total: 5, cut: true,
    points: [{ effective: '2030-11-01T21:00:00Z', value: 133000000000, period_end: '2030-09-28' }, { effective: '2031-02-01T21:00:00Z', value: 146000000000, period_end: '2030-12-28' }] },
  { id: 'net_margin_ttm', name: 'Net margin (TTM)', unit: 'percent', fmt: 'pct1', count: 2, total: 2, cut: false,
    points: [{ effective: '2030-11-01T21:00:00Z', value: null, period_end: '2030-09-28' }, { effective: '2031-02-01T21:00:00Z', value: 12.5, period_end: '2030-12-28' }] }], ...over })

describe('the answers', () => {
  it('volatility: each part with its own time, a window not computed is said, never 0, the far end cut', () => {
    const a = honest(answerFromVolatility(envelope(KINDS.vol, volData())))
    expect(a.text).toMatch(/^QZVL's volatility as UCT holds it:/)
    expect(a.text).toContain('• Realized (close to close, through Jun 3, 2031): 10 sessions 25.1%, 20 sessions not computed, 30 sessions 30.0%')
    expect(a.text).toContain('• 30-day constant-maturity implied volatility: 35.0%')
    expect(a.text).toContain('• Variance risk premium (30-day IV minus 30-session realized): +5.0 vol points')
    expect(a.text).toContain('• Jul 18, 2031 (45 days): not stated (only 3 valid strikes (needs 5))')
    expect(a.text).toContain('14 expirations are held and the nearest 2 are in this answer: the far end is cut.')
    expect(a.text).toContain('• Jun 20, 2031: risk reversal -4.2 vol points, butterfly +1.1 vol points')
    expect(a.text).toContain(VOL_RECORD)
    const part = honest(answerFromVolatility(envelope(KINDS.vol, volData({ skew: { state: 'off' }, term: { state: 'not_held' } }))))
    expect(part.text).toContain('The skew table is switched off on this server.')
    expect(part.text).toContain('The term structure for QZVL is not held. That is not the same as none.')
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromVolatility({ ...envelope(KINDS.vol, {}), ...e })).text).toMatch(/That is not the same as no volatility\.$/)
  })
  it('filing search: the filing\'s own words, the filing day, the weak end cut, no hit is never "never said"', () => {
    const a = honest(answerFromFilingSearch(envelope(KINDS.search, searchData())))
    expect(a.text).toMatch(/^"tariff" in QZFS's newest 10-K and 10-Q, risk factors and MD&A only, best match first \(indexed /)
    expect(a.text).toContain('• QZFS 10-K filed Feb 1, 2031, Risk Factors: "new tariffs could raise our costs"')
    expect(a.text).toContain('More paragraphs matched than the 2 in this answer: the weaker matches are cut.')
    expect(a.text).toContain(SEARCH_RECORD)
    const none = honest(answerFromFilingSearch(envelope(KINDS.search, searchData({ hits: [], count: 0, cut: false }))))
    expect(none.text).toContain('No paragraph matched in the filings held. That is not the same as the company never saying it.')
    expect(none.table).toBeUndefined()
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromFilingSearch({ ...envelope(KINDS.search, {}), ...e })).text).toMatch(/That is not the same as the company never saying it\.$/)
  })
  it('filing changes: the counts per section, the paragraphs\' own words, a section not compared is never "no changes"', () => {
    const a = honest(answerFromFilingChanges(envelope(KINDS.changes, changesData())))
    expect(a.text).toMatch(/^What changed between QZBL's 10-K filed Feb 1, 2031 and the one filed Feb 1, 2030, paragraph by paragraph:/)
    expect(a.text).toContain('• Item 1A. Risk Factors: 4 added, 1 removed, 3 changed (1 only in years, dates or figures), 0 moved, 40 unchanged')
    expect(a.text).toContain('  New: "A made-up new risk."')
    expect(a.text).toContain('• Item 7. MD&A: not compared (newer filing: no heading matched). That is not the same as no changes.')
    expect(a.text).toContain(CHANGES_RECORD)
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromFilingChanges({ ...envelope(KINDS.changes, {}), ...e })).text).toMatch(/That is not the same as no changes\.$/)
  })
  it('fundamentals: each value with its period, a gap is "no value" never 0, the old end cut, a missing metric said', () => {
    const a = honest(answerFromFundamentals(envelope(KINDS.fund, fundData())))
    expect(a.text).toMatch(/^QZFU \(Made-up Fundamentals Inc\) over time, each value as known when its filing became public:/)
    expect(a.text).toContain('• Revenue (TTM): $133.00B (period to Sep 28, 2030), $146.00B (period to Dec 28, 2030)')
    expect(a.text).toContain('• Net margin (TTM): no value (period to Sep 28, 2030), 12.5% (period to Dec 28, 2030)')
    expect(a.text).toContain('5 values are held and the newest 2 are in this answer: the older end is cut.')
    expect(a.text).toContain('1 metric is not carried for QZFU (never 0).')
    expect(a.text).toContain(FUND_RECORD)
    expect(a.table.rows[2]).toMatchObject({ metric: 'Net margin (TTM)', value: 'n/a' })
    for (const e of [UNAVAILABLE, REFUSED]) expect(honest(answerFromFundamentals({ ...envelope(KINDS.fund, {}), ...e })).text).toMatch(/That is not the same as no results\.$/)
  })
  it('the limits, the kind names and the metric ids are the adapters\' own', () => {
    const files = { vol: 'options_volatility_read', search: 'filing_search_read', changes: 'filing_blackline_read', fund: 'fundamentals_history_read' }
    for (const [k, f] of Object.entries(files)) expect(pyKind(adapter(f)), k).toBe(KINDS[k])
    expect([pyInt(adapter('filing_search_read'), 'DEFAULT_ROWS'), pyInt(adapter('filing_search_read'), 'MAX_ROWS')]).toEqual([SEARCH_DEFAULT_ROWS, SEARCH_MAX_ROWS])
    expect([pyInt(adapter('filing_blackline_read'), 'DEFAULT_ROWS'), pyInt(adapter('filing_blackline_read'), 'MAX_ROWS')]).toEqual([CHANGES_DEFAULT_ROWS, CHANGES_MAX_ROWS])
    expect([pyInt(adapter('fundamentals_history_read'), 'DEFAULT_ROWS'), pyInt(adapter('fundamentals_history_read'), 'MAX_ROWS')]).toEqual([FUND_DEFAULT_ROWS, FUND_MAX_ROWS])
    const catalog = py('api/services/fundamentals_pit/catalog.py')
    const stored = new Set([...catalog.matchAll(/series="([a-z0-9_]+)"/g)].map(m => m[1]))
    for (const ids of Object.values(METRIC_WORDS)) for (const id of ids) expect(stored.has(id), id).toBe(true)
    expect(metricsOf('revenue, margins and eps')).toEqual(['revenue_ttm', 'gross_margin_ttm', 'operating_margin_ttm', 'net_margin_ttm', 'eps_diluted_ttm'])
    expect(metricsOf(null)).toBeNull()
    expect(metricsOf('vibes')).toBeUndefined()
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
  _resetTerminalWave12ForTest(); _resetTerminalWave13ForTest(); _resetTerminalWave14ForTest(); _resetTerminalWave15ForTest(); _resetTerminalWave16ForTest(); _resetHistoryForTest(); _resetDescribeForTest() }

describe('served vs dark', () => {
  const realFetch = globalThis.fetch
  beforeEach(() => { reset(); vi.restoreAllMocks() })
  afterEach(() => { reset(); globalThis.fetch = realFetch })

  it.each([[null, 'data off'], [[], 'nothing activated'], [['quote', 'options.positioning', 'filings.feed', 'options.ivHistory'], 'other kinds only']])('dark (%j, %s): none of the four is registered', async (kinds) => {
    wire(kinds)
    await loadAgentConfig()
    expect(registerTerminalWave16Capabilities()).toEqual([])
    registerServerGatedBuiltins()
    for (const n of ALL) expect(allCapabilityNames(), n).not.toContain(n)
  })

  it.each(PAIRS)('served %s alone: only %s is registered, once, and it unregisters cleanly', async (kind, capability) => {
    wire([kind])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    expect(allCapabilityNames().filter(n => ALL.includes(n))).toEqual([capability])
    expect(registerTerminalWave16Capabilities()).toEqual([])
    reset()
    expect(allCapabilityNames().filter(n => ALL.includes(n))).toEqual([])
  })

  it('all four served: local-only on BOTH sides, in their own host group, no enum, inside the manifest text limits', async () => {
    wire(PAIRS.map(p => p[0]))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    const turnPy = py('api/services/uct_agent/turn.py')
    const dataReads = /^DATA_READ_ACTIONS = frozenset\(\{([\s\S]*?)^\}\)/m.exec(turnPy)[1]
    for (const key of KEYS) {
      const [kind, name] = [KINDS[key], CAPABILITIES[key]]
      const cap = getCapability(name)
      expect(cap.query && cap.localOnly, name).toBe(true)
      expect(groupOfAction(name), name).toBe(ROUTE_GROUPS[key])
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
    ENVS[KINDS.vol] = () => envelope(KINDS.vol, volData())
    ENVS[KINDS.search] = () => envelope(KINDS.search, searchData())
    ENVS[KINDS.changes] = () => envelope(KINDS.changes, changesData())
    ENVS[KINDS.fund] = () => envelope(KINDS.fund, fundData())
    const run = (name, args) => inTurn(() => getCapability(name).answer(null, args, null))
    expect((await run(CAPABILITIES.vol, { symbol: '$brk.b' })).text).toMatch(/volatility as UCT holds it/)
    expect((await run(CAPABILITIES.search, { query: ' tariff NEAR/5 costs ', symbol: null, form: '10k', section: 'Risk Factors', rows: 999 })).text).toMatch(/best match first/)
    expect((await run(CAPABILITIES.changes, { symbol: 'qzbl', form: null, rows: 0 })).text).toMatch(/^What changed/)
    expect((await run(CAPABILITIES.fund, { symbol: 'QZFU', metrics: 'revenue and margins', rows: null })).text).toMatch(/over time/)
    expect((await run(CAPABILITIES.vol, { symbol: 'not a ticker' })).text).toMatch(/^Which stock's volatility/)
    expect((await run(CAPABILITIES.search, { query: '  ', symbol: null, form: null, section: null, rows: null })).text).toMatch(/^Which words/)
    expect((await run(CAPABILITIES.search, { query: 'x', symbol: null, form: '8-K', section: null, rows: null })).text).toMatch(/^Should I search the 10-K/)
    expect((await run(CAPABILITIES.changes, { symbol: 'QZBL', form: 'S-1', rows: null })).text).toMatch(/^Should I compare/)
    expect((await run(CAPABILITIES.fund, { symbol: 'QZFU', metrics: 'vibes', rows: null })).text).toMatch(/^Which metrics/)
    expect(reads().map(r => [r.kind, r.params, r.purpose])).toEqual([
      [KINDS.vol, { symbol: 'BRK-B' }, 'answer'],
      [KINDS.search, { query: 'tariff NEAR/5 costs', symbol: null, form: '10-K', section: 'risk', rows: 40 }, 'answer'],
      [KINDS.changes, { symbol: 'QZBL', form: '10-K', rows: 1 }, 'answer'],
      [KINDS.fund, { symbol: 'QZFU', series: ['revenue_ttm', 'gross_margin_ttm', 'operating_margin_ttm', 'net_margin_ttm'], rows: 4 }, 'answer'],
    ])
    for (const name of ALL) expect((await getCapability(name).answer(null, { symbol: 'QZFU', query: 'x', rows: null }, null)).text, name).toMatch(/needs the Agent's turn/)
  })
})

const groupWords = (id) => GROUPS.find(g => g.id === id).words
const HOSTS = [...new Set(Object.values(ROUTE_GROUPS))]
const ROUTE_OPTS = () => ({ enabled: true, limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold })
const namedBy = (words) => (text) => Object.keys(words).filter(k => words[k].some(re => re.test(String(text).toLowerCase())))
const wordKeys = namedBy(WAVE16_ROUTE_WORDS)
const ASKS = {
  vol: ['NVDA vol surface', 'volatility surface for TSLA', 'NVDA vol stats', 'NVDA volatility term structure', 'skew on SPY options', 'variance risk premium for QQQ', 'risk reversals on NVDA', '30 day implied vol for AMD'],
  search: ['search NVDA filings for tariffs', 'search the 10-K for china', "search AAPL's risk factors for supply chain", 'filings that mention buybacks', 'mentions of tariffs in TSLA filings'],
  changes: ["what changed in NVDA's 10-K", "what changed in AAPL's last 10-Q", 'new risk factors for TSLA', 'NVDA 10-K changes', "compare AMD's last two 10-Ks"],
  fund: ['NVDA revenue history', 'AAPL margins over time', 'eps history for TSLA', 'free cash flow trend for MSFT', 'history of NVDA revenue', 'point in time fundamentals for AMD'],
}
const NOT_OURS = ['realized volatility for AAPL', 'NVDA historical volatility', 'what is volatility', 'what is a vol surface', 'NVDA IV history', 'NVDA iv rank', 'expected move for NVDA earnings', 'max pain for NVDA',
  'latest sec filings', 'SEC filings for NVDA', 'NVDA 10-K', 'what is a 10-K', 'NVDA earnings', 'NVDA revenue', 'NVDA fundamentals', 'NVDA profile',
  'screen for high volatility', 'alert me on new risk factors', 'VOL', 'OVS', 'FSRC', 'FIL', 'FUND', 'straddle history for TSLA', 'NVDA earnings call transcript search']
const EARLIER = [TERMINAL_ROUTE_WORDS, WAVE2_ROUTE_WORDS, WAVE3_ROUTE_WORDS, WAVE4_ROUTE_WORDS, WAVE5_ROUTE_WORDS, WAVE6_ROUTE_WORDS, WAVE7_ROUTE_WORDS, WAVE8_ROUTE_WORDS,
  WAVE9_ROUTE_WORDS, WAVE10_ROUTE_WORDS, WAVE11_ROUTE_WORDS, WAVE12_ROUTE_WORDS, WAVE13_ROUTE_WORDS, WAVE14_ROUTE_WORDS, WAVE15_ROUTE_WORDS, { cot: COT_ROUTE_WORDS }].map(namedBy)

describe('routing words', () => {
  const realFetch = globalThis.fetch
  beforeEach(() => { reset(); vi.restoreAllMocks() })
  afterEach(() => { reset(); globalThis.fetch = realFetch })

  // (AUDIT of #3066, the same rule as wave 14) a GUEST of its host only while registered: dark, each host is exactly routing.js's
  // (wave 3's four, wave 12's six) and no group lists any of the four; served, each is on its own host and no other
  it("no new group; dark no group lists any of the four and each host keeps its own wave's size; served each is on its host only", async () => {
    const max = Number(/^MAX_GROUPS\s*=\s*(\d+)\s*$/m.exec(py('api/services/uct_agent/turn.py'))[1])
    expect([GROUPS.length, max]).toEqual([56, 56])
    expect(HOSTS).toEqual(['marketBoards', 'stockResearch'])
    const titles = HOSTS.map(id => GROUPS.find(x => x.id === id).title)
    for (const key of KEYS) {
      expect(GROUPS.find(x => x.id === ROUTE_GROUPS[key]).wordsOnly && GROUPS.find(x => x.id === ROUTE_GROUPS[key]).fillLast, key).toBe(true)
      for (const other of GROUPS) expect(other.actions || [], `${other.id}: ${key}`).not.toContain(CAPABILITIES[key])
      expect(groupOfAction(CAPABILITIES[key]), key).not.toBe(ROUTE_GROUPS[key])
    }
    expect(HOSTS.map(id => GROUPS.find(x => x.id === id).actions.length)).toEqual([4, 6])
    wire(PAIRS.map(p => p[0]))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const key of KEYS) {
      const g = GROUPS.find(x => x.id === ROUTE_GROUPS[key])
      expect(g.actions, key).toContain(CAPABILITIES[key])
      expect(groupOfAction(CAPABILITIES[key]), key).toBe(ROUTE_GROUPS[key])
      expect(g.title, key).toContain(`; ${GUEST_PHRASES[key]}`)
      for (const other of GROUPS.filter(x => x.id !== g.id)) expect(other.actions || [], `${other.id}: ${key}`).not.toContain(CAPABILITIES[key])
    }
    expect(HOSTS.map(id => GROUPS.find(x => x.id === id).actions.length)).toEqual([5, 9])
    reset()
    expect(HOSTS.map(id => GROUPS.find(x => x.id === id).actions.length)).toEqual([4, 6])
    expect(HOSTS.map(id => GROUPS.find(x => x.id === id).title)).toEqual(titles)
  })

  it.each([[null, 'data off'], [[], 'nothing activated']])('dark (%j, %s): the host groups carry none of these words', async (kinds) => {
    wire(kinds)
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const id of HOSTS) for (const re of Object.values(WAVE16_ROUTE_WORDS).flat()) expect(groupWords(id)).not.toContain(re)
    for (const [key, asks] of Object.entries(ASKS)) for (const q of asks) expect(wordsSelect(ROUTE_GROUPS[key], q), q).toBe(false)
  })

  it.each(KEYS)('served %s alone: only its own words are armed, and they are taken back', async (key) => {
    wire([KINDS[key]])
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const k of KEYS) for (const re of WAVE16_ROUTE_WORDS[k]) expect(groupWords(ROUTE_GROUPS[k]).includes(re), `${key}: ${k}`).toBe(k === key)
    reset()
    for (const re of WAVE16_ROUTE_WORDS[key]) expect(groupWords(ROUTE_GROUPS[key])).not.toContain(re)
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
        expect(selectGroups(q).selected, q).toContain(ROUTE_GROUPS[key])
        for (const route of [routeManifest, routeManifestV2]) {
          const r = route(full, q, ROUTE_OPTS())
          expect(r.manifest.map(c => c.name), `${route.name}: ${q}`).toContain(CAPABILITIES[key])
          expect(r.overBudget || [], `${route.name}: ${q}`).not.toContain(ROUTE_GROUPS[key])
        }
      }
    }
  })

  it('the earlier waves\' words (and COT\'s) name none of these asks', () => {
    for (const asks of Object.values(ASKS)) for (const q of asks) expect(EARLIER.flatMap(f => f(q)), q).toEqual([])
  })

  it('no OTHER capability\'s capreg corpus phrasing or routing-collision row is named by these words', () => {
    const others = [...new Set(allPhrasings().filter(p => !ALL.includes(p.intent.id)).map(p => p.ph.text))]
    expect(others.length).toBeGreaterThan(500)
    expect(others.filter(t => wordKeys(t).length)).toEqual([])
    const key = Object.fromEntries(KEYS.map(k => [CAPABILITIES[k], k]))
    const own = allPhrasings().filter(p => ALL.includes(p.intent.id))
    expect(own).toHaveLength(16)                                                         // four corpus phrasings per capability
    for (const p of own) {
      expect(wordKeys(p.ph.text), p.ph.text).toEqual([key[p.intent.id]])
      expect(EARLIER.flatMap(f => f(p.ph.text)), p.ph.text).toEqual([])
    }
    expect(collisions.rows.filter(r => wordKeys(r.text).length).map(r => r.text)).toEqual([])
  })

  it('the typo lexicon: registering the four changes no correction of any capreg corpus phrasing', async () => {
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
/** the name words the four add to the typo lexicon (pinned: a new one changes what a misspelling may be corrected to) */
const LEXICON_ADDS = ['edgar']

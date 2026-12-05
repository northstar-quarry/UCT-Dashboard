// SC-4 screener.nearMisses — the stocks that ALMOST made a screen — and SC-3's Q4 (where a stock places in a ranked
// screen's top N), rendered for the member from the server's computed facts only. Stacked on SC-3 (#3829).
//
// The SERVER decides (screen.nearMisses: the engine's own predicate per condition, rows grouped by the one condition they
// miss, ranked inside it by normalised shortfall; screen.explain: the engine's ranked order). This module renders: the
// normalisation is STATED in every answer that ranks, no score mixes conditions, a blank is never "close".
// ⛔ LOCAL ONLY: both kinds are model-isolated; both capabilities are `localOnly` and in turn.LOCAL_ONLY_ACTIONS.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, allCapabilityNames } from './capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, loadSaved } from './capabilities/screener'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { turnStart, turnEnd, currentTurnId, _resetTurns } from './trace'
import handshake from './__fixtures__/program/isolation.json'
import { NEAR_KIND, NORMALISATION, nearMissAnswer, explainAnswer, ordinal, _resetScanExplainForTest } from './capabilities/scanExplain'

registerBuiltins()

const META = { fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }, { key: 'price', label: 'Price', type: 'range', unit: '$' }] }
const SAVED = { saved: [{ id: 7, name: 'ZQ Momentum', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'price', op: 'gte', min: 10 }] } },
  { id: 9, name: 'ZQ Rated', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }] } }], starters: [] }
const NOTE = 'an envelope note that must never be echoed 987654'
const ADR_G = { index: 0, kind: 'filter', key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gt', text: 'ADR % is above 5%', min: 5, max: null, other: null, other_label: null,
  basis: 'share_of_threshold', total: 3, rows: [
    { symbol: 'ZQAG', value: 5, other_value: null, shortfall: 0, shortfall_rel: 0, missing: false },
    { symbol: 'ZQAH', value: 4.5, other_value: null, shortfall: 0.5, shortfall_rel: 0.1, missing: false },
    { symbol: 'ZQAC', value: null, other_value: null, shortfall: null, shortfall_rel: null, missing: true }] }
const PRICE_G = { index: 1, kind: 'filter', key: 'price', label: 'Price', unit: '$', op: 'gte', text: 'Price is at least $10', min: 10, max: null, other: null, other_label: null,
  basis: 'share_of_threshold', total: 2, rows: [
    { symbol: 'ZQAJ', value: 9.8, other_value: null, shortfall: 0.2, shortfall_rel: 0.02, missing: false },
    { symbol: 'ZQAI', value: 9, other_value: null, shortfall: 1, shortfall_rel: 0.1, missing: false }] }
const envOf = (data, over = {}) => ({
  contract: 'MD-1.0', kind: NEAR_KIND, params_echo: {}, status: 'ok', freshness: 'periodic', as_of: '2026-10-30T20:00:00Z', fetched_at: '2026-11-01T15:00:00Z',
  delay_s: null, stale: false, source: 'uct-screener', coverage: { evaluated: 10, answered: 10, dropped: 0, not_computable: 0 }, notes: [NOTE], provider_calls: 0, isolated: true,
  data: { origin: { source: 'saved' }, max_missed: 1, counts: { 1: 5 }, groups: [ADR_G, PRICE_G], multi: [], multi_total: 0, top_n: null, outside_top_n: null, conditions: 2, isolated: true, ...data },
  ...over,
})

let calls, kinds
beforeEach(async () => {
  _resetScreenerCache(); _resetAgentConfig(); _resetTurns(); _resetScanExplainForTest()
  calls = []; kinds = ['screen.run', 'screen.saved', 'screen.explain', NEAR_KIND]
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') return json({ stream: false, nl1: false, data: true, scan: true, data_kinds: kinds })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/agent/data' && body?.kind === NEAR_KIND) return json(envOf({}))
    return json({})
  })
  await loadAgentConfig()
  registerServerGatedBuiltins()
  await loadMeta()
})
afterEach(() => { _resetTurns(); vi.restoreAllMocks() })

async function inTurn(fn) { turnStart('send'); try { return await fn() } finally { turnEnd() } }
const near = (args) => inTurn(() => getCapability('screener.nearMisses').answer(null, args, null, { surface: 'charts' }))
const nearCalls = () => calls.filter(c => c[0] === '/api/agent/data' && c[1]?.kind === NEAR_KIND)

describe('screener.nearMisses: registration and isolation', () => {
  it('is registered only while the server serves scans AND lists screen.nearMisses; local-only, a query', async () => {
    const cap = getCapability('screener.nearMisses')
    expect(cap.localOnly).toBe(true)
    expect(cap.query).toBe(true)
    expect(cap.summary).toMatch(/you see none of the values/i)
    expect(cap.hints).toMatch(/no figures/i)
    _resetScanExplainForTest(); _resetAgentConfig(); kinds = ['screen.run', 'screen.explain']; await loadAgentConfig(); registerServerGatedBuiltins()
    expect(allCapabilityNames()).not.toContain('screener.nearMisses')
    expect(allCapabilityNames()).toContain('screener.explain')        // each capability rides its own kind
  })

  it('the kind is model-isolated and the action local-only on the server (the generated handshake)', () => {
    expect(handshake.isolated_kinds).toContain(NEAR_KIND)
    expect(handshake.local_only_actions).toContain('screener.nearMisses')
  })
})

describe('screener.nearMisses: the read', () => {
  it('a saved screen by id, with max_missed and show passed through; null leaves the server defaults', async () => {
    await loadSaved()
    await near({ screen: '7', max_missed: 2, show: 5 })
    await near({ screen: '7', max_missed: null, show: null })
    expect(nearCalls().map(c => c[1].params)).toEqual([{ saved_id: 7, max_missed: 2, show: 5 }, { saved_id: 7 }])
    expect(nearCalls()[0][1].purpose).toBe('answer')
  })

  it('more than three misses is asked about, nothing read', async () => {
    const a = await near({ screen: '7', max_missed: 4, show: null })
    expect(nearCalls()).toEqual([])
    expect(a).toMatch(/one, two or three conditions/)
  })

  it('F-16: a rated saved screen is refused by its own name, nothing read', async () => {
    await loadSaved()
    const a = await near({ screen: '9', max_missed: null, show: null })
    expect(nearCalls()).toEqual([])
    expect(a).toMatch(/ZQ Rated/)
  })

  it('outside a member turn: refuses, nothing read', async () => {
    await loadSaved()
    const a = await getCapability('screener.nearMisses').answer(null, { screen: '7', max_missed: null, show: null }, null, { surface: 'charts' })
    expect(nearCalls()).toEqual([])
    expect(a).toMatch(/needs the Agent's turn/)
  })
})

describe('screener.nearMisses: the member\'s answer (pure)', () => {
  const NAME = '“ZQ Momentum”'
  it('states the normalisation, groups by condition, closest first, and puts a blank last', () => {
    const a = nearMissAnswer(envOf({}), { name: NAME })
    expect(a.text).toContain('Near misses for “ZQ Momentum”: 5 stocks miss exactly one condition.')
    expect(a.text).toContain(NORMALISATION)
    expect(a.text).toContain('Missed only “ADR % is above 5%” (3 stocks, closest first): ZQAG 5% (exactly at the line), ZQAH 4.5% (10% short), ZQAC (no value).')
    expect(a.text).toContain('Missed only “Price is at least $10” (2 stocks, closest first): ZQAJ $9.80 (2% short), ZQAI $9.00 (10% short).')
    expect(a.table.columns.map(c => c.label)).toEqual(['Symbol', 'Missed condition', 'Value', 'Short by', 'Share of threshold'])
    expect(a.table.rows[1]).toEqual({ symbol: 'ZQAH', missed: 'ADR % is above 5%', value: '4.5%', short: '0.5 pts', share: '10% short' })
    expect(a.text).toContain('Values as of the Oct 30, 2026 close (nightly Screener snapshot).')
    expect(a.text).not.toContain('987654')
  })

  it('a raw basis says the raw shortfall, a list basis lists by ticker', () => {
    const raw = { ...PRICE_G, key: 'chg_pct_1d', unit: '%', text: '1D % is above 0%', basis: 'raw', total: 1, rows: [{ symbol: 'ZQAK', value: -0.4, shortfall: 0.4, shortfall_rel: null, missing: false }] }
    const list = { ...PRICE_G, key: 'sector', unit: null, op: 'in', text: 'Sector is one of Technology', basis: 'none', total: 1, rows: [{ symbol: 'ZQAG', value: 'Energy', shortfall: null, shortfall_rel: null, missing: false }] }
    const t = nearMissAnswer(envOf({ groups: [raw, list], counts: { 1: 2 } }), { name: NAME }).text
    expect(t).toContain('Missed only “1D % is above 0%” (1 stock, closest first): ZQAK -0.4% (short by 0.4 pts).')
    expect(t).toContain('Missed only “Sector is one of Technology” (1 stock, by ticker): ZQAG (Energy).')
  })

  it('up to K: the multi-miss rows by how many, and the stocks outside a ranked top N are counted', () => {
    const multi = [{ symbol: 'ZQAB', missed: 2, conditions: [{ index: 0, kind: 'filter', key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gt', text: 'ADR % is above 5%', value: 3.2, shortfall: 1.8 },
      { index: 1, kind: 'filter', key: 'price', label: 'Price', unit: '$', op: 'gte', text: 'Price is at least $10', value: 8.5, shortfall: 1.5 }] }]
    const t = nearMissAnswer(envOf({ max_missed: 2, counts: { 1: 5, 2: 1 }, multi, multi_total: 1, top_n: 25, outside_top_n: 4 }), { name: NAME }).text
    expect(t).toContain('5 stocks miss exactly one condition, 1 stock misses 2.')
    expect(t).toContain('ZQAB misses 2: ADR % is above 5%; Price is at least $10.')
    expect(t).toContain('4 more stocks pass every condition but sit outside the top 25 the screen keeps by its weighted rank.')
  })

  it('AUDIT-2 J5: more rows than the text shows end with "and N more" (the table holds them all); the multi-miss tail too', () => {
    const rows = ['ZQA1', 'ZQA2', 'ZQA3', 'ZQA4', 'ZQA5', 'ZQA6', 'ZQA7'].map((symbol, i) => ({ symbol, value: 4.9 - i / 10, other_value: null, shortfall: 0.1 + i / 10, shortfall_rel: 0.02 + i / 50, missing: false }))
    const multi = ['ZQM1', 'ZQM2', 'ZQM3', 'ZQM4', 'ZQM5', 'ZQM6'].map(symbol => ({ symbol, missed: 2, conditions: [{ index: 0, kind: 'filter', key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gt', text: 'ADR % is above 5%', value: 3, shortfall: 2 }, { index: 1, kind: 'filter', key: 'price', label: 'Price', unit: '$', op: 'gte', text: 'Price is at least $10', value: 8, shortfall: 2 }] }))
    const a = nearMissAnswer(envOf({ max_missed: 2, counts: { 1: 7, 2: 6 }, groups: [{ ...ADR_G, total: 7, rows }], multi, multi_total: 6 }), { name: NAME })
    expect(a.text).toMatch(/ZQA5 4\.5% \(10% short\), and 2 more\./)
    expect(a.text).not.toContain('ZQA6 ')
    expect(a.text).toContain('1 more miss two or more (listed by how many they miss, then by ticker).')
    expect(a.table.rows.filter(r => r.missed === 'ADR % is above 5%').map(r => r.symbol)).toEqual(['ZQA1', 'ZQA2', 'ZQA3', 'ZQA4', 'ZQA5', 'ZQA6', 'ZQA7'])
  })

  it('none, refused and unchecked measures: fixed words, no note echo, no normalisation claim', () => {
    const none = nearMissAnswer(envOf({ counts: {}, groups: [] }), { name: NAME })
    expect(none.text).toMatch(/^No stock misses exactly one condition of “ZQ Momentum”\./)
    expect(none.text).not.toContain(NORMALISATION)
    expect(nearMissAnswer({ status: 'refused', data: null, notes: [NOTE] }, { name: NAME })).toMatch(/^I couldn't find the near misses for “ZQ Momentum”: that request wasn't allowed/)
    const u = nearMissAnswer(envOf({}), { name: NAME, unchecked: ['Session $ Volume (latest session) is at least $10M'] }).text
    expect(u).toContain('latest-session measures were not checked here (Session $ Volume (latest session) is at least $10M), so a stock listed may also miss one of those.')
  })
})

describe('Q4 in screener.explain: where a stock places in a ranked screen (pure)', () => {
  const cond = { kind: 'filter', depth: 0, key: 'price', label: 'Price', unit: '$', op: 'gte', text: 'Price is at least $10', min: 10, value: 50, result: 'pass', margin: 40, missing: false, kept_unknown: false }
  const exEnv = (data) => ({ status: 'ok', as_of: null, data: { symbol: 'ZQAE', verdict: 'in', in_results: true, passed: 1, failed: 0, unknown: 0, conditions: [cond], top_n: 2, ...data } })
  it('inside the top N: its place and the cut', () => {
    const t = explainAnswer(exEnv({ top_n_checked: true, rank_place: 1, rank_of: 8, outside_top_n: false }), { name: 'your last screen' }).text
    expect(t).toContain('It ranks 1st of 8 by the screen\'s weighted rank; the screen keeps its top 2.')
    expect(t).not.toContain('was not checked')
  })
  it('outside the top N: not in the results, with its place', () => {
    const t = explainAnswer(exEnv({ verdict: 'out', in_results: false, top_n_checked: true, rank_place: 3, rank_of: 8, outside_top_n: true }), { name: 'your last screen' }).text
    expect(t).toMatch(/^ZQAE is not in the results of your last screen: it passes all 1 condition, but it ranks 3rd of 8 by the screen's weighted rank, outside the top 2 the screen keeps\./)
  })
  it('past the rows read: says how far it looked, never a place', () => {
    const t = explainAnswer(exEnv({ verdict: 'out', in_results: false, top_n_checked: true, rank_place: null, rank_of: 3000, rank_scanned: 2000, outside_top_n: true }), { name: 'your last screen' }).text
    expect(t).toContain('is not within the first 2,000 of its ranked order')
  })
  it('ordinal words', () => { expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 113].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '113th']) })
})

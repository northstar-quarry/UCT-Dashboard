// SC-3 screener.explain — one stock against one screen's conditions (gap G3 of the P4 scan inventory: "why is ZQAA in my
// scan results", "why isn't it", "which conditions does it pass or fail", "how close is it to qualifying").
//
// The SERVER decides (screen.explain: the engine's own predicate per condition on that one row, the row's values, the
// margins); this capability renders those facts for the member, deterministically, in trader words (rounded numbers, the
// Screener's own labels). ⛔ LOCAL ONLY: screen.explain is model-isolated (ADR-005) because a row's values are vendor
// values AI_USE has not cleared for a model, so the capability is `localOnly` (turn.LOCAL_ONLY_ACTIONS) and the model sees
// none of it. Registered only while the server serves the kind AND scans (dark by default). No model, no provider.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, allCapabilityNames } from './capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, loadSaved } from './capabilities/screener'
import { loadAgentConfig, _resetAgentConfig, noteConversation } from './agentClient'
import { turnStart, turnEnd, currentTurnId, _resetTurns } from './trace'
import handshake from './__fixtures__/program/isolation.json'
import { EXPLAIN_KIND, explainAnswer, _resetScanExplainForTest } from './capabilities/scanExplain'

registerBuiltins()

const META = { fields: [
  { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' },
  { key: 'price', label: 'Price', type: 'range', unit: '$' },
  { key: 'market_cap', label: 'Market Cap', type: 'range', unit: '$' },
  { key: 'chg_pct_3m', label: '3M %', type: 'range', unit: '%' },
] }
// a latest-session measure (`post`): the real run applies it after the Screener's own filters; screen.explain never sees it
const SESS = 'Session $ Volume (latest session) is at least $10M'
const POST = [{ key: 'sess_dv', op: 'gte', min: 1e7, label: SESS }]
const SAVED = { saved: [{ id: 7, name: 'ZQ Momentum', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } },
  { id: 9, name: 'ZQ Rated', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }] } },
  { id: 11, name: 'ZQ Session', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }], post: POST } },
  { id: 13, name: 'ZQ Rated Session', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }], post: [{ key: 'rs_rank', op: 'gte', min: 80 }] } }],
starters: [{ id: 'starter_zq', name: 'ZQ Starter', spec: { filters: [{ key: 'price', op: 'gte', min: 10 }] } },
  { id: 'starter_sess', name: 'ZQ Session Starter', spec: { filters: [{ key: 'price', op: 'gte', min: 10 }], post: POST } },
  // a starter whose id LOOKS numeric: never sent as saved_id (the server would read the MEMBER's screen 12)
  { id: '12', name: 'ZQ Numbered Starter', spec: { filters: [{ key: 'adr_pct', op: 'gte', min: 3 }] } }] }

const NOTE = 'an envelope note that must never be echoed 987654'
const cond = (over) => ({ kind: 'filter', depth: 0, missing: false, kept_unknown: false, other: null, other_label: null, other_value: null, isolated: true, ...over })
const ADR_FAIL = cond({ key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gt', text: 'ADR % is above 5%', min: 5, max: null, value: 3.2, result: 'fail', margin: -1.8 })
const PRICE_FAIL = cond({ key: 'price', label: 'Price', unit: '$', op: 'gte', text: 'Price is at least $10', min: 10, max: null, value: 8.5, result: 'fail', margin: -1.5 })
const CAP_PASS = cond({ key: 'market_cap', label: 'Market Cap', unit: '$', op: 'gte', text: 'Market Cap is at least $2B', min: 2e9, max: null, value: 5.04e9, result: 'pass', margin: 3.04e9 })
const envOf = (data, over = {}) => ({
  contract: 'MD-1.0', kind: EXPLAIN_KIND, params_echo: {}, status: 'ok', freshness: 'periodic', as_of: '2026-10-30T20:00:00Z',
  fetched_at: '2026-11-01T15:00:00Z', delay_s: null, stale: false, source: 'uct-screener',
  coverage: { evaluated: 3, answered: 3, dropped: 0, not_computable: 0 }, notes: [NOTE], provider_calls: 0, isolated: true,
  data: { symbol: 'ZQAB', origin: { source: 'spec' }, verdict: 'out', in_results: false, left_out: null, passed: 1, failed: 2, unknown: 0,
    conditions: [ADR_FAIL, PRICE_FAIL, CAP_PASS], top_n: null, top_n_checked: false, isolated: true, ...data },
  ...over,
})

let calls, kinds, scan, nextExplain, restored
beforeEach(async () => {
  _resetScreenerCache(); _resetAgentConfig(); _resetTurns(); _resetScanExplainForTest()
  calls = []; kinds = ['screen.run', 'screen.saved', EXPLAIN_KIND]; scan = true; nextExplain = null; restored = null
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') return json({ stream: false, nl1: false, data: true, scan, data_kinds: kinds })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/agent/conversations/ac_zq/state/lastScreen') return restored ? json(restored) : json({}, 404)
    if (url === '/api/agent/data' && body?.kind === 'screen.run') {
      return json({ contract: 'MD-1.0', kind: 'screen.run', params_echo: body.params, status: 'ok', freshness: 'periodic', as_of: '2026-10-30T20:00:00Z',
        fetched_at: '2026-11-01T15:00:00Z', delay_s: null, stale: false, source: 'uct-screener', coverage: { evaluated: 10, answered: 10, dropped: 0, not_computable: 0 },
        provider_calls: 0, notes: [], data: { spec: body.params.spec, rows: [{ symbol: 'ZQAA', price: 50 }], total_matches: 1, fields: [], excluded: [], origin: { source: 'spec' } } })
    }
    if (url === '/api/agent/data' && body?.kind === EXPLAIN_KIND) return json(nextExplain ? nextExplain(body.params) : envOf({}))
    return json({})
  })
  await loadAgentConfig()
  registerServerGatedBuiltins()
  await loadMeta()
})
afterEach(() => { _resetTurns(); vi.restoreAllMocks() })

async function inTurn(fn) { turnStart('send'); const id = currentTurnId(); try { return [await fn(), id] } finally { turnEnd() } }
const explain = async (args) => (await inTurn(() => getCapability('screener.explain').answer(null, args, null, { surface: 'charts' })))[0]
const explainCalls = () => calls.filter(c => c[0] === '/api/agent/data' && c[1]?.kind === EXPLAIN_KIND)
const RUN_ARGS = { filters: [{ field: 'adr_pct', op: 'gt', value: 5, max: null, values: null }, { field: 'price', op: 'gte', value: 10, max: null, values: null }],
  sort_field: 'chg_pct_3m', sort_dir: 'desc', mode: 'new', show: null, as: null, within: null }
const runScreen = () => inTurn(() => getCapability('screener.run').answer(null, RUN_ARGS, null, { surface: 'charts' }))

describe('screener.explain: registration and isolation', () => {
  it('is registered only while the server serves screen.explain AND scans (dark by default)', async () => {
    expect(allCapabilityNames()).toContain('screener.explain')
    const cap = getCapability('screener.explain')
    expect(cap.localOnly).toBe(true)
    expect(cap.query).toBe(true)
    expect(cap.args.required).toEqual(['symbol', 'screen'])
    // EXPECTATION CHANGE (2026-12-05 not-enabled fail-safe, capabilities/notEnabled.js): with the gateway on and the kind not
    // served, the name is a DORMANT stand-in that only says it is not enabled; the real capability is not registered
    _resetScanExplainForTest(); _resetAgentConfig(); kinds = ['screen.run', 'screen.saved']; await loadAgentConfig(); registerServerGatedBuiltins()
    expect(getCapability('screener.explain').dormant).toBe(true)
    _resetScanExplainForTest(); _resetAgentConfig(); kinds = ['screen.run', EXPLAIN_KIND]; scan = false; await loadAgentConfig(); registerServerGatedBuiltins()
    expect(getCapability('screener.explain').dormant).toBe(true)
  })

  it('the kind is model-isolated and the action is local-only on the server (the generated handshake)', () => {
    expect(handshake.isolated_kinds).toContain(EXPLAIN_KIND)
    expect(handshake.local_only_actions).toContain('screener.explain')
  })

  it('the manifest tells the model it sees no values', () => {
    const cap = getCapability('screener.explain')
    expect(cap.summary).toMatch(/you see none of the values/i)
    expect(cap.hints).toMatch(/no figures/i)
  })
})

describe('screener.explain: which screen', () => {
  it('the LAST screen: one isolated read with the screen\'s own wire spec and the ticker, for the member\'s answer', async () => {
    await runScreen()
    const [a, id] = await inTurn(() => getCapability('screener.explain').answer(null, { symbol: '$zqab', screen: null }, null, { surface: 'charts' }))
    expect(explainCalls()).toHaveLength(1)
    const [, body] = explainCalls()[0]
    expect(body).toMatchObject({ kind: EXPLAIN_KIND, purpose: 'answer', turn_id: id })
    expect(body.params).toEqual({ symbol: 'ZQAB', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'price', op: 'gte', min: 10 }], sort: { key: 'chg_pct_3m', dir: 'desc' } } })
    expect(a.text).toMatch(/^ZQAB is not in the results of your last screen: it misses 2 of 3 conditions\./)
  })

  it('a last screen restored for this chat: its latest-session measures are named as not checked, never sent or dropped', async () => {
    noteConversation('ac_zq')
    try {
      restored = { value: { spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5, label: 'ADR' }], post: [{ key: 'sess_dv', op: 'gte', min: 1e7, label: 'Session $ Volume (latest session) is at least $10M' }], sort: null }, name: null } }
      const a = await explain({ symbol: 'ZQAB', screen: null })
      expect(explainCalls().map(c => c[1].params)).toEqual([{ symbol: 'ZQAB', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } }])
      expect(a.text).toContain("couldn't be checked here (Session $ Volume (latest session) is at least $10M)")
      expect(a.table.rows.at(-1)).toEqual({ condition: 'Session $ Volume (latest session) is at least $10M', value: '—', result: 'Not checked here', margin: '—' })
    } finally { noteConversation(null) }
  })

  // AUDIT K1: the server's 'in' is the Screener's own filters only; the run ALSO applies the latest-session measures, which
  // were never checked — so with any of them the member is never told the stock IS in the results
  const IN = () => envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS] })
  it('K1: the last screen with a latest-session measure and an "in" verdict: never "is in the results", the unknown is said', async () => {
    noteConversation('ac_zq')
    try {
      restored = { value: { spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5, label: 'ADR' }], post: POST, sort: null }, name: null } }
      nextExplain = IN
      const a = await explain({ symbol: 'ZQAB', screen: null })
      expect(a.text).not.toContain('is in the results')
      expect(a.text).toMatch(/isn't known whether/)
      expect(a.text).toContain(`couldn't be checked here (${SESS})`)
    } finally { noteConversation(null) }
  })

  it.each([
    ['the member\'s own screen (by id)', '11', { symbol: 'ZQAB', saved_id: 11 }],
    ['a starter (by its spec)', 'ZQ Session Starter', { symbol: 'ZQAB', spec: { filters: [{ key: 'price', op: 'gte', min: 10 }] } }],
  ])('K1: a saved screen with a latest-session measure, %s: the measure is named as not checked (never sent) and "in" is never stated', async (_which, screen, params) => {
    await loadSaved()
    nextExplain = IN
    const a = await explain({ symbol: 'ZQAB', screen })
    expect(explainCalls().map(c => c[1].params)).toEqual([params])
    expect(a.text).not.toContain('is in the results')
    expect(a.text).toMatch(/isn't known whether/)
    expect(a.text).toContain(`couldn't be checked here (${SESS})`)
    expect(a.table.rows.at(-1)).toEqual({ condition: SESS, value: '—', result: 'Not checked here', margin: '—' })
  })

  it('K1 (F-16 with the carried post): a saved screen with a hidden rating ONLY in its latest-session measures is refused, nothing read', async () => {
    await loadSaved()
    const a = await explain({ symbol: 'ZQAB', screen: '13' })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/ZQ Rated Session/)
    expect(a).toMatch(/proprietary|rating/i)
  })

  it('K1: a saved screen with NO latest-session measure keeps the plain "in the results" answer', async () => {
    await loadSaved()
    nextExplain = IN
    const a = await explain({ symbol: 'ZQAB', screen: '7' })
    expect(a.text).toMatch(/^ZQAB is in the results of “ZQ Momentum”: it passes all 1 condition\./)
    expect(a.text).not.toContain("couldn't be checked")
  })

  // AUDIT-2 J4 (licensing, F-16): the last screen is checked whole, before anything is read. A hidden rating only in `post`
  // never reaches the server's refusal (this path sends criteria() only), so the browser's own refusal is the one that holds.
  it.each([
    ['in its filters', { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }, { key: 'adr_pct', op: 'gt', min: 5 }], post: [], sort: null }],
    ['ONLY in its latest-session measures (post)', { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }], post: [{ key: 'rs_rank', op: 'gte', min: 80 }], sort: null }],
  ])('F-16: a last screen with a hidden rating %s is refused by the owner\'s sentence, nothing read', async (_where, spec) => {
    noteConversation('ac_zq')
    try {
      restored = { value: { spec, name: null } }
      const a = await explain({ symbol: 'ZQAB', screen: null })
      expect(calls.filter(c => c[0] === '/api/agent/data')).toEqual([])
      expect(a).toMatch(/^I didn't check it: UCT Agent can't screen on UCT's proprietary ratings and scores/)
    } finally { noteConversation(null) }
  })

  it('outside a member turn: refuses and reads nothing (the turn is the server budget key, never minted)', async () => {
    await loadSaved()
    const a = await getCapability('screener.explain').answer(null, { symbol: 'ZQAB', screen: '7' }, null, { surface: 'charts' })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/needs the Agent's turn/)
  })

  it('no last screen: says so and reads nothing', async () => {
    const a = await explain({ symbol: 'ZQAB', screen: null })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/haven't run a screen in this conversation/)
  })

  it('the member\'s own saved screen goes by id; a starter by its spec', async () => {
    await loadSaved()
    await explain({ symbol: 'ZQAB', screen: '7' })
    await explain({ symbol: 'ZQAB', screen: 'ZQ Starter' })
    expect(explainCalls().map(c => c[1].params)).toEqual([{ symbol: 'ZQAB', saved_id: 7 }, { symbol: 'ZQAB', spec: { filters: [{ key: 'price', op: 'gte', min: 10 }] } }])
  })

  it('only the member\'s OWN screen with a numeric id goes by id: a numeric-looking starter id goes by its spec', async () => {
    await loadSaved()
    await explain({ symbol: 'ZQAB', screen: '12' })
    expect(explainCalls().map(c => c[1].params)).toEqual([{ symbol: 'ZQAB', spec: { filters: [{ key: 'adr_pct', op: 'gte', min: 3 }] } }])
  })

  it('an unknown saved screen is refused with the member\'s real names, nothing read', async () => {
    await loadSaved()
    const a = await explain({ symbol: 'ZQAB', screen: 'Breakouts' })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/couldn't find .*ZQ Momentum/)
  })

  it('F-16: a saved screen on a hidden rating is refused by its own name, nothing read', async () => {
    await loadSaved()
    const a = await explain({ symbol: 'ZQAB', screen: '9' })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/ZQ Rated/)
    expect(a).toMatch(/proprietary|rating/i)
  })

  it('not a ticker: asks for one, nothing read', async () => {
    await runScreen()
    const a = await explain({ symbol: 'what about it', screen: null })
    expect(explainCalls()).toEqual([])
    expect(a).toMatch(/Which stock/)
  })
})

describe('screener.explain: the member\'s answer (pure, from the computed facts only)', () => {
  const NAME = 'your last screen'
  it('a miss: each failing condition with the value, the threshold and how far short, in rounded trader units', () => {
    const a = explainAnswer(envOf({}), { name: NAME })
    expect(a.text).toContain('ZQAB is not in the results of your last screen: it misses 2 of 3 conditions.')
    expect(a.text).toContain('ADR % is above 5%: ZQAB has 3.2%, short by 1.8 pts.')
    expect(a.text).toContain('Price is at least $10: ZQAB has $8.50, short by $1.50.')
    expect(a.text).toContain('Values as of the Oct 30, 2026 close (nightly Screener snapshot).')
    expect(a.table.columns.map(c => c.label)).toEqual(['Condition', 'ZQAB', 'Result', 'Margin'])
    expect(a.table.rows[2]).toEqual({ condition: 'Market Cap is at least $2B', value: '$5.04B', result: 'Pass', margin: 'clears by $3.04B' })
    expect(a.text).not.toContain('987654')
  })

  // AUDIT K1 (A): an unchecked top-N rank cut (top_n_checked: false) leaves membership unknown — never "is in the results"
  it('in with an unchecked top-N cut: passes every checked condition, whether it made the cut isn\'t known; the note is kept', () => {
    const a = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS], top_n: 25 }), { name: '“ZQ Momentum”' })
    expect(a.text).not.toContain('is in the results')
    expect(a.text).toMatch(/^ZQAB passes every condition of “ZQ Momentum” that UCT could check \(1 condition\), but whether it made the screen's top 25 by rank wasn't checked, so it isn't known whether the screen's results include ZQAB\./)
    expect(a.text).toContain('the screen also keeps only its top 25 by rank; where ZQAB places in that rank was not checked')
  })

  it('K1 (A): a top-N cut the server DID check (top_n_checked: true) keeps the plain "in the results" headline', () => {
    const a = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS], top_n: 25, top_n_checked: true }), { name: '“ZQ Momentum”' })
    expect(a.text.split('\n')[0]).toBe('ZQAB is in the results of “ZQ Momentum”: it passes all 1 condition.')
    expect(a.text).not.toContain("isn't known")
  })

  // AUDIT K1 (B): 'out' with nothing failed rests only on conditions UCT couldn't confirm — never "misses 0" or "passes every"
  it.each([[null], [25]])('K1 (B): out with no failed condition (top_n %s): says which conditions UCT couldn\'t confirm it against', (topN) => {
    const unknown = cond({ key: 'days_to_earnings', label: 'Days to Earnings', unit: null, op: 'gt', text: 'Days to Earnings is above 5', min: 5, value: null, missing: true, result: 'unknown', margin: null })
    const a = explainAnswer(envOf({ verdict: 'out', passed: 1, failed: 0, unknown: 1, conditions: [CAP_PASS, unknown], top_n: topN }), { name: NAME })
    expect(a.text).not.toMatch(/misses 0/)
    expect(a.text).not.toMatch(/passes every condition/i)
    expect(a.text.split('\n')[0]).toBe('ZQAB is not in the results of your last screen: UCT couldn\'t confirm it against Days to Earnings is above 5.')
  })

  it('K1: "in" with an unchecked latest-session measure: passes what could be checked, membership unknown — never "is in the results"', () => {
    const a = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS], top_n: 25 }), { name: '“ZQ Momentum”', unchecked: [SESS] })
    expect(a.text).not.toContain('is in the results')
    // both unknowns (the latest-session measure AND the top-N cut): ONE combined headline
    expect(a.text).toMatch(/^ZQAB passes every condition of “ZQ Momentum” that UCT could check \(1 condition\), but 1 latest-session condition was not checked, and whether it made the screen's top 25 by rank wasn't checked, so it isn't known whether the screen's results include ZQAB\.\n/)
    expect(a.text.match(/isn't known/g)).toHaveLength(1)
    expect(a.text).toContain('the screen also keeps only its top 25 by rank; where ZQAB places in that rank was not checked')   // the top_n note: unchanged
    const two = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS] }), { name: NAME, unchecked: [SESS, 'Session RVOL (latest session) is above 2'] })
    expect(two.text).toMatch(/2 latest-session conditions were not checked, so it isn't known whether/)
    expect(two.text).not.toContain('is in the results')
  })

  it('K1: "in" with nothing unchecked keeps its wording exactly', () => {
    const a = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 1, failed: 0, conditions: [CAP_PASS] }), { name: '“ZQ Momentum”', unchecked: [] })
    expect(a.text.split('\n')[0]).toBe('ZQAB is in the results of “ZQ Momentum”: it passes all 1 condition.')
  })

  it('a blank value, a kept unknown and an unchecked condition are each said in words, never as 0', () => {
    const blank = cond({ key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gt', text: 'ADR % is above 5%', min: 5, value: null, missing: true, result: 'fail', margin: null })
    const kept = cond({ key: 'days_to_earnings', label: 'Days to Earnings', unit: null, op: 'gt', text: 'Days to Earnings is above 5', min: 5, value: null, missing: true, kept_unknown: true, result: 'pass', margin: null })
    const a = explainAnswer(envOf({ verdict: 'out', passed: 1, failed: 1, conditions: [blank, kept] }), { name: NAME, unchecked: ['Session $ Volume (latest session) is at least $10M'] })
    expect(a.text).toContain('ADR % is above 5%: ZQAB has no value for it, so it can\'t pass.')
    expect(a.table.rows[1]).toMatchObject({ value: 'no known date', result: 'Pass (kept)' })
    expect(a.text).toContain('1 condition of this screen couldn\'t be checked here')
    expect(a.text).not.toMatch(/\b0(?:\.0+)?%/)
  })

  it('not held, left out, and a failed read: fixed words, no envelope note', () => {
    expect(explainAnswer(envOf({ verdict: 'not_in_screener', conditions: [] }), { name: NAME }).text).toMatch(/^UCT's Screener holds no row for ZQAB/)
    expect(explainAnswer(envOf({ verdict: 'left_out', left_out: 'stale' }), { name: NAME }).text).toMatch(/left out of every screen: its price history stopped updating/)
    const r = explainAnswer({ status: 'refused', data: null, notes: [NOTE] }, { name: NAME })
    expect(r).not.toContain('987654')
    expect(r).toMatch(/couldn't check ZQAB|couldn't check that stock/)
    // a non-ok envelope is never read for figures, even if it carries data
    const u = explainAnswer(envOf({}, { status: 'unavailable' }), { name: NAME, symbol: 'ZQAB' })
    expect(u).toMatch(/^I couldn't check ZQAB against your last screen: the Screener couldn't answer just now\. Nothing is stated\.$/)
  })

  it('a value exactly on the line, room inside a range and a field ahead of another are worded by sign', () => {
    const at = cond({ key: 'adr_pct', label: 'ADR %', unit: '%', op: 'gte', text: 'ADR % is at least 5%', min: 5, value: 5, result: 'pass', margin: 0 })
    const band = cond({ key: 'price', label: 'Price', unit: '$', op: 'between', text: 'Price is between $10 and $60', min: 10, max: 60, value: 50, result: 'pass', margin: 10 })
    const out = cond({ key: 'price', label: 'Price', unit: '$', op: 'between', text: 'Price is between $10 and $60', min: 10, max: 60, value: 120, result: 'fail', margin: -60 })
    const ahead = cond({ key: 'chg_pct_1m', label: '1M %', unit: '%', op: 'gt_col', text: '1M % is above 1W %', other: 'chg_pct_1w', other_label: '1W %', other_value: 2, value: 6, result: 'pass', margin: 4 })
    const rows = explainAnswer(envOf({ verdict: 'in', in_results: true, passed: 4, failed: 0, conditions: [at, band, out, ahead] }), { name: NAME }).table.rows
    expect(rows.map(r => r.margin)).toEqual(['exactly at the line', '$10.00 inside the range', '$60.00 outside the range', 'ahead by 4 pts'])
  })

  it('AUDIT-2 J9: a value that is null but not flagged missing (e.g. an arithmetic condition) reads "no value", never "null"', () => {
    const arith = cond({ kind: 'filter', key: 'arith', label: 'arith', unit: null, op: 'gt', text: 'A custom formula is above 1', min: 1, value: null, missing: false, result: 'fail', margin: null })
    const a = explainAnswer(envOf({ verdict: 'out', passed: 0, failed: 1, conditions: [arith] }), { name: NAME })
    expect(a.table.rows[0].value).toBe('no value')
    expect(JSON.stringify(a)).not.toMatch(/\bnull\b|undefined/)
  })

  it('AUDIT-2 J13: a stale snapshot says so; a current one does not', () => {
    const STALE = 'This snapshot is more than one session old.'
    expect(explainAnswer(envOf({}, { stale: true }), { name: NAME }).text).toContain(STALE)
    expect(explainAnswer(envOf({}, { stale: false }), { name: NAME }).text).not.toContain(STALE)
  })

  it('never says live or now', () => {
    const a = explainAnswer(envOf({}), { name: NAME })
    expect(a.text).not.toMatch(/\b(?:right now|real[- ]time|currently)\b/i)
  })
})

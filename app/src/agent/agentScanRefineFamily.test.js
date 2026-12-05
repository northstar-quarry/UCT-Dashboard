// REFINE MY LAST SCAN — a refinement that names a field already constrained REPLACES that condition (owner priority:
// conversational refinement). The family the rule must hold over includes the ONE-CLOCK swap: with a latest-session measure
// in the screen, a Price condition is checked on the session close (settleClock: price → close_1d), so "price over 50"
// after "… price over 20 and dollar volume over $10M" used to ADD close_1d > 50 beside the stored close_1d > 20 (two
// conditions on one quantity — a later "price under 10" could match nothing). Fixed in the spec-merge layer
// (composeRefine's field family), not with phrases.
// GENERATED: refinement kinds (add, tighten, loosen, replace) × fields × with / without a latest-session measure. Each
// case is labelled with a member phrasing; what runs is the plan the model writes for it (screener.run mode refine).
// The oracle is the rule, written here: every condition on the named field's family is replaced by the new one, every
// other condition kept. ("remove" is #3786's `remove` arg — not on master; its family case is pinned there.) Made-up values.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability } from './capabilities'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, loadSaved, lastScreenNow } from './capabilities/screener'

registerBuiltins()
const R = (key, label, unit = '%') => ({ key, label, type: 'range', unit })
const META = { fields: [R('price', 'Price', '$'), R('adr_pct', 'ADR %'), R('chg_pct_1m', 'Change 1M'), R('chg_pct_1d', 'Change 1D'), R('rsi14', 'RSI 14', '')] }
const ROWS = ['AAA', 'BBB', 'CCC'].map((t, i) => ({ ticker: t, price: 20 + 30 * i, adr_pct: 4 + i, chg_pct_1m: 10 * i, rsi14: 50 + i }))
beforeEach(async () => {
  _resetScreenerCache()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/saved-screens') return json({ saved: [{ id: 41, name: 'ZQ Base', spec: { filters: [{ key: 'price', op: 'gt', min: 20 }, { key: 'adr_pct', op: 'gt', min: 4 }] } }], starters: [] })
    if (url === '/api/screener/scan' || url === '/api/screener/count') return json({ total: ROWS.length, count: ROWS.length, rows: ROWS.slice(0, body?.page_size || 50), snapshot_date: '2026-12-03' })
    if (url === '/api/agent/session-stats') return json({ session: '2026-12-03', rows: Object.fromEntries(ROWS.map(r => [r.ticker, { dollar_volume: 2e7, volume: 1e6, close: r.price }])) })
    return json({})
  })
  await loadMeta()
})
afterEach(() => { vi.restoreAllMocks() })

const C = (field, op, value) => ({ field, op, value, max: null, values: null })   // the model's shape: the number in `value`
const run = (filters, mode = 'new', base = null) => getCapability('screener.run').answer(null, { filters, sort_field: null, sort_dir: null, mode, show: null, as: null, within: null, logic: null, rank: null, base, date: null })
// one quantity: the conditions the screen holds on a field, wherever the one-clock swap put them
const FAMILY = { price: ['price', 'close_1d'] }
const on = (spec, field) => [...(spec.filters || []), ...(spec.post || [])].filter(f => (FAMILY[field] || [field]).includes(f.key))
const bound = (f) => (f.min != null ? ['>', f.min] : ['<', f.max])

const START = [C('price', 'gt', 20), C('adr_pct', 'gt', 4), C('chg_pct_1m', 'gt', 10)]
const KINDS = {
  tighten: { price: [C('price', 'gt', 50), 'make it price over 50'], adr_pct: [C('adr_pct', 'gt', 6), 'tighten ADR to over 6%'], chg_pct_1m: [C('chg_pct_1m', 'gt', 25), 'only the ones up more than 25% this month'] },
  loosen: { price: [C('price', 'gt', 5), 'loosen price to over $5'], adr_pct: [C('adr_pct', 'gt', 3), 'let ADR go down to 3%'], chg_pct_1m: [C('chg_pct_1m', 'gt', 0), 'any positive month is fine'] },
  replace: { price: [C('price', 'lt', 100), 'price under $100 instead'], adr_pct: [C('adr_pct', 'lt', 8), 'ADR under 8% instead'], chg_pct_1m: [C('chg_pct_1m', 'lt', 30), 'switch to under 30% for the month'] },
}
const MEASURE = C('dollar_volume_1d', 'gt', 1e7)
const cases = []
for (const [kind, byField] of Object.entries(KINDS)) for (const [field, [cond, say]] of Object.entries(byField)) for (const withMeasure of [false, true]) cases.push([`${kind} ${field}${withMeasure ? ' (with a latest-session measure)' : ''}: “${say}”`, field, cond, withMeasure])

describe('refine: a field already constrained is REPLACED, across fields and the one-clock family', () => {
  it.each(cases)('%s', async (_l, field, cond, withMeasure) => {
    await run([...START, ...(withMeasure ? [MEASURE] : [])])
    const before = lastScreenNow().spec
    expect(on(before, field)).toHaveLength(1)
    await run([cond], 'refine')
    const after = lastScreenNow().spec
    const now = on(after, field)
    expect(now, `${field}: one condition on it`).toHaveLength(1)
    expect(bound(now[0])).toEqual(cond.op === 'lt' ? ['<', cond.value] : ['>', cond.value])
    for (const other of ['price', 'adr_pct', 'chg_pct_1m'].filter(k => k !== field)) expect(on(after, other), `${other} kept`).toEqual(on(before, other))
    if (withMeasure) expect((after.post || []).filter(f => f.key === 'dollar_volume_1d')).toHaveLength(1)
  })
  it.each([[false], [true]])('add (a field not yet constrained) keeps every condition and adds one (measure %s)', async (withMeasure) => {
    await run([...START, ...(withMeasure ? [MEASURE] : [])])
    const before = lastScreenNow().spec
    await run([C('rsi14', 'gt', 60)], 'refine')
    const after = lastScreenNow().spec
    expect(on(after, 'rsi14')).toEqual([{ key: 'rsi14', op: 'gt', min: 60 }])
    for (const k of ['price', 'adr_pct', 'chg_pct_1m']) expect(on(after, k)).toEqual(on(before, k))
  })
  // BEHAVIOUR CHANGE (stated in the PR): an EXPLICIT "Close (latest session) > X" is the same quantity as Price under
  // one clock, so a later "price over Y" replaces it too — one condition on the quantity, never two side by side
  it('an explicit Close (latest session) condition is replaced by a later "price over 50" (one quantity)', async () => {
    await run([C('close_1d', 'gt', 20), MEASURE, C('adr_pct', 'gt', 4)])
    expect(on(lastScreenNow().spec, 'price').map(f => [f.key, ...bound(f)])).toEqual([['close_1d', '>', 20]])
    await run([C('price', 'gt', 50)], 'refine')
    expect(on(lastScreenNow().spec, 'price').map(bound)).toEqual([['>', 50]])
    expect(on(lastScreenNow().spec, 'adr_pct')).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }])
  })
  it('and the other way round: "close (latest session) under 100" replaces a Price condition', async () => {
    await run([...START, MEASURE])
    await run([C('close_1d', 'lt', 100)], 'refine')
    expect(on(lastScreenNow().spec, 'price').map(bound)).toEqual([['<', 100]])
  })
  // AUDIT R4/R5 (#3986): the TRUE reverse direction — the last screen holds Price as a plain filter (no measure, nothing
  // swapped yet) and the refinement names the session close itself. Only the measure → field half of clockFamily, matched
  // on the POST side of composeRefine's `mine`, removes the Price filter; without it settleClock swaps Price onto
  // close_1d beside the new close_1d condition (two conditions on one quantity).
  it('reverse: a plain Price filter (no measure) is replaced by an explicit "close (latest session) over 30"', async () => {
    await run(START)
    expect(on(lastScreenNow().spec, 'price').map(f => [f.key, ...bound(f)])).toEqual([['price', '>', 20]])
    await run([C('close_1d', 'gt', 30)], 'refine')
    expect(on(lastScreenNow().spec, 'price').map(f => [f.key, ...bound(f)])).toEqual([['close_1d', '>', 30]])
    expect(on(lastScreenNow().spec, 'adr_pct')).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }])
  })
  // AUDIT R1 (#3986): the BASE-SCREEN path (a saved screen composed by `base`) passes the same family. A saved screen
  // never stores a latest-session measure (savedScreens.storable keeps filters/sort/view/columns/rank/logic; buildSpec
  // reads its post as []), so the reachable same-quantity case on this path is the reverse one: the saved Price filter
  // and an explicit session-close condition in the same request.
  it('base screen: "run ZQ Base with close (latest session) over 50" leaves ONE condition on the quantity', async () => {
    await loadSaved()
    await run([C('close_1d', 'gt', 50)], 'new', '41')
    expect(on(lastScreenNow().spec, 'price').map(f => [f.key, ...bound(f)])).toEqual([['close_1d', '>', 50]])
    expect(on(lastScreenNow().spec, 'adr_pct')).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }])
  })
  it('the measure added AFTER a Price condition: Price moves onto the session clock once, never twice', async () => {
    await run(START)
    await run([MEASURE], 'refine')
    expect(on(lastScreenNow().spec, 'price')).toHaveLength(1)
    await run([C('price', 'gt', 50)], 'refine')
    expect(on(lastScreenNow().spec, 'price').map(bound)).toEqual([['>', 50]])
  })
})

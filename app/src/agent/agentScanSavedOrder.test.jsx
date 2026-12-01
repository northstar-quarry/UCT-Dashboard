// H-b: "run my Leaders screen, ranked by price" sends the order WITH the saved screen, so the Screener orders every
// match before the row cap (server rail: tests/test_uct_agent_scan_saved_order.py). Before the fix runSaved had no
// order at all: the rows came back in the saved order, cut to the shown count, and a "top N by price" could only be a
// ranking of that truncated page. One scan per turn either way (the gateway's budget, enforced by the fake below).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, normalizeArgs } from './capabilities'
import { RATINGS_REFUSAL, FLOW_REFUSAL } from './capabilities/scanHidden'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta } from './capabilities/screener'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { turnStart, turnEnd, _resetTurns } from './trace'

registerBuiltins()
const META = { fields: [
  { key: 'chg_pct_3m', label: '3M %', type: 'range', unit: '%' },
  { key: 'price', label: 'Price', type: 'range', unit: '$' },
] }
const SAVED = { saved: [{ id: 7, name: 'Leaders', spec: { filters: [{ key: 'chg_pct_3m', op: 'gte', min: 80 }], sort: { key: 'chg_pct_3m', dir: 'desc' } } }],
  starters: [{ id: 'starter_uct_50', name: 'UCT 50', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }] } }] }
const envelope = (kind, params, over = {}) => ({
  contract: 'MD-1.0', kind, params_echo: params, status: 'ok', freshness: 'periodic', as_of: '2026-10-30T20:00:00Z',
  fetched_at: '2026-11-01T15:00:00Z', delay_s: null, stale: false, source: 'uct-screener',
  coverage: { evaluated: 3600, answered: 3600, dropped: 0, not_computable: 0 }, provider_calls: 0, notes: [], data: null, ...over,
})

let calls, gateway, scansByTurn
function serve() {
  calls = []; scansByTurn = new Map()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([String(url), body])
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') return json({ stream: false, nl1: false, data: gateway, scan: gateway, data_kinds: ['screen.run', 'screen.count', 'screen.saved'] })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') return json({ total: 120, rows: [{ ticker: 'HIGH', price: 900, chg_pct_3m: 85 }], snapshot_date: '2026-10-31', snapshot: {} })
    if (url === '/api/agent/data') {
      const { kind, params, turn_id: turn } = body
      const n = scansByTurn.get(turn) || 0
      scansByTurn.set(turn, n + 1)
      if (n >= 1) return json(envelope(kind, params, { status: 'refused', freshness: 'unavailable', as_of: null, coverage: null, notes: ['this turn already ran 1 scan'] }))
      return json(envelope(kind, params, { data: { spec: {}, rows: [{ symbol: 'HIGH', price: 900, chg_pct_3m: 85 }], total_matches: 120, fields: [], excluded: [], origin: { source: 'saved', id: 7, name: 'Leaders' } } }))
    }
    return json({})
  })
}
async function setup(on) { gateway = on; serve(); _resetScreenerCache(); _resetAgentConfig(); _resetTurns(); await loadAgentConfig(); await loadMeta() }
afterEach(() => { _resetTurns(); vi.restoreAllMocks() })
async function inTurn(fn) { turnStart('send'); try { return await fn() } finally { turnEnd() } }
const runSaved = (args) => inTurn(() => getCapability('screener.runSaved').answer(null, { screen: '7', show: 4, as: null, ...args }, null, { surface: 'charts' }))
const dataCalls = () => calls.filter(c => c[0] === '/api/agent/data')
const routeScans = () => calls.filter(c => c[0] === '/api/screener/scan')

describe('H-b: an order asked for on a saved screen is applied by the Screener over every match', () => {
  beforeEach(() => setup(true))

  it('REPRO (gateway): ONE screen.run carries the saved id AND the order; the answer says the order', async () => {
    const a = await runSaved({ sort_field: 'price', sort_dir: 'desc' })
    expect(dataCalls()).toHaveLength(1)                                     // one scan: the turn's budget
    expect(dataCalls()[0][1].params).toEqual({ saved_id: 7, limit: 4, sort: { key: 'price', dir: 'desc' } })
    expect(a.text).toMatch(/Leaders: 120 stocks match/)
    expect(a.text).toMatch(/Showing the first 1 by Price \(highest first\)/)
    expect(a.link.href).not.toMatch(/savedScreen=7/)                         // the saved link would show the saved order
  })

  it('no order asked: exactly the saved screen by id, as before', async () => {
    await runSaved({})
    expect(dataCalls()[0][1].params).toEqual({ saved_id: 7, limit: 4 })
  })

  it('a hidden field is refused with the F-16 sentence, and nothing runs', async () => {
    const a = await runSaved({ sort_field: 'rs_rank', sort_dir: 'desc' })
    expect(String(a)).toMatch(/^I didn't run “Leaders”:/)
    expect(dataCalls()).toEqual([])
  })

  it('F-16 through savedOrder: a hidden sort_field is refused with the F-16 sentence on every path, and nothing runs', async () => {
    // the twin of the server's saved_id refusal (tests/test_uct_agent_scan_saved_order.py): the same sentence, before any read
    expect(String(await runSaved({ sort_field: 'rs_rank', sort_dir: 'desc' }))).toBe(`I didn't run “Leaders”: ${RATINGS_REFUSAL}.`)
    expect(String(await runSaved({ sort_field: 'dp_notional_1d', sort_dir: 'desc' }))).toBe(`I didn't run “Leaders”: ${FLOW_REFUSAL}.`)
    // the producer (a later op uses the stocks): refused with the same sentence
    await expect(inTurn(() => getCapability('screener.runSaved').produce({ screen: '7', show: 4, as: 'x', sort_field: 'rs_rank', sort_dir: 'desc' }))).rejects.toThrow(RATINGS_REFUSAL)
    // the one alias the model was seen to send (nested {sort:{field,dir}}) reaches the same refusal
    const { args } = normalizeArgs('screener.runSaved', { screen: '7', show: 4, as: null, sort: { field: 'rs_rank', dir: 'descending' } })
    expect(args).toMatchObject({ sort_field: 'rs_rank', sort_dir: 'desc' })
    expect(String(await runSaved({ sort_field: args.sort_field, sort_dir: args.sort_dir }))).toBe(`I didn't run “Leaders”: ${RATINGS_REFUSAL}.`)
    // a name that is NOT an alias any more is not mapped (it stays off-schema for shapeError, never guessed)
    expect(normalizeArgs('screener.runSaved', { screen: '7', show: 4, as: null, sort_by: 'price' }).args).toMatchObject({ sort_by: 'price' })
    expect(dataCalls()).toEqual([])
  })

  it('a starter (run by its spec) is ordered by the engine too', async () => {
    await runSaved({ screen: 'starter_uct_50', sort_field: 'chg_pct_3m', sort_dir: 'asc' })
    expect(dataCalls()[0][1].params.spec.sort).toEqual({ key: 'chg_pct_3m', dir: 'asc' })
  })
})

describe('H-b on the Screener route (gateway off) and as a producer for charts / watchlists', () => {
  beforeEach(() => setup(false))

  it('REPRO (route): the scan request carries the asked-for order', async () => {
    await runSaved({ sort_field: 'price', sort_dir: 'desc' })
    expect(routeScans()[0][1].sort).toEqual({ key: 'price', dir: 'desc' })
  })

  it('REPRO (producer): "open charts for the top 4 by price" hands on the engine\'s order over every match', async () => {
    const res = await getCapability('screener.runSaved').produce({ screen: '7', show: null, as: 'r', sort_field: 'price', sort_dir: 'desc' })
    expect(routeScans()[0][1].sort).toEqual({ key: 'price', dir: 'desc' })
    expect(routeScans()[0][1].page_size).toBeGreaterThan(50)                 // the full set, not a page of 50
    expect(res.count).toBe(120)
  })
})

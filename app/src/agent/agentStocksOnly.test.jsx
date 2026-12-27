// "Stocks" means stocks: a new screen asked for in those words leaves ETFs out, says so in its own conditions, and
// never overrides what the member said about funds, a refinement, or a server that has no Type field. No model, no network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability, buildContext } from './capabilities'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, stocksOnly } from './capabilities/screener'

vi.mock('./trace', async (orig) => ({ ...(await orig()), currentTurnId: () => 't-stocks' }))
registerBuiltins()
const FIELDS = [
  { key: 'price', label: 'Price', type: 'range', unit: '$' },
  { key: 'dollar_volume', label: 'Dollar Volume', type: 'range', unit: '$' },
]
const TYPE = { key: 'security_type', label: 'Type', type: 'enum' }
const NO_ETFS = { key: 'security_type', op: 'not_in', values: ['ETF'] }
let scans, fields
beforeEach(() => {
  _resetScreenerCache(); scans = []; fields = [...FIELDS, TYPE]
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json({ fields })
    if (url === '/api/screener/fields?options=1') return json({ options: { security_type: { values: ['Stock', 'ADR', 'ETF'], total: 3, with_value: 3 } } })
    if (url === '/api/screener/scan') { scans.push(JSON.parse(init.body)); return json({ total: 1, rows: [{ ticker: 'AAA', company: 'A', price: 12, chg_pct_1d: 1 }], snapshot_date: '2026-12-24' }) }
    return json({})
  })
})
afterEach(() => { vi.restoreAllMocks() })

const F = (field, op, value, extra = {}) => ({ field, op, value, max: null, values: null, ...extra })
const ask = async (message, args = {}) => {
  await loadMeta()
  buildContext({}, { surface: 'terminal', message })
  return getCapability('screener.run').answer(null, { filters: [F('price', 'lt', 50)], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, ...args }, null, { surface: 'terminal' })
}
const typeFilters = () => scans.at(-1).filters.filter(f => f.key === 'security_type')

describe('a screen of stocks', () => {
  it('leaves ETFs out, and the answer names the condition', async () => {
    const a = await ask('build a table of stocks under $50 with heavy volume')
    expect(typeFilters()).toEqual([NO_ETFS])
    expect(a.text).toMatch(/Type not: ETF/)
  })
  it('a request that mentions funds, or never says stocks, is run as asked', async () => {
    await ask('stocks and ETFs under $50')
    expect(typeFilters()).toEqual([])
    await ask('what trades under $50')
    expect(typeFilters()).toEqual([])
  })
  it("the member's own Type condition stands alone", async () => {
    await ask('stocks under $50 that are ADRs', { filters: [F('price', 'lt', 50), F('security_type', 'in', null, { values: ['ADR'] })] })
    expect(typeFilters()).toEqual([{ key: 'security_type', op: 'in', values: ['ADR'] }])
  })
  it('a refinement keeps the condition once', async () => {
    await ask('stocks under $50')
    await ask('only the stocks over 100M in dollar volume of those', { mode: 'refine', filters: [F('dollar_volume', 'gt', 1e8)] })
    expect(typeFilters()).toEqual([NO_ETFS])
  })
  it('a server without the Type field is asked as before', async () => {
    fields = FIELDS
    await ask('stocks under $50')
    expect(typeFilters()).toEqual([])
  })
  it('reads the words', () => {
    for (const s of ['stocks under $50', 'small companies near highs', 'Show me a stock with high ADR']) expect(stocksOnly(s)).toBe(true)
    for (const s of ['ETFs with heavy volume', 'stocks or ETFs up 5%', 'leveraged stocks funds', 'names above the 50-day', '', null]) expect(stocksOnly(s)).toBe(false)
  })
})

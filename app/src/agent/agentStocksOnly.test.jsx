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
  { key: 'sales_growth', label: 'Sales Growth', type: 'range', unit: '%' },
]
const TYPE = { key: 'security_type', label: 'Type', type: 'enum' }
const NO_ETFS = { key: 'security_type', op: 'not_in', values: ['ETF'] }
let scans, fields
beforeEach(() => {
  _resetScreenerCache(); scans = []; fields = [...FIELDS, TYPE]
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json({ fields })
    if (url === '/api/screener/fields?options=1') return json({ options: { security_type: { values: ['Stock', 'ADR', 'ETF'] } }   /* filters.preset_options, pinned in tests/test_uct_agent_scan_compose.py */ })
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
  it("a new request drops the last screen's conditions the model wrote back in, and says so", async () => {
    await ask('stocks under $50 with heavy volume', { filters: [F('price', 'lt', 50), F('dollar_volume', 'gte', 5e7)] })
    const a = await ask('find stocks with growing sales near their highs', { filters: [
      F('price', 'lt', 50), F('dollar_volume', 'gte', 5e7), F('security_type', 'not_in', null, { values: ['ETF'] }), F('sales_growth', 'gt', 0)] })
    expect(scans.at(-1).filters.map(f => f.key)).toEqual(['sales_growth', 'security_type'])
    expect(a.text).toMatch(/Your last screen's conditions were left out \(Price < \$50 · Dollar Volume ≥ \$50M/)
  })
  it('a condition the request says again is kept', async () => {
    await ask('stocks under $50 with heavy volume', { filters: [F('price', 'lt', 50), F('dollar_volume', 'gte', 5e7)] })
    await ask('stocks under $50 with growing sales and heavy volume', { filters: [F('price', 'lt', 50), F('dollar_volume', 'gte', 5e7), F('sales_growth', 'gt', 0)] })
    expect(scans.at(-1).filters.map(f => f.key)).toEqual(['price', 'dollar_volume', 'sales_growth', 'security_type'])
  })
  it('a yes / no condition is in the sentence, never a column of zeros', async () => {
    fields = [...FIELDS, TYPE, { key: 'is_etf', label: 'ETF', type: 'bool' }]
    const a = await ask('stocks under $50 with heavy volume', { filters: [F('price', 'lt', 50), F('is_etf', 'eq', 0), F('dollar_volume', 'gte', 5e7)] })
    expect(a.text).toMatch(/ETF: no/)
    expect(a.table.columns.map(x => x.key)).toEqual(['ticker', 'price', 'dollar_volume', 'chg_pct_1d'])
  })
  it('reads the words', () => {
    for (const s of ['stocks under $50', 'small companies near highs', 'Show me a stock with high ADR']) expect(stocksOnly(s)).toBe(true)
    for (const s of ['ETFs with heavy volume', 'stocks or ETFs up 5%', 'leveraged stocks funds', 'names above the 50-day', '', null]) expect(stocksOnly(s)).toBe(false)
  })
})

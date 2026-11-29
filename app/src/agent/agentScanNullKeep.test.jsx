// H-a: "exclude stocks with earnings this week" (days_to_earnings gt 5) keeps the stocks with NO known earnings
// date and says how many, on the Agent's Screener-route path (the gateway's screen.run does the same on the server:
// tests/test_uct_agent_scan_null_keep.py). Before the fix the flat bound went to the engine as is, and SQL dropped
// every blank row with nothing said. Inclusions ("reporting this week") are unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability } from './capabilities'
import * as screenerMod from './capabilities/screener'
import { keepPlan, isExclusion } from './capabilities/scanUnknowns'

registerBuiltins()
const FIELDS = [
  { key: 'days_to_earnings', label: 'Days to Earnings', type: 'range', unit: '', category: 'events' },
  { key: 'price', label: 'Price', type: 'range', unit: '$', category: 'descriptive' },
  { key: 'chg_pct_1d', label: 'Chg 1D', type: 'range', unit: '%', category: 'descriptive' },
]
const row = (ticker, dte) => ({ ticker, company: ticker, price: 50, chg_pct_1d: 0.5, days_to_earnings: dte })
// the engine's answer, by spec: 20 later reporters, 12 with no date; the `none` group keeps the 12
const LATER = Array.from({ length: 20 }, (_, i) => row(`L${i}`, 10 + i))
const NODATE = Array.from({ length: 12 }, (_, i) => row(`N${i}`, null))
const hasValueLeaf = (b) => (b.filters || []).some(f => f.key === 'days_to_earnings' && f.op === 'gte' && f.min <= -1e8)
const flatBound = (b) => (b.filters || []).some(f => f.key === 'days_to_earnings' && f.op === 'gt')
const keptGroup = (b) => JSON.stringify(b.logic || null).includes('"none"')

let scans, counts
function serve({ logic = true } = {}) {
  scans = []; counts = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json({ fields: FIELDS, logic_enabled: logic })
    if (url === '/api/screener/fields?options=1') return json({ options: {} })
    if (url === '/api/screener/saved-screens') return json({ saved: [], starters: [] })
    const b = init.body ? JSON.parse(init.body) : {}
    if (url === '/api/screener/scan') {
      scans.push(b)
      const rows = flatBound(b) ? LATER : keptGroup(b) ? [...NODATE, ...LATER] : [...LATER, ...NODATE]
      return json({ total: rows.length, rows: rows.slice(0, b.page_size || 50), snapshot_date: '2026-11-27' })
    }
    if (url === '/api/screener/count') {
      counts.push(b)
      return json({ count: hasValueLeaf(b) || flatBound(b) ? 20 : 32 })
    }
    return json({})
  })
}
beforeEach(() => { screenerMod._resetScreenerCache() })
afterEach(() => { vi.restoreAllMocks() })
const EXCLUDE = { filters: [{ field: 'days_to_earnings', op: 'gt', value: 5 }], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null }
const run = (args = EXCLUDE) => getCapability('screener.run').answer(null, args, null)

describe('H-a: an earnings exclusion keeps the stocks with no known date, and says so', () => {
  it('REPRO: the unknowns are kept (the engine runs the none group) and the answer counts them', async () => {
    serve()
    const a = await run()
    expect(scans[0].filters.some(f => f.key === 'days_to_earnings' && f.op === 'gt')).toBe(false)
    expect(scans[0].logic).toEqual({ none: [{ key: 'days_to_earnings', op: 'lte', max: 5 }] })
    expect(a.text).toMatch(/32 stocks match/)
    expect(a.text).toMatch(/12 stocks with no known earnings date were kept: the exclusion removes only stocks whose date is known\./)
  })

  it('grouped criteria off: the bound runs unchanged and the left-out unknowns are counted', async () => {
    serve({ logic: false })
    const a = await run()
    expect(scans[0].filters.some(f => f.key === 'days_to_earnings' && f.op === 'gt')).toBe(true)
    expect(scans[0].logic).toBeUndefined()
    expect(a.text).toMatch(/20 stocks match/)
    expect(a.text).toMatch(/12 stocks with no known earnings date were left out/)
  })

  it('an inclusion ("reporting within 5 days") is unchanged and says nothing about unknowns', async () => {
    serve()
    const a = await run({ ...EXCLUDE, filters: [{ field: 'days_to_earnings', op: 'between', value: 0, max: 5 }] })
    expect(scans[0].logic).toBeUndefined()
    expect(counts).toEqual([])
    expect(a.text).not.toMatch(/no known earnings date/)
  })

  it('the rule is pure: gte 0 is an inclusion, other fields are never touched, the input is not mutated', () => {
    expect(isExclusion({ key: 'days_to_earnings', op: 'gte', min: 0 })).toBe(false)
    expect(isExclusion({ key: 'days_to_earnings', op: 'gt', min: 0 })).toBe(true)
    expect(isExclusion({ key: 'price', op: 'gt', min: 5 })).toBe(false)
    const spec = { filters: [{ key: 'days_to_earnings', op: 'gte', min: 8 }], logic: { any: [{ key: 'price', op: 'gt', min: 1 }] } }
    const { spec: out, plan } = keepPlan(spec, true)
    expect(out.logic).toEqual({ all: [spec.logic, { none: [{ key: 'days_to_earnings', op: 'lt', max: 8 }] }] })
    expect(spec.filters).toHaveLength(1)
    expect(plan.mode).toBe('kept')
  })
})

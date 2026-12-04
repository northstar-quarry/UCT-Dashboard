// SC-7 — screener.runSaved `compare` as a PRODUCER, at Apply (resolveRefs calls produce): a screen wider than one request reads
// (FILL_MAX) is refused with its own count, never compared on its first pages — the refusal comes from produce itself, since
// the width is only known once the screen runs. Fetch mocked; made-up tickers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability } from './capabilities'
import { _resetScreenerCache, loadMeta, FILL_MAX } from './capabilities/screener'

registerBuiltins()
const SAVED = { saved: [{ id: 7, name: 'Wide Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }] } }, { id: 8, name: 'Narrow Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 100 }] } }], starters: [] }
let wideTotal
beforeEach(async () => {
  _resetScreenerCache(); wideTotal = 1500
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/screener/fields')) return json({ fields: [{ key: 'price', label: 'Price', type: 'range', unit: '$' }] })
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') {
      const b = JSON.parse(init.body)
      const wide = b.filters.some(f => f.min === 1)
      const total = wide ? wideTotal : 3
      const start = (b.page - 1) * b.page_size
      const rows = Array.from({ length: Math.max(0, Math.min(b.page_size, total - start)) }, (_, i) => ({ ticker: `ZQ${start + i}` }))
      return json({ total, rows, snapshot_date: '2026-10-07' })
    }
    return json({})
  })
  await loadMeta()
})
afterEach(() => vi.restoreAllMocks())
const produce = (args) => getCapability('screener.runSaved').produce({ show: null, as: 's1', ...args })

describe('compare as a producer, at Apply', () => {
  it('a screen wider than one request reads is refused with its count — never a partial set', async () => {
    await expect(produce({ screen: '7', compare: { screen: '8', keep: 'both' } })).rejects.toThrow(`“Wide Scan” matches 1,500 stocks — more than the ${FILL_MAX.toLocaleString()} I compare at once`)
  })
  it('the same when the SECOND screen is the wide one', async () => {
    await expect(produce({ screen: '8', compare: { screen: '7', keep: 'first_only' } })).rejects.toThrow('“Wide Scan” matches 1,500 stocks')
  })
  it('within the limit: the set, with its count and a summary line', async () => {
    wideTotal = 5
    const r = await produce({ screen: '7', compare: { screen: '8', keep: 'both' } })
    expect(r.symbols).toEqual(['ZQ0', 'ZQ1', 'ZQ2'])
    expect(r.count).toBe(3)
    expect(r.summary).toBe('In both “Wide Scan” and “Narrow Scan”: 3 stocks')
  })
})

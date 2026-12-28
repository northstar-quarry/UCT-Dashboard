// SC-7 — screener.runSaved `compare` as a PRODUCER, at Apply (resolveRefs calls produce): a screen wider than one request reads
// (FILL_MAX) is refused with its own count, never compared on its first pages — the refusal comes from produce itself, since
// the width is only known once the screen runs. Fetch mocked; made-up tickers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, shapeError } from './capabilities'
import { _resetScreenerCache, loadMeta, loadSaved, FILL_MAX } from './capabilities/screener'

registerBuiltins()
const SAVED = { saved: [{ id: 7, name: 'Wide Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }] } }, { id: 8, name: 'Narrow Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 100 }] } }], starters: [] }
let wideTotal, fault
beforeEach(async () => {
  _resetScreenerCache(); wideTotal = 1500; fault = null
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/screener/fields')) return json({ fields: [{ key: 'price', label: 'Price', type: 'range', unit: '$' }] })
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') {
      const b = JSON.parse(init.body)
      const wide = b.filters.some(f => f.min === 1)
      const total = wide ? wideTotal : 3
      const start = (b.page - 1) * b.page_size
      let rows = Array.from({ length: Math.max(0, Math.min(b.page_size, total - start)) }, (_, i) => ({ ticker: `ZQ${start + i}` }))
      // AUDIT-2 #3898 BLOCKER faults on the WIDE screen's second page: it comes back short, repeats a row of page 1, or has a blank ticker
      if (wide && b.page === 2 && fault === 'short') rows = rows.slice(0, -1)
      if (wide && b.page === 2 && fault === 'duplicate') rows = [{ ticker: 'ZQ0' }, ...rows.slice(1)]
      if (wide && b.page === 2 && fault === 'blank') rows = [{ ticker: '' }, ...rows.slice(1)]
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
    expect(r.summary).toBe('In both “Wide Scan” and “Narrow Scan”: 3 stocks, in “Wide Scan”’s order: ordered by market cap, largest first (no other order was asked for)')    // B3: + whose order
  })
  it('AUDIT-2 F7: a screen of more than 50 and up to FILL_MAX (here 600, two pages) is compared IN FULL', async () => {
    wideTotal = 600
    const only = await produce({ screen: '7', compare: { screen: '8', keep: 'first_only' } })
    expect(only.count).toBe(597)                                       // every wide name but the 3 the narrow one also holds
    expect(only.symbols.at(-1)).toBe('ZQ599')
    const both = await produce({ screen: '7', compare: { screen: '8', keep: 'both' } })
    expect(both.symbols).toEqual(['ZQ0', 'ZQ1', 'ZQ2'])
  })
})

describe('AUDIT-2 F8: a runSaved plan WITHOUT compare, and the fast path, run the one screen exactly as before', () => {
  const scans = () => globalThis.fetch.mock.calls.filter(([u]) => u === '/api/screener/scan')
  it('a plan written before compare existed (no `compare` key) still validates, and answers the one screen', async () => {
    const cap = getCapability('screener.runSaved')
    const args = { screen: '8', show: null, as: null }
    expect(shapeError('screener.runSaved', args)).toBeNull()
    const a = (await cap.answer(null, args)).text
    expect(a).toMatch(/Narrow Scan: 3 stocks match/)
    expect(a).not.toMatch(/In both|compare/i)
    expect(scans().length).toBe(1)
  })
  it('the fast path ("run my Narrow Scan screen") claims it with no compare, and it runs the one screen', async () => {
    const cap = getCapability('screener.runSaved')
    await loadSaved({ force: true })
    const args = cap.fast({ raw: 'run my Narrow Scan screen' })
    expect(args).toEqual({ screen: '8', show: null, as: null })
    expect(shapeError('screener.runSaved', args)).toBeNull()
    expect((await cap.answer(null, args)).text).toMatch(/Narrow Scan: 3 stocks match/)
    expect(scans().length).toBe(1)
    // and as a producer: the one screen's own set
    expect((await produce({ screen: '8' })).symbols).toEqual(['ZQ0', 'ZQ1', 'ZQ2'])
  })
})

describe('AUDIT-2 #3898 BLOCKER: a screen read back incomplete is never compared as if complete', () => {
  const INCOMPLETE = '“Wide Scan”’s results came back incomplete'
  it.each(['short', 'duplicate', 'blank'])('a %s page: refused with try-again wording (producer)', async (f) => {
    wideTotal = 600; fault = f
    await expect(produce({ screen: '7', compare: { screen: '8', keep: 'first_only' } })).rejects.toThrow(INCOMPLETE)
    await expect(produce({ screen: '7', compare: { screen: '8', keep: 'first_only' } })).rejects.toThrow('try again')
  })
  it.each(['short', 'duplicate', 'blank'])('a %s page: refused when answered too, never "every stock … is also in …"', async (f) => {
    wideTotal = 600; fault = f
    const a = await getCapability('screener.runSaved').answer(null, { screen: '8', show: null, as: null, compare: { screen: '7', keep: 'first_only' } })
    expect(a).toMatch(/^I didn't compare them: “Wide Scan”’s results came back incomplete/)
    expect(a).not.toMatch(/is also in/)
  })
})

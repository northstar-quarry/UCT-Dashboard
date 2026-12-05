// "Run my last scan (for Nov 20)" (owner live test 2026-12-05): the model may plan screener.runSaved with screen =
// "lastScreen" — the context's own reference to the conversation's last screen (screener context `lastScreen.ref`, the
// registered output source). It was looked up as a saved screen's NAME and answered "I couldn't find that saved screen".
// The reference is resolved STRUCTURALLY: runSaved on the last-screen ref runs the last screen (today, or as of the day
// named), exactly as screener.run refines it with nothing changed. Generated over the ref's spellings × today / a past
// day × each of runSaved's entry points. Made-up values.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability } from './capabilities'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, loadSaved, lastScreenNow } from './capabilities/screener'

registerBuiltins()
const META = { fields: [
  { key: 'price', label: 'Price', type: 'range', unit: '$' }, { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' },
  { key: 'chg_pct_1d', label: 'Change 1D', type: 'range', unit: '%' },
] }
const SAVED = { saved: [{ id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }] } }], starters: [] }
const RESULT = (day) => ({ requested: day, session: day, entry_rule: 'next_session_close', rows: [{ ticker: 'AAA', close: 10 }], total: 1, notes: [], source: 'nightly' })
let calls
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-04T20:00:00Z'), toFake: ['Date'] })
  _resetScreenerCache()
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([init.method || 'GET', String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') return json({ total: 2, rows: [{ ticker: 'AAA', price: 12, adr_pct: 5 }, { ticker: 'BBB', price: 20, adr_pct: 6 }], snapshot_date: '2026-12-03' })
    if (url === '/api/screener/asof') return json({ state: 'done', result: RESULT(body.date) })
    return json({})
  })
  await loadMeta()
  await loadSaved({ force: true })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const run = (args) => getCapability('screener.run').answer(null, { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, date: null, ...args })
const cap = () => getCapability('screener.runSaved')
const text = (a) => (typeof a === 'string' ? a : a?.text || '')
const ADR = { field: 'adr_pct', op: 'gt', value: 4, max: null, values: null }
const lastScan = async () => { await run({ filters: [ADR] }); expect(lastScreenNow()?.spec?.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }]) }
const scans = () => calls.filter(c => c[1] === '/api/screener/scan').map(c => c[2])
const asofs = () => calls.filter(c => c[1] === '/api/screener/asof').map(c => c[2])

const REFS = ['lastScreen', ' lastScreen ']
const DAYS = [null, 'nov 20', 'as of Nov 20, 2026']
const cases = REFS.flatMap(ref => DAYS.map(date => [JSON.stringify(ref), date, ref]))

describe('runSaved on the last-screen reference runs the last screen (never a saved-screen name lookup)', () => {
  it.each(cases)('screen=%s date=%s: answered from the last screen', async (_l, date, ref) => {
    await lastScan()
    const before = { scans: scans().length, asofs: asofs().length }
    const a = await cap().answer(null, { screen: ref, show: null, as: null, compare: null, date })
    expect(text(a)).not.toMatch(/couldn't find/i)
    if (date == null) {
      expect(scans().length).toBe(before.scans + 1)
      expect(scans().at(-1).filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }])          // the last screen, unchanged
    } else {
      expect(asofs().length).toBe(before.asofs + 1)
      expect(asofs().at(-1).spec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 4 }])
      expect(asofs().at(-1).date).toBe('2026-11-20')
    }
  })
  it.each(cases)('screen=%s date=%s: as a producer (validate, card, produce) — the last screen', async (_l, date, ref) => {
    await lastScan()
    const args = { screen: ref, show: null, as: 's1', compare: null, date }
    expect(cap().validateProduce(args)).toBeNull()
    expect(cap().describeProduce(args)).toMatch(/ADR % > 4%/)
    const out = await cap().produce(args)
    expect(out.symbols.length).toBeGreaterThan(0)
  })
  it('no last screen in this conversation: the sentence asks for one (never "couldn\'t find that saved screen")', async () => {
    const a = await cap().answer(null, { screen: 'lastScreen', show: null, as: null, compare: null, date: null })
    expect(text(a)).toMatch(/Run one first/)
    expect(scans()).toEqual([])
  })
  it('control: a saved screen NAMED like the ref is not shadowed — a real id or name still resolves as before', async () => {
    const a = await cap().answer(null, { screen: '7', show: null, as: null, compare: null, date: null })
    expect(text(a)).toMatch(/Momentum Scan/)
  })
})

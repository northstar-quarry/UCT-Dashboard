// S-A (owner live test 2026-12-05: "the table doesn't show what I screened on"): THE COLUMNS ARE THE SCREEN'S OWN
// CONDITIONS — one order (screener.conditionColumns) for the answer table, the columns asked of the engine / gateway, and
// the columns a screen the Agent saves stores. Before: Symbol, Price, the FIRST THREE condition fields, Chg 1D (a fourth
// condition — ADR after three moving-average distances — was never shown), and a saved screen opened in Overview.
// RAIL, generated over the shapes a condition takes: every non-hidden, non-list field a screen filters / groups / ranks /
// sorts on is a column of the answer table, in the member's order, before Price and Chg 1D. Made-up values.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getCapability } from './capabilities'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta, conditionColumns, engineColumns, registerScreenMeasures } from './capabilities/screener'
import { storable } from './capabilities/savedScreens'

registerBuiltins()
const R = (key, label, unit = '%') => ({ key, label, type: 'range', unit })
const META = { fields: [
  R('price', 'Price', '$'), R('chg_pct_1d', 'Change 1D'), R('adr_pct', 'ADR %'), R('pct_vs_ema21', 'EMA21 Distance'),
  R('pct_vs_sma50', 'SMA50 Distance'), R('pct_vs_sma200', 'SMA200 Distance'), R('pct_vs_ema10', 'EMA10 Distance'),
  R('chg_pct_1m', 'Change 1M'), R('chg_pct_3m', 'Change 3M'), R('market_cap', 'Market Cap', '$'), R('rsi14', 'RSI 14', ''),
  { key: 'sector', label: 'Sector', type: 'list' }, R('rs_rank', 'RS Rank', ''),
] }
let calls, scanBody
beforeEach(async () => {
  _resetScreenerCache()
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([init.method || 'GET', String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json(META)
    if (url === '/api/screener/scan') {
      scanBody = body
      const row = Object.fromEntries((body.columns || []).map((c, i) => [c, i + 1]))
      return json({ total: 2, rows: [{ ...row, ticker: 'AAA', company: 'A Co' }, { ...row, ticker: 'BBB', company: 'B Co' }], snapshot_date: '2026-10-05' })
    }
    if (url === '/api/agent/record') return json({ conversationId: 'ac_1' })
    return json({})
  })
  await loadMeta()
})
afterEach(() => { vi.restoreAllMocks() })

const F = (key, op, min) => ({ key, op, min })
const run = (args) => getCapability('screener.run').answer(null, { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, date: null, ...args })
const M = (field, op, value) => ({ field, op, value, max: null, values: null })

// the shapes a condition takes → the columns it must bring, in order
const SHAPES = [
  ['four conditions (the slice-3 cap dropped the fourth)', { filters: [F('pct_vs_ema21', 'gt', 0), F('pct_vs_sma50', 'gt', 0), F('pct_vs_sma200', 'gt', 0), F('adr_pct', 'gt', 4)] },
    ['pct_vs_ema21', 'pct_vs_sma50', 'pct_vs_sma200', 'adr_pct', 'price', 'chg_pct_1d']],
  ['a price condition keeps its place', { filters: [F('adr_pct', 'gt', 4), F('price', 'gt', 10)] }, ['adr_pct', 'price', 'chg_pct_1d']],
  ['field-to-field: both sides (the measured values)', { filters: [{ key: 'chg_pct_3m', op: 'gt_col', other: 'chg_pct_1m' }] }, ['chg_pct_3m', 'chg_pct_1m', 'price', 'chg_pct_1d']],
  ['a group\'s leaves', { filters: [], logic: { any: [F('rsi14', 'gt', 60), F('adr_pct', 'gt', 5)] } }, ['rsi14', 'adr_pct', 'price', 'chg_pct_1d']],
  ['rank then sort', { filters: [F('adr_pct', 'gt', 4)], rank: { criteria: [{ key: 'chg_pct_3m', weight: 1 }] }, sort: { key: 'market_cap', dir: 'desc' } }, ['adr_pct', 'chg_pct_3m', 'market_cap', 'price', 'chg_pct_1d']],
  ['a list field is not a column; a hidden rating never', { filters: [{ key: 'sector', op: 'in', values: ['Technology'] }, F('adr_pct', 'gt', 4)] }, ['adr_pct', 'price', 'chg_pct_1d']],
  ['a field named twice is one column', { filters: [F('adr_pct', 'gt', 4), { key: 'adr_pct', op: 'lt', max: 9 }] }, ['adr_pct', 'price', 'chg_pct_1d']],
  ['Chg 1D as a condition keeps its place', { filters: [F('chg_pct_1d', 'gt', 3), F('adr_pct', 'gt', 4)] }, ['chg_pct_1d', 'adr_pct', 'price']],
]

describe('conditionColumns: the screen\'s own conditions, in the member\'s order, then Price and Chg 1D', () => {
  it.each(SHAPES)('%s', (_l, spec, want) => {
    expect(conditionColumns(spec)).toEqual(want)
  })
  it('a hidden rating is never a column (F-16)', () => {
    expect(conditionColumns({ filters: [F('rs_rank', 'gte', 90), F('adr_pct', 'gt', 4)], sort: { key: 'rs_rank', dir: 'desc' } })).not.toContain('rs_rank')
  })
  it('a latest-session measure is a column; when it reads the session close, Price gives way to it (one clock)', () => {
    const off = registerScreenMeasures({ id: 'sessT', measures: [{ key: 'close_t', label: 'Close (latest session)', unit: '$', supersedes: 'price' }, { key: 'dv_t', label: 'Dollar Volume (latest session)', unit: '$' }], resolve: async () => ({ asOf: null, values: {} }) })
    try {
      expect(conditionColumns({ filters: [F('adr_pct', 'gt', 4)], post: [F('dv_t', 'gt', 1e7)] })).toEqual(['adr_pct', 'dv_t', 'price', 'chg_pct_1d'])
      expect(conditionColumns({ filters: [], post: [F('close_t', 'gt', 10), F('dv_t', 'gt', 1e7)] })).toEqual(['close_t', 'dv_t', 'chg_pct_1d'])
      expect(engineColumns({ filters: [F('adr_pct', 'gt', 4)], post: [F('dv_t', 'gt', 1e7)] })).toEqual(['adr_pct', 'price', 'chg_pct_1d'])   // measures are read beside the engine
    } finally { off() }
  })
})

describe('RAIL: the answer table shows every filtered field (the Screener\'s own route)', () => {
  it.each([
    ['four conditions', [M('pct_vs_ema21', 'gt', 0), M('pct_vs_sma50', 'gt', 0), M('pct_vs_sma200', 'gt', 0), M('adr_pct', 'gt', 4)]],
    ['six conditions', [M('pct_vs_ema21', 'gt', 0), M('pct_vs_ema10', 'gt', 0), M('pct_vs_sma50', 'gt', 0), M('pct_vs_sma200', 'gt', 0), M('adr_pct', 'gt', 4), M('rsi14', 'gt', 50)]],
    ['price among them', [M('adr_pct', 'gt', 4), M('price', 'gt', 10), M('chg_pct_1m', 'gt', 20)]],
  ])('%s', async (_l, filters) => {
    const a = await run({ filters })
    const keys = a.table.columns.map(c => c.key)
    const want = filters.map(f => f.field)
    expect(keys.slice(1, 1 + want.length)).toEqual(want)                         // first, in the member's order
    for (const k of want) expect(scanBody.columns).toContain(k)                    // asked of the engine
    expect(keys[0]).toBe('ticker')
    expect(keys).toContain('chg_pct_1d')
    for (const row of a.table.rows) for (const k of want) expect(row[k]).not.toBe('—')   // every condition has its value
  })
})

describe('a screen the Agent saves stores its condition columns (the Screener opens on them, not Overview)', () => {
  it('saved as new from the last screen: columns = the engine\'s condition columns', () => {
    const spec = { filters: [F('pct_vs_ema21', 'gt', 0), F('adr_pct', 'gt', 4)], sort: { key: 'chg_pct_3m', dir: 'desc' } }
    expect(storable(spec, { conditionCols: true })).toEqual({ ...spec, columns: ['pct_vs_ema21', 'adr_pct', 'chg_pct_3m', 'price', 'chg_pct_1d'] })
  })
  it('a copy keeps exactly what its source has (no columns added), and a screen with its own columns keeps them', () => {
    const src = { filters: [F('adr_pct', 'gt', 4)], view: 'overview' }
    expect(storable(src)).toEqual(src)
    expect(storable({ ...src, columns: ['ticker', 'rsi14'] }, { conditionCols: true }).columns).toEqual(['ticker', 'rsi14'])
  })
})

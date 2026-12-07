// ⛔ CONTEXT REFS CENSUS (bench prod-path finding, 2026-12-05). The browser resolves a target through the refMap that
// buildContext's providers mint; the SERVER only accepts a target that `turn._context_refs` reads out of the context it is
// sent. A provider that publishes its ref in a shape the server does not read (the Multi Chart grid's ONE object,
// {"ref": "m1", ...}) made every model-planned multiChart.set a "Which one do you mean?".
//
// This census builds the context with EVERY registered provider (enumerated from the registry, never a hand list) over a
// rich Charts fixture (board charts, a watchlist, saved layouts, a Multi Chart grid with a group and saved grids, charts
// with a loaded view and indicators manageable), and writes what it published to tests/fixtures/agent_context_refs_census.json
// (UPDATE_CONTEXT_REFS=1 rewrites it; otherwise this test asserts it is current). tests/test_uct_agent_context_refs.py
// then holds the SERVER to it: every published ref is recognised by `_context_refs`.
// Made-up board, no market value.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { buildContext, allContextProviderKeys, getCapability } from './capabilities'
import { _resetScreenerCache, loadMeta } from './capabilities/screener'

registerBuiltins()

const REPO = path.resolve(globalThis.process.cwd(), '..')        // vitest runs from app/
const OUT = path.join(REPO, 'tests/fixtures/agent_context_refs_census.json')

const settings = () => ({ settings: mergeChartSettings(null) })
const BOARD = () => [[
  { id: 'c1', type: 'chart', x: 0, y: 0, w: 10, h: 14, color: 'N', opts: settings() },
  { id: 'c2', type: 'chart', x: 10, y: 0, w: 10, h: 14, color: 'N', opts: settings() },
  { id: 'wl', type: 'watchlist', x: 20, y: 0, w: 4, h: 20, color: 'A', opts: {}, wtabs: [{ id: 'wt1', type: 'news' }], activeWtab: 0 },
], { 'N:c1': 'ZQA', 'N:c2': 'ZQB', A: 'ZQA' }]
const LAYOUTS = { entries: [{ id: 11, name: 'Mine' }, { id: 12, name: 'Swing' }], boards: { 11: BOARD()[0], 12: [{ id: 'x1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'A', opts: settings() }] }, active: 11 }
function gridControl() {
  const cells = ['ZQA', 'ZQB', 'ZQC', 'ZQD', null, null].map((sym, i) => ({ id: `g${i}`, sym, tf: 'D' }))
  const st = { mode: 'grid', layout: '2x3', cells, syncCrosshair: false, syncTimeRange: false, groupsMode: true, group: { id: 'grp', name: 'Group One', alsoIn: [] } }
  return {
    state: () => st, maxId: () => null, settingsOpen: () => false, snapshot: () => ({ st }),
    savedGrids: () => [{ id: 's1', name: 'Saved One', scope: 'user', layout: { id: '2x2', cells: [] } }],
  }
}
const VIEW = { firstMs: 0, lastMs: 1, rightMs: 1, activeRange: null, atDefaultView: false, indicatorsHidden: false, priceAuto: true,
  zoomLimits: { minWidth: 1, maxWidth: 2000 }, frame: { fromRight: 100, toRight: 0, activeRange: null, locked: false, lock: null } }
function host() {
  const b = makeBoard(...BOARD(), { layouts: LAYOUTS })
  const base = b.host.charts
  const charts = { ...base, read: (r) => { const x = base.read(r); return x && { ...x, view: VIEW } }, list: () => base.list().map(x => ({ ...x, view: VIEW })),
    canManageIndicators: () => true, canCreateIndicator: () => true }
  return { ...b.host, charts, gridControl: gridControl() }
}

// every string under a `ref` key, at any depth: what a provider PUBLISHES as a target
function refsIn(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach(x => refsIn(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'ref' && typeof x === 'string') out.add(x); refsIn(x, out) }
  return out
}
const shapeOf = (v) => (Array.isArray(v) ? 'list' : v && typeof v === 'object' ? 'dict' : 'other')

describe('context refs census: what every provider publishes, for the server to recognise', () => {
  let context, refMap, minted, anywhere
  // a screen has run here, so the screener entry carries its `lastScreen` output source: a ref NESTED inside an entry,
  // which the browser resolves as a producer source, never as a target (the server must not accept it as one)
  beforeAll(async () => {
    _resetScreenerCache()
    globalThis.fetch = vi.fn(async (url) => {
      const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
      if (String(url).startsWith('/api/screener/fields')) return json({ fields: [{ key: 'price', label: 'Price', type: 'range', unit: '$' }] })
      if (url === '/api/screener/scan') return json({ total: 2, rows: [{ ticker: 'ZQA', price: 10 }, { ticker: 'ZQB', price: 9 }], snapshot_date: '2026-10-07' })
      return json({})
    })
    await loadMeta()
    await getCapability('screener.run').produce({ filters: [{ field: 'price', op: 'gt', value: 5, max: null, values: null }], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null }, null)
    ;({ context, refMap } = buildContext(host(), { surface: 'charts', message: '' }))
    minted = Object.keys(refMap).sort()
    anywhere = refsIn(context)
  })

  it('the screener entry carries a NESTED lastScreen ref that is not a minted target', () => {
    const entry = context.screener?.[0]
    expect(entry?.lastScreen?.ref).toBe('lastScreen')
    expect(minted).not.toContain('lastScreen')
  })

  it('every ref a provider mints (the browser can resolve) is published in the context', () => {
    expect(minted.length).toBeGreaterThan(0)
    expect(minted.filter(r => !anywhere.has(r))).toEqual([])
  })

  it('the census covers both section shapes, the Multi Chart grid among them', () => {
    expect(shapeOf(context.multiChart)).toBe('dict')
    expect(Object.values(context).map(shapeOf)).toContain('list')
  })

  it('the fixture for the server census is current (UPDATE_CONTEXT_REFS=1 rewrites it)', () => {
    const sections = Object.fromEntries(Object.entries(context).filter(([, v]) => v != null && refsIn(v).size).map(([k, v]) => [k, shapeOf(v)]))
    const silent = allContextProviderKeys().filter(k => context[k] == null).sort()
    const text = `${JSON.stringify({
      about: 'generated by app/src/agent/agentContextRefsCensus.test.js (UPDATE_CONTEXT_REFS=1 rewrites); read by tests/test_uct_agent_context_refs.py',
      published: minted, sections, silent, context,
    }, null, 1)}\n`
    if (globalThis.process.env.UPDATE_CONTEXT_REFS === '1') { fs.writeFileSync(OUT, text); return }
    const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : ''
    expect(have === text, 'the context refs census moved: review, then rerun with UPDATE_CONTEXT_REFS=1').toBe(true)
  })
})

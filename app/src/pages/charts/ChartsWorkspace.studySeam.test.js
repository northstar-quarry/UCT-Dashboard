// #3779 seam exception, AUDIT-1's saved-state safety conditions (owner one-time exception, 2026-12-04).
//
// parseLayout / serializeLayout now pass every board through agent/studyLedger.js stampStudyLedger. The member's saved
// board (pref `charts_workspace_layout`) must never be put at risk by it:
//   1. A MALFORMED `studyCharts` ledger or `opts.studyTag` never makes parseLayout throw or answer null. A null reads as
//      "no layout", and the workspace could then autosave a default over the member's board. Every non-study key comes
//      back byte-identical.
//   2. Agent OFF (nothing remembered by this tab, no study keys in the blob): load then save of an existing board is
//      byte-identical, drawings and every widget included.
// Synthetic boards only.
import { describe, it, expect, beforeEach } from 'vitest'
import { parseLayout, serializeLayout, LAYOUT_SCHEMA_VERSION } from './ChartsWorkspace.jsx'
import { _resetStudyLedgerForTest } from '../../agent/studyLedger'

const GOOD_TAG = { v: 1, alias: 'study', symbol: 'ZQA', dates: ['2015-08-24'] }

// a realistic, VERSIONED board: several widget kinds, chart drawings, per-widget settings, top-level settings
function board(extra = {}) {
  return {
    widgets: [
      { id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 12, opts: {
        symbol: 'ZQA', timeframe: '1D', chartType: 'candles', indicators: [{ id: 'ema', len: 21 }, { id: 'sma', len: 50 }],
        drawings: [
          { id: 'd1', tool: 'trendline', points: [{ t: 1700000000, p: 101.5 }, { t: 1700600000, p: 108.25 }], style: { color: '#22c55e', width: 2 } },
          { id: 'd2', tool: 'hline', points: [{ t: 1700000000, p: 99 }], style: { color: '#ef4444', dash: [4, 2] }, label: 'pivot' },
          { id: 'd3', tool: 'text', points: [{ t: 1700300000, p: 104 }], text: 'note “quotes” & ünïcödé' },
        ] } },
      { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 12, opts: { symbol: 'ZQB', timeframe: '1W', drawings: [] } },
      { id: 'w1', type: 'watchlist', x: 0, y: 12, w: 8, h: 8, opts: { listId: 'L1', columns: ['symbol', 'chg'], sort: { key: 'chg', dir: 'desc' } } },
      { id: 'n1', type: 'news', x: 8, y: 12, w: 8, h: 8 },
      { id: 'b1', type: 'breadth', x: 16, y: 12, w: 8, h: 8, opts: { universe: 'us', metric: 'pct_above_50sma' } },
    ],
    cols: 24,
    chartSettings: { theme: 'sunset', crosshair: 'magnet', logScale: false },
    watchlistSettings: { density: 'compact' },
    groups: [{ id: 'g1', members: ['c1', 'c2'], link: 'symbol' }],
    ...extra,
    version: LAYOUT_SCHEMA_VERSION,
  }
}

// everything that is NOT study provenance: the ledger and each widget's opts.studyTag removed
function nonStudy(layout) {
  const { studyCharts: _l, ...rest } = layout
  return { ...rest, widgets: rest.widgets.map((w) => {
    if (!w.opts || !('studyTag' in w.opts)) return w
    const { studyTag: _t, ...opts } = w.opts
    return { ...w, opts }
  }) }
}

// LINEAR nesting (each level holds the previous ONCE), so the value is deep but small
const deep = (n) => { let v = { leaf: 'x' }; for (let i = 0; i < n; i += 1) v = { v, a: [i, 'y'] }; return v }
const huge = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`w${i}`, { v: 1, alias: 'x'.repeat(50), symbol: 'BAD sym', dates: ['nope'] }]))
const withTag = (tag) => (l) => ({ ...l, widgets: l.widgets.map(w => (w.id === 'c1' ? { ...w, opts: { ...w.opts, studyTag: tag } } : w)) })

const MALFORMED = [
  ['ledger null', { studyCharts: null }],
  ['ledger a string', { studyCharts: 'c1' }],
  ['ledger a number', { studyCharts: 42 }],
  ['ledger an array', { studyCharts: [GOOD_TAG, 'c1', null] }],
  ['ledger entry wrong-typed', { studyCharts: { c1: 'yes', c2: 7, w1: [1, 2], n1: null } }],
  ['ledger entry wrong version', { studyCharts: { c1: { ...GOOD_TAG, v: 2 } } }],
  ['ledger huge', { studyCharts: huge }],
  ['ledger deeply nested', { studyCharts: { c1: deep(200), c2: deep(50) } }],
  ['ledger for widgets that do not exist', { studyCharts: { gone1: GOOD_TAG, gone2: GOOD_TAG } }],
]
const MALFORMED_TAGS = [
  ['tag null', withTag(null)],
  ['tag a string', withTag('study')],
  ['tag a number', withTag(1)],
  ['tag an array', withTag([GOOD_TAG])],
  ['tag with wrong-typed fields', withTag({ v: 1, alias: 7, symbol: ['ZQA'], dates: 'yesterday' })],
  ['tag deeply nested', withTag({ ...deep(200), v: 1 })],
  ['tag valid, the ledger missing', withTag(GOOD_TAG)],
]

beforeEach(() => _resetStudyLedgerForTest())

describe('1. a malformed study ledger or tag never breaks the saved board', () => {
  for (const [name, extra] of MALFORMED) {
    it(`⛔ ${name}: parseLayout returns the board, every non-study key byte-identical`, () => {
      const stored = board(extra)
      const raw = JSON.stringify(stored)
      let out
      expect(() => { out = parseLayout(raw) }).not.toThrow()
      expect(out).not.toBeNull()
      expect(JSON.stringify(nonStudy(out))).toBe(JSON.stringify(nonStudy(stored)))
      // and saving it again never throws, and still keeps every non-study key
      expect(() => serializeLayout(out)).not.toThrow()
      expect(JSON.stringify(nonStudy(JSON.parse(serializeLayout(out))))).toBe(JSON.stringify(nonStudy(stored)))
    })
  }
  for (const [name, mutate] of MALFORMED_TAGS) {
    it(`⛔ ${name}: parseLayout returns the board, every non-study key byte-identical`, () => {
      const stored = mutate(board())
      let out
      expect(() => { out = parseLayout(JSON.stringify(stored)) }).not.toThrow()
      expect(out).not.toBeNull()
      expect(JSON.stringify(nonStudy(out))).toBe(JSON.stringify(nonStudy(stored)))
      expect(() => serializeLayout(out)).not.toThrow()
    })
  }
  it('⭐ CONTROL: a valid tag with the ledger missing gets its ledger back (the fail-closed path still runs)', () => {
    const out = parseLayout(JSON.stringify(withTag(GOOD_TAG)(board())))
    expect(out.studyCharts).toEqual({ c1: GOOD_TAG })
  })
})

describe('3. a plain LOAD adds no study data (AUDIT-2 M2)', () => {
  it('⛔ parseLayout of a plain member board adds neither studyCharts nor studyTag, and its widgets are byte-identical', () => {
    const stored = board()
    const out = parseLayout(JSON.stringify(stored))
    expect('studyCharts' in out).toBe(false)
    expect(out.widgets.some(w => w.opts && 'studyTag' in w.opts)).toBe(false)
    expect(JSON.stringify(out.widgets)).toBe(JSON.stringify(stored.widgets))
    expect(JSON.stringify(out)).toBe(JSON.stringify(stored))
  })
})

describe('2. Agent OFF: load then save of an existing board is byte-identical', () => {
  it('⛔ a realistic board with drawings and several widgets round-trips byte for byte', () => {
    const blob = JSON.stringify(board())
    const once = serializeLayout(parseLayout(blob))
    expect(once).toBe(blob)
    expect(serializeLayout(parseLayout(once))).toBe(blob)       // and again: no drift over repeated loads
    expect(once).not.toContain('studyCharts')
    expect(once).not.toContain('studyTag')
  })
  it('⛔ a board stored as an object (not text) round-trips the same', () => {
    expect(serializeLayout(parseLayout(board()))).toBe(JSON.stringify(board()))
  })
})

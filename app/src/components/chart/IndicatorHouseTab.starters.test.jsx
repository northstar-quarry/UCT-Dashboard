// ─── ⭐ THE STARTER LIBRARY IN THE UCT TAB (A2, 2026-11-29) ──────────────────────────────────────────────────────────
//
// The owner's twenty starter asks (`houseIndicators.json` → `starters`): each published entry shows its name, its THEME
// (read off the ask) and its one-line summary, is addable to a chart as the member's own ordinary definition, carries
// badges the linter computed (never a claimed "Non-repainting"), and draws, on the chart's own lane, what the
// independent reference says it should on real bars (`tests/fixtures/house/starter_reference_values.json`, recomputed by
// `tests/test_house_starter_library.py`).
//
// ⭐ (2026-11-30) The last two asks are published, each held here on the chart's own path: L20 (a table of four quarters'
// EPS and sales growth) reads company filings, so `computeHeadless` is handed the very document the server's filing
// supply was (NVIDIA's real SEC filings, written into the reference file); L14 (a box around the longest flat base) is a
// JavaScript document, run by the chart's script lane (`computeFor` over the QuickJS sandbox) and held to an independent
// flat-base finder, columns and drawings both. A JavaScript document has no Pine form: its export says so by name.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import HOUSE from './house/houseIndicators.json'
import IndicatorHouseTab, { withStarterThemes, houseMatches, loadHouseSet, ownCopyId } from './IndicatorHouseTab'
import * as registry from './engine/nativeRegistry'
import { proofOf } from './engine/proofBadges'
import { computeHeadless } from './engine/headlessCompute'
import { applyPatch } from './builder/authoring/applyPatch'
import { exportPine } from './pineExport/pineExport'
import { lessonOf } from './proof/teachMe'
import { loadSandbox, runScript } from './engine/jsLane/jsSandbox.js'
import { warmScriptLane, resetScriptColumns } from './engine/scriptColumns'
import { runtimeObjectsOf } from './engine/runtime/runtimeObjects.js'
import { toRenderState } from './engine/objectRenderState'
import './engine/jsLane/install.js'

const REPO = path.resolve(process.cwd(), '..')
const REAL = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_real_bars.json'), 'utf8'))
const REF = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_reference_values.json'), 'utf8'))
const styles = new Proxy({}, { get: (_t, k) => String(k) })
const flush = async () => { await act(async () => {}) }
const ITEMS = withStarterThemes(HOUSE)
const STARTERS = ITEMS.filter((i) => i.starter)
const isScript = (i) => i.definition.compute.kind === 'script'
const FORMULAS = STARTERS.filter((i) => !isScript(i))
const SCRIPTS = STARTERS.filter(isScript)
const bySlug = (slug) => ITEMS.find((i) => i.slug === slug)

afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.restoreAllMocks() })

describe('the starter library in the UCT tab', () => {
  it('every published starter has its theme from the ask, and only an asked id carries one', () => {
    const asks = new Map(HOUSE.starters.asks.map((a) => [a.id, a]))
    expect(STARTERS.length).toBe(20)
    expect(HOUSE.starters.refused).toEqual([])
    expect(SCRIPTS.map((i) => i.starter)).toEqual(['L14'])
    for (const it of STARTERS) {
      expect(asks.has(it.starter), it.slug).toBe(true)
      expect(it.theme).toBe(asks.get(it.starter).theme)
    }
    expect(ITEMS.filter((i) => !i.starter).every((i) => i.theme === undefined)).toBe(true)
    const refused = new Set(HOUSE.starters.refused.map((r) => r.id))
    expect(STARTERS.some((i) => refused.has(i.starter))).toBe(false)
  })

  it('the tab shows each starter with its name, theme and summary; a search reaches it by theme', async () => {
    render(<IndicatorHouseTab styles={styles} load={async () => ITEMS} />)
    await flush()
    expect(screen.getAllByTestId('house-entry')).toHaveLength(ITEMS.length)
    expect(screen.getAllByTestId('house-theme')).toHaveLength(STARTERS.length)
    const row = screen.getAllByTestId('house-entry').find((r) => r.dataset.slug === 'swing_anchored_vwaps')
    expect(row).toHaveTextContent('Swing High/Low AVWAPs')
    expect(row).toHaveTextContent('vwap')
    expect(row).toHaveTextContent(bySlug('swing_anchored_vwaps').summary)
    expect(ITEMS.filter((i) => houseMatches(i, 'vwap')).map((i) => i.starter).sort()).toEqual(['L11', 'L12'])
    // words only a theme holds: no name or summary says "market health" or "stops"
    expect(ITEMS.filter((i) => houseMatches(i, 'market health')).map((i) => i.starter).sort()).toEqual(['L01', 'L02'])
    expect(ITEMS.filter((i) => houseMatches(i, 'stops')).map((i) => i.starter)).toEqual(['L07'])
  })

  it('the loader the tab uses attaches the themes', async () => {
    const all = await loadHouseSet()
    expect(all.find((i) => i.slug === 'trailing_stop_21_ema').theme).toBe('stops')
  })

  it.each(STARTERS.map((i) => [i.starter, i.slug]))('%s %s: Add to chart saves an ordinary, valid copy under a fresh id', async (_id, slug) => {
    const item = bySlug(slug)
    const save = vi.fn(async (def) => ({ ok: true, row: { def_id: def.id } }))
    const onPutOnChart = vi.fn(() => true)
    render(<IndicatorHouseTab styles={styles} load={async () => [item]} save={save} isOnOffer={() => true} onPutOnChart={onPutOnChart} />)
    await flush()
    await act(async () => { fireEvent.click(screen.getByTestId('house-install')) })
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    const [doc] = save.mock.calls[0]
    expect(doc.id).toMatch(/^u_[0-9a-f]{12}$/)
    expect(doc.compute).toEqual(item.definition.compute)
    expect(registry.validateUserDefinitions([doc]).errors).toEqual([])
    expect(onPutOnChart).toHaveBeenCalledWith(doc.id)
  })
})

describe('the badges are computed, and honest', () => {
  // the linter's answer for each starter, as published; a change here is a change in what the member is told
  const NOT_CHECKED_PIT = new Set(['trailing_stop_21_ema'])  // the freshness reader cannot read a running value (`self`)
  it.each(FORMULAS.map((i) => [i.starter, i.slug]))('%s %s', (_id, slug) => {
    const p = proofOf(bySlug(slug).definition)
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(NOT_CHECKED_PIT.has(slug) ? 'not-checked' : 'yes')
    expect(p.verdict.kind).toBe('computed-from-uct')
  })

  // ⭐ a JavaScript starter: its repaint and point in time are never CLAIMED (no static reading of hand-written code), and
  // the card says so with its reason; it is computed from UCT data (the chart's own bars)
  it.each(SCRIPTS.map((i) => [i.starter, i.slug]))('%s %s (JavaScript): Not checked, said with its reason', (_id, slug) => {
    const p = proofOf(bySlug(slug).definition)
    expect(p.repaint.mode).toBe('not-checked')
    expect(p.pointInTime.state).toBe('not-checked')
    expect(p.repaint.why).toMatch(/hand-written JS/)
    expect(p.verdict.kind).toBe('computed-from-uct')
  })

  it('CONTROL: the swing VWAPs as first built (anchored on the pivot bar itself) read as repainting', () => {
    // the production assistant's build: `vwapAnchor(hlc3, !na(pivothigh(high, 10, 10)), volume)` restarts ON the pivot
    // bar, which is known only 10 bars later. Published instead: anchored from the bar that confirms it.
    const S = (name) => ({ type: 'series', name })
    const num = (value) => ({ type: 'num', value })
    const hlc3 = { type: 'op', name: '/', args: [{ type: 'op', name: '+', args: [{ type: 'op', name: '+', args: [S('high'), S('low')] }, S('close')] }, num(3)] }
    const pivot = { type: 'op', name: '!', args: [{ type: 'call', name: 'na', args: [{ type: 'call', name: 'pivothigh', args: [S('high'), num(10), num(10)] }] }] }
    const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x', placement: 'price',
      outputs: [{ key: 'v', label: 'v', tree: { type: 'call', name: 'vwapAnchor', args: [hlc3, pivot, S('volume')] } }] }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status).toBe('applied')
    const p = proofOf(r.definition)
    expect(p.repaint.mode).not.toBe('non-repainting')
    expect(p.pointInTime.state).toBe('no')
  })
})

describe("the chart's own lane draws what the independent reference says, on real bars", () => {
  const nv = REAL.bars.NVDA
  const opts = { tf: 'D', otherBars: () => REAL.bars.SPY }
  const SMOOTHED = new Set(['rsEma', 'ext', 'ema21', 'ema10', 'slow', 'fast'])
  // ⭐ L20: the chart symbol's company-filings document, the one the server's supply was handed
  const filed = (def) => ((def.meta.formulaDataReads || []).length
    ? { ...opts, symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, financial: REF.filings.NVDA } : opts)
  it.each(FORMULAS.map((i) => [i.starter, i.slug]))('%s %s', (_id, slug) => {
    // every output, the hidden ones too (a paint or a table reads them): `computeHeadless` lists only what is drawn
    const def = bySlug(slug).definition
    const out = computeHeadless({ ...def, plots: def.plots.map((p) => ({ ...p, hidden: false })) }, nv, filed(def))
    expect(out.refusal).toBeUndefined()
    const want = REF.values[slug]
    let compared = 0
    for (const o of out.outputs) {
      if (!want[o.key]) continue
      const got = o.values.slice(-REF.tail)
      want[o.key].forEach((w, i) => {
        const g = got[i]
        const known = Number.isFinite(g)
        expect(known, `${slug}.${o.key} at ${nv[nv.length - REF.tail + i].t}: ${g} vs ${w}`).toBe(w !== null)
        if (!known || w === null) return
        const slack = SMOOTHED.has(o.key) ? 5e-4 : 0
        expect(Math.abs(g - w) <= 1e-6 * Math.max(1, Math.abs(w)) + slack * Math.max(1, Math.abs(w)), `${slug}.${o.key} at ${nv[nv.length - REF.tail + i].t}: ${g} vs ${w}`).toBe(true)
        compared += 1
      })
    }
    expect(compared).toBeGreaterThan(0)
  })
})

describe("L20: the filings table on the chart's own lane", () => {
  const def = bySlug('eps_sales_growth_4q').definition
  const nv = REAL.bars.NVDA
  const base = { tf: 'D', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' } }
  it("the last bar's four rows are NVIDIA's filed figures' ratios (hand-checked in test_house_starter_library.py)", () => {
    const out = computeHeadless({ ...def, plots: def.plots.map((p) => ({ ...p, hidden: false })) }, nv, { ...base, financial: REF.filings.NVDA })
    const last = Object.fromEntries(out.outputs.map((o) => [o.key, o.values[o.values.length - 1]]))
    const want = { epsGrowth0: 127.78, epsGrowth1: 214.47, epsGrowth2: 95.56, epsGrowth3: 66.67,
      salesGrowth0: 105.85, salesGrowth1: 85.23, salesGrowth2: 73.21, salesGrowth3: 62.49 }
    for (const [k, v] of Object.entries(want)) expect(Math.abs(last[k] - v), k).toBeLessThan(0.005)
  })
  it('⛔ with no filings document it is refused by name, never a number', () => {
    const out = computeHeadless(def, nv, base)
    expect(out.outputs).toBeNull()
    expect(out.refusal.code).toMatch(/^other-symbol:financial/)
  })
  it("its Pine export is refused by name (the table is drawn by UCT's object lane)", () => {
    const r = exportPine(def)
    expect(r.ok).toBe(false)
    expect(r.refusals.map((x) => x.node)).toContain('the drawing program (labels, tables, lines)')
  })
})

describe("L14: the JavaScript starter on the chart's own script lane", () => {
  const def = bySlug('flat_base_box').definition
  const nv = REAL.bars.NVDA
  const want = REF.values.flat_base_box
  const boxes = REF.drawings.flat_base_box
  let Q
  beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
  afterEach(() => resetScriptColumns())

  it("⭐ every column the chart computes is the independent finder's, bar by bar", () => {
    const cols = registry.computeFor(def, nv, {}, { tf: 'D', newestBarIsForming: false })
    expect(registry.columnErrors(cols)).toEqual({})
    let compared = 0
    for (const key of ['pivot', 'baseLow', 'baseBars']) {
      const got = Array.from(cols[key]).slice(-REF.tail)
      want[key].forEach((w, i) => {
        const g = Number.isFinite(got[i]) ? got[i] : null
        expect(g, `${key} at ${nv[nv.length - REF.tail + i].t}`).toBe(w)
        if (w !== null) compared += 1
      })
    }
    expect(compared).toBeGreaterThan(40)
  })

  it("⭐ its drawings are the finder's boxes: one box and its pivot line per base, framing the longest window", () => {
    const r = runScript(Q, def.compute.source, { bars: nv })
    const drawn = r.drawings.filter((d) => d.kind === 'box')
    expect(drawn.map((d) => d.id)).toEqual(boxes.map((b) => `base${b.n}`))
    drawn.forEach((d, k) => {
      const b = boxes[k]
      expect(d.props, d.id).toMatchObject({ left: b.left, right: b.right, top: b.top, bottom: b.bottom })
      expect([d.born, d.at], d.id).toEqual([b.born, b.at])
    })
    const lines = r.drawings.filter((d) => d.kind === 'line')
    expect(lines.map((d) => [d.id, d.props.x1, d.props.x2, d.props.y1, d.props.y2]))
      .toEqual(boxes.map((b) => [`pivot${b.n}`, b.left, b.right, b.top, b.top]))
    // and they reach the chart's object canvas, none dropped
    const cols = registry.computeFor(def, nv, {}, { tf: 'D', newestBarIsForming: false })
    const state = toRenderState(runtimeObjectsOf(cols).live, { bars: nv })
    expect(state.counts.box + state.counts.line).toBe(2 * boxes.length)
    expect(Object.values(state.dropped).reduce((a, b) => a + b, 0)).toBe(0)
  })

  it('CONTROL: the same finder with a 20% range disagrees with the reference', () => {
    const src = def.compute.source.replace('nh < nl * 1.15', 'nh < nl * 1.2')
    expect(src).not.toBe(def.compute.source)
    const r = runScript(Q, src, { bars: nv })
    const got = Array.from(r.columns.baseBars).slice(-REF.tail).map((x) => (Number.isFinite(x) ? x : null))
    expect(got).not.toEqual(want.baseBars)
  })

  it('on a weekly chart it draws no base and says it is for daily charts', () => {
    const weeks = []
    for (const b of nv) {
      const d = new Date(`${b.t}T00:00:00Z`)
      const key = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10)
      const w = weeks[weeks.length - 1]
      if (w && w.key === key) Object.assign(w, { h: Math.max(w.h, b.h), l: Math.min(w.l, b.l), c: b.c, v: w.v + b.v })
      else weeks.push({ key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })
    }
    const r = runScript(Q, def.compute.source, { bars: weeks.map(({ key: _k, ...w }) => w) })
    expect(Array.from(r.columns.baseBars).every((x) => !Number.isFinite(x))).toBe(true)
    expect(r.drawings.map((d) => d.kind)).toEqual(['table'])
  })

  it("a member's copy is recognised by its program: the same program is the house one, a changed one is not", () => {
    const copy = { ...def, id: 'u_0123456789ab', version: 1 }
    expect(ownCopyId(bySlug('flat_base_box'), [copy])).toBe('u_0123456789ab')
    const changed = { ...copy, compute: { ...copy.compute, source: copy.compute.source.replace('const MIN = 25', 'const MIN = 20') } }
    expect(changed.compute.source).not.toBe(copy.compute.source)
    expect(ownCopyId(bySlug('flat_base_box'), [changed])).toBeNull()
  })

  it("the tab's other paths say what they cannot do, by name: no Pine form, no formula to put into words", () => {
    const pine = exportPine(def)
    expect(pine.ok).toBe(false)
    expect(pine.sentence).toMatch(/written in JavaScript, which has no Pine form/)
    const lesson = lessonOf(def)
    expect(lesson.steps).toEqual([])
    expect(lesson.refusal).toMatch(/computed by code UCT does not put into words/)
  })
})

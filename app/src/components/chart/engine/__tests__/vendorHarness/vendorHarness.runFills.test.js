// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.runFills.test.js
//
// ⭐⭐ RUN FILLS (engine 129) — THE BANDS OF A SCRIPT DRAWN BAR BY BAR, HELD TO TRADINGVIEW'S OWN CAPTURES. A capture records
// each band's two plots (`filledAreas`), its style transparency (`filledAreaState`) and, where its colour changes, that
// colour on every bar (the band's `colorer` plot: a palette index, or the packed colour itself).
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as registry from '../../nativeRegistry'
import { bandColoursFor } from '../../binder'
import { bindingKey, columnColorsForPlot, packedPointColour } from '../../pool'
import { markersFor } from '../../markerPrimitive'
import { runtimeColumnsFor, withMemberDoorClock } from '../../runtime/runtimeColumns'
import { loadCapture, HARNESS_DIR } from './harness'
import { enterMemberDoor, HARNESS_DEF_ID, toProductBars, tfCodeOf } from './ourSide'

beforeEach(() => {
  for (const k of ['OBJECTS_ONLY_PANE', 'RUNTIME_PANE', 'STRATEGY_BROKER']) vi.stubEnv(`VITE_PINE_${k}_ENABLED`, '1')
  registry.registerRuntimeLane(runtimeColumnsFor)
})
afterEach(() => { registry.registerRuntimeLane(null); registry.uninstallUserDefinition(HARNESS_DEF_ID); vi.unstubAllEnvs() })

const hexOf = (packed) => {
  const b = (n) => ((packed >>> n) & 255).toString(16).padStart(2, '0')
  return `#${b(0)}${b(8)}${b(16)}`.toUpperCase()
}
const alphaOf = (paint) => (paint.length === 9 ? parseInt(paint.slice(7), 16) : 255)

/** A palette entry as TradingView writes it: `#RRGGBB`, or `rgba(r,g,b,a)` whose `a` is the decimal of the packed byte. */
const samePaint = (ours, theirs) => {
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(theirs)
  const hex = m ? `#${[1, 2, 3].map((k) => Number(m[k]).toString(16).padStart(2, '0')).join('')}` : theirs
  return ours.slice(0, 7).toUpperCase() === hex.toUpperCase() && Math.abs(alphaOf(ours) / 255 - (m ? Number(m[4]) : 1)) < 1 / 255
}
/** Our document of a capture's script, run on the capture's bars. */
function run(file) {
  const cap = loadCapture(path.join(HARNESS_DIR, file)).capture
  const door = enterMemberDoor(cap.source.text)
  expect(door.def, door.refusal || '').toBeTruthy()
  expect(door.built.lane).toBe('runtime')
  const bars = toProductBars(cap)
  const cols = withMemberDoorClock(() => registry.computeFor(door.def, bars, undefined, { tf: tfCodeOf(cap.timeframe),
    symbol: { ticker: cap.symbol.name, exchange: cap.symbol.listed_exchange === 'AMEX' ? 'NYSE Arca' : cap.symbol.listed_exchange }, newestBarIsForming: cap.newestBarIsForming ?? null,
    historyFromListing: true, barIndexFromFirstBar: true, historyWindowBars: Math.max(5000, bars.length) }))
  expect(registry.columnErrors(cols) || {}).toEqual({})
  return { cap, door, cols, bars, columns: new Map(Object.keys(cols).map((k) => [bindingKey('i', k), cols[k]])) }
}
/** …each band's edges and its paint on every bar. */
function bandsOf(file) {
  const { cap, door, cols, bars, columns } = run(file)
  const bands = door.def.plots.filter((p) => p.fill).map((p) => ({ plot: p, own: cols[p.key], other: cols[p.fill.with],
    paint: bandColoursFor(p, 'i', columns, bars.length) }))
  return { cap, bands, n: bars.length }
}
const near = (a, b) => (a === null || a === undefined ? !Number.isFinite(b) : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)))

describe('a band the run draws is TradingView\'s band', () => {
  it('supertrend-strategy (v4, per-bar colours, no `transp`): both bands, their colours and transparency 90, on every bar', () => {
    const { cap, bands, n } = bandsOf('supertrend-strategy-deep-spy-1d-2026-11-19.json')
    const { fields, rows } = cap.plotValues
    expect(rows.length).toBe(n)
    expect(bands.length).toBe(2)
    let graded = 0
    for (const area of cap.study.filledAreas) {
      expect(cap.study.filledAreaState[area.id].transparency).toBe(90)
      const [a, b] = [area.objAId, area.objBId].map((id) => fields.indexOf(id))
      const colourer = cap.study.plots.find((p) => p.target === area.id)
      const at = fields.indexOf(colourer.id)
      const pal = cap.study.palettes[colourer.palette]
      // the edge that is not shared names the band
      const band = bands.find((x) => [x.own, x.other].some((c) => rows.every((r, i) => near(r[b], c[i]))))
      expect(band, area.id).toBeTruthy()
      const mid = rows.every((r, i) => near(r[b], band.own[i])) ? band.other : band.own
      expect(rows.every((r, i) => near(r[a], mid[i]))).toBe(true)
      for (let i = 0; i < n; i += 1) {
        const want = pal.colors[pal.valToIndex[rows[i][at]]].color.toUpperCase()
        const got = band.paint[i]
        if (got.slice(0, 7).toUpperCase() !== want || alphaOf(got) !== 26) throw new Error(`${area.id} bar ${i}: ${got}, TradingView ${want} at 90`)
        graded += 1
      }
    }
    expect(graded).toBe(2 * n)
  })

  it('kernel-channel (v6, `color.new(<per-bar colour>, 80)`): the packed colour TradingView recorded, on every bar', () => {
    const { cap, bands, n } = bandsOf('kernel-channel-backquant-regime-rddt-1d-2026-11-26.json')
    const { fields, rows } = cap.plotValues
    const at = fields.indexOf(cap.study.plots.find((p) => p.target === 'fill_0').id)
    expect(bands.length).toBe(1)
    const seen = new Set()
    for (let i = 0; i < n; i += 1) {
      const want = rows[i][at]
      const got = bands[0].paint[i]
      if (want === null) { expect(got, `bar ${i}`).toBeNull(); continue }
      expect(got.slice(0, 7).toUpperCase(), `bar ${i}`).toBe(hexOf(want))
      expect(alphaOf(got), `bar ${i}`).toBe(want >>> 24)
      seen.add(got)
    }
    expect(seen.size).toBeGreaterThan(1)
  })
})

describe('a costly formula script whose bands the run now draws moves to it (`costRoute.js`), and is TradingView\'s', () => {
  // the SPY capture starts mid-history, so its trails meet ours once both have forgotten their start (bar 148)
  it.each([['atr-trailing-stop-by-ceyhun-rddt-1d-2026-10-02.json', 0], ['atr-trailing-stop-by-ceyhun-spy-1d-2026-10-02.json', 148]])('%s: the band, on every bar from %i', (f, from) => {
    const { cap, bands, n } = bandsOf(f)
    const { fields, rows } = cap.plotValues
    const colourer = cap.study.plots.find((p) => String(p.target).startsWith('fill'))
    const pal = cap.study.palettes[colourer.palette]
    const at = fields.indexOf(colourer.id)
    expect(bands.length).toBe(1)
    expect(rows.length).toBe(n)
    let drawn = 0
    rows.forEach((r, i) => {
      if (i < from || r[at] === null) return
      const want = pal.colors[pal.valToIndex[r[at]]].color
      if (!samePaint(bands[0].paint[i] || '', want)) throw new Error(`bar ${i}: ${bands[0].paint[i]}, TradingView ${want}`)
      drawn += 1
    })
    expect(drawn).toBeGreaterThan(n - from - 5)
  })
})

describe('a glyph the run colours bar by bar is TradingView\'s glyph', () => {
  it('machine-learning-knn (v5, two `plotshape`s): every glyph TradingView draws, in its colour', () => {
    const { cap, door, cols, bars, columns } = run('machine-learning-knn-based-strategy-rddt-1d-2026-11-14.json')
    const { fields, rows } = cap.plotValues
    let graded = 0
    for (const [title, id] of [['Buy', 'plot_0'], ['Sell', 'plot_2']]) {
      const plot = door.def.plots.find((p) => p.label === title && p.marker)
      const colourer = cap.study.plots.find((p) => p.target === id && p.type === 'colorer')
      const pal = cap.study.palettes[colourer.palette]
      const [at, tone] = [fields.indexOf(id), fields.indexOf(colourer.id)]
      const cc = columnColorsForPlot(plot)
      const marks = markersFor({ column: cols[plot.key], times: bars.map((_, i) => i), marker: plot.marker, color: plot.color,
        colourAt: (i) => packedPointColour(cc.packed, columns.get(bindingKey('i', cc.key))[i]) })
      const want = rows.map((r, i) => [i, r]).filter(([, r]) => r[at] !== null && r[at] !== 0)
      expect(marks.map((m) => m.time)).toEqual(want.map(([i]) => i))
      want.forEach(([, r], k) => { expect(samePaint(marks[k].color, pal.colors[pal.valToIndex[r[tone]]].color), `${marks[k].color} on bar ${want[k][0]}`).toBe(true); graded += 1 })
    }
    expect(graded).toBeGreaterThan(0)
  })
})

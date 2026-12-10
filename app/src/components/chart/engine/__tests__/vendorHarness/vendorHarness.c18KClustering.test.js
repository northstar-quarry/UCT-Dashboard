// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.c18KClustering.test.js
//
// ─── C18 — K-CLUSTERING: THE LOOP IS EXACT, AND THE BAR IS OVER THE CEILING ─────
//
// Captured on a live TradingView chart 2026-09-28 (NYSE:RDDT 1D, 632 bars from the
// listing day). On the last bar the script runs K-means: a `while err > .01` whose
// every pass re-assigns the 252 closes to their nearest centre (a `for` inside a
// `for`), recomputes the centres through helpers that build arrays per call, and
// reassigns `clust`, `sd_clust` and `n_clust` whole with `array.copy` of
// `array.slice`s. It draws nine lines (three centres, six ±1 SD bands) and three
// density cells.
//
// ⭐ THE RUNTIME LANE COMPUTES IT EXACTLY. Run with a per-bar ceiling large enough
// for the loop, the `while` converges in 15 passes and every one of the nine line
// levels and the three densities is TradingView's to the last bit — the rail below
// holds that against the capture, so the refusal on the product path is about the
// ceiling and never about the arithmetic.
//
// ⭐⭐ AND ON THE PRODUCT PATH THE RUN IS SERVED (census wave 3, 2026-12-10). The last bar needs 800,777 VM
// instructions. Against the old `INSTRUCTIONS_PER_BAR` ceiling of 200,000 it was withheld
// (`runtime:INSTRUCTIONS_PER_BAR`); that ceiling is an engine safety budget, not a Pine one, and was raised to
// 25,000,000 on measurement (`limits.js`). The product path now prints TradingView's three densities in the
// table. The nine lines stay withheld BY NAME (`objects:not-computable`, the object program's own wall, not the
// budget): the rail below holds both against the capture.
import { describe, it, expect, vi, afterEach } from 'vitest'
import path from 'node:path'

import { loadCapture } from './harness'
import { toProductBars } from './ourSide'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../../objectColumns'
import { evaluateObjects, defaultNumberText } from '../../objectRuntime'
import { toRenderState } from '../../objectRenderState'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend'
import { runtimeClockOpts } from '../../ast/pineRuntimeClock'
import { lowerIrProgram } from '../../runtime/lowerIr'
import { execute } from '../../runtime/vm'
import { Budget, DEFAULT_LIMITS } from '../../runtime/limits'
import { RUNTIME_PROBES } from '../../runtime/runtimeColumns'

const FILE = path.resolve(process.cwd(), '..',
  'tests/fixtures/vendor/harness/k-clustering-rddt-1d-2026-09-28.json')

describe('⭐ C18 — k-clustering', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  const load = () => {
    vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
    const loaded = loadCapture(FILE)
    expect(loaded.capture, loaded.reason).toBeTruthy()
    const cap = loaded.capture
    const d = memberPaneDefinition({ source: cap.source.text, id: 'u_c18_kc', name: 'kc' })
    expect(d.ok, d.reason).toBe(true)
    return { cap, bars: toProductBars(cap), d }
  }

  it('the runtime lane computes TradingView\'s nine levels and three densities exactly', () => {
    const { cap, bars, d } = load()
    const rt = d.definition.objects.runtime
    expect(rt, 'the program reads from the runtime lane').toBeTruthy()
    const built = buildRuntimeIr(rt.source, {
      bars, inputs: {}, objectTrees: [], objectTreesAt: rt.at, basePeriod: 'D', tf: 'D',
      ...runtimeClockOpts(false, { tf: 'D' }),
    })
    expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
    const program = lowerIrProgram(built.ir)
    const series = ['o', 'h', 'l', 'c', 'v'].map((f) => Float64Array.from(bars.map((b) => b[f])))
    const runAt = (probe) => {
      // ⚠️ A TEST-ONLY CEILING, so the exactness of the arithmetic can be shown;
      // the product runs at DEFAULT_LIMITS (the next case).
      const budget = new Budget({ INSTRUCTIONS_PER_BAR: 2000000, TOTAL_INSTRUCTIONS: 20000000 })
      budget.unmeasured = { ...probe, hits: [] }
      const res = execute(program, {
        bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
      }, undefined, { budget })
      return { res, budget }
    }
    const a = runAt(RUNTIME_PROBES[0])
    const b = runAt(RUNTIME_PROBES[1])
    expect(a.budget.counts.WHILE_ITERATIONS).toBe(15)
    // the bar that was over the old 200,000 ceiling is inside the product's ceiling now
    expect(a.budget.counts.INSTRUCTIONS_PER_BAR).toBeGreaterThan(200000)
    expect(a.budget.counts.INSTRUCTIONS_PER_BAR).toBeLessThan(DEFAULT_LIMITS.INSTRUCTIONS_PER_BAR)
    // the empty clusters (k = 3 of 6) are averaged on every pass. ⭐ UIE PHASE 3 (M5) — that
    // average is MEASURED now (`na`, `vw-rt7-empty-reduce-fixnan` E04), so the unknown-value
    // probe is never asked; the values below are still TradingView's exactly
    expect(a.budget.unmeasured.hits.length).toBe(0)
    const last = bars.length - 1
    const value = (res, k) => res.outputs[built.objectAtOutputs[k]][last]
    const vals = rt.at.map((_, k) => value(a.res, k))
    rt.at.forEach((_, k) => expect(Object.is(value(b.res, k), vals[k]) || (Number.isNaN(vals[k]) && Number.isNaN(value(b.res, k)))).toBe(true))
    // every TradingView line level is one of the values read at a drawing
    const finite = new Set(vals.filter((v) => Number.isFinite(v)))
    for (const l of cap.objects.records.lines) {
      expect(finite.has(l.y1), `line ${l.id} at ${l.y1}`).toBe(true)
    }
    // and the densities, read where the cells stand, print as TradingView's
    const pct = rt.at.map((a2, k) => (a2.line >= 185 && a2.line <= 187 ? vals[k] : null)).filter((v) => v !== null)
    expect(pct.map((v) => defaultNumberText(v) + '%')).toEqual(['52%', '29.4%', '18.7%'])
  })

  it('⭐⭐ on the product path the run is served: TradingView\'s three densities print, the lines stay withheld by name', () => {
    const { cap, bars, d } = load()
    const reader = objectReaderFor(d.definition, bars, {
      tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, newestBarIsForming: cap.newestBarIsForming ?? null,
      historyFromListing: true,
    })
    expect(reader.runtime).toEqual({ served: true, reason: null })
    const run = evaluateObjects(reader.program, {
      barCount: bars.length, readNode: reader.readNode, readTime: reader.readTime, readUnknown: reader.readUnknown,
    })
    expect(run.live.filter((o) => o.family === 'line')).toEqual([])
    expect(run.withheldBy['objects:not-computable']).toEqual(['line', 'linefill'])
    const texts = toRenderState(run.live, { bars, tf: 'D' }).tables.flatMap((t) => t.cells).map((c) => c.text)
    expect(texts.sort()).toEqual(['1', '18.7%', '2', '29.4%', '3', '52%', 'Cluster', 'Density'])
  })

  it('CONTROL: the same run under the old 200,000 ceiling stops by name on the last bar', () => {
    const { bars, d } = load()
    const rt = d.definition.objects.runtime
    const built = buildRuntimeIr(rt.source, {
      bars, inputs: {}, objectTrees: [], objectTreesAt: rt.at, basePeriod: 'D', tf: 'D',
      ...runtimeClockOpts(false, { tf: 'D' }),
    })
    const program = lowerIrProgram(built.ir)
    const series = ['o', 'h', 'l', 'c', 'v'].map((f) => Float64Array.from(bars.map((b) => b[f])))
    const budget = new Budget({ ...DEFAULT_LIMITS, INSTRUCTIONS_PER_BAR: 200000 })
    budget.unmeasured = { ...RUNTIME_PROBES[0], hits: [] }
    expect(() => execute(program, {
      bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    }, undefined, { budget })).toThrow(/INSTRUCTIONS_PER_BAR/)
  })
})

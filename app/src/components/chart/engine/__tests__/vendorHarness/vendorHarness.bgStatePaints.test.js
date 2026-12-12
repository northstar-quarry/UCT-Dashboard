// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.bgStatePaints.test.js
//
// ⭐⭐ BG-STATE — A `bgcolor` WHOSE COLOUR READS `var` / `:=` STATE, read from the per-bar run and graded against
// TradingView's own `bg_colorer` rows, bar by bar (`docs/pine/evidence/2026-12-11-bgcolor-state/EVIDENCE.md`).
//
// The host lane cannot carry such a colour as a formula and withholds it (`paint:colour`); DIV-4 already read a
// `barcolor` of that kind from the runtime lane (`memberPaneDefinition.js::runtimeReadPaints`). A Pine v5 / v6
// `bgcolor` has no `transp`: its colour, alpha included, is the whole answer, so the run's packed colour is exact and
// the door reads it the same way. A `bgcolor` with a `transp` (or a v4 default transparency) stays withheld by name.
//
// The captures (our probe `tools/visual_conformance/probes/vw-bgcolor-state.pine`, NYSE:RDDT 1D 685 bars and
// AMEX:SPY 1D 8,526 bars, both from the listing): B1 a `var` trend flag (red from bar 0: the flag keeps its `var`
// start while the SMA is `na`), B2 a `var` counter fading `color.new(color.blue, 60 + since * 8)` (since is 1 on bar
// 0, so bars 0-3 paint), B3 a `:=` colour latch (`na` until the first crossover, held until a crossunder).
import { describe, it, expect, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { loadCapture, HARNESS_DIR } from './harness'
import { runOurSide } from './ourSide'
import { gradePaints, vendorPaints } from './paintColours'

const CAPTURES = ['vw-bgcolor-state-rddt-1d-2026-12-11', 'vw-bgcolor-state-spy-1d-2026-12-11']
const BARS = { 'vw-bgcolor-state-rddt-1d-2026-12-11': 685, 'vw-bgcolor-state-spy-1d-2026-12-11': 8526 }

describe('BG-STATE — a bgcolor read from state, graded bar by bar against TradingView', () => {
  // ⭐ AS PRODUCTION RUNS IT: the runtime pane on (PINE_RUNTIME_STAGE=all), so the member door's document is the one a
  // member gets; every script graded (the per-script gates are not what this rail measures)
  beforeAll(() => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  for (const id of CAPTURES) {
    it(`${id}: all three state bgcolors are DRAWN and agree on every graded bar`, () => {
      const cap = loadCapture(path.join(HARNESS_DIR, `${id}.json`)).capture
      const ours = runOurSide(cap)
      expect(ours.ok, JSON.stringify(ours.refusal)).toBe(true)
      const g = gradePaints(cap, ours)
      expect(g.unpaired).toEqual([])
      const bg = g.rows.filter((r) => r.kind === 'bgcolor')
      expect(bg.map((r) => r.title)).toEqual(['B1_trend', 'B2_fade', 'B3_latch'])
      for (const r of bg) {
        // ⛔ NOT withheld, NOT na-folded: each is drawn from the run and compared
        expect(r.state, `${id} ${r.title}: ${JSON.stringify(r.first || r.reason)}`).toBe('agree')
        expect(r.differ, r.title).toBe(0)
        expect(r.vendorPainted, r.title).toBeGreaterThan(0)
        // ⭐ the warm-up bars too (bar 0 on: B1 red, B2 fading, B3 na), never excused as warm-up
        if (r.warmup) expect(r.warmup.differ, `${r.title} warm-up`).toBe(0)
      }
      // non-vacuity: the grade covers (almost) the whole chart, the warm-up apart
      expect(Math.min(...bg.map((r) => r.compared))).toBeGreaterThan(BARS[id] - 60)
    }, 300000)
  }

  it('the bar-0 facts the capture states: B1 red, B2 painting bars 0-3, B3 na until the first crossover', () => {
    const cap = loadCapture(path.join(HARNESS_DIR, 'vw-bgcolor-state-rddt-1d-2026-12-11.json')).capture
    const v = vendorPaints(cap).filter((p) => p.kind === 'bgcolor')
    const [b1, b2, b3] = v.map((p) => p.colors || p.values || [])
    // read through the grader's own reader (`#RRGGBBAA`; `na` paints nothing: #00000000). EVIDENCE: B1 red #F23645 at
    // transparency 85 = alpha 38 (0x26) from bar 0; B2 `color.blue` #2962FF faded 60 + since*8 with since 1-4 on bars
    // 0-3: alpha 82 / 61 / 41 / 20 (round half up), then na; B3 na until the first crossover
    expect(b1.slice(0, 2)).toEqual(['#f2364526', '#f2364526'])
    expect(b2.slice(0, 5)).toEqual(['#2962ff52', '#2962ff3d', '#2962ff29', '#2962ff14', '#00000000'])
    expect(b3[0]).toBe('#00000000')
  })
})

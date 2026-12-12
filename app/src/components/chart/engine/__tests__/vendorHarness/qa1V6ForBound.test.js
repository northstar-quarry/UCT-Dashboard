// app/src/components/chart/engine/__tests__/vendorHarness/qa1V6ForBound.test.js
//
// ⭐⭐ Q-A1 CAPTURED (#4836, `vw-v6-for-bound-spy-1d-2026-12-11`): Pine v6 re-reads a `for` loop's `to` bound before
// every pass (L02-L05, `by` included: L04) and reads its `by` step ONCE (L06 = 10 passes). Graded on every bar with the
// runtime pane on (the lane that runs a loop whose body moves its bound).
import { describe, it, expect, vi, beforeAll } from 'vitest'
import path from 'node:path'

vi.setConfig({ testTimeout: 600000 })
vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
const { runHarness, REPO } = await import('./harness')
const { __permitRuntimePaneForTests } = await import('../../runtimePaneGate')
const { __allowEveryRuntimeScriptForTests } = await import('../../runtimeKill')

describe('Q-A1 — the v6 `for` bound and step, every bar', () => {
  beforeAll(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })
  it('L00-L06 MATCH the vendor (the step moved by the body is read once)', () => {
    const run = runHarness([path.join(REPO, 'tests/fixtures/vendor/harness/vw-v6-for-bound-spy-1d-2026-12-11.json')])
    const r = run.results[0]
    expect(r.verdict, r.reason).toBe('MATCH')
    const titles = r.plots.map((p) => p.title).sort()
    expect(titles).toEqual(['L00_bar_index_CONTROL', 'L01_close_CONTROL', 'L02_name_bound_grows', 'L03_array_bound_grows',
      'L04_bound_shrinks_below_counter', 'L05_counting_down', 'L06_step_reread'])
    for (const p of r.plots) expect(p.stats.compared, p.title).toBeGreaterThan(8000)
  })
})

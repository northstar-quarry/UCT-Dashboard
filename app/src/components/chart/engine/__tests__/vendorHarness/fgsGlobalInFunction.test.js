// app/src/components/chart/engine/__tests__/vendorHarness/fgsGlobalInFunction.test.js
//
// ⭐⭐ U-FGS CAPTURED (#4836, `vw-fn-global-window{,-v5}-{rddt,spy}-1d-2026-12-11`; docs/pine/evidence/
// 2026-12-11-capture-gated-top5/EVIDENCE.md item 1): a global read inside a function is its value AT EACH CALL, and
// its history and every window run over that call site's own calls: windows (W02 / W04), `ta.change` (W06, W12b:
// one ring per call site), block reads (W08), and globals bound once (W13 plain, W14 pure). Graded on every bar with
// the runtime pane on. A row this lane still cannot address is withheld by name (INCONCLUSIVE), never a wrong value.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import path from 'node:path'

vi.setConfig({ testTimeout: 600000 })
vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
const { runHarness, REPO } = await import('./harness')
const { __permitRuntimePaneForTests } = await import('../../runtimePaneGate')
const { __allowEveryRuntimeScriptForTests } = await import('../../runtimeKill')

describe('U-FGS — a global inside a function, every bar', () => {
  beforeAll(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })
  for (const id of ['vw-fn-global-window-rddt-1d-2026-12-11', 'vw-fn-global-window-spy-1d-2026-12-11',
    'vw-fn-global-window-v5-rddt-1d-2026-12-11', 'vw-fn-global-window-v5-spy-1d-2026-12-11']) {
    it(`${id}: no plot DIVERGEs, and the captured rows MATCH`, () => {
      const run = runHarness([path.join(REPO, 'tests/fixtures/vendor/harness', `${id}.json`)])
      const r = run.results[0]
      const table = (r.plots || []).map((p) => `${p.title}=${p.verdict}${p.verdict === 'MATCH' ? '' : ` (${String(p.reason).slice(0, 120)})`}`).join('\n')
      expect(r.plots && r.plots.length, `${r.verdict}: ${r.reason}`).toBeGreaterThan(0)
      expect((r.plots || []).filter((p) => p.verdict === 'DIVERGE').map((p) => p.title), table).toEqual([])
      expect((r.plots || []).filter((p) => p.verdict !== 'MATCH').map((p) => p.title), table).toEqual([])
    })
  }
})

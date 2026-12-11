// app/src/components/chart/engine/__tests__/vendorHarness/w6U1ReceiversHarness.test.js
//
// ⭐⭐ W6-U1 CAPTURED (#4836): the three receiver probes graded on every bar with the runtime pane on.
// get-float U03 and get-int U04 (the script's `get` beats the built-in) MATCH. pick-int U08 (an `array<int>` runs the
// `array<float>` overload) is pinned in `runtime/__tests__/w6U1Receivers.test.js` where the receiver is typed; on the
// probe's own spelling (`ai = array.from(1, 2)`, two overloads) this lane does not yet type the slot's elements, so it
// stays refused by name (`runtime:udt-method`) and is graded INCONCLUSIVE, never a wrong value.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import path from 'node:path'

vi.setConfig({ testTimeout: 600000 })
vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
const { runHarness, REPO } = await import('./harness')
const { __permitRuntimePaneForTests } = await import('../../runtimePaneGate')
const { __allowEveryRuntimeScriptForTests } = await import('../../runtimeKill')

describe('W6-U1 receivers, every bar', () => {
  beforeAll(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })
  for (const [f, want] of [['get-float', 'MATCH'], ['get-int', 'MATCH'], ['pick-int', 'INCONCLUSIVE']]) {
    it(`vw-w6-receivers-${f}: ${want}`, () => {
      const run = runHarness([path.join(REPO, `tests/fixtures/vendor/harness/vw-w6-receivers-${f}-spy-1d-2026-12-11.json`)])
      const r = run.results[0]
      expect(r.verdict, r.reason).toBe(want)
      if (want !== 'MATCH') expect(r.reason).toMatch(/udt-method/)
    })
  }
})

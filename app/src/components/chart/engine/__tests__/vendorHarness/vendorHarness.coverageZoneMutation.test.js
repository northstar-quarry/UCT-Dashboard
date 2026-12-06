// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.coverageZoneMutation.test.js
//
// COVERAGE AUDIT 2026-12-06, item 1: box/line MUTATION and extend-until-filled zones.
//
// Two community scripts that build zones and then MUTATE them every bar, graded against
// their TradingView captures with the runtime pane on:
//   - Fair Value Gap (SpaceManBTC): a box per gap, `box.set_top` / `box.set_bottom` shrink it
//     as price trades into it, `box.delete` on fill.
//   - Sweep Reversal Map Plus (Herman): `box.set_right` walks each zone right until it is swept,
//     plus `line.set_x2` / `box.set_top` / `box.set_bottom`.
// Each must grade MATCH, objects v1 MATCH and objects v2 MATCH (records paired field by field).
//
// MUTANT (proved red when written): make `box.set_right` / `set_top` / `set_bottom` write nothing
// in `runtime/objectStore.js` SETTERS; both captures then leave MATCH.
import { describe, it, expect, vi, afterEach } from 'vitest'
import path from 'node:path'

import { gradeCapture, loadCapture, HARNESS_DIR } from './harness'

afterEach(() => { vi.unstubAllEnvs() })
const T = 600000

const runtimePane = () => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
}

const ZONE_SCRIPTS = [
  { id: 'fair-value-gap-rddt-1d-2026-11-15', ops: ['box.set_top', 'box.set_bottom', 'box.delete'] },
  { id: 'high_engagement__23-sweep-reversal-map-plus-herman-rddt-1d-2026-11-15', ops: ['box.set_right'] },
  { id: 'high_engagement__23-sweep-reversal-map-plus-herman-spy-1d-2026-11-15', ops: ['box.set_right'] },
]

describe('coverage item 1: mutated zones match TradingView', () => {
  for (const { id, ops } of ZONE_SCRIPTS) {
    it(`${id} mutates its zones (${ops.join(', ')}) and grades MATCH`, () => {
      runtimePane()
      const c = loadCapture(path.join(HARNESS_DIR, `${id}.json`)).capture
      expect(c, `${id} is a v1 capture`).toBeTruthy()
      for (const op of ops) expect(c.source.text, `${id} really calls ${op}`).toContain(`${op}(`)
      const { verdict, ours, objectsV2 } = gradeCapture(c)
      expect(ours && ours.ok, ours && ours.refusal).toBe(true)
      expect(verdict.verdict, verdict.reason).toBe('MATCH')
      expect(verdict.objects && verdict.objects.verdict, verdict.objects && verdict.objects.reason).toBe('MATCH')
      expect(objectsV2 && objectsV2.verdict, JSON.stringify(objectsV2 && objectsV2.reason)).toBe('MATCH')
    }, T)
  }
})

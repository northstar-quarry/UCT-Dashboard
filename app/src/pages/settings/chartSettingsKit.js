// The Charts section's engine-backed half, loaded when the member opens that section (Lane E2, 2026-12-23).
//
// Settings > Charts edits `chart_settings` through `mergeChartSettings` and `keepIndicatorState`, and those need the
// chart engine (`engine/nativeRegistry`, the Pine interpreter: ~850 KB compressed). Imported statically they made
// every Settings visit download the engine before the page could paint, on a phone too, and `/settings` went over
// its byte budget (docs/test-data/phone-perf-budgets.json). Nothing else in Settings needs them, so they arrive
// with the Charts section: the section paints whole once they are here (never card by card), and a failed load
// says so with Retry. The chunk is the one the chart pages share, so after any chart was opened it is cached.
//
// ⛔ Import only `./chartSettingsKitImpl` DYNAMICALLY. A static import here puts the engine back on Settings' first
// paint (`__tests__/entryExcludesChartEngine.test.js` walks Settings' static closure and fails on that edge).
import { useCallback, useEffect, useState } from 'react'

let kit = null
let pending = null
let importKit = () => import('./chartSettingsKitImpl')

/** Tests only: stand in for the chunk (a failed load cannot be staged through the module mock, which caches). */
export function setChartSettingsKitImportForTest(fn) { importKit = fn; kit = null; pending = null }

/** The kit, or a promise of it. A failed load is forgotten so the next call asks again. */
export function loadChartSettingsKit() {
  if (kit) return Promise.resolve(kit)
  if (!pending) {
    pending = importKit().then(
      (m) => { kit = m; return m },
      (e) => { pending = null; throw e },
    )
  }
  return pending
}

/** `{ kit, failed, retry }`: `kit` is null until loaded; it starts loading once `wanted` is true. */
export function useChartSettingsKit(wanted) {
  const [state, setState] = useState(() => ({ kit, failed: false }))
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!wanted || state.kit) return undefined
    let live = true
    loadChartSettingsKit().then(
      (m) => { if (live) setState({ kit: m, failed: false }) },
      () => { if (live) setState({ kit: null, failed: true }) },
    )
    return () => { live = false }
  }, [wanted, state.kit, attempt])
  const retry = useCallback(() => { setState({ kit: null, failed: false }); setAttempt((n) => n + 1) }, [])
  return { kit: state.kit, failed: state.failed, retry }
}

// app/src/components/chart/engine/jsLane/install.js
//
// ⭐⭐ THE SCRIPT LANE, INSTALLED INTO THE REGISTRY (2026-11-29): imported for its effect by the main thread (the chart,
// `StockChart.jsx`), never by a worker's graph (a worker built as one file cannot split the sandbox's own `import()`).
// ⛔ The registry holds a hook only (`nativeRegistry.registerScriptLane`); the lane's code is here, with the chart, and the
// sandbox itself (its prelude and the QuickJS wasm) is fetched the first time a script document is computed.
import { registerScriptLane } from '../nativeRegistry.js'
import { createJsWorkerClient } from './jsWorkerClient.js'
import { packBars } from './packBars.js'
import { scriptRunStopOf } from './scriptStops.js'
import { installScriptSandbox, scriptColumnsFor, scriptRunPendingOf } from '../scriptColumns.js'

const canWork = typeof Worker === 'function' && typeof window !== 'undefined'
installScriptSandbox({
  // ⭐⭐ (2026-12-12) every run goes to the background worker where there is one (`jsWorkerClient.js`)
  ...(canWork ? { client: createJsWorkerClient(), pack: packBars } : {}),
  load: () => import('./jsSandbox.js').then(async (m) => ({ Q: await m.loadSandbox(), run: m.runScript, ScriptLaneError: m.ScriptLaneError })),
})
registerScriptLane({ columnsFor: scriptColumnsFor, pendingOf: scriptRunPendingOf, stopOf: scriptRunStopOf })

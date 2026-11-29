// app/src/components/chart/engine/jsLane/install.js
//
// ⭐⭐ THE SCRIPT LANE'S SANDBOX, INSTALLED INTO THE REGISTRY (2026-11-29): imported for its effect by the main thread
// (the chart, `StockChart.jsx`), never by a worker's graph (a worker built as one file cannot split the sandbox's own
// `import()`; `scriptColumns.installScriptSandbox`).
// ⛔ LAZY: this module is on the chart's first open, so it carries only the loader. The sandbox (its prelude and the
// QuickJS wasm) is fetched the first time a script document is computed (the first-open byte budget).
import { installScriptSandbox } from '../scriptColumns.js'

installScriptSandbox({
  load: () => import('./jsSandbox.js').then(async (m) => ({ Q: await m.loadSandbox(), run: m.runScript, ScriptLaneError: m.ScriptLaneError })),
})

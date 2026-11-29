// app/src/components/chart/engine/jsLane/install.js
//
// ⭐⭐ THE SCRIPT LANE'S SANDBOX, INSTALLED INTO THE REGISTRY (2026-11-29): imported for its effect by the main thread
// (the chart, `StockChart.jsx`), never by a worker's graph (a worker built as one file cannot split the sandbox's own
// `import()`; `scriptColumns.installScriptSandbox`).
import { installScriptSandbox } from '../scriptColumns.js'
import { loadSandbox, runScript, ScriptLaneError } from './jsSandbox.js'

installScriptSandbox({ load: loadSandbox, run: runScript, ScriptLaneError })

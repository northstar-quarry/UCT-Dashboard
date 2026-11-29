// app/src/components/chart/engine/jsLane/jsSandbox.js
//
// ⭐⭐ THE UCT SCRIPT LANE — the sandbox. A member's (or the assistant's) JavaScript indicator runs in QuickJS compiled to
// WebAssembly: no network, no DOM, no storage, no timers, a deadline and a memory ceiling. The host hands it the bars
// and the point-in-time data columns it declared, as JSON, and reads its output columns back, as JSON. One call per run.
//
// ⛔ WHY NOT `new Function` / a Worker: a shared indicator runs on OTHER members' charts, and plain JavaScript in a page
// or a worker can call `fetch` with the member's session. QuickJS cannot.
// ⛔ Loaded on demand (`loadSandbox`): the wasm is fetched only when a script-lane indicator is first computed, never on
// a page's first open.
import { PRELUDE } from './prelude.js'

/** The limits every run gets (Deepvue's are ~1 s and 64 MiB per call; ours are per whole run of every bar). */
export const LIMITS = Object.freeze({ deadlineMs: 2000, memoryBytes: 64 * 1024 * 1024, stackBytes: 512 * 1024 })
/** The most bars one run reads (a run is O(bars), each helper O(length)). */
export const MAX_BARS = 5000
/** The longest script accepted. */
export const MAX_SOURCE_CHARS = 60000

let modulePromise = null
/** The QuickJS module, loaded once per page (or test process). */
export function loadSandbox() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const [{ newQuickJSWASMModuleFromVariant }, variantMod] = await Promise.all([
        import('quickjs-emscripten-core'),
        import('@jitl/quickjs-wasmfile-release-sync'),
      ])
      return newQuickJSWASMModuleFromVariant(variantMod.default || variantMod)
    })()
    modulePromise.catch(() => { modulePromise = null })
  }
  return modulePromise
}

export class ScriptLaneError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

/**
 * Run `source` over `bars` in a fresh sandbox.
 * @param {object} QuickJS          the loaded module (`await loadSandbox()`)
 * @param {string} source           the indicator's JavaScript (calls `indicator({...})`)
 * @param {{bars: {t, o, h, l, c, v}[], inputs?: object, data?: Record<string, (number|null)[]>}} input
 * @returns {{meta: object, columns: Record<string, Float64Array>}}
 * @throws {ScriptLaneError} code: `script:too-long` | `script:too-many-bars` | `script:syntax` | `script:runtime` |
 *   `script:deadline` | `script:memory` | `script:shape`
 */
export function runScript(QuickJS, source, { bars, inputs = {}, data = {} }, limits = LIMITS) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_CHARS) {
    throw new ScriptLaneError('script:too-long', `a script is at most ${MAX_SOURCE_CHARS} characters`)
  }
  const list = Array.isArray(bars) ? bars : []
  if (list.length > MAX_BARS) throw new ScriptLaneError('script:too-many-bars', `a script reads at most ${MAX_BARS} bars`)
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(limits.memoryBytes)
  runtime.setMaxStackSize(limits.stackBytes)
  const deadline = Date.now() + limits.deadlineMs
  let timedOut = false
  runtime.setInterruptHandler(() => { if (Date.now() > deadline) { timedOut = true; return true } return false })
  const vm = runtime.newContext()
  try {
    const step = (code, what) => {
      const r = vm.evalCode(code, what)
      if (r.error) {
        const e = vm.dump(r.error)
        r.error.dispose()
        const msg = e && typeof e === 'object' ? `${e.name || 'Error'}: ${e.message || ''}` : String(e)
        if (timedOut) throw new ScriptLaneError('script:deadline', `the script ran past ${limits.deadlineMs} ms and was stopped`)
        if (/out of memory/i.test(msg)) throw new ScriptLaneError('script:memory', 'the script used more memory than a script may')
        if (/SyntaxError/.test(msg)) throw new ScriptLaneError('script:syntax', msg)
        throw new ScriptLaneError('script:runtime', msg)
      }
      const v = vm.dump(r.value)
      r.value.dispose()
      return v
    }
    step(PRELUDE, 'uct-prelude.js')
    step(source, 'indicator.js')
    const payload = {
      bars: list.map((b) => [b.o, b.h, b.l, b.c, b.v, typeof b.t === 'number' ? b.t : Date.parse(b.t)]),
      inputs, data,
    }
    const json = step(`__run(${JSON.stringify(payload)})`, 'uct-run.js')
    let parsed
    try { parsed = JSON.parse(json) } catch { throw new ScriptLaneError('script:shape', 'the script returned no readable result') }
    const columns = {}
    for (const [k, col] of Object.entries(parsed.columns || {})) {
      columns[k] = Float64Array.from(col, (v) => (typeof v === 'number' ? v : NaN))
    }
    return { meta: parsed.meta, columns }
  } finally {
    vm.dispose()
    runtime.dispose()
  }
}

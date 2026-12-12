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
import { scriptReadPlan, SCRIPT_READS_UNDECLARED_GUARD as SCRIPT_READS_UNDECLARED } from './scriptReads.js'
import BOUNDS from './drawingBounds.json'
import { SCRIPT_WINDOW_BARS } from './scriptWindow.js'

/** ⭐⭐ (2026-11-30, gap #2) the drawing caps every run is handed (`drawingBounds.json`, the one source: the server lane and
 *  the model's contract read the same file). */
export const DRAWING_CAPS = Object.freeze({ maxDrawings: BOUNDS.maxDrawings, maxTableCells: BOUNDS.maxTableCells, maxTextChars: BOUNDS.maxTextChars })
/** A refusal the prelude raised by name: `UCT-REFUSED[<guard>] <sentence>` (`prelude.js::__refuse`). */
export function preludeRefusalOf(msg) {
  const s = String(msg || '')
  const at = s.indexOf('UCT-REFUSED[')
  if (at < 0) return null
  const end = s.indexOf('] ', at)
  if (end < 0) return null
  return { guard: s.slice(at + 12, end), message: s.slice(end + 2).trim() }
}

/** Every read key a supply allows (`scriptReads.js::scriptReadPlan`, the one rule). */
function readKeysOf(reads) {
  return scriptReadPlan({ compute: { kind: 'script', symbols: reads.symbols || [], timeframes: reads.timeframes || [] } }).map((r) => r.key)
}

/** The limits every run gets (Deepvue's are ~1 s and 64 MiB per call; ours are per whole run of every bar). */
export const LIMITS = Object.freeze({ deadlineMs: 2000, memoryBytes: 64 * 1024 * 1024, stackBytes: 512 * 1024 })
/** The most bars one run reads (a run is O(bars), each helper O(length)). ⛔ The chart never hands it more: a longer chart
 *  runs on its newest bars and says so (`scriptWindow.js`). */
export const MAX_BARS = SCRIPT_WINDOW_BARS
/** The longest script accepted. */
export const MAX_SOURCE_CHARS = 60000

/**
 * ⛔⛔ (2026-11-30) A bar's time as the prelude reads it (`bar.time`: ms since 1970, UTC, `script_lane_contract.md`).
 * The chart's bars carry a D/W/M bar as its ISO date (-> UTC midnight of that date) and an intraday bar as unix SECONDS,
 * which this handed over verbatim: every intraday `bar.time` was 1000x small and `bar.session` read January 1970. A
 * number below 1e11 is seconds (1e11 ms is 1973). The server lane (`script_server_lane._ms`) is the twin of this rule.
 */
export function barTimeMs(t) {
  if (typeof t === 'number') return Number.isFinite(t) ? (t < 1e11 ? t * 1000 : t) : null
  if (typeof t === 'string') { const ms = Date.parse(t); return Number.isFinite(ms) ? ms : null }
  return null
}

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
 * @param {{bars: {t, o, h, l, c, v}[], inputs?: object, data?: Record<string, (number|null)[]>,
 *   reads?: {symbols: string[], timeframes: string[], read: (key: string) => {v: (number|null)[]} | {guard, message}}}} input
 *   `reads` (2026-11-30, gap #1): the other symbols and higher timeframes this run supplies (the stored document's
 *   declaration) and the host's reader of ONE read (`scriptReads.js::readKey`), asked by the script the first time it
 *   reads it. Its time is not counted against the deadline (the formula lane's compute, not the script's); a refusal it
 *   answers stops the run under its own guard. Absent: every `bar.symbol` / `bar.tf` reads `null` (the builder's check).
 * @returns {{meta: object, columns: Record<string, Float64Array>, drawings: object[]}} `drawings` (gap #2): the labels,
 *   boxes, lines and tables alive after the last bar, `{id, kind, born, at, props, cells?}` (`prelude.js::__draw`)
 * @throws {ScriptLaneError} code: `script:too-long` | `script:too-many-bars` | `script:syntax` | `script:runtime` |
 *   `script:deadline` | `script:memory` | `script:shape` | `script:reads-undeclared` | a read's own refusal
 */
export function runScript(QuickJS, source, { bars, inputs = {}, data = {}, reads = null }, limits = LIMITS) {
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
  let hostMs = 0                       // the host's own read time, never the script's
  runtime.setInterruptHandler(() => { if (Date.now() - hostMs > deadline) { timedOut = true; return true } return false })
  const vm = runtime.newContext()
  let readRefusal = null               // the refusal a read answered, raised as itself when the run stops on it
  try {
    if (reads && typeof reads.read === 'function') {
      const allowed = new Set(readKeysOf(reads))
      let calls = 0
      const fn = vm.newFunction('__uctHostRead', (keyHandle) => {
        const t0 = Date.now()
        try {
          const key = vm.getString(keyHandle)
          calls += 1
          let ans
          if (!allowed.has(key) || calls > allowed.size) ans = { guard: SCRIPT_READS_UNDECLARED, message: `the script asked for a read it does not declare (${key})` }
          else {
            try { ans = reads.read(key) } catch (err) { ans = { guard: (err && err.guard) || 'script:runtime', message: String((err && err.message) || err) } }
            ans = ans || { guard: 'script:runtime', message: `the read ${key} could not be computed` }
          }
          if (!Array.isArray(ans.v)) { readRefusal = readRefusal || { guard: ans.guard, message: ans.message }; return vm.newString('{}') }
          return vm.newString(JSON.stringify({ v: ans.v }))
        } finally {
          hostMs += Date.now() - t0
        }
      })
      vm.setProp(vm.global, '__uctHostRead', fn)
      fn.dispose()
    }
    const step = (code, what) => {
      const r = vm.evalCode(code, what)
      if (r.error) {
        const e = vm.dump(r.error)
        r.error.dispose()
        const msg = e && typeof e === 'object' ? `${e.name || 'Error'}: ${e.message || ''}` : String(e)
        if (readRefusal) throw new ScriptLaneError(readRefusal.guard, readRefusal.message)
        if (timedOut) throw new ScriptLaneError('script:deadline', `the script ran past ${limits.deadlineMs} ms and was stopped`)
        const named = preludeRefusalOf(msg)
        if (named) throw new ScriptLaneError(named.guard, named.message)
        if (msg.indexOf('UCT-READS-UNDECLARED:') >= 0) throw new ScriptLaneError(SCRIPT_READS_UNDECLARED, msg.slice(msg.indexOf('UCT-READS-UNDECLARED:') + 21).trim())
        if (/out of memory/i.test(msg)) throw new ScriptLaneError('script:memory', 'the script used more memory than a script may')
        // the line of the script's own file the error names, for its author (QuickJS's stack: `at compute (indicator.js:12)`)
        const at = /indicator\.js:(\d+)/.exec(String((e && e.stack) || ''))
        const where = at ? `${msg}, line ${at[1]}` : msg
        if (/SyntaxError/.test(msg)) throw new ScriptLaneError('script:syntax', where)
        throw new ScriptLaneError('script:runtime', where)
      }
      const v = vm.dump(r.value)
      r.value.dispose()
      return v
    }
    step(PRELUDE, 'uct-prelude.js')
    step(source, 'indicator.js')
    const payload = {
      bars: list.map((b) => [b.o, b.h, b.l, b.c, b.v, barTimeMs(b.t)]),
      inputs, data, caps: DRAWING_CAPS,
      ...(reads && typeof reads.read === 'function' ? { reads: { symbols: reads.symbols || [], timeframes: reads.timeframes || [] } } : {}),
    }
    const json = step(`__run(${JSON.stringify(payload)})`, 'uct-run.js')
    // ⛔ a refused read stops the run even when the script caught the error it raised: nothing is drawn around a hole
    if (readRefusal !== null) throw new ScriptLaneError(String(readRefusal.guard), readRefusal.message)
    let parsed
    try { parsed = JSON.parse(json) } catch { throw new ScriptLaneError('script:shape', 'the script returned no readable result') }
    const columns = {}
    for (const [k, col] of Object.entries(parsed.columns || {})) {
      columns[k] = Float64Array.from(col, (v) => (typeof v === 'number' ? v : NaN))
    }
    return { meta: parsed.meta, columns, drawings: Array.isArray(parsed.drawings) ? parsed.drawings : [] }
  } finally {
    vm.dispose()
    runtime.dispose()
  }
}

// app/src/components/chart/engine/jsLane/jsRun.js
//
// ⭐⭐ THE UCT SCRIPT LANE — the sandbox. A member's (or the assistant's) JavaScript indicator runs in QuickJS compiled to
// WebAssembly: no network, no DOM, no storage, no timers, a deadline and a memory ceiling. The host hands it the bars
// and the point-in-time data columns it declared, as JSON, and reads its output columns back, as JSON. One call per run.
//
// ⛔ WHY NOT `new Function` / a Worker: a shared indicator runs on OTHER members' charts, and plain JavaScript in a page
// or a worker can call `fetch` with the member's session. QuickJS cannot.
// This file is the run alone: the page loads its QuickJS in `jsSandbox.js`, the background worker in `jsWorker.js`.
import { PRELUDE } from './prelude.js'
import { scriptReadPlan, parseReadKey, SCRIPT_READ_BACK_MAX, SCRIPT_READS_UNDECLARED_GUARD as SCRIPT_READS_UNDECLARED } from './scriptReads.js'
import BOUNDS from './drawingBounds.json'
import { barTimeMs, scriptTicker } from './packBars.js'
import { SCRIPT_MAX_BARS, SCRIPT_MAX_SOURCE_CHARS, limitsFor, workSentence, clockSentence } from './scriptLimits.js'

/** ⭐⭐ (2026-11-30, gap #2) the drawing caps every run is handed (`drawingBounds.json`, the one source: the server lane and
 *  the model's contract read the same file). */
export const DRAWING_CAPS = Object.freeze({ maxDrawings: BOUNDS.maxDrawings, maxTableCells: BOUNDS.maxTableCells, maxTextChars: BOUNDS.maxTextChars, maxFutureBars: BOUNDS.maxFutureBars })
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

/** The most bars one run reads (a run is O(bars), each helper O(length)). ⛔ The chart never hands it more: a longer chart
 *  runs on its newest bars and says so (`scriptWindow.js`). */
export const MAX_BARS = SCRIPT_MAX_BARS
/** The longest script accepted. */
export const MAX_SOURCE_CHARS = SCRIPT_MAX_SOURCE_CHARS

export { barTimeMs, scriptTicker }

export class ScriptLaneError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; if (extra) Object.assign(this, extra) }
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
 *   `ticker` (2026-12-21): the symbol of the chart this run is for, read by the script as `bar.ticker` (`scriptTicker`);
 *   absent, `bar.ticker` is ''.
 *   `inspect` (2026-12-27): the author is looking inside this run: the answer also carries `inspect: {logs: {bar: [line]},
 *   logsDropped, named: {name: (number|null)[]}}` (what `bar.log` wrote, and the `bar.set` series), and a run that stops
 *   throws with `inspect: {logs, logsDropped, stoppedAt}`. Off (every chart, alert and scan), nothing is kept.
 * @returns {{meta: object, columns: Record<string, Float64Array>, drawings: object[], dropped: Record<string, number>}}
 *   `drawings` (gap #2): the labels, boxes, lines and tables alive after the last bar, `{id, kind, born, at, props, cells?}`
 *   (`prelude.js::__draw`); `dropped` (2026-12-22): by kind, how many are missing because the newest `maxDrawings` of that
 *   kind took their place (`{line: 120}`; `{}` when none)
 * @throws {ScriptLaneError} code: `script:too-long` | `script:too-many-bars` | `script:syntax` | `script:runtime` |
 *   `script:work-limit` (its work, the same on any computer) | `script:deadline` (the clock) | `script:memory` | `script:shape` | `script:reads-undeclared` | a read's own refusal
 */
export function runScript(QuickJS, source, { bars, inputs = {}, data = {}, reads = null, ticker = '', inspect = false }, limits = null) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_CHARS) {
    throw new ScriptLaneError('script:too-long', `a script is at most ${MAX_SOURCE_CHARS} characters`)
  }
  const list = Array.isArray(bars) ? bars : []
  if (list.length > MAX_BARS) throw new ScriptLaneError('script:too-many-bars', `a script reads at most ${MAX_BARS} bars`)
  const lim = { ...limitsFor(list.length, { page: true }), ...(limits || {}) }
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(lim.memoryBytes)
  runtime.setMaxStackSize(lim.stackBytes)
  const deadline = Date.now() + lim.deadlineMs
  let timedOut = false
  let ticks = 0                        // the work done: one tick is 10,000 jumps and calls, on any computer
  let overworked = false
  let reading = false
  let hostMs = 0                       // the host's own read time, never the script's
  runtime.setInterruptHandler(() => {
    ticks += 1
    if (reading) return false            // the host reading where a stopped run got to (`reachedBar`)
    if (ticks > lim.ticks) { overworked = true; return true }
    if (Date.now() - hostMs > deadline) { timedOut = true; return true }
    return false
  })
  const vm = runtime.newContext()
  let readRefusal = null               // the refusal a read answered, raised as itself when the run stops on it
  try {
    // ⭐⭐ (2026-12-21) A WINDOW'S SUM OF THE CHART'S OWN PRICES, SUMMED HERE. An average of 200 bars summed its window again on
    // every bar inside the sandbox (an interpreter): four long averages were most of a Deepvue exposure oscillator's two
    // seconds. The chart's own open, high, low, close, volume and their hl2 / hlc3 / ohlc4 never change during a run (a
    // built-in cannot be set), so the window sums of one (name, length) are made once, here, IN THE SAME ORDER from the SAME
    // values the sandbox holds (the run's own JSON of the bars), so every sum is the same double. NaN is "no value" (a
    // window with a bar that has none). The prelude asks only where this exists ('prelude.js::__total'); the server's own
    // run (Python's QuickJS) has no such function and sums in the sandbox, as before.
    let rowsForTotals = null
    const totalsFn = vm.newFunction('__uctHostTotals', (nameHandle, lenHandle) => {
      const name = vm.getString(nameHandle), len = vm.getNumber(lenHandle)
      if (rowsForTotals === null) rowsForTotals = JSON.parse(JSON.stringify(list.map((b) => [b.o, b.h, b.l, b.c, b.v])))
      const n = rowsForTotals.length, a = new Array(n)
      for (let j = 0; j < n; j++) {
        const r = rowsForTotals[j]
        // (2026-12-22) an average of a missing price is missing, as the sandbox's own ('prelude.js::__run')
        const gap = (name === 'hl2' || name === 'hlc3' || name === 'ohlc4') && (r[1] === null || r[2] === null || (name !== 'hl2' && r[3] === null) || (name === 'ohlc4' && r[0] === null))
        a[j] = gap ? null : name === 'open' ? r[0] : name === 'high' ? r[1] : name === 'low' ? r[2] : name === 'close' ? r[3] : name === 'volume' ? r[4]
          : name === 'hl2' ? (r[1] + r[2]) / 2 : name === 'hlc3' ? (r[1] + r[2] + r[3]) / 3 : (r[0] + r[1] + r[2] + r[3]) / 4
      }
      const col = new Float64Array(n).fill(NaN)
      for (let j = len - 1; j < n; j++) {
        let s = 0, ok = true
        for (let k = j - len + 1; k <= j; k++) { const v = a[k]; if (typeof v !== 'number' || !Number.isFinite(v)) { ok = false; break } s += v }
        if (ok) col[j] = s
      }
      return vm.newArrayBuffer(col.buffer)
    })
    vm.setProp(vm.global, '__uctHostTotals', totalsFn)
    totalsFn.dispose()
    if (reads && typeof reads.read === 'function') {
      const allowed = new Set(readKeysOf(reads))
      let calls = 0
      const fn = vm.newFunction('__uctHostRead', (keyHandle) => {
        const t0 = Date.now()
        try {
          const key = vm.getString(keyHandle)
          calls += 1
          let ans
          // (2026-12-13) a read k closed periods back (`|k`) is allowed where its declared read is
          const parsed = parseReadKey(key)
          if (!parsed || !allowed.has(parsed.base) || calls > allowed.size * (SCRIPT_READ_BACK_MAX + 1)) ans = { guard: SCRIPT_READS_UNDECLARED, message: `the script asked for a read it does not declare (${key})` }
          else {
            try { ans = reads.read(key) } catch (err) { ans = { guard: (err && err.guard) || 'script:runtime', message: String((err && err.message) || err) } }
            ans = ans || { guard: 'script:runtime', message: `the read ${key} could not be computed` }
          }
          if (!Array.isArray(ans.v)) { readRefusal = readRefusal || { guard: ans.guard, message: ans.message }; return vm.newString('{}') }
          return vm.newString(JSON.stringify(ans.pending ? { v: ans.v, pending: 1 } : { v: ans.v }))
        } finally {
          hostMs += Date.now() - t0
        }
      })
      vm.setProp(vm.global, '__uctHostRead', fn)
      fn.dispose()
    }
    const reachedBar = () => {
      reading = true
      try {
        const r = vm.evalCode('typeof __i === "number" ? __i : -1', 'uct-reached.js')
        if (r.error) { r.error.dispose(); return null }
        const v = vm.dump(r.value); r.value.dispose()
        return Number.isInteger(v) && v >= 0 ? v : null
      } finally { reading = false }
    }
    const step = (code, what) => {
      const r = vm.evalCode(code, what)
      if (r.error) {
        const e = vm.dump(r.error)
        r.error.dispose()
        const msg = e && typeof e === 'object' ? `${e.name || 'Error'}: ${e.message || ''}` : String(e)
        if (readRefusal) throw new ScriptLaneError(readRefusal.guard, readRefusal.message)
        // ⭐⭐ (2026-12-21) ...with the bar it had reached: a program whose work grows with the square of the history (a loop
        // over every earlier bar, on every bar) stops on a long chart and fits a shorter one, and the bar says how short
        // (`scriptColumns.js` fitBarsOf)
        if (overworked) throw new ScriptLaneError('script:work-limit', workSentence(list.length), { reached: reachedBar(), bars: list.length })
        if (timedOut) throw new ScriptLaneError('script:deadline', clockSentence(lim.deadlineMs), { reached: reachedBar(), bars: list.length })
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
    // (2026-12-27) what `bar.log` kept before a run stopped (`prelude.js` __LOG), read from the still-living sandbox
    const loggedSoFar = () => {
      reading = true
      try {
        const r = vm.evalCode('typeof __LOG === "object" && __LOG ? JSON.stringify({ logs: __LOG.lines, logsDropped: __LOG.dropped }) : "null"', 'uct-logged.js')
        if (r.error) { r.error.dispose(); return null }
        const v = vm.dump(r.value); r.value.dispose()
        return typeof v === 'string' ? JSON.parse(v) : null
      } catch { return null } finally { reading = false }
    }
    step(PRELUDE, 'uct-prelude.js')
    // (2026-12-29) each helper call's place marked, where the program hands one a value (`prelude.js` __sited; lines kept)
    step(step(`__sited(${JSON.stringify(source)})`, 'uct-sites.js'), 'indicator.js')
    const payload = {
      // ⛔⛔ (2026-12-22) `ms` is a time ALREADY read (`packBars`, the worker's rows): it is never read a second time. ⚰️ It was,
      // and a date of 1970 to March 1973, small as milliseconds, was taken for seconds: those bars said the year 3399 on
      // the chart only, so "the lowest low of the last 3 years" found one of them (XOM weekly).
      bars: list.map((b) => [b.o, b.h, b.l, b.c, b.v, b.ms !== undefined ? b.ms : barTimeMs(b.t)]),
      inputs, data, caps: DRAWING_CAPS,
      ...(inspect ? { inspect: true } : {}),
      ...(reads && typeof reads.read === 'function' ? { reads: { symbols: reads.symbols || [], timeframes: reads.timeframes || [] } } : {}),
      ...(scriptTicker(ticker) ? { ticker: scriptTicker(ticker) } : {}),
    }
    let json
    try {
      json = step(`__run(${JSON.stringify(payload)})`, 'uct-run.js')
    } catch (e) {
      // (2026-12-27) a run being looked at that STOPPED still hands over what it logged, and the bar it stopped on
      if (inspect && e instanceof ScriptLaneError) e.inspect = { ...(loggedSoFar() || { logs: {}, logsDropped: 0 }), stoppedAt: reachedBar() }
      throw e
    }
    // ⛔ a refused read stops the run even when the script caught the error it raised: nothing is drawn around a hole
    if (readRefusal !== null) throw new ScriptLaneError(String(readRefusal.guard), readRefusal.message)
    let parsed
    try { parsed = JSON.parse(json) } catch { throw new ScriptLaneError('script:shape', 'the script returned no readable result') }
    const columns = {}
    for (const [k, col] of Object.entries(parsed.columns || {})) {
      columns[k] = Float64Array.from(col, (v) => (typeof v === 'number' ? v : NaN))
    }
    // (2026-12-12) `alerts`: the bars the script called bar.alert() on, with their messages (`{bar: [text]}`), the run's
    // own record, which the alert lane reads from the same prelude (`tests/test_alert_chart_parity.py`)
    return { meta: parsed.meta, columns, ...(inspect && parsed.inspect && typeof parsed.inspect === 'object' ? { inspect: parsed.inspect } : {}),
      drawings: Array.isArray(parsed.drawings) ? parsed.drawings : [],
      dropped: parsed.dropped && typeof parsed.dropped === 'object' ? parsed.dropped : {},
      alerts: parsed.alerts && typeof parsed.alerts === 'object' ? parsed.alerts : {} }
  } finally {
    vm.dispose()
    runtime.dispose()
  }
}

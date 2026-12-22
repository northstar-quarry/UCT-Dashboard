// ⭐⭐ (2026-12-22) A SANDBOX THAT CANNOT LOAD ENDS IN ITS REFUSAL, in a bounded number of asks, and a later load clears it
// (`scriptColumns.js`: SANDBOX_WORKER_TRIES, SANDBOX_RETRY_MS, `sandboxLoaded`). The chart asks again after every landing,
// as `useServerColumns` does, so "asks" below are the chart's own repaints.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, installScriptSandbox, warmScriptLane, scriptRunPendingOf, forgetScriptSandboxForTests,
  SCRIPT_SANDBOX_FAILED_GUARD, SANDBOX_WORKER_TRIES, SANDBOX_RETRY_MS } from './scriptColumns'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { packBars } from './jsLane/packBars.js'
import { scriptRunStopOf } from './jsLane/scriptStops.js'
import './jsLane/install.js'

const BARS = Array.from({ length: 50 }, (_, i) => ({ t: 1767225600 + i * 86400, o: 10, h: 11, l: 9, c: 10 + (i % 7), v: 1000 }))
const CTX = { tf: 'D', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
let n = 0
const doc = () => ({ id: `u_sbx${n++}`, name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_sbx', rev: 1,
  source: "indicator({ pane: 'own', outputs: { r: {} }, compute(bar) { return { r: bar.close } } })" },
  plots: [{ key: 'r', style: 'line' }], placement: { target: 'own' } })
const realLoad = () => import('./jsLane/jsSandbox.js').then(async (m) => ({ Q: await m.loadSandbox(), run: m.runScript, ScriptLaneError: m.ScriptLaneError }))
const failingLoad = (counter) => async () => { counter.loads += 1; throw new Error('Aborted(CompileError: expected magic word 00 61 73 6d)') }
const ASKS = 8                                        // the bound every refusal below must meet
const tick = () => vi.advanceTimersByTimeAsync(SANDBOX_RETRY_MS + 10)

/** Ask like the chart until the run is over (drawn or refused); the asks it took, and the last answer. */
async function untilOver(d) {
  for (let k = 1; k <= ASKS; k++) {
    const cols = computeFor(d, BARS, {}, CTX)
    // over = no longer computing (a refusal's columns carry only their errors, which are not enumerable keys)
    if (!scriptRunPendingOf(d, cols)) return { asks: k, cols }
    await tick()
  }
  return { asks: Infinity, cols: computeFor(d, BARS, {}, CTX) }
}
const refused = (cols) => (columnErrors(cols).r || {}).guard === SCRIPT_SANDBOX_FAILED_GUARD

beforeEach(() => { vi.useFakeTimers(); resetScriptColumns(); forgetScriptSandboxForTests() })
afterEach(() => { vi.useRealTimers() })

describe('a sandbox that cannot load is refused, never "running" for ever', () => {
  it('a worker that keeps answering unavailable (and says it is usable): the worker is asked a bounded number of times', async () => {
    const c = { runs: 0, loads: 0 }
    installScriptSandbox({ client: { usable: () => true, run: async () => { c.runs += 1; return { unavailable: 'Aborted(CompileError)' } } },
      pack: packBars, load: failingLoad(c) })
    const d = doc()
    const { asks, cols } = await untilOver(d)
    expect(asks).toBeLessThanOrEqual(ASKS)
    expect(refused(cols)).toBe(true)
    expect(c.runs).toBe(SANDBOX_WORKER_TRIES)
    expect(c.loads).toBe(2)                                       // the page's load, and its one retry
    expect(scriptRunStopOf(d, cols).sentence || JSON.stringify(scriptRunStopOf(d, cols))).toMatch(/could not start/)
  })

  it('the real worker client, its workers crashing: refused too', async () => {
    const c = { loads: 0 }
    const thread = () => { const w = { terminate() {}, postMessage(m) { queueMicrotask(() => w.onmessage?.({ data: { id: m.id, crashed: 'Aborted(CompileError)' } })) } }; return w }
    installScriptSandbox({ client: createJsWorkerClient({ factory: thread }), pack: packBars, load: failingLoad(c) })
    const { asks, cols } = await untilOver(doc())
    expect(asks).toBeLessThanOrEqual(ASKS)
    expect(refused(cols)).toBe(true)
  })

  it('a page load that fails ONCE is tried again and the script is drawn', async () => {
    let first = true
    installScriptSandbox({ load: () => (first ? ((first = false), Promise.reject(new Error('a dropped chunk'))) : realLoad()) })
    vi.useRealTimers()
    const d = doc()
    let cols = computeFor(d, BARS, {}, CTX)
    for (let k = 0; k < 40 && !cols.r; k++) { await new Promise((r) => setTimeout(r, SANDBOX_RETRY_MS / 10)); cols = computeFor(d, BARS, {}, CTX) }
    expect(columnErrors(cols)).toEqual({})
    expect(cols.r[BARS.length - 1]).toBe(BARS[BARS.length - 1].c)
  }, 20000)

  it('a refusal is cleared by a later load that succeeds, and the next ask draws', async () => {
    const c = { loads: 0 }
    installScriptSandbox({ load: failingLoad(c) })
    const d = doc()
    expect(refused((await untilOver(d)).cols)).toBe(true)
    installScriptSandbox({ load: realLoad })
    vi.useRealTimers()
    await warmScriptLane()
    const cols = computeFor(d, BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    expect(cols.r[BARS.length - 1]).toBe(BARS[BARS.length - 1].c)
  }, 20000)

  it('CONTROL: a sandbox that loads draws, and nothing is refused', async () => {
    installScriptSandbox({ load: realLoad })
    vi.useRealTimers()
    await warmScriptLane()
    const cols = computeFor(doc(), BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
  })
})

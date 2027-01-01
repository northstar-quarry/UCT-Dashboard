// ⭐⭐ (2026-12-20, set n capability-N118) A LOOP OVER DAYS THAT STOPS AT ITS FIRST MISSING VALUE COSTS A FEW ROUNDS, NOT ONE
// A DAY. "Distribution days over the last 30 sessions, follow-through after a 50-session low" on a 5 minute chart read
// bar.tf('D', 'low', k) for k = 0..79 inside a loop that breaks on null: each worker round named ONE more day (82 rounds,
// 7.8 s on 4,800 bars), and the member's chart said "UCT is running this script" past the rig's picture. With a read k back
// the same field's next `scriptReadAhead` days come in the same round (`jsWorkerClient.withReadsAhead`).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { installScriptSandbox, resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree, readKey, parseReadKey, SCRIPT_READ_BACK_MAX } from './jsLane/scriptReads.js'
import { PRELUDE } from './jsLane/prelude.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs) => ({ id: 'u_tfback', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_tfback', rev: 1, source, timeframes: ['D'] }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
const formula = (tree, id) => ({ schemaVersion: 1, id, version: 1, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree },
  meta: { name: id }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [], plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] })

// TWENTY finished days, then the chart: THREE sessions of 5 minute bars with extended hours (08:00..17:55 New York, EST)
const FRAME_DAYS = []
for (let d = Date.UTC(2025, 11, 1); FRAME_DAYS.length < 83; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) FRAME_DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const DAILY = FRAME_DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j + (j % 3), l: 98 + j - (j % 2), c: 101 + j, v: 5000 + j }))
const CHART_DAYS = FRAME_DAYS.slice(-3)
const FIVE = []
for (const d of CHART_DAYS) {
  for (let k = 0; k < 120; k += 1) {
    const c = 200 + FIVE.length / 100
    FIVE.push({ t: Date.parse(`${d}T13:00:00Z`) / 1000 + k * 300, o: c, h: c + 0.5, l: c - 0.5, c, v: 1000 })
  }
}
const FRAMES = new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: DAILY, newestBarIsForming: false }]])
const ctxOf = (def) => {
  const daily = dailyReadSupplyFor(def, FRAMES, 'AAPL', '5', {})
  return { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    extended: true, ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
}
import { withReadsAhead, SCRIPT_READ_AHEAD } from './jsLane/jsWorkerClient.js'

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

// the lowest daily low of the last 70 finished days, a loop that stops at its first missing day
const LOWEST = `indicator({ timeframes: ['D'], outputs: { m: {} }, compute(bar) {
  let m = Infinity
  for (let k = 0; k < 70; k++) { const l = bar.tf('D', 'low', k); if (l === null) return { m: null }; if (l < m) m = l }
  return { m } } })`

async function viaWorker(src) {
  const Q = await loadSandbox()
  const posted = []
  const factory = () => {
    const w = { terminate() {}, postMessage(m) { posted.push(m); queueMicrotask(() => w.onmessage?.({ data: answerJob(Q, structuredClone(m)) })) } }
    return w
  }
  installScriptSandbox({ client: createJsWorkerClient({ factory }), pack: packBars, load: async () => ({ Q, run: runScript, ScriptLaneError }) })
  resetScriptColumns()
  const d = script(src, ['m'])
  const c = { ...ctxOf(d), hostPane: 'p' }
  let cols = computeFor(d, FIVE, {}, c)
  for (let i = 0; i < 2000 && !Object.keys(cols).length; i++) { await new Promise((r) => setTimeout(r, 2)); cols = computeFor(d, FIVE, {}, c) }
  installScriptSandbox({ load: async () => ({ Q, run: runScript, ScriptLaneError }) })
  return { cols, posts: posted.length }
}

describe('a loop over days that stops at its first missing value costs a few rounds', () => {
  // (2026-12-29) five, not four: the first round asks for day 0 alone, and the read-ahead starts at day 1
  it('⭐ 70 days back: at most 5 posts, never 71, and the value is the formula lane\'s', async () => {
    const { cols, posts } = await viaWorker(LOWEST)
    expect(columnErrors(cols)).toEqual({})
    expect(posts).toBeLessThanOrEqual(5)
    // the page's own run (no worker) answers every read at once: the same column
    resetScriptColumns()
    const d = script(LOWEST, ['m'])
    const own = computeFor(d, FIVE, {}, ctxOf(d))
    expect(vals(cols.m)).toEqual(vals(own.m))
    expect(vals(own.m).some((v) => v !== null)).toBe(true)
  })
  it('the days ahead are the same field, to the bound, and nothing else', () => {
    expect(SCRIPT_READ_AHEAD).toBe(CROSS.scriptReadAhead)
    expect(withReadsAhead(['|D|low|3'])).toEqual(['|D|low|3', ...Array.from({ length: SCRIPT_READ_AHEAD }, (_, j) => `|D|low|${4 + j}`)])
    expect(withReadsAhead(['|D|close|1'])[1]).toBe('|D|close|2')
    // ⭐ the newest finished period alone brings nothing with it; CONTROL: one asked beside it still does
    expect(withReadsAhead(['|D|close', 'SPY|W|high'])).toEqual(['|D|close', 'SPY|W|high'])
    expect(withReadsAhead(['|D|close', '|D|close|1'])).toHaveLength(2 + SCRIPT_READ_AHEAD)
    const last = SCRIPT_READ_BACK_MAX
    expect(withReadsAhead([`|D|close|${last - 1}`])).toEqual([`|D|close|${last - 1}`, `|D|close|${last}`])
    expect(withReadsAhead(['|D|sma(close,20)', '|5|close[]', '|D|close|now', '|D|close|raw'])).toEqual(['|D|sma(close,20)', '|5|close[]', '|D|close|now', '|D|close|raw'])
  })
})

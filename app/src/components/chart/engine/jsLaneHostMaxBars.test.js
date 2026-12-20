// ⭐ (2026-12-20) A host with no frame to keep (the rig's node oracle) installs `maxBars` and runs a JavaScript indicator as
// deep as the member's worker does, so its numbers are the member's. The page without it keeps its 5,000.
// ⚰️ The oracle's backtest counted 124 trades on the newest 5,000 bars where the member's chart counted 287 on all 11,781.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { computeFor, externalReadNotices } from './nativeRegistry'
import { installScriptSandbox, resetScriptColumns, warmScriptLane } from './scriptColumns'
import { SCRIPT_PAGE_BARS, SCRIPT_MAX_BARS } from './jsLane/scriptLimits.js'
import './jsLane/install.js'

const load = () => import('./jsLane/jsSandbox.js').then(async (m) => ({ Q: await m.loadSandbox(), run: m.runScript, ScriptLaneError: m.ScriptLaneError }))
const DAY = 86400000
const bars = (n) => Array.from({ length: n }, (_, i) => ({ t: new Date(Date.UTC(2026, 11, 4) - (n - 1 - i) * DAY).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10, v: 1 }))
const def = { id: 'u_deep', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_deep', rev: 1, source: 'indicator({ outputs: { n: {} }, compute(bar) { bar.state.n = (bar.state.n || 0) + 1; return { n: bar.state.n } } })' },
  outputs: [{ key: 'n' }], plots: [{ key: 'n', style: 'line' }] }
const N = 7000
const run = async (install) => {
  installScriptSandbox(install)
  resetScriptColumns()
  await warmScriptLane()
  return computeFor(def, bars(N), {}, { tf: 'D', newestBarIsForming: false })
}

beforeEach(() => resetScriptColumns())
afterAll(() => installScriptSandbox({ load }))

describe('how deep a run on the page reads', () => {
  it('a host that installs maxBars reads every bar, and says nothing', async () => {
    const cols = await run({ load, maxBars: SCRIPT_MAX_BARS })
    expect(cols.n[0]).toBe(1)
    expect(cols.n[N - 1]).toBe(N)
    expect(externalReadNotices(def, cols)).toEqual([])
  })
  it('the page keeps its window, and says where it starts', async () => {
    const cols = await run({ load })
    expect(cols.n[N - 1]).toBe(SCRIPT_PAGE_BARS)
    expect(externalReadNotices(def, cols).map((n) => n.code)).toEqual(['script:newest-bars'])
  })
})

// (2026-12-31) A script whose table is made by its bar-by-bar run is not "its drawings are not all drawn" on a chart that
// serves that run, and is never sent back to the assistant for it. Synthetic script and bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { checkScript, LOST_DRAWINGS_HEADLINE } from './scriptAnswer.js'
import { shownStatus } from '../PineEditorStatus.jsx'
import { latchRuntimePanePermission, __resetRuntimePanePermission } from '../../../../lib/runtimePanePermission.js'
import { latchRuntimeLists, latchRuntimeAdmission } from '../../engine/runtimeKill.js'

const BARS = Array.from({ length: 300 }, (_, i) => ({ t: new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10),
  o: 100 + (i % 9), h: 104 + (i % 9), l: 97 + (i % 9), c: 101 + ((i * 7) % 5), v: 1e6 }))
const SOURCE = `//@version=5
indicator("Ranked", overlay=true)
ups = nz(math.sum(close > open ? 1 : 0, 50))
downs = nz(math.sum(close < open ? 1 : 0, 50))
names = array.from("Up", "Down")
cnt = array.from(ups, downs)
idx = array.sort_indices(cnt)
top = array.get(idx, array.size(idx) - 1)
var table t = table.new(position.top_right, 2, 1)
table.cell(t, 0, 0, array.get(names, top))
table.cell(t, 1, 0, str.tostring(array.get(cnt, top), "#"))
`
const sha256 = createHash('sha256').update(SOURCE, 'utf8').digest('hex')
const chart = (fromListing = true) => ({ bars: BARS, ctx: { sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, tf: 'D',
  newestBarIsForming: false, historyFromListing: fromListing } })

beforeEach(() => {
  for (const f of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED', 'VITE_PINE_MEMBER_PANE_ENABLED']) vi.stubEnv(f, '1')
  latchRuntimePanePermission({ pine_runtime_pane_enabled: true })
  latchRuntimeLists({ kill: [], allow: [], capability_admission: true })
  latchRuntimeAdmission(sha256, { sha256, admitted: true, missing: [] })
})
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimePanePermission() })

describe('drawings made by the run half', () => {
  it('⭐⭐ a chart that serves the run: it runs, nothing is lost, nothing goes back for repair', async () => {
    const v = await checkScript(SOURCE, { chart: chart() })
    expect(v.runs, JSON.stringify(v)).toBe(true)
    expect(v.lostDrawings).toBe(false)
    expect(v.errors).toEqual([])
    expect(JSON.stringify(v)).not.toMatch(/aren't supported yet/)
  })
  it('CONTROL: with no chart to run it on, the loss is said as before', async () => {
    const v = await checkScript(SOURCE)
    expect(v.runs).toBe(false)
    expect(v.headline).toBe(LOST_DRAWINGS_HEADLINE)
  })
  it('the panel under a pasted script reads the same run', () => {
    const status = { state: 'runs', headline: 'Runs on the chart', lostDrawings: 'x' }
    const ran = { state: 'ran', stops: [], unchecked: [], waiting: [], notes: [] }
    expect(shownStatus({ ...status, run: { ...ran, drawingsFromRun: true } }).headline).toBe('Runs on the chart')
    expect(shownStatus({ ...status, run: ran }).headline).toBe(LOST_DRAWINGS_HEADLINE)
  })
})

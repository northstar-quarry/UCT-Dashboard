// (2026-12-31) A script whose plots are formulas and whose table is made by its bar-by-bar run: the chart draws the run's
// table, so the self-check says so, and only says "not drawn" where that run is not served. Synthetic script and bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { answer } from './doorVerifyDrawings.js'
import { __resetRuntimePanePermission } from '../../../../lib/runtimePanePermission.js'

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
const ask = (more = {}) => answer({ lane: 'pine', source: SOURCE, bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ', cut: 0,
  runtimePermitted: true, runtimeLists: { kill: [], allow: [], capability_admission: true }, runtimeAdmission: { sha256, admitted: true, missing: [] }, ...more })

beforeEach(() => { for (const f of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED', 'VITE_PINE_MEMBER_PANE_ENABLED']) vi.stubEnv(f, '1') })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimePanePermission() })

describe('a table made by the run half', () => {
  it('is counted as drawn, loses nothing, and says its run rested on the listing', () => {
    const a = ask()
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings.lost).toBe(null)
    expect(a.drawings.live.table).toBe(1)
    expect(a.fromListing).toBe(true)
  })
  it('CONTROL: on a chart that does not start at the listing nothing rests on it', () => {
    expect(ask({ chartFromListing: false }).fromListing).toBeUndefined()
  })
  it('CONTROL: a script the server has not admitted keeps the loss, for the chart draws the other half', () => {
    const a = ask({ runtimeAdmission: { sha256, admitted: false, missing: ['generics'] }, source: `${SOURCE}// x\n` })
    expect(a.drawings.lost).toMatch(/drawing elements in this script/)
  })
})

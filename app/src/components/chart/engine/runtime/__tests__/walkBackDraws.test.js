// app/src/components/chart/engine/runtime/__tests__/walkBackDraws.test.js
//
// ⭐ (2026-12-12, lane V) A SCRIPT THAT WALKS BACK OVER PAST BARS DRAWS, through the member's own door. ⚰️ A cup-with-handle
// script (round 300, drawing_set-006) was answered "each base is drawn" over an empty chart: its loop reads a series of its
// own at the counter, the engine refused that before the run, and every box, line and label was left out.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { computeFor, columnErrors } from '../../nativeRegistry'
import { RUNTIME_OBJECTS_KEY } from '../runtimeObjects'

for (const flag of ['VITE_PINE_RUNTIME_PANE_ENABLED', 'VITE_PINE_MEMBER_PANE_ENABLED']) vi.stubEnv(flag, '1')
beforeAll(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })

// (the plotted value is set inside the same block, so the formula lane refuses the script and the run draws all of it)
// at each pivot high, walk back to the last bar whose 3-bar high was higher, and box the bars between
const SOURCE = `//@version=5
indicator("Walk back", overlay=true, max_boxes_count=500, max_bars_back=600)
top = ta.highest(high, 3)
ph = ta.pivothigh(high, 3, 3)
last = math.min(60, bar_index - 3)
var float level = na
if not na(ph) and last > 6
    int found = 0
    for k = 6 to last
        if top[k] > ph
            found := k
            break
    if found > 0
        box.new(bar_index - found, ph, bar_index - 3, ph - 1)
        level := ph
plot(level)
`
const DAY = 86400
const bars = Array.from({ length: 400 }, (_, i) => { const c = 100 + 12 * Math.sin(i / 11) + 5 * Math.sin(i / 3.7); return { t: 1700000000 + i * DAY, o: c - 0.4, h: c + 1, l: c - 1, c, v: 1000 } })

/** The boxes the script should draw, worked out by hand. */
const expected = () => {
  const h = bars.map((b) => b.h); const top = h.map((_, i) => (i < 2 ? NaN : Math.max(h[i], h[i - 1], h[i - 2]))); const out = []
  for (let i = 6; i < bars.length; i += 1) {
    const p = h[i - 3]
    if (![1, 2, 3].every((d) => h[i - 3 - d] < p && h[i - 3 + d] < p)) continue
    const last = Math.min(60, i - 3); if (!(last > 6)) continue
    for (let k = 6; k <= last; k += 1) if (top[i - k] > p) { out.push([i - k, i - 3]); break }
  }
  return out
}
const run = (ctx) => {
  const door = memberPaneDefinition({ source: SOURCE, id: 'u_walk', name: 'Walk back' })
  expect(door.ok, String(door.reason)).toBe(true)
  const cols = computeFor(door.definition, bars, {}, { tf: 'D', sym: 'AAPL', newestBarIsForming: false, ...ctx })
  return { door, cols, live: ((cols[RUNTIME_OBJECTS_KEY] || {}).live) || [] }
}

describe('a script that walks back over past bars', () => {
  it('draws every box it makes, each on the bars it names', () => {
    const { live } = run({ historyFromListing: true, listingStart: true })
    const want = expected()
    expect(want.length).toBeGreaterThan(5)
    expect(live.filter((o) => o.family === 'box').map((o) => [o.props.left, o.props.right])).toEqual(want)
  })
  it('says nothing about missing drawings', () => {
    expect(JSON.stringify(run({ historyFromListing: true, listingStart: true }).door.notes || [])).not.toMatch(/aren't supported yet/)
  })
  it('⛔ on a chart that does not hold the whole history it refuses by name, and never draws a part', () => {
    const { cols, live } = run({})
    expect(live).toEqual([])
    expect(Object.values(columnErrors(cols)).map((e) => e.guard)).toEqual(['runtime:history-start'])
  })
})

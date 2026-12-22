// app/src/components/chart/builder/memberPane/windowHeldColourFunction.test.js
//
// ─── A COLOUR FROM A FUNCTION WHOSE WINDOW ITS CALL FIXES (2026-12-21) ───────────────────────────────────────────
//
//     tone(len) =>
//         hh = ta.highest(high, len)
//         close > hh[1] ? color.green : color.red
//     plot(1, "Row", color = tone(3), style = plot.style_columns)
//
// `len` sizes a window, so the per-bar lane holds the definition until a call fixes it (`tone(3)` compiles a
// three-bar copy). Asked whether `tone(3)` is a colour, the lane looked only at a shared definition's record and at
// a definition held for an untyped COLOUR parameter; one held for a WINDOW answered "no", and the plot it colours
// was withheld: "its `color =` is not an expression this lane reads as a colour". The copy the call compiles
// carries the same verdict a shared record does, and is now asked.
//
// Fixtures and expected colours are worked by hand over the twelve bars in `BARS` (the working is beside each).
import { describe, it, expect, vi, afterEach } from 'vitest'

import { memberPaneDefinition, __forceRuntimeLaneForTests } from './memberPaneDefinition'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'
import { computeRuntimeColumns } from '../../engine/runtime/runtimeColumns'
import { columnColorsForPlot, packedPointColour } from '../../engine/pool'

afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __forceRuntimeLaneForTests(false) })

const H = '//@version=6\nindicator("Tone")\n'
const TONE = 'tone(len) =>\n    hh = ta.highest(high, len)\n    close > hh[1] ? color.green : color.red\n'
const UNREAD = /its `color =` is not an expression this lane reads as a colour/

// twelve daily bars: [open, close]; high = the larger + 0.5, low = the smaller - 0.5
const OC = [[10, 11], [11, 12], [12, 11.5], [11.5, 13], [13, 13], [13, 12], [12, 12.5], [12.5, 14], [14, 13.5], [13.5, 13], [13, 15], [15, 14]]
const BARS = OC.map(([o, c], i) => ({
  t: `2024-01-${String(i + 2).padStart(2, '0')}`, o, c, h: Math.max(o, c) + 0.5, l: Math.min(o, c) - 0.5, v: 1000 + i,
}))
// highs:            11.5 12.5 12.5 13.5 13.5 13.5 13   14.5 14.5 14   15.5 15.5
// 3-bar highest:     .    .   12.5 13.5 13.5 13.5 13.5 14.5 14.5 14.5 15.5 15.5
// the bar before:    .    .    .   12.5 13.5 13.5 13.5 13.5 14.5 14.5 14.5 15.5
// close:            11   12   11.5 13   13   12   12.5 14   13.5 13   15   14
// close > before:    .    .    .   yes  no   no   no   yes  no   no   yes  no     (bars 3 to 11)
const HIGHS = [11.5, 12.5, 12.5, 13.5, 13.5, 13.5, 13, 14.5, 14.5, 14, 15.5, 15.5]
const ABOVE_FROM_3 = [true, false, false, false, true, false, false, true, false]
// TradingView's named colours in a version 6 script (the Pine reference): color.green #4CAF50, color.red #F23645
const GREEN = '#4CAF50'
const RED = '#F23645'

function runtimeDoor(source) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  __forceRuntimeLaneForTests(true)
  return memberPaneDefinition({ source, id: 'u_member-pane-tone', name: 'tone' })
}
const columnsOf = (d) => computeRuntimeColumns(d.definition, BARS,
  { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'TEST', exchange: 'NYSE' } })
const shown = (d) => (d.definition.plots || []).filter((p) => p.hidden !== true)
function coloursOf(d, row) {
  const cols = columnsOf(d)
  const cc = columnColorsForPlot(row)
  expect(cc && cc.packed, 'the row reads a per-bar colour column').toBeTruthy()
  return Array.from(cols[cc.key]).map((c) => String(packedPointColour(cc.packed, c)).toUpperCase().slice(0, 7))
}

describe('the fixture means what the working above says', () => {
  it('the highs, the three-bar highest of the bar before, and the nine comparisons', () => {
    expect(BARS.map((b) => b.h)).toEqual(HIGHS)
    const hh = HIGHS.map((_, i) => (i < 2 ? null : Math.max(HIGHS[i], HIGHS[i - 1], HIGHS[i - 2])))
    expect(OC.slice(3).map(([, c], k) => c > hh[k + 2])).toEqual(ABOVE_FROM_3)
  })
})

describe('a function whose window its call fixes, returning a colour, colours the plot', () => {
  it('a constant row: green where the close is above the prior three-bar high, red elsewhere', () => {
    const d = runtimeDoor(`${H}${TONE}plot(1, "Row", color = tone(3), style = plot.style_columns)\n`)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    expect(d.lane).toBe('runtime')
    const rows = shown(d)
    expect(rows.map((r) => r.label)).toEqual(['Row'])
    expect(coloursOf(d, rows[0]).slice(3)).toEqual(ABOVE_FROM_3.map((a) => (a ? GREEN : RED)))
  })

  it('a moving line coloured by the same call: the line is the close, in the same colours', () => {
    const d = runtimeDoor(`${H}${TONE}plot(close, "C", color = tone(3))\n`)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    const rows = shown(d)
    expect(rows.map((r) => r.label)).toEqual(['C'])
    expect(Array.from(columnsOf(d)[rows[0].key])).toEqual(OC.map(([, c]) => c))
    expect(coloursOf(d, rows[0]).slice(3)).toEqual(ABOVE_FROM_3.map((a) => (a ? GREEN : RED)))
  })

  it('a length taken from an input at its default fixes the window too', () => {
    const d = runtimeDoor(`${H}n = input.int(3, "Length")\n${TONE}plot(1, "Row", color = tone(n), style = plot.style_columns)\n`)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    expect(coloursOf(d, shown(d)[0]).slice(3)).toEqual(ABOVE_FROM_3.map((a) => (a ? GREEN : RED)))
  })
})

describe('CONTROLS: what is still withheld, in the same words', () => {
  it('a window function that returns a NUMBER is not a colour', () => {
    const level = 'level(len) =>\n    hh = ta.highest(high, len)\n    hh[1]\n'
    const d = runtimeDoor(`${H}${level}plot(1, "Row", color = level(3), style = plot.style_columns)\n`)
    expect(d.ok).toBe(false)
    expect(d.runtimeDeclined && d.runtimeDeclined.code).toBe('runtime:withheld-all')
    expect(d.runtimeDeclined.why).toMatch(UNREAD)
  })

  it('a colour function with no window was read before and still is', () => {
    const plain = 'side(x) =>\n    y = x * 2\n    y > 0 ? color.green : color.red\n'
    const d = runtimeDoor(`${H}${plain}plot(1, "Row", color = side(close - open), style = plot.style_columns)\n`)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    expect(coloursOf(d, shown(d)[0])).toEqual(OC.map(([o, c]) => (c - o > 0 ? GREEN : RED)))
  })
})

// app/src/components/chart/engine/runtime/__tests__/drawingWords.test.js
//
// ⭐⭐ ENGINE 152 — A DRAWING'S NUMBER SIZE, TYPEFACE, WRAPPING AND CELL SIZE REACH THE PAINTER, whichever lane reads the script
// (`hist-check-502`, `-512`, `-515`). ⚰️ `text_size = 11` took its table away, `font.family_monospace` and `text.wrap_auto` were dropped, and a
// script with a table in each of the nine places drew nothing at all.
import { describe, it, expect } from 'vitest'
import { buildObjectLane, runObjectLane } from '../objectLane.js'
import { DEFAULT_OBJECT_LIMITS } from '../../ast/objectProgram.js'
import * as registry from '../../nativeRegistry.js'
import { hostObjectRun } from '../../hostObjects.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition.js'
import { toRenderState } from '../../objectRenderState.js'

const N = 8
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 104, l: 96, c: 100 + i, v: 10 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const head = '//@version=6\nindicator("t", overlay = true)\nplot(close)\n'

const byRun = (body) => {
  const lane = buildObjectLane(head + body, { tf: 'D', newestBarIsForming: false, bars: BARS })
  expect(lane.ok, JSON.stringify(lane.refusal)).toBe(true)
  return runObjectLane(lane, { bars: N, series: SERIES, confirmed: true, readTime: (i) => BARS[i].t }).live
}
const byHost = (body) => {
  const pane = memberPaneDefinition({ source: head + body, id: 'u_drawing_words', name: 'T' })
  expect(pane.ok, pane.reason || '').toBe(true)
  const def = registry.installUserDefinitions([pane.definition]).installed[0]
  try {
    expect(def.compute.kind).toBe('ast')
    return hostObjectRun(def, BARS.map((b) => ({ ...b, t: new Date(b.t * 1000).toISOString().slice(0, 10) })), { tf: 'D', newestBarIsForming: false }).run.live
  } finally { registry.uninstallUserDefinition('u_drawing_words') }
}
const LANES = [['read as one picture', byHost], ['run bar by bar', byRun]]

describe.each(LANES)('%s', (_name, live) => {
  const stateOf = (body) => toRenderState(live(body), { bars: BARS, pineLook: true })
  it('⭐ any whole number is a size, for a label, a box and a cell', () => {
    const st = stateOf('var table t = table.new(position.top_left, 1, 1)\nlabel.new(1, 100, "x", size = 11)\nbox.new(1, 104, 3, 96, text = "b", text_size = 13)\ntable.cell(t, 0, 0, "c", text_size = 11)\n')
    expect(st.labels[0].size).toBe(11)
    expect(st.boxes[0].text_size).toBe(13)
    expect(st.tables[0].cells[0].text_size).toBe(11)
  })
  it('⭐ the typeface, a box that wraps, and a cell a share of the pane', () => {
    const st = stateOf('var table t = table.new(position.top_left, 1, 1)\nlabel.new(1, 100, "x", text_font_family = font.family_monospace)\nbox.new(1, 104, 3, 96, text = "b", text_wrap = text.wrap_auto, text_font_family = font.family_monospace)\ntable.cell(t, 0, 0, "c", width = 12, height = 7, text_font_family = font.family_monospace)\n')
    expect(st.labels[0].text_font_family).toBe('monospace')
    expect(st.boxes[0]).toMatchObject({ text_font_family: 'monospace', text_wrap: 'auto' })
    expect(st.tables[0].cells[0]).toMatchObject({ text_font_family: 'monospace', width: 12, height: 7 })
  })
  it('what was said by default says nothing', () => {
    const st = stateOf('box.new(1, 104, 3, 96, text = "b", text_wrap = text.wrap_none, text_font_family = font.family_default)\n')
    expect('text_wrap' in st.boxes[0] || 'text_font_family' in st.boxes[0]).toBe(false)
  })
  it('⭐ set later, by a setter', () => {
    const st = stateOf('var label l = label.new(1, 100, "x")\nvar box b = box.new(1, 104, 3, 96, text = "b")\nlabel.set_text_font_family(l, font.family_monospace)\nbox.set_text_font_family(b, font.family_monospace)\nbox.set_text_wrap(b, text.wrap_auto)\nlabel.set_size(l, 17)\n')
    expect(st.labels[0]).toMatchObject({ text_font_family: 'monospace', size: 17 })
    expect(st.boxes[0]).toMatchObject({ text_font_family: 'monospace', text_wrap: 'auto' })
  })
  it('⭐⭐ a table in each of the nine places: all nine are drawn', () => {
    const at = ['top_left', 'top_center', 'top_right', 'middle_left', 'middle_center', 'middle_right', 'bottom_left', 'bottom_center', 'bottom_right']
    const st = stateOf(`${at.map((p, i) => `var table t${i} = table.new(position.${p}, 1, 1)`).join('\n')}\n${at.map((p, i) => `table.cell(t${i}, 0, 0, "${i}")`).join('\n')}\n`)
    expect(st.tables.map((t) => t.position).sort()).toEqual([...at].sort())
    expect(DEFAULT_OBJECT_LIMITS.table).toBe(9)
  })
  it('⛔ a size below 0 is still withheld', () => {
    const said = live('if barstate.islast\n    label.new(bar_index, close, "x", size = -2)\n    label.new(bar_index, close, "y", size = 12)\n').filter((o) => o.family === 'label')
    expect(said.map((o) => o.props.text)).toEqual(['y'])
  })
})

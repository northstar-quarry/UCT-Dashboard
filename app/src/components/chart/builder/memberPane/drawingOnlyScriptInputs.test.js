// app/src/components/chart/builder/memberPane/drawingOnlyScriptInputs.test.js
//
// ─── ⭐⭐ A SCRIPT THAT ONLY DRAWS KEEPS THE SETTINGS ITS DRAWINGS READ ─────────
//
// ⚰️ set d, pine_edit-D004 (36 FAIL items over 21 builds): the label-capping input of a labels-only script
// (`input.int` read only by `if array.size(lbls) > n`) was folded to its default, because a script with no plot
// returned from `memberInputTranslation` before any input was declared. The settings panel had no Inputs section,
// while the reply told the member the number was a setting. The same script with one plot added did list it
// (`withDrawingInputs`, 2026-12-20, `drawingOnlyInputs.test.js`), so builds added an invisible helper plot to get
// it, and that plot showed as a '(not drawn)' row in the settings.
//
// ⭐ THE DISCRIMINATION IS THE DRAWING: the same document over the same bars keeps a different number of labels
// when only the member's value moves.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'

import { memberPaneDefinition } from './memberPaneDefinition'
import { memberInputTranslation } from '../builderInputs'
import { translatePine } from '../../engine/ast/pine'
import { objectReaderFor } from '../../engine/objectColumns'
import { evaluateObjects } from '../../engine/objectRuntime'
import { projectMemberDocument } from '../../engine/memberDocumentProjection.js'
import { fieldsFromDefinition } from '../../indicatorRegistry.js'

// a script that draws labels only, and keeps the newest few
const SRC = `//@version=5
indicator("Gap down tags", overlay=true)
shown = input.int(10, "Tags shown", minval=1, maxval=40)
gapDown = open < low[1]
var tags = array.new_label()
if gapDown
    array.push(tags, label.new(bar_index, low, "gap", style=label.style_label_up, color=color.orange))
    if array.size(tags) > shown
        label.delete(array.shift(tags))
`

// every other bar opens below the bar before's low: 59 gap downs in 120 bars
const bars = (n) => {
  const out = []
  for (let i = 0; i < n; i += 1) {
    const c = 100 + (i % 2 ? -3 : 3)
    out.push({ t: 1_700_000_000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1_000_000 })
  }
  return out
}

const liveLabels = (def, B, inputs) => {
  const reader = objectReaderFor(def, B, { inputs, tf: 'D' })
  expect(reader, 'the document carries no object program').toBeTruthy()
  expect(reader.failed, 'a referenced node failed to evaluate').toEqual([])
  const run = evaluateObjects(reader.program, { barCount: B.length, readNode: reader.readNode, readTime: (i) => B[i].t })
  return run.live.filter((o) => o.family === 'label').length
}

// a script that only draws is drawn by its object program (members' pane flag, on in production)
beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

describe('a labels-only script: the input its drawings read', () => {
  it('the door builds the document, and the setting is in it with the author\'s label, default and range', () => {
    const r = memberPaneDefinition({ source: SRC, id: 'u_t', name: 'T' })
    expect(r.ok, r.reason).toBe(true)
    expect(r.definition.objects).toBeTruthy()
    expect(r.definition.inputs.find((x) => x.key === 'shown'))
      .toEqual({ key: 'shown', type: 'int', label: 'Tags shown', default: 10, min: 1, max: 40 })
  })

  it('⭐ the settings form lists it, and no plot row is made: the only plot is the hidden anchor', () => {
    const def = projectMemberDocument(memberPaneDefinition({ source: SRC, id: 'u_t', name: 'T' }).definition)
    expect(fieldsFromDefinition(def).map((f) => f.key)).toContain('shown')
    expect(def.plots.every((p) => p.hidden === true)).toBe(true)
  })

  it('⭐⭐ THE DRAWING MOVES WHEN THE SETTING MOVES, and the default is the author\'s 10', () => {
    const def = memberPaneDefinition({ source: SRC, id: 'u_t', name: 'T' }).definition
    const B = bars(120)
    expect(liveLabels(def, B, undefined)).toBe(10)
    expect(liveLabels(def, B, { shown: 3 })).toBe(3)
    expect(liveLabels(def, B, { shown: 40 })).toBe(40)
  })

  it('⛔ CONTROL: without the drawing pass the script still folds every input (no other caller changes)', () => {
    const t = memberInputTranslation(translatePine, SRC, { paramManifest: true, strict: true })
    expect(t.declared).toEqual([])
    expect(t.drawingInputs).toBeUndefined()
  })

  it('⛔ an input a drawing reads in a WINDOW is not offered (it is folded there: a half-applied knob)', () => {
    const windowed = SRC.replace('label.new(bar_index, low,', 'label.new(bar_index, ta.lowest(low, shown),')
    expect(windowed).not.toBe(SRC)
    const t = memberInputTranslation(translatePine, windowed, { paramManifest: true, strict: true, drawingInputs: true })
    expect((t.drawingInputs || []).map((s) => s.key)).not.toContain('shown')
    expect(t.declared).toEqual([])
  })
})

describe('⭐⭐ ENGINE 133: a drawing whose condition reads more settings than the series cap', () => {
  // six settings and three prices in ONE condition: 9 names against a cap of 8
  const MANY = [
    '//@version=5', 'indicator("Many settings", overlay = true, max_labels_count = 500)',
    'a = input.int(1, "A")', 'b = input.int(2, "B")', 'c = input.int(3, "C")',
    'd = input.int(4, "D")', 'e = input.int(5, "E")', 'f = input.int(6, "F")',
    'hit = high > low + a - 1 and close * b > low and high + c > close - d and close + e > low - f',
    'if hit', '    label.new(bar_index, high, "x")', '',
  ].join('\n')

  it('draws them all, keeps every setting, and a changed setting moves the drawing', () => {
    const r = memberPaneDefinition({ source: MANY, id: 'u_m', name: 'M' })
    expect(r.ok, r.reason).toBe(true)
    expect(r.definition.inputs.map((x) => x.key)).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd', 'e', 'f']))
    const B = bars(60)
    // `liveLabels` asserts no value failed: ⚰️ the condition was `budget:series` (9 against 8) and nothing was drawn
    expect(liveLabels(r.definition, B, {})).toBe(60)
    expect(liveLabels(r.definition, B, { a: 4 })).toBe(0)     // a bar is 2 wide: high > low + 3 never holds
  })
})

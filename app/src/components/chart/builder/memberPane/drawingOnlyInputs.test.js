// app/src/components/chart/builder/memberPane/drawingOnlyInputs.test.js
//
// ─── ⭐⭐ AN INPUT ONLY THE DRAWINGS READ IS A SETTING THE MEMBER CAN MOVE ────
//
// ⚰️ pine_edit-D004 ("Big down days"). `keep = input.int(20, "Labels to keep")` is
// read only by `if array.size(lbls) > keep`, inside the label program. The member
// door declared only the inputs a plot, a colour or a guard reads, so the object
// tree carried the literal 20 and the settings panel showed NO Inputs section —
// while the member had been told "the 20 is a setting you can change".
//
// ⭐ THE DISCRIMINATION IS THE DRAWING, NOT THE ROW. A test that checked the row
// existed would be green on a document whose tree still carried the literal 20.
// The same document over the same bars must keep a different number of labels
// when only the member's value moves.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from './memberPaneDefinition'
import { memberInputTranslation } from '../builderInputs'
import { translatePine } from '../../engine/ast/pine'
import { objectReaderFor } from '../../engine/objectColumns'
import { evaluateObjects } from '../../engine/objectRuntime'

const SRC = `//@version=5
indicator("Big down days", overlay=true)
keep = input.int(20, "Labels to keep", minval=1, maxval=50)
chg = (close / close[1] - 1) * 100
big = chg < -3
var lbls = array.new_label()
var float lastPx = na
if big
    lastPx := close
    array.push(lbls, label.new(bar_index, high, str.tostring(close, "#.##"), yloc=yloc.abovebar, style=label.style_label_down, color=color.red, textcolor=color.white))
    if array.size(lbls) > keep
        label.delete(array.shift(lbls))
plot(lastPx, "Last big down close", color=color.new(color.gray, 100))
`

// every other bar falls 5% (a "big down day"), the next recovers: 59 big days in 120 bars
const bars = (n) => {
  const out = []
  let c = 100
  for (let i = 0; i < n; i += 1) {
    c = i === 0 ? 100 : (i % 2 ? c * 0.95 : c / 0.95)
    out.push({ t: 1_700_000_000 + i * 86400, o: c, h: c * 1.01, l: c * 0.99, c, v: 1_000_000 })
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

describe('an input only the drawings read (pine_edit-D004)', () => {
  const r = memberPaneDefinition({ source: SRC, id: 'u_t', name: 'T' })

  it('the door builds the document, and the setting is in it with the author\'s own label, default and range', () => {
    expect(r.ok, r.reason).toBe(true)
    expect(r.definition.objects).toBeTruthy()
    expect(r.definition.inputs.find((x) => x.key === 'keep'))
      .toEqual({ key: 'keep', type: 'int', label: 'Labels to keep', default: 20, min: 1, max: 50 })
  })

  it('⭐⭐ THE DRAWING MOVES WHEN THE SETTING MOVES — and the default is the author\'s 20', () => {
    const B = bars(120)
    expect(liveLabels(r.definition, B, undefined)).toBe(20)
    expect(liveLabels(r.definition, B, { keep: 20 })).toBe(20)
    expect(liveLabels(r.definition, B, { keep: 3 })).toBe(3)
    expect(liveLabels(r.definition, B, { keep: 50 })).toBe(50)
  })

  it('⛔ nothing else moved: the plot\'s formula and the parameter ids are the plain translation\'s', () => {
    const opts = { paramManifest: true, strict: true }
    const plain = memberInputTranslation(translatePine, SRC, opts)
    const drawn = memberInputTranslation(translatePine, SRC, { ...opts, drawingInputs: true })
    expect(drawn.outputs.map((o) => o.formula)).toEqual(plain.outputs.map((o) => o.formula))
    expect(drawn.inputParams).toEqual(plain.inputParams)
    expect(plain.drawingInputs).toBeUndefined()
    expect(drawn.drawingInputs.map((s) => s.key)).toEqual(['keep'])
    expect(drawn.declared).toContain('keep')
  })

  it('⛔ an input a drawing ALSO reads in a WINDOW is not offered (it is folded there: a half-applied knob)', () => {
    // only the label's y reads the window; the plot never does, so this is the object pass's own stamp
    const windowed = SRC.replace('label.new(bar_index, high,', 'label.new(bar_index, ta.sma(high, keep),')
    expect(windowed).not.toBe(SRC)
    const t = memberInputTranslation(translatePine, windowed, { paramManifest: true, strict: true, drawingInputs: true })
    expect((t.drawingInputs || []).map((s) => s.key)).not.toContain('keep')
  })
})

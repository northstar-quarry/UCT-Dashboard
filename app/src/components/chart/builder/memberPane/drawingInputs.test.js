// ⭐⭐ (2026-12-15, set d pine_edit-D004 in several runs) A Pine input only a drawing reads (`keep` deciding how many labels
// stay) was dropped by the formula lane: the setting TradingView shows had no control. Such a document is offered to the
// per-bar lane, taken only when it builds and holds the input; otherwise the formula document stands unchanged.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { memberPaneDefinition, droppedDrawingInputs } from './memberPaneDefinition'
import { resetRuntimeSessions, resetRuntimeLedgers } from '../../engine/runtime/runtimeColumns.js'
import { __ignoreHeldWithholdsForTests } from '../../engine/heldWithholds'

const LABELS = [
  '//@version=5',
  'indicator("Big down days", overlay=true, max_labels_count=500)',
  'keep = input.int(20, "Labels kept", minval=1, maxval=500)',
  'chg = (close / close[1] - 1) * 100',
  'big = chg < -3',
  'var lbls = array.new_label()',
  'if big',
  '    array.push(lbls, label.new(bar_index, high, str.tostring(close, "#.##"), yloc=yloc.abovebar, style=label.style_label_down, color=color.red, textcolor=color.white))',
  '    if array.size(lbls) > keep',
  '        label.delete(array.shift(lbls))',
  'plot(big ? close : na, "Big down close", color=color.new(color.red, 100))',
  '',
].join('\n')

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers(); __ignoreHeldWithholdsForTests() })
afterEach(() => { vi.unstubAllEnvs() })

describe('a setting only a drawing reads keeps its control', () => {
  it('names the input a drawing reads that a document leaves out, and only that', () => {
    expect(droppedDrawingInputs(LABELS, { inputs: [{ key: 'color' }] })).toEqual(['keep'])
    expect(droppedDrawingInputs(LABELS, { inputs: [{ key: 'keep' }] })).toEqual([])
    const plotOnly = LABELS.replace('if array.size(lbls) > keep', 'if array.size(lbls) > 20') + 'plot(keep)\n'
    expect(droppedDrawingInputs(plotOnly, { inputs: [] })).toEqual([])          // CONTROL: no drawing reads it
  })

  it('⭐ THE CASE: with the per-bar lane on, the document holds the "Labels kept" setting', () => {
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    const r = memberPaneDefinition({ source: LABELS, id: 'u_drawinput01', name: 'Big down days' })
    expect(r.ok, r.reason || '').toBe(true)
    expect((r.definition.inputs || []).map((i) => i.key)).toContain('keep')
  })

  it('CONTROL: with the per-bar lane off, the formula document stands as before', () => {
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '0')
    const r = memberPaneDefinition({ source: LABELS, id: 'u_drawinput02', name: 'Big down days' })
    expect(r.ok, r.reason || '').toBe(true)
    expect(r.definition.compute.kind).not.toBe('runtime')
  })
})

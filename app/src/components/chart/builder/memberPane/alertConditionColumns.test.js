// @vitest-environment node
// app/src/components/chart/builder/memberPane/alertConditionColumns.test.js
//
// (2026-12-12) A pasted Pine script's `alertcondition()` is carried on its runtime document as a HIDDEN column so the
// alert lane can offer it (#5161). It is never drawn, so it has NO colour or width setting: #5161 gave each one
// "<title> colour" / "<title> width" in the settings dialog, settings for something that never shows. These rails hold
// the fix both ways, and that a document saved with those two settings still validates and runs.
// The same holds for every hidden COLOUR column the run mints (a line coloured bar by bar, a candle's prices and
// colours): they used to be offered as "out4 colour" / "out4 width", settings named after an internal key.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { memberPaneDefinition, __forceRuntimeLaneForTests } from './memberPaneDefinition'
import { validateDefinition } from '../../engine/defSchema'
import { isSettinglessColumn } from '../paletteInputs'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../../engine/runtime/runtimeColumns.js'
import { __ignoreHeldWithholdsForTests } from '../../engine/heldWithholds'

const SOURCE = [
  '//@version=5',
  "indicator('Signals')",
  'r = ta.rsi(close, 14)',
  "plot(r, 'rsi')",
  "plotshape(ta.crossover(r, 50), 'cross', shape.triangleup)",
  "alertcondition(r < 40, 'Long Signal', 'rsi under 40')",
  "alertcondition(r > 60, 'Short Signal', 'rsi over 60')",
  '',
].join('\n')
const ROWS = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + Math.sin(i / 4) * 5 + i * 0.03
  return { t: 1761897600 + i * 300, o: c - 0.2, h: c + 0.6, l: c - 0.6, c, v: 1000 + i }
})

beforeEach(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  resetRuntimeSessions(); resetRuntimeLedgers(); __ignoreHeldWithholdsForTests()
})
afterEach(() => { vi.unstubAllEnvs(); __forceRuntimeLaneForTests(false) })

function mint() {
  __forceRuntimeLaneForTests(true)
  const r = memberPaneDefinition({ source: SOURCE, id: 'u_alertcols001', name: 'Signals' })
  expect(r.ok, r.reason || '').toBe(true)
  expect(r.definition.compute.kind).toBe('runtime')
  return r.definition
}
const alertPlots = (def) => {
  const sig = def.meta.runtimeOutputSignature || []
  return def.plots.filter((p) => (sig[def.compute.outputs[p.key]] || '').startsWith('alertcondition'))
}

describe('a hidden alertcondition column has no style settings', () => {
  it('each alertcondition is carried, hidden, under its own title, with NO colour or width setting', () => {
    const def = mint()
    const alerts = alertPlots(def)
    expect(alerts.map((p) => p.label)).toEqual(['Long Signal', 'Short Signal'])
    const labels = (def.inputs || []).map((i) => i.label)
    for (const p of alerts) {
      expect(p.hidden).toBe(true)
      expect(String(p.color).startsWith('$')).toBe(false)
      expect(String(p.width).startsWith('$')).toBe(false)
      expect(labels.some((l) => String(l).startsWith(p.label))).toBe(false)
      expect(isSettinglessColumn(p)).toBe(true)                     // and it reads back settingless when reopened
    }
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('CONTROL: the drawn plots keep their colour and width settings', () => {
    const def = mint()
    const labels = (def.inputs || []).map((i) => i.label)
    expect(labels).toEqual(expect.arrayContaining(['Color', 'Line width', 'cross colour', 'cross width']))
    const cross = def.plots.find((p) => p.label === 'cross')
    expect(String(cross.color).startsWith('$')).toBe(true)
  })

  it('a document SAVED with the old two settings still validates and runs, its alert column unchanged', () => {
    const fresh = mint()
    const old = JSON.parse(JSON.stringify(fresh))
    for (const p of alertPlots(old)) {
      p.color = `$${p.key}Color`
      p.width = `$${p.key}Width`
      old.inputs.push({ key: `${p.key}Color`, type: 'color', label: `${p.label} colour`, default: '#2962FF' },
        { key: `${p.key}Width`, type: 'int', label: `${p.label} width`, default: 1, min: 1, max: 4, step: 1 })
    }
    expect(validateDefinition(old).errors || []).toEqual([])
    const ctx = { tf: '5', newestBarIsForming: false, historyFromListing: true }
    const a = computeRuntimeColumns(old, ROWS, ctx, { now: () => 0, incremental: false })
    resetRuntimeSessions(); resetRuntimeLedgers()
    const b = computeRuntimeColumns(fresh, ROWS, ctx, { now: () => 0, incremental: false })
    for (const p of alertPlots(fresh)) {
      expect(Array.from(a[p.key])).toEqual(Array.from(b[p.key]))
      expect(Array.from(b[p.key]).some((v) => v === 1)).toBe(true)
    }
  })
})

const COLOURED = [
  '//@version=5',
  "indicator('Coloured')",
  'r = ta.rsi(close, 14)',
  "plot(r, 'rsi', color = r > 50 ? color.green : color.red, linewidth = 2)",
  'plotcandle(open, high, low, close, "bars", color = close > open ? color.teal : color.orange)',
  '',
].join('\n')
const mintColoured = () => {
  __forceRuntimeLaneForTests(true)
  const r = memberPaneDefinition({ source: COLOURED, id: 'u_alertcols002', name: 'Coloured' })
  expect(r.ok, r.reason || '').toBe(true)
  expect(r.definition.compute.kind).toBe('runtime')
  return r.definition
}

describe('a hidden colour column has no style settings of its own', () => {
  it('no setting is named after a hidden column; the drawn rows keep theirs', () => {
    const def = mintColoured()
    const hidden = def.plots.filter((p) => p.hidden === true)
    expect(hidden.length).toBeGreaterThan(0)                         // the colour (and candle) columns are there
    const inputKeys = new Set((def.inputs || []).map((i) => i.key))
    for (const p of hidden) {
      expect(String(p.color).startsWith('$')).toBe(false)
      expect(String(p.width).startsWith('$')).toBe(false)
      expect(inputKeys.has(`${p.key}Color`) || inputKeys.has(`${p.key}Width`)).toBe(false)
      expect(isSettinglessColumn(p)).toBe(true)
    }
    for (const label of (def.inputs || []).map((i) => String(i.label))) expect(label).not.toMatch(/^out\d+ (colour|width)$/)
    const drawn = def.plots.filter((p) => p.hidden !== true)
    expect(drawn.length).toBeGreaterThan(0)
    for (const p of drawn) expect(String(p.width).startsWith('$')).toBe(true)  // CONTROL: a drawn row keeps its width setting
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('a document SAVED with settings on its colour columns still validates and computes the same columns', () => {
    const fresh = mintColoured()
    const old = JSON.parse(JSON.stringify(fresh))
    for (const p of old.plots.filter((x) => x.hidden === true)) {
      p.color = `$${p.key}Color`
      p.width = `$${p.key}Width`
      old.inputs.push({ key: `${p.key}Color`, type: 'color', label: `${p.key} colour`, default: '#2962FF' },
        { key: `${p.key}Width`, type: 'int', label: `${p.key} width`, default: 1, min: 1, max: 4, step: 1 })
    }
    expect(validateDefinition(old).errors || []).toEqual([])
    const ctx = { tf: '5', newestBarIsForming: false, historyFromListing: true }
    const a = computeRuntimeColumns(old, ROWS, ctx, { now: () => 0, incremental: false })
    resetRuntimeSessions(); resetRuntimeLedgers()
    const b = computeRuntimeColumns(fresh, ROWS, ctx, { now: () => 0, incremental: false })
    for (const k of Object.keys(fresh.compute.outputs)) expect(Array.from(a[k] || [])).toEqual(Array.from(b[k] || []))
  })
})

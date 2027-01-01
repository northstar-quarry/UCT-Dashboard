// ⭐⭐ (2026-12-19, dev asks M035, M037: "the legend shows the stage as a number ('Stage 3') instead of its name"; "the legend
// shows the phase as a bare number (1/2/3)"; "no named phase readout appears in the legend") A STATE IS READ BY ITS NAME.
// An output declares the NAMES of its values (`names: { 1: 'Accumulation', 2: 'Advance' }`); they travel sandbox -> plot
// (`legend.names`) -> the legend chip, and `readout.chipValueText` prints the name where the value is that whole number.
// The column and the drawn line keep the number. A declaration that is not whole is ignored, never refused.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { chipValueText, valueNameOf, chipsFrom } from './readout'
import { plotsFromScriptMeta, outputNames, OUTPUT_NAMES_MAX, OUTPUT_NAME_CHARS_MAX } from './jsLane/scriptDrawings.js'
import './jsLane/install.js'

// (its own bars: it reads no file outside the engine, so it is no whole-app rail, `tools/whole_app_engine_rails.txt`)
const BARS = Array.from({ length: 12 }, (_, i) => ({ t: 1767708000000 + i * 86400000, o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i, v: 1000 + i }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const STAGES = { 1: 'Accumulation', 2: 'Advance', 3: 'Distribution', 4: 'Decline' }
const STAGES_TEXT = "{ 1: 'Accumulation', 2: 'Advance', 3: 'Distribution', 4: 'Decline' }"
const src = (decl) => `indicator({ pane: 'own', outputs: { stage: ${decl} }, compute(bar) { return { stage: 3 } } })`
const built = (decl) => {
  const r = runScript(Q, src(decl), { bars: BARS })
  const def = definitionFromScript({ source: src(decl) }, r.meta, { id: 'u_jsnames000001' })
  return { run: r, meta: r.meta.outputs.stage, plot: def.plots.find((p) => p.key === 'stage'), def }
}

describe('the one formatter prints a named value by its name', () => {
  const chip = (value, extra = {}) => ({ value, decimals: 0, names: STAGES, ...extra })

  it('THE CASE: a value that has a name reads as the name', () => {
    expect(chipValueText(chip(3))).toBe('Distribution')
    expect(chipValueText(chip(1))).toBe('Accumulation')
    expect(chipValueText(chip(3 + 1e-12))).toBe('Distribution')   // (a whole number a sum arrived at)
  })

  it('a value with no name reads as the number it is', () => {
    expect(chipValueText(chip(5))).toBe('5')
    expect(chipValueText(chip(0))).toBe('0')
    expect(chipValueText(chip(-1))).toBe('-1')
  })

  it('a value between two states reads as the number, never the nearer name', () => {
    expect(chipValueText(chip(2.5, { decimals: 2 }))).toBe('2.50')
    expect(chipValueText(chip(2.999, { decimals: 3 }))).toBe('2.999')
    expect(chipValueText(chip(3.000001, { decimals: 2 }))).toBe('3.00')
  })

  it('CONTROL: with no names every path prints what it printed', () => {
    for (const c of [{ value: 3, decimals: 0 }, { value: 3 }, { value: 41330000, compact: true }, { value: 12.5, percent: true, decimals: 1 },
      { value: 3, valueText: '3.0000' }, { value: 3, valueHidden: true }, { value: null }, { value: NaN }]) {
      for (const names of [undefined, null]) expect(chipValueText({ ...c, names })).toBe(chipValueText(c))
    }
    expect(chipValueText({ value: 3, decimals: 0 })).toBe('3')
    expect(chipValueText({ value: 3, valueText: '3.0000' })).toBe('3.0000')
  })

  it('the name wins over a number a pane re-formatted, and a withheld value stays withheld', () => {
    expect(chipValueText(chip(3, { valueText: '3.0000' }))).toBe('Distribution')
    expect(chipValueText(chip(5, { valueText: '5.0000' }))).toBe('5.0000')
    expect(chipValueText(chip(3, { compact: true }))).toBe('Distribution')
    expect(chipValueText(chip(3, { percent: true }))).toBe('Distribution')
    expect(chipValueText(chip(3, { valueHidden: true }))).toBe('')
    expect(chipValueText(chip(null))).toBe('')
    expect(chipValueText(chip(NaN))).toBe('')
  })

  it('valueNameOf reads only a name the object itself holds', () => {
    expect(valueNameOf(STAGES, 2)).toBe('Advance')
    expect(valueNameOf({ 0: 'Flat' }, -0)).toBe('Flat')
    expect(valueNameOf({ '-1': 'Short' }, -1)).toBe('Short')
    for (const [names, v] of [[STAGES, 9], [STAGES, 2.5], [STAGES, null], [STAGES, '2'], [STAGES, Infinity], [null, 2], [undefined, 2],
      [{ 2: '' }, 2], [{ 2: 7 }, 2], [{}, 2]]) expect(valueNameOf(names, v)).toBeNull()
    expect(valueNameOf({}, 'constructor')).toBeNull()
    expect(valueNameOf(Object.create({ 2: 'Inherited' }), 2)).toBeNull()
  })
})

describe('the plot carries the names an output declared', () => {
  const metaOf = (o) => ({ outputs: { stage: { label: 'Stage', color: null, ...o } } })
  const plotOf = (o) => plotsFromScriptMeta(metaOf(o)).plots.find((p) => p.key === 'stage')

  it('THE CASE: a value the legend reads carries them beside its own name', () => {
    const p = plotOf({ type: 'value', legend: true, names: STAGES })
    expect(p.legend).toEqual({ decimals: 2, label: 'Stage', names: { 1: 'Accumulation', 2: 'Advance', 3: 'Distribution', 4: 'Decline' } })
    expect(p.readingOnly).toBe(true)
    expect(JSON.parse(JSON.stringify(p.legend.names))).toEqual(p.legend.names)   // (a plain object: it stores as it is)
  })

  it('a line and a step carry them, with their other declarations', () => {
    expect(plotOf({ type: 'line', names: STAGES }).legend).toEqual({ names: p4() })
    expect(plotOf({ type: 'step', names: STAGES, decimals: 0 }).legend).toEqual({ decimals: 0, names: p4() })
    expect(plotOf({ type: 'step', names: STAGES }).style).toBe('stepline')
  })

  it('CONTROL: with none declared the plot is the plot as it was', () => {
    expect(plotOf({ type: 'value', legend: true }).legend).toEqual({ decimals: 2, label: 'Stage' })
    expect(plotOf({ type: 'line' }).legend).toBeUndefined()
    expect(plotOf({ type: 'step', decimals: 0 }).legend).toEqual({ decimals: 0 })
  })

  it('an output the legend does not read by value carries none', () => {
    expect(plotOf({ type: 'value', names: STAGES }).legend).toBeUndefined()
    expect(plotOf({ type: 'value', names: STAGES }).hidden).toBe(true)
    for (const type of ['histogram', 'area', 'marker']) expect(plotOf({ type, names: STAGES }).legend).toBeUndefined()
  })

  it('a declaration that is not whole is ignored whole', () => {
    const tooMany = Object.fromEntries(Array.from({ length: OUTPUT_NAMES_MAX + 1 }, (_, i) => [i, `S${i}`]))
    const bad = [null, 'Advance', 3, ['Accumulation', 'Advance'], {}, tooMany, { 1: 'Up', 2: '' }, { 1: 'Up', 2: '   ' }, { 1: 'Up', 2: 7 },
      { 1: 'Up', 2: null }, { 1: 'Up', 2: { a: 1 } }, { 1: 'Up', 1.5: 'Half' }, { up: 'Up' }, { 1: 'Up', '': 'None' }, { '1e3': 'K' },
      { 1: 'x'.repeat(OUTPUT_NAME_CHARS_MAX + 1) }]
    for (const names of bad) {
      expect(outputNames(names)).toBeNull()
      expect(plotOf({ type: 'value', legend: true, names }).legend).toEqual({ decimals: 2, label: 'Stage' })
    }
  })

  it('the bounds are the bounds: a name for every 5 minutes of a day, of 24 characters, keys as numbers or numeric text', () => {
    const most = Object.fromEntries(Array.from({ length: OUTPUT_NAMES_MAX }, (_, i) => [i, `S${i}`]))
    expect(OUTPUT_NAMES_MAX).toBeGreaterThanOrEqual(288)
    expect(Object.keys(outputNames(most))).toHaveLength(OUTPUT_NAMES_MAX)
    expect(outputNames({ 1: 'x'.repeat(OUTPUT_NAME_CHARS_MAX) })).toEqual({ 1: 'x'.repeat(24) })
    expect(outputNames({ '-1': ' Short ', 0: 'Flat', '01': 'Long' })).toEqual({ '-1': 'Short', 0: 'Flat', 1: 'Long' })
  })

  function p4() { return { 1: 'Accumulation', 2: 'Advance', 3: 'Distribution', 4: 'Decline' } }
})

describe('a script that names its states reads by name in the legend', () => {
  it('THE CASE: sandbox -> plot -> chip, and the definition validates', () => {
    const { run, meta, plot, def } = built(`{ type: 'value', legend: true, label: 'Stage', names: ${STAGES_TEXT} }`)
    expect(meta.names).toEqual({ 1: 'Accumulation', 2: 'Advance', 3: 'Distribution', 4: 'Decline' })
    expect(plot.legend.names).toEqual(meta.names)
    expect(validateDefinition(def).errors || []).toEqual([])
    // the column keeps the NUMBER (an alert, a scan and another output read 3)
    expect(run.columns.stage[run.columns.stage.length - 1]).toBe(3)
    // the chip the legend draws, through the one chip builder
    const registry = (id) => (id === def.id ? def : null)
    const series = {}
    const chips = chipsFrom([{ defId: def.id, plotKey: 'stage', instanceId: 'i1', series }], new Map([[series, { value: 3 }]]), registry, () => ({}))
    expect(chips).toHaveLength(1)
    expect(chips[0].value).toBe(3)
    expect(chips[0].names).toEqual(meta.names)
    expect(chipValueText(chips[0])).toBe('Distribution')
    expect(chips[0].text.endsWith(' Distribution')).toBe(true)
  })

  it('a line and a step that name their values', () => {
    for (const type of ['line', 'step']) {
      const { meta, plot, def } = built(`{ type: '${type}', names: { 1: 'Up', '-1': 'Down' } }`)
      expect(meta.names).toEqual({ 1: 'Up', '-1': 'Down' })
      expect(plot.legend.names).toEqual({ 1: 'Up', '-1': 'Down' })
      expect(validateDefinition(def).errors || []).toEqual([])
    }
  })

  it('CONTROL: none declared, the run and the plot carry none', () => {
    const { meta, plot } = built("{ type: 'value', legend: true, label: 'Stage' }")
    expect('names' in meta).toBe(false)
    expect(plot.legend).toEqual({ decimals: 2, label: 'Stage' })
  })

  it('⛔ THE SANDBOX AND THE HOST APPLY ONE RULE: every declaration, both answers', () => {
    const thirteen = `{ ${Array.from({ length: 13 }, (_, i) => `${i}: 'S${i}'`).join(', ')} }`
    const cases = [STAGES_TEXT, "{ '-1': ' Short ', 0: 'Flat', '01': 'Long' }", `{ 1: '${'x'.repeat(24)}' }`, `{ 1: '${'x'.repeat(25)}' }`,
      '{}', 'null', "'Advance'", "['A', 'B']", thirteen, "{ 1: 'Up', 2: '' }", "{ 1: 'Up', 2: '   ' }", "{ 1: 'Up', 2: 7 }",
      "{ 1: 'Up', 2: null }", "{ 1: 'Up', 1.5: 'Half' }", "{ up: 'Up' }", "{ '1e3': 'K' }", '7']
    for (const text of cases) {
      const declared = new Function(`return (${text})`)()   // eslint-disable-line no-new-func
      const { run, meta } = built(`{ type: 'value', legend: true, label: 'Stage', names: ${text} }`)
      expect(run.refused || run.error || null, text).toBeNull()   // (an invalid declaration is never a refusal)
      expect(meta.names === undefined ? null : meta.names, text).toEqual(outputNames(declared))
    }
  })

  it('a stored definition whose names are not names is refused by the schema', () => {
    const { def } = built(`{ type: 'value', legend: true, label: 'Stage', names: ${STAGES_TEXT} }`)
    const withNames = (names) => ({ ...def, plots: def.plots.map((p) => (p.key === 'stage' ? { ...p, legend: { ...p.legend, names } } : p)) })
    expect(validateDefinition(withNames({ 1: 'Up' })).errors || []).toEqual([])
    for (const names of [{}, 'Up', ['Up'], { up: 'Up' }, { 1: '' }, { 1: 7 }, { 1: 'x'.repeat(25) }]) {
      expect((validateDefinition(withNames(names)).errors || []).some((e) => e.includes('legend.names')), JSON.stringify(names)).toBe(true)
    }
  })
})

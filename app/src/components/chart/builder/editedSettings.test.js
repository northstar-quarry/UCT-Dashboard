// ⭐ (2026-12-30) AN EDIT THAT DROPS OR RENAMES A SETTING KEEPS THE INDICATOR ON THE CHART.
// ⚰️ The chart's own copy still held a value for the setting that was gone, `normalizeInstances` refuses such a copy, and
// the indicator vanished on save ("1 indicator can't be shown"). Seen in the real app, saving a program over another.
import { afterEach, describe, expect, it } from 'vitest'
import '../engine/jsLane/install.js'
import * as registry from '../engine/nativeRegistry'
import { addInstance, refitInstances } from '../engine/instanceControls'
import { normalizeInstances } from '../engine/instances'
import { unavailableInstances } from '../engine/unavailableInstances'
import { attachConversation } from './conversationSave'
import { definitionFromScript } from './authoring/jsScriptAnswer'
import { STUDIO_PREVIEW_DEF_ID } from './studio/chartPreview'
import { installPreview } from './studio/previewChannel'
import { withPendingInputs } from './studio/editPreview'

const ID = 'u_aaaaaaaaaaaa'
const program = (inputs, id = ID) => {
  const outputs = { x: { type: 'line', label: 'X', color: '#26a69a' } }
  const source = `indicator({ name: 'Edited', pane: 'price', inputs: ${JSON.stringify(inputs)}, outputs: ${JSON.stringify(outputs)}, compute(bar) { return { x: bar.close } } })`
  return definitionFromScript({ source }, { name: 'Edited', pane: 'price', inputs, outputs }, { id })
}
const LENGTH = { type: 'int', default: 20, min: 1, max: 500, label: 'Length' }
const MULT = { type: 'float', default: 2, min: 0, max: 10, label: 'Multiplier' }
const install = (doc) => { const r = registry.installUserDefinitions([doc]); expect(r.errors).toEqual([]) }
const mine = (cs) => cs.indicatorInstances.filter((i) => i.defId === ID)
const drawn = (cs) => normalizeInstances(cs.indicatorInstances, registry).kept.filter((i) => i.defId === ID).length

afterEach(() => { registry.uninstallUserDefinition(ID); registry.uninstallUserDefinition(STUDIO_PREVIEW_DEF_ID) })

/** a chart holding `copies` of the program saved with both settings, its values moved off their defaults */
function chart(copies = 1, values = { length: 50, mult: 3 }) {
  install(program({ length: LENGTH, mult: MULT }))
  let cs = { indicators: {}, indicatorInstances: [] }
  for (let n = 0; n < copies; n += 1) cs = addInstance(cs, ID, registry)
  return { ...cs, indicatorInstances: cs.indicatorInstances.map((i) => ({ ...i, inputs: { ...i.inputs, ...values } })) }
}
const save = (settings, inputs) => attachConversation({ storedDoc: program(inputs), created: false, requests: null, settings, registry, base: program({ length: LENGTH, mult: MULT }) })

describe('saving an edit over an indicator that is on the chart', () => {
  it('ES1 a setting that is gone is let go, the others keep the member\'s values, and it is said', () => {
    const out = save(chart(), { mult: MULT })
    expect(drawn(out.settings)).toBe(1)
    expect(mine(out.settings)[0].inputs).toEqual({ mult: 3 })
    expect(out.outcomes.map((o) => o.text)).toContain("Length is no longer a setting, so this chart's value for it was let go.")
  })
  it('ES2 every copy on the chart is fitted, not only the first', () => {
    const out = save(chart(2), { mult: MULT })
    expect(mine(out.settings).map((i) => i.inputs)).toEqual([{ mult: 3 }, { mult: 3 }])
    expect(drawn(out.settings)).toBe(2)
  })
  it('ES3 a value the new version refuses goes back to its default, and it is said', () => {
    const out = save(chart(), { length: { ...LENGTH, max: 30 }, mult: MULT })
    expect(drawn(out.settings)).toBe(1)
    expect(mine(out.settings)[0].inputs).toEqual({ mult: 3 })
    expect(out.outcomes.map((o) => o.text)).toContain("Length is back to its default on this chart: the value it had no longer fits.")
  })
  it('ES7 a setting whose key alone changed keeps the member\'s value, in the preview too, and nothing is said to be gone', () => {
    const settings = chart()
    const out = save(settings, { bars: LENGTH, mult: MULT })
    expect(mine(out.settings)[0].inputs).toEqual({ bars: 50, mult: 3 })
    expect(out.outcomes).toHaveLength(1)
    let shown = null
    installPreview({ definition: program({ bars: LENGTH, mult: MULT }, STUDIO_PREVIEW_DEF_ID), edit: { defId: ID }, base: program({ length: LENGTH, mult: MULT }), settings, registry, onPreview: (i) => { shown = i } })
    expect(shown.inputs).toEqual({ bars: 50, mult: 3 })
  })
  it('ES8 a renamed setting is never guessed: another type, or two with one label, start at their defaults', () => {
    expect(mine(save(chart(), { bars: { ...LENGTH, type: 'float' }, mult: MULT }).settings)[0].inputs).toEqual({ mult: 3 })
    expect(mine(save(chart(), { a: LENGTH, b: LENGTH, mult: MULT }).settings)[0].inputs).toEqual({ mult: 3 })
    const over = save(chart(1, { length: 400, mult: 3 }), { bars: { ...LENGTH, max: 30 }, mult: MULT })
    expect(mine(over.settings)[0].inputs).toEqual({ mult: 3 })
    expect(over.outcomes.map((o) => o.text), 'the lost value is said').toContain("Length is no longer a setting, so this chart's value for it was let go.")
  })
  it('ES4 an edit that keeps its settings changes nothing on the chart and says nothing about them', () => {
    const before = chart()
    const out = save(before, { length: LENGTH, mult: MULT })
    expect(out.settings).toBe(before)
    expect(out.outcomes).toHaveLength(1)
  })
  it('ES11 a choice or a switch whose default the edit moved is moved on the chart, in the preview too, and it is said', () => {
    const KIND = { type: 'choice', options: ['SMA', 'EMA'], default: 'SMA', label: 'Average' }, SHOW = { type: 'bool', default: true, label: 'Bands' }
    const was = program({ kind: KIND, show: SHOW, mult: MULT }), next = { kind: { ...KIND, default: 'EMA' }, show: { ...SHOW, default: false }, mult: MULT }
    install(was)
    const settings = addInstance({ indicators: {}, indicatorInstances: [] }, ID, registry)
    const out = attachConversation({ storedDoc: program(next), created: false, requests: null, settings, registry, base: was })
    expect(mine(out.settings)[0].inputs).toEqual({ kind: 'EMA', show: false, mult: 2 })
    expect(out.outcomes.map((o) => o.text)).toEqual(expect.arrayContaining(['Average on this chart: EMA.', 'Bands on this chart: off.']))
    let shown = null
    installPreview({ definition: program(next, STUDIO_PREVIEW_DEF_ID), edit: { defId: ID }, base: was, settings, registry, onPreview: (i) => { shown = i }, shapeEdit: withPendingInputs })
    expect(shown.inputs).toEqual({ kind: 'EMA', show: false, mult: 2 })
  })
  it('ES5 only this indicator\'s copies are touched', () => {
    const cs = chart()
    const other = { instanceId: 'x:1', defId: 'u_bbbbbbbbbbbb', inputs: { gone: 1 } }
    install(program({ mult: MULT }))
    const fitted = refitInstances({ ...cs, indicatorInstances: [...cs.indicatorInstances, other] }, ID, registry)
    expect(fitted.removed).toEqual(['length'])
    expect(fitted.settings.indicatorInstances.find((i) => i.instanceId === 'x:1')).toEqual(other)
  })
  it('ES6 the preview of such an edit is drawn too', () => {
    const settings = chart()
    let shown = null
    installPreview({ definition: program({ mult: MULT }, STUDIO_PREVIEW_DEF_ID), edit: { defId: ID }, settings, registry, onPreview: (i) => { shown = i } })
    expect(shown.inputs).toEqual({ mult: 3 })
    expect(normalizeInstances([shown], registry).kept).toHaveLength(1)
  })
})

describe('another chart, a saved layout, a restored version: copies no save has fitted', () => {
  const edit = (inputs) => install(program(inputs))
  const read = (cs) => normalizeInstances(cs.indicatorInstances, registry)
  it('ES9 a value for a setting that is gone is left out of what is drawn, never out of what is stored', () => {
    const cs = chart(), stored = structuredClone(cs)
    edit({ mult: MULT })
    expect(read(cs).kept.map((i) => i.inputs)).toEqual([{ mult: 3 }])
    expect(cs, 'nothing is written').toEqual(stored)
    expect(unavailableInstances(cs, registry)).toEqual([])
    expect(read(cs).kept[0], 'the same object on every read').toBe(read(cs).kept[0])
    edit({ length: LENGTH, mult: MULT })
    expect(read(cs).kept[0].inputs, 'and it is back with the setting').toEqual({ length: 50, mult: 3 })
  })
  it('ES10 ⛔ a value that no longer fits is still reported, never drawn as the default', () => {
    const cs = chart()
    edit({ length: { ...LENGTH, max: 30 } })
    expect(read(cs).kept).toEqual([])
    expect(unavailableInstances(cs, registry).map((r) => [r.reason, r.keys])).toEqual([['input-invalid', ['length']]])
  })
  it("ES11 ⛔ a built-in's unknown setting is still reported", () => {
    const rsi = { ...addInstance({ indicators: {}, indicatorInstances: [] }, 'rsi', registry) }
    const cs = { ...rsi, indicatorInstances: rsi.indicatorInstances.map((i) => ({ ...i, inputs: { ...i.inputs, gone: 1 } })) }
    expect(read(cs).kept).toEqual([])
    expect(unavailableInstances(cs, registry)[0]).toMatchObject({ defId: 'rsi', reason: 'input-removed', keys: ['gone'] })
  })
})

// A line that says `logScale: true` has its own pane on a logarithmic axis: two growth curves a hundred times apart both read.
import { describe, it, expect, beforeAll } from 'vitest'
import { resolvePlacement } from '../placement'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer'
import { validateDefinition } from '../defSchema'
import { partDefinitionsOf, homePartOf } from '../paneParts'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 100 }))
const program = (outputs, pane = 'price', ret = '{ me: 100 * bar.close / 10 }') => `indicator({ name: 'Growth', pane: '${pane}', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { ${outputs} }, compute(bar) { return ${ret} } })`
let engine
beforeAll(async () => { engine = await loadSandbox() })
const metaOf = (src) => runScript(engine, src, { bars: BARS }).meta
const at = (def) => resolvePlacement({ instanceId: 'i', defId: def.id, inputs: {} }, def, { paneLayout: { panes: [{ key: 'i', index: 2 }] } })

describe('logScale', () => {
  it('draws that pane on a logarithmic axis, and no other', () => {
    const src = program("me: { type: 'line', label: 'Rules', color: '#ffcc00', pane: 'own', logScale: true }, p: { type: 'line', label: 'Plain', color: '#ffffff', pane: 'own2' }", 'price', '{ me: 100, p: 5 }')
    const def = definitionFromScript({ source: src }, metaOf(src), { id: 'u_00000000ab01' })
    expect(validateDefinition(def).errors || []).toEqual([])
    const parts = partDefinitionsOf(def)
    const mode = (part) => at(parts.find((d) => d.partOf.part === part)).scaleOptions.mode
    expect(homePartOf(def)).toBe('price')
    expect(mode('own')).toBe(1)
    expect(mode('own2')).toBe(0)
  })
  it('is refused by name where it cannot be: on the price chart, and on columns', () => {
    expect(() => metaOf(program("me: { type: 'line', color: '#ffcc00', logScale: true }"))).toThrow(/own pane/)
    expect(() => metaOf(program("me: { type: 'histogram', color: '#ffcc00', logScale: true }", 'own'))).toThrow(/line, a step or an area/)
  })
})

describe('legend: false on a drawn output', () => {
  it('keeps a stacked column\'s running top out of the legend', () => {
    const src = program("a: { type: 'histogram', label: 'Top', color: '#ffcc00', legend: false }, b: { type: 'histogram', label: 'Part', color: '#ffffff' }", 'own', '{ a: 5, b: 3 }')
    const plots = definitionFromScript({ source: src }, metaOf(src), { id: 'u_00000000ab02' }).plots
    expect(plots.map((p) => !!(p.legend && p.legend.hide))).toEqual([true, false])
  })
})

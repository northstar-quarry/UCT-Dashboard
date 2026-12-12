// ⭐⭐ (2026-12-11, dev set A, fix lane U) A JAVASCRIPT GUIDE LINE CAN BE DRAWN AT A SETTING.
// volatility_regime-005 declared `hi: 61.8` ("Choppy level") and drew `{ type: 'hline', price: 61.8 }`: the setting moved
// nothing (the door's own self-verify said so). An hline's price may now name a declared number input; the stored plot
// reads it by reference (`levels: ['$hi']`), and an instance's own value moves the line.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { resolvePlotForInstance } from './pool'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const src = (inputs, outs) => `indicator({ pane: 'own', inputs: { ${inputs} }, outputs: { ${outs} }, compute(bar) { return { r: bar.high - bar.low } } })`
const run = (inputs, outs) => {
  const s = src(inputs, outs)
  const r = runScript(Q, s, { bars: BARS })
  return { meta: r.meta, def: definitionFromScript({ source: s }, r.meta, { id: 'u_jslevel0001' }) }
}

describe('an hline at a setting', () => {
  it('⭐ runs, stores the level by reference, validates, and moves with the instance value', () => {
    const { meta, def } = run("hi: { type: 'float', default: 61.8, label: 'Choppy level' }",
      "r: { type: 'line' }, up: { type: 'hline', price: 'hi' }")
    expect(meta.outputs.up.price).toBe('hi')
    const up = def.plots.find((p) => p.key === 'up')
    expect(up.levels).toEqual(['$hi'])
    const v = validateDefinition(def)
    expect(v.errors || []).toEqual([])
    const resolved = v.def.plots.find((p) => p.key === 'up')
    expect(resolved.levels).toEqual([61.8])
    expect(resolvePlotForInstance(resolved, { hi: 70 }).levels).toEqual([70])
  })

  it('CONTROL: a numeric price is stored as the number, as before', () => {
    const { def } = run("hi: { type: 'float', default: 61.8 }", "r: { type: 'line' }, up: { type: 'hline', price: 61.8 }")
    expect(def.plots.find((p) => p.key === 'up').levels).toEqual([61.8])
  })

  it('CONTROL: a price naming no declared number input is refused by name', () => {
    expect(() => run("on: { type: 'bool', default: true }", "r: { type: 'line' }, up: { type: 'hline', price: 'on' }"))
      .toThrow(/an hline needs price/)
    expect(() => run('', "r: { type: 'line' }, up: { type: 'hline', price: 'nope' }")).toThrow(/an hline needs price/)
  })
})

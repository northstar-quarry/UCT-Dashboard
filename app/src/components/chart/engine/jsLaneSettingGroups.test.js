// ⭐⭐ (2026-12-16, roadmap phase 3 item 8) A JavaScript indicator's settings carry their GROUP, TOOLTIP and STEP to the
// stored definition, where the settings panel has read them all along (`fieldsForInstance`, `tooltipOf`).
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript, storedInputOf } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { fieldsForInstance } from '../indicatorRegistry'
import './jsLane/install.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100 + i, v: 1000 }))
const SRC = `indicator({ name: 'Bands', pane: 'price',
  inputs: {
    len: { type: 'int', default: 20, min: 2, max: 200, label: 'Length', group: 'Calculation', tooltip: 'Bars in the average' },
    mult: { type: 'float', default: 2, min: 0.5, max: 5, step: 0.25, label: 'Width', group: 'Calculation' },
    col: { type: 'color', default: '#2962ff', label: 'Line colour', group: 'Style' },
    show: { type: 'bool', default: true, label: 'Show the middle' },
  },
  outputs: { mid: { type: 'line' } },
  compute(bar) { return { mid: bar.ta.sma('close', bar.input.len) } } })`
let def
beforeAll(async () => {
  const Q = await loadSandbox()
  def = definitionFromScript({ source: SRC }, runScript(Q, SRC, { bars: BARS }).meta, { id: 'u_jsgrp000001' })
})
const input = (key) => def.inputs.find((i) => i.key === key)

describe('a script setting\'s group, tooltip and step reach the panel', () => {
  it('⭐ each is on the stored input, and the definition is one the registry accepts', () => {
    expect(input('len')).toMatchObject({ group: 'Calculation', tooltip: 'Bars in the average', min: 2, max: 200 })
    expect(input('mult')).toMatchObject({ group: 'Calculation', step: 0.25 })
    expect(input('col')).toMatchObject({ group: 'Style', type: 'color' })
    expect(validateDefinition(def)).toMatchObject({ ok: true })
  })
  it('the panel\'s own model reads the groups', () => {
    const model = fieldsForInstance(def, { instanceId: 'i:1', defId: def.id, inputs: {} }, {})
    const groups = Object.fromEntries(model.all.map((f) => [f.key, f.group]))
    expect(groups).toMatchObject({ len: 'Calculation', mult: 'Calculation', col: 'Style' })
    expect(groups.show).toBeFalsy()
  })
  it('⛔ CONTROL: a setting that declares none carries none', () => {
    expect(input('show')).not.toHaveProperty('group')
    expect(input('show')).not.toHaveProperty('tooltip')
    expect(input('len')).not.toHaveProperty('step')
  })
  it('⛔ only text, and bounded: a number, an object or a wall of words never reaches the panel whole', () => {
    expect(storedInputOf('a', { type: 'int', default: 1, group: 7, tooltip: { x: 1 }, step: -1 })).toEqual({ key: 'a', label: 'a', type: storedInputOf('a', { type: 'int', default: 1 }).type, default: 1 })
    const long = storedInputOf('a', { type: 'int', default: 1, group: 'g'.repeat(90), tooltip: 't'.repeat(900) })
    expect(long.group).toHaveLength(40)
    expect(long.tooltip).toHaveLength(200)
  })
})

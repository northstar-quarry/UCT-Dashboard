// app/src/components/chart/engine/pinePresentation.test.js
//
// A Pine document's settings, laid out as TradingView lays out the script's inputs (RS Rating, measured
// against its TradingView capture 2026-11-17): source order, the script's group headers, inline rows and
// tooltips, its titles where ours were column keys, a plot colour that IS a script input on the Inputs tab,
// and a v4 `input(false, …)` switch held as 0/1 shown as a switch writing 1 / 0. Read at form time only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { storedBytesOf, storeCapOf } from '../builder/memberPane/storedBytes'
import * as registry from './nativeRegistry'
import { fieldsForInstance, fieldsFromDefinition } from '../indicatorRegistry'
import { pineInputDeclarations, pineFieldPresentation, inputLayoutOf } from './pinePresentation'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from './runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from './runtimeKill'

const REPO = path.resolve(process.cwd(), '..')
const RS = fs.readFileSync(path.join(REPO, 'docs/pine/rs-rating/rs-rating-fred6724__pziQwiT2.pine'), 'utf8')

// TradingView's Inputs tab for RS Rating, as its capture records it (study.inputs in order): every input, nothing
// left out. 'Comparative Symbol for Line' (source line 22) joined ours with engine 68 (#1545, the comparison symbol
// as a run-half setting); the two see-through DOT colours (the 'Color' after each 'Type' in the New Highs / New Lows
// groups, source lines 27 and 32) with engine 69 (#1565); the two see-through AREA colours ('Positive Area' /
// 'Negative Area', source lines 42-43) with engine 70 (#1574). Each at TradingView's position.
const TV_INPUTS = ['Hide Rating', 'Rating Only', 'Color', 'Comparative Symbol for Line',
  'Approximate Value of Comparative Symbol', 'Offset (%)',
  'Plot RS New Highs', 'Type', 'Color', 'Look-back', 'Size', 'Plot RS New Lows', 'Type', 'Color', 'Look-back', 'Size',
  'Display MA 1 on RS Line', 'Lenght Da', 'Color', 'Type Da', 'Lenght We', 'Type We', 'Area Color',
  'Positive Area', 'Negative Area',
  'Display MA 2 on RS Line', 'Lenght Da', 'Color', 'Type Da', 'Lenght We', 'Type We',
  'Use fix values for replay mode', 'For 99 stocks', 'For 90+ stocks', 'For 70+ stocks', 'For 50+ stocks',
  'For 30+ stocks', 'For 10+ stocks', 'For 1- stocks']

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
})
afterEach(() => {
  __resetRuntimePanePermission()
  vi.unstubAllEnvs()
})

const installRS = (id) => {
  const minted = memberPaneDefinition({ source: RS, id, name: 'RS' }).definition
  const { installed, errors } = registry.installUserDefinitions([minted])
  expect(installed.length, errors.join(' | ')).toBe(1)
  return { minted, def: installed[0] }
}

describe('the script\'s input declarations', () => {
  it('every input in source order, with its title, group, inline, tooltip and a bool\'s kind', () => {
    const d = pineInputDeclarations(RS)
    expect(d).toHaveLength(39)
    expect(d[0]).toMatchObject({ name: 'hideRSRat', title: 'Hide Rating', group: 'RS Line' })
    expect(d.find((x) => x.name === 'offset')).toMatchObject({ group: 'Shape & Offset', tooltip: expect.stringMatching(/under the price/) })
    expect(d.find((x) => x.name === 'boolMa')).toMatchObject({ kind: 'bool', group: '1st MA on RS Line' })
  })
})

describe('RS Rating\'s settings form is TradingView\'s Inputs tab', () => {
  it('the Inputs tab: TradingView\'s titles, in TradingView\'s order, under its headers', () => {
    const { def } = installRS('u_pp1')
    try {
      const f = fieldsForInstance(def, { instanceId: 'i', defId: def.id, inputs: {} })
      expect(f.inputs.map((x) => x.label)).toEqual(TV_INPUTS)
      const byKey = Object.fromEntries(f.inputs.map((x) => [x.key, x]))
      expect(byKey.hideRSRat.group).toBe('RS Line')
      expect(byKey.offset).toMatchObject({ group: 'Shape & Offset', tooltip: expect.any(String) })
      expect(byKey.out2Color).toMatchObject({ label: 'Color', group: '1st MA on RS Line', inline: 'c' })
    } finally {
      registry.uninstallUserDefinition('u_pp1')
    }
  })

  it('a v4 `input(false, …)` held as 0/1 is a switch writing 1 / 0; the Style tab holds the widths, titled', () => {
    const { def } = installRS('u_pp2')
    try {
      const f = fieldsForInstance(def, { instanceId: 'i', defId: def.id, inputs: {} })
      for (const k of ['boolMa', 'boolMa2', 'fillMa']) {
        expect(f.inputs.find((x) => x.key === k)).toMatchObject({ type: 'toggle', numeric: true })
        expect(f.values[k]).toBe(0)
      }
      expect(f.style.map((x) => x.label)).toEqual(expect.arrayContaining(['RS Line width', '1st MA on RS Line width',
        '2nd MA on RS Line width']))
      expect(f.style.some((x) => /^out\d/.test(x.label))).toBe(false)
      expect(f.style.some((x) => x.key === 'color' || x.key === 'out2Color')).toBe(false)
    } finally {
      registry.uninstallUserDefinition('u_pp2')
    }
  })

  it('⛔ read at form time only: the stored document is untouched', () => {
    const { minted, def } = installRS('u_pp3')
    try {
      expect(minted.inputs.map((i) => i.key).slice(0, 2)).toEqual(['color', 'lineWidth'])
      expect(minted.inputs.some((i) => i.group || i.tooltip)).toBe(false)
      expect(def.inputs.find((i) => i.key === 'boolMa')).toMatchObject({ type: 'int', default: 0 })
    } finally {
      registry.uninstallUserDefinition('u_pp3')
    }
  })

  it('CONTROL: a document without a Pine source is laid out exactly as before', () => {
    const plain = { id: 'x', inputs: [{ key: 'b', type: 'int', label: 'B', default: 0 }, { key: 'a', type: 'int', label: 'A', default: 1 }], plots: [] }
    expect(pineFieldPresentation(plain).order.size).toBe(0)
    expect(fieldsFromDefinition(plain).map((f) => [f.key, f.type])).toEqual([['b', 'number'], ['a', 'number']])
  })
})

// ⭐⭐ (2027-01-01, lane_specific-023 "settings appear in sections") a script translated whole into formulas keeps no source:
// its settings were one flat list under "Inputs", while the reply named three sections
describe('a script with no source on its document keeps its sections', () => {
  const PAIR = (g1, g2, head = '') => `//@version=6
indicator("Pair", overlay=true)
${head}fastLen = input.int(10, "Fast length", group=${g1}, tooltip="Bars in the fast line")
slowLen = input.int(21, "Slow length", group=${g1})
mult = input.float(1.5, "Band width", group=${g2})
e1 = ta.ema(close, fastLen)
e2 = ta.ema(close, slowLen)
plot(e1, "Fast")
plot(e2 * mult, "Slow")`
  const fieldsOf = (source, id) => {
    const r = memberPaneDefinition({ source, id, name: 'Pair' })
    expect(r.ok, r.reason).toBe(true)
    const { installed, errors } = registry.installUserDefinitions([r.definition])
    expect(installed.length, errors.join(' | ')).toBe(1)
    return { def: r.definition, fields: fieldsForInstance(installed[0], { instanceId: 'i', defId: installed[0].id, inputs: {} }).inputs }
  }
  const sections = (fields) => fields.filter((f) => ['Fast length', 'Slow length', 'Band width'].includes(f.label)).map((f) => [f.label, f.group])
  const WANT = [['Fast length', 'Lengths'], ['Slow length', 'Lengths'], ['Band width', 'Bands']]
  it('⭐⭐ THE CASE: each setting under the section its script names, in the script\'s order, with its tooltip', () => {
    const { def, fields } = fieldsOf(PAIR('"Lengths"', '"Bands"'), 'u_sections_a')
    expect(def.compute.kind).toBe('ast')
    expect(sections(fields)).toEqual(WANT)
    expect(fields.find((f) => f.label === 'Fast length').tooltip).toBe('Bars in the fast line')
  })
  it('a section named through a variable, the usual way to write it', () => {
    const { fields } = fieldsOf(PAIR('g1', 'g2', 'g1 = "Lengths"\nvar string g2 = "Bands"\n'), 'u_sections_b')
    expect(sections(fields)).toEqual(WANT)
  })
  it('CONTROL: a name bound twice, or to something else than text, names no section', () => {
    const d = pineInputDeclarations(PAIR('g1', 'g2', 'g1 = "Lengths"\ng1 := "Other"\ng2 = str.tostring(1)\n'))
    expect(d.map((x) => x.group)).toEqual([null, null, null])
  })
  it('CONTROL: a script that names no section, row or tooltip makes the document it always made', () => {
    const plain = PAIR('"a"', '"a"').replace(/, group="a"/g, '').replace(/, tooltip="[^"]*"/, '')
    const { def } = fieldsOf(plain, 'u_sections_c')
    expect(def.meta).not.toHaveProperty('inputLayout')
  })
})

// ⭐⭐ (2027-01-01) the layout was put on after the store's size was counted: the size said was too small, and a script that fits
// without it could not have been saved
describe('a settings layout never costs a script its save', () => {
  const src = (n, tip) => `//@version=5\nindicator("t")\n${Array.from({ length: n }, (_, i) => `a${i} = input.float(${i + 1}, "Level ${i}", group = "Levels", tooltip = "${tip}")`).join('\n')}\n${Array.from({ length: n / 10 }, (_, k) => `plot(close + ${Array.from({ length: 10 }, (__, i) => `a${k * 10 + i}`).join(' + ')})`).join('\n')}\n`
  const made = (n, tip) => { const r = memberPaneDefinition({ source: src(n, tip), id: 'u_member-pane-fit', name: 'x' }); expect(r.ok, r.reason).toBe(true); return r }
  const N = 130
  it('left off where it alone takes the document past what the store keeps; the script is still saved', () => {
    const r = made(N, 'x'.repeat(199))
    const bytes = storedBytesOf(r.definition), cap = storeCapOf(r.definition)
    const layout = inputLayoutOf(src(N, 'x'.repeat(199)))
    expect(storedBytesOf({ ...r.definition, meta: { ...r.definition.meta, inputLayout: layout } }), 'the case is a real one').toBeGreaterThan(cap)
    expect(bytes).toBeLessThanOrEqual(cap)
    expect(r.definition.meta).not.toHaveProperty('inputLayout')
    expect(r.oversize).toBeFalsy()
  })
  it('CONTROL: the same settings with short tooltips keep their layout, inside the cap', () => {
    const r = made(N, 'x')
    expect(r.definition.meta.inputLayout).toHaveLength(N)
    expect(storedBytesOf(r.definition)).toBeLessThanOrEqual(storeCapOf(r.definition))
  })
})

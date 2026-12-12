// ⭐⭐ (2026-12-12, dev set A, fix lane U) EACH COLOUR STATE IS ONE NAMED SETTING, and no setting is inert.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { applyPatch } from './index'
import { modelOf, buildFromModel, fidelityResidual } from './model'
import { outputTrees } from './slots'
import { plotColorRule } from './colorRules'
import { restorableRowFields } from '../presentationPreserve'
import { validateDefinition } from '../../engine/defSchema'
import { validateUserDefinitions } from '../../engine/nativeRegistry'
import { resolvePlotForInstance, columnColorsForPlot } from '../../engine/pool'
import { plotColorEditable } from '../../engine/presentation'
import { styleInputKeys } from '../../indicatorRegistry'
import { parseFormula } from '../../engine/ast/parse'
import { LEVELS_GUIDE, LEVELS_PLOT_KEY } from '../buildDefinition'

// ─── ONE EXPOSED SETTING PER DRAWN COLOUR, THRESHOLD AND WINDOW ─────────────────────────────────────────────────
// Two ways a settings list lies, read off a stored document: an input nothing on a shown line reads, and a drawn literal
// that repeats an input's value. This rail holds what the conversation engine writes to none; nothing runs it on a
// member's document.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const COLOUR_FIELDS = ['color', 'colorUp', 'colorDown', 'fillColor']

/** Every `$key` and every series name inside `v`. */
function namesIn(v, out) {
  if (typeof v === 'string') { if (v.startsWith('$')) out.add(v.slice(1)); return out }
  if (Array.isArray(v)) { v.forEach((x) => namesIn(x, out)); return out }
  if (!isObj(v)) return out
  if (v.type === 'series' && typeof v.name === 'string') out.add(v.name)
  for (const x of Object.values(v)) namesIn(x, out)
  return out
}
const sameColour = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

/** `[{code: 'unread-input' | 'literal-beside-input', key, where?}]`; [] when every setting moves what it names.
 *  `def` is the STORED document (references unresolved). */
function settingsFindings(def) {
  const inputs = (def && Array.isArray(def.inputs) ? def.inputs : []).filter((s) => s && typeof s.key === 'string')
  const plots = (def && Array.isArray(def.plots) ? def.plots : []).filter(isObj)
  const shown = plots.filter((p) => p.hidden !== true)
  const read = namesIn([shown, def && def.paints, def && def.objects, outputTrees(def || {}).map((o) => o.tree)], new Set())
  for (const s of inputs) if (s.activeWhen) namesIn(`$${s.activeWhen.key}`, read)
  const out = inputs.filter((s) => !read.has(s.key)).map((s) => ({ code: 'unread-input', key: s.key }))
  for (const s of inputs) {
    const hit = (where) => out.push({ code: 'literal-beside-input', key: s.key, where })
    if (s.type === 'color') {
      if (!read.has(s.key)) continue
      for (const p of shown) {
        // the fixed lines' house grey is theirs (`buildDefinition.LEVELS_GUIDE`), whatever colour a state happens to take
        if (p.key === LEVELS_PLOT_KEY && sameColour(p.color, LEVELS_GUIDE.color)) continue
        // a line coloured by a full set of states never draws its own colour
        const full = Array.isArray(p.colorPalette) && p.colorPalette.some((c) => String(c).startsWith('$'))
        for (const f of COLOUR_FIELDS) if (!(f === 'color' && full) && sameColour(p[f], s.default)) hit(`plots.${p.key}.${f}`)
      }
    } else if (Number.isFinite(s.default)) {
      for (const p of shown) if (p.style === 'hlines' && Array.isArray(p.levels) && p.levels.includes(s.default)) hit(`plots.${p.key}.levels`)
    }
  }
  return out
}

const P = (s) => parseFormula(s).ast
const run = (def, ops) => {
  const r = applyPatch(def, { contract: 'uct.authoring.patch/1', baseRevision: def ? 1 : 0, ops, assumptions: [] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return r.definition
}
const RSI = { op: 'create', name: 'Heat', placement: 'pane', outputs: [{ key: 'r', tree: P('rsi(close, 14)') }] }
const STATES = { op: 'set_color_states', output: 'r', otherwise: '#787B86',
  states: [{ color: '#F23645', when: P('rsi(close, 14) > 70') }, { color: '#FF9800', when: P('rsi(close, 14) > 60') }] }
const keys = (d) => d.inputs.map((s) => s.key)
const plot = (d, k = 'r') => d.plots.find((p) => p.key === k)
/** The document as it was stored before: literal palette, the gold `color`, the helper's own colour and width. */
const oldOf = (d) => {
  const m = modelOf(d)
  m.rows.forEach((r) => { delete r.paletteInputs; delete r.settingless })
  return buildFromModel(m)
}

describe('a line coloured by state', () => {
  it('⭐ has one colour setting per state, named by its condition; no stray `color`, no helper setting', () => {
    const d = run(null, [RSI, STATES])
    expect(d.inputs.map((s) => [s.key, s.label, s.default])).toEqual([
      ['colorState1', 'Colour: above 70', '#F23645'], ['colorState2', 'Colour: above 60', '#FF9800'],
      ['colorState3', 'Colour: otherwise', '#787B86'], ['lineWidth', 'Line width', expect.any(Number)]])
    expect(plot(d).colorPalette).toEqual(['$colorState1', '$colorState2', '$colorState3'])
    expect(settingsFindings(d)).toEqual([])
    expect(plotColorRule(d, plot(d))).toMatchObject({ rule: 'states', otherwise: '#787B86', states: [{ color: '#F23645' }, { color: '#FF9800' }] })
  })

  it('⭐ the member\'s pick recolours that state alone, through the chart\'s own bind path', () => {
    const v = validateDefinition(run(null, [RSI, STATES]))
    expect(v.errors || []).toEqual([])
    const p = plot(v.def)
    expect(columnColorsForPlot(p).palette).toEqual(['#F23645', '#FF9800', '#787B86'])
    expect(columnColorsForPlot(resolvePlotForInstance(p, { colorState2: '#00FF00' })).palette).toEqual(['#F23645', '#00FF00', '#787B86'])
    expect(styleInputKeys(v.def).has('colorState2')).toBe(true)
    expect(plotColorEditable(v.def, p)).toBe(false)
  })

  it('without an "otherwise" the line keeps its own colour setting: a bar in no state wears it', () => {
    const d = run(null, [RSI, { op: STATES.op, output: 'r', states: STATES.states }])
    expect(keys(d)).toContain('color')
    expect(plot(d).color).toBe('$color')
    expect(settingsFindings(d)).toEqual([])
  })

  it('a second line takes its own keys, and its label is said', () => {
    const d = run(null, [{ ...RSI, outputs: [...RSI.outputs, { key: 's', tree: P('rsi(close, 28)') }] },
      { ...STATES, output: 's' }])
    expect(d.inputs.find((s) => s.key === 'sColorState1').label).toBe('RSI 28 colour: RSI 14 above 70')
    expect(keys(d)).not.toContain('sColor')
    expect(validateUserDefinitions([d]).errors).toEqual([])
  })

  it('⭐ survives save, reopen and a later edit; a moved threshold moves its label; removing the states restores `color`', () => {
    const d = run(null, [RSI, STATES])
    expect(fidelityResidual(d, modelOf(d))).toEqual([])
    const moved = run(d, [{ ...STATES, states: [{ color: '#F23645', when: P('rsi(close, 14) > 80') }, STATES.states[1]] }])
    expect(moved.inputs[0].label).toBe('Colour: above 80')
    const none = run(d, [{ op: 'set_color_states', output: 'r', states: [] }])
    expect(keys(none)).toEqual(['color', 'lineWidth'])
    expect(settingsFindings(none)).toEqual([])
  })

  it('the line\'s own maths is not spelled out again, and two states never share a name', () => {
    const ext = '(close - sma(close, 50)) / atr(high, low, close, 14)'
    const d = run(null, [{ ...RSI, outputs: [{ key: 'r', tree: P(ext) }] }, { ...STATES, states: [
      { color: '#F23645', when: P(`${ext} > 10`) }, { color: '#FF9800', when: P(`${ext} > 7 && close > open`) }] }])
    expect(d.inputs.slice(0, 2).map((s) => s.label)).toEqual(['Colour: above 10', 'Colour: above 7 and Close above Open'])
  })

  it('a condition too long to read is called by the line it is, else numbered', () => {
    const long = '(close - sma(close, 50)) / atr(high, low, close, 14) > highest(close, 20) / lowest(close, 55)'
    const d = run(null, [RSI, { ...STATES, states: [{ color: '#F23645', when: P(long) }] }])
    expect(d.inputs.slice(0, 2).map((s) => s.label)).toEqual(['Colour: state 1', 'Colour: otherwise'])
    const n = run(null, [{ ...RSI, outputs: [...RSI.outputs, { key: 'sq', label: 'Squeeze on', tree: P(long), hidden: true }] },
      { ...STATES, states: [{ color: '#F23645', when: P(long) }] }])
    expect(n.inputs.find((s) => s.key === 'colorState1').label).toMatch(/Squeeze on$/)
  })

  // (a condition is called by the label its own line wears)
  it.each([
    ['sign', {}, ['above zero', 'below zero']], ['rising', {}, ['rising', 'not rising']], ['condition', { when: 'up' }, [null, 'otherwise']],
  ])('⭐ a two-colour rule (%s) has its two colours as settings, kept through reopen and changed per instance', (rule, extra, words) => {
    const d = run(null, [{ ...RSI, outputs: [...RSI.outputs, { key: 'up', label: 'Uptrend', tree: P('rsi(close, 14) > highest(high, 30)[1]'), hidden: true }] },
      { op: 'set_color_rule', output: 'r', rule, up: '#089981', down: '#F23645', ...extra }])
    expect(d.inputs.slice(0, 2).map((s) => [s.key, s.label.split(': ')[1], s.default])).toEqual([['colorState1', words[0] || plot(d, 'up').label, '#089981'], ['colorState2', words[1], '#F23645']])
    expect(keys(d)).not.toContain('color')
    expect(fidelityResidual(d, modelOf(d))).toEqual([])
    expect(plotColorRule(d, plot(d))).toMatchObject({ rule, up: '#089981', down: '#F23645' })
    const v = validateDefinition(d)
    expect(v.errors || []).toEqual([])
    expect(resolvePlotForInstance(plot(v.def), { colorState2: '#0000FF' })).toMatchObject({ colorUp: '#089981', colorDown: '#0000FF' })
    expect(plotColorEditable(v.def, plot(v.def))).toBe(false)
  })

  it('CONTROL: a histogram coloured by its sign keeps the control the panel already has', () => {
    const d = run(null, [RSI, { op: 'set_style', output: 'r', style: 'histogram' }, { op: 'set_color_rule', output: 'r', rule: 'sign', up: '#089981', down: '#F23645' }])
    expect(plot(d)).toMatchObject({ colorUp: '#089981', colorDown: '#F23645' })
    expect(keys(d)).not.toContain('colorState1')
  })

  it('the New formula window restores the same row', () => {
    const d = run(null, [RSI, STATES])
    expect(restorableRowFields(plot(d), d.inputs)).toMatchObject({ colorPalette: ['#F23645', '#FF9800', '#787B86'], paletteInputs: { full: true } })
    expect(restorableRowFields(plot(d, 'r_cs'), d.inputs).settingless).toBe(true)
  })
})

describe('⛔ a document saved before (literal palette)', () => {
  it('⭐ is rebuilt unchanged, keeps its settings through an unrelated edit, and converts only when its states are set', () => {
    const old = oldOf(run(null, [RSI, STATES]))
    expect(plot(old).colorPalette).toEqual(['#F23645', '#FF9800', '#787B86'])
    expect(keys(old)).toEqual(['color', 'lineWidth', 'r_csColor', 'r_csWidth'])
    expect(validateUserDefinitions([old]).errors).toEqual([])
    expect(fidelityResidual(old, modelOf(old))).toEqual([])
    const named = run(old, [{ op: 'rename_definition', name: 'Hot' }])
    expect(named.inputs).toEqual(old.inputs)
    expect(plot(named).colorPalette).toEqual(plot(old).colorPalette)
    expect(keys(run(old, [STATES]))).toEqual(['colorState1', 'colorState2', 'colorState3', 'lineWidth'])
  })
  it('⭐ a real one, as the save door stored it: opens, saves and is edited without a byte of its settings moving', () => {
    const saved = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '../tests/fixtures/authoring/literal_palette_saved_before.json'), 'utf8'))
    expect(validateUserDefinitions([saved]).errors).toEqual([])
    expect(fidelityResidual(saved, modelOf(saved))).toEqual([])
    const named = run({ ...saved }, [{ op: 'rename_definition', name: 'My histogram' }])
    expect(JSON.stringify(named.inputs)).toBe(JSON.stringify(saved.inputs))
    expect(named.plots.map((p) => p.colorPalette)).toEqual(saved.plots.map((p) => p.colorPalette))
  })

  it('the lint names what was wrong with it', () => {
    const found = settingsFindings(oldOf(run(null, [RSI, STATES]))).map((f) => `${f.code}:${f.key}`)
    expect(found).toEqual(expect.arrayContaining(['unread-input:r_csColor', 'unread-input:r_csWidth']))
  })
})

describe('settingsFindings', () => {
  const doc = (extra, plots) => ({ compute: { kind: 'ast', ast: P('close') }, inputs: [{ key: 'hi', type: 'float', default: 70 }, ...extra], plots })
  const line = { key: 'v', style: 'line', color: '$c' }
  const c = { key: 'c', type: 'color', default: '#FF0000' }
  it('⭐ a level drawn as a literal beside its input fails twice: unread, and repeated', () => {
    const f = settingsFindings(doc([c], [line, { key: 'l', style: 'hlines', levels: [70] }]))
    expect(f).toEqual([{ code: 'unread-input', key: 'hi' }, { code: 'literal-beside-input', key: 'hi', where: 'plots.l.levels' }])
  })
  it('⭐ a colour drawn as a literal beside its input fails', () => {
    expect(settingsFindings(doc([c], [line, { key: 'l', style: 'hlines', levels: ['$hi'], color: '#ff0000' }])))
      .toEqual([{ code: 'literal-beside-input', key: 'c', where: 'plots.l.color' }])
  })
  it('CONTROL: a level that names its input is clean', () => {
    expect(settingsFindings(doc([c], [line, { key: 'l', style: 'hlines', levels: ['$hi'], color: '#888888' }]))).toEqual([])
  })
})

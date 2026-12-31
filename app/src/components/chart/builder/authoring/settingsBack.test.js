// ⭐ (2026-12-24) "undo" about a script says which settings came back, went away or had their default put back.
// Pure units over hand-written scripts: the JavaScript declaration reader, the Pine reader, the words, and the
// went-back entry `workingScript.scriptUndoEntry` builds.
import { describe, it, expect } from 'vitest'
import { jsSettingsOf, pineSettingsOf, settingsBackWords, listWords } from './settingsBack'
import { scriptUndoEntry, WENT_BACK_LINE } from './workingScript'

const jsOf = (inputs) => `indicator({\n  name: 'Band',\n  pane: 'price',\n  inputs: ${inputs},\n  outputs: { mid: { type: 'line', label: 'Mid' } },\n})\nexport default function run(bar) { return { mid: bar.close } }\n`
const BASE_JS = jsOf(`{
    len: { type: 'int', default: 20, min: 1, max: 500, label: 'Length' },
    // a comment that says inputs: [ is not read
    mode: { type: 'choice', default: 'Fast', options: ['Fast', 'Slow'], label: 'Mode' },
    width: { type: 'float', default: 2.5, label: 'Band width', activeWhen: { key: 'mode', equals: 'Slow' } },
  }`)
const CHANGED_JS = jsOf(`{
    len: { type: 'int', default: 50, min: 1, max: 500, label: 'Length' },
    mode: { type: 'choice', default: 'Fast', options: ['Fast', 'Slow'], label: 'Mode' },
    width: { type: 'float', default: 2.5, label: 'Band width', activeWhen: { key: 'mode', equals: 'Slow' } },
    tint: { type: 'color', default: '#22c55e', label: 'Band colour' },
  }`)
const js = (source) => ({ lane: 'js', source, name: 'Band' })
const jsEntry = (source, id) => ({ id, role: 'uct', kind: 'script-js', jsScript: { source, name: 'Band', runs: true }, said: 'Wrote it.' })
const pineEntry = (pine, id) => ({ id, role: 'uct', kind: 'script', script: { pine, name: 'Avg' }, said: 'Wrote it.' })
const PINE_A = '//@version=5\nindicator("Avg")\nlen = input.int(14, title="Length")\nsrc = input.source(close, "Source")\nplot(ta.sma(src, len))\n'
const PINE_B = '//@version=5\nindicator("Avg")\nlen = input.int(30, title="Length")\nsrc = input.source(close, "Source")\nshow = input.bool(true, "Show the line")\nplot(show ? ta.sma(src, len) : na)\n'

describe('the JavaScript declaration reader', () => {
  it('reads each setting by key with its label and literal default, stepping over a nested activeWhen', () => {
    expect(jsSettingsOf(BASE_JS)).toEqual([
      { key: 'len', label: 'Length', default: 20 },
      { key: 'mode', label: 'Mode', default: 'Fast' },
      { key: 'width', label: 'Band width', default: 2.5 },
    ])
  })
  it('reads the array form, and a label falls back to the key', () => {
    expect(jsSettingsOf(jsOf("[{ key: 'n', default: -3 }, { key: 'on', label: 'Show it', default: false }]")))
      .toEqual([{ key: 'n', label: 'n', default: -3 }, { key: 'on', label: 'Show it', default: false }])
  })
  it('a script with no settings has none; a declaration built in code is not read', () => {
    expect(jsSettingsOf("indicator({ name: 'x', outputs: {} })")).toEqual([])
    expect(jsSettingsOf("const inputs = { a: { default: 1 } }\nindicator({ name: 'x', inputs, outputs: {} })")).toBeNull()
    expect(jsSettingsOf("indicator({ inputs: { ...shared, b: { default: 1 } } })")).toBeNull()
    expect(jsSettingsOf("indicator({ inputs: { a: { default: 1 } ")).toBeNull()
  })
  it('a default that is not a literal is unknown, never guessed', () => {
    expect(jsSettingsOf("indicator({ inputs: { a: { label: 'A', default: base * 2 } } })")).toEqual([{ key: 'a', label: 'A', default: undefined }])
  })
})

describe('the Pine reader (the translator\'s own)', () => {
  it('names each input by its title with its default', () => {
    expect(pineSettingsOf(PINE_A)).toEqual([{ key: 'len', label: 'Length', default: 14 }, { key: 'src', label: 'Source', default: 'close' }])
  })
})

describe('the words', () => {
  it('names settings back, settings gone and defaults put back', () => {
    expect(settingsBackWords(js(CHANGED_JS), js(BASE_JS))).toBe('Setting gone: Band colour. Default back: Length at 20.')
    expect(settingsBackWords(js(BASE_JS), js(CHANGED_JS))).toBe('Setting back: Band colour. Default back: Length at 50.')
  })
  it('control: identical settings say nothing extra', () => {
    const otherBody = BASE_JS.replace('bar.close', 'bar.open')
    expect(otherBody).not.toBe(BASE_JS)
    expect(settingsBackWords(js(otherBody), js(BASE_JS))).toBe('')
  })
  it('caps a long list, and never leaves out just one', () => {
    const many = jsOf(`{ a: { label: 'Alpha', default: 1 }, b: { label: 'Bravo', default: 1 }, c: { label: 'Charlie', default: 1 },
      d: { label: 'Delta', default: 1 }, e: { label: 'Echo', default: 1 } }`)
    expect(settingsBackWords(js(jsOf('{}')), js(many))).toBe('Settings back: Alpha, Bravo, Charlie, Delta and Echo.')
    const NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    expect(listWords(NAMES)).toBe('A, B, C, D, E, F and 2 more')
    expect(listWords(NAMES.slice(0, 7))).toBe('A, B, C, D, E, F and G')
    expect(listWords(['A', 'B'])).toBe('A and B')
    expect(listWords(['A', 'B', 'C'])).toBe('A, B and C')
  })
  it('a nested activeWhen setting that went away is read and named', () => {
    const noWidth = jsOf("{ len: { type: 'int', default: 20, label: 'Length' }, mode: { type: 'choice', default: 'Fast', options: ['Fast', 'Slow'], label: 'Mode' } }")
    expect(settingsBackWords(js(noWidth), js(BASE_JS))).toBe('Setting back: Band width.')
  })
  it('plain words: a bool is on or off, and no backticks reach the line', () => {
    const a = jsOf("{ on: { label: '`Show` it', default: true } }")
    const b = jsOf("{ on: { label: '`Show` it', default: false } }")
    expect(settingsBackWords(js(a), js(b))).toBe('Default back: Show it off.')
  })
})

describe('the went-back entry', () => {
  it('a JavaScript undo says what came back after the fixed line', () => {
    const e = scriptUndoEntry([jsEntry(BASE_JS, 2), { role: 'member', text: 'longer, and colour the band' }, jsEntry(CHANGED_JS, 4)])
    expect(e.said).toBe(`${WENT_BACK_LINE} Setting gone: Band colour. Default back: Length at 20.`)
    expect(e.jsScript.source).toBe(BASE_JS)
  })
  it('control: identical settings keep the line exactly as it was', () => {
    const e = scriptUndoEntry([jsEntry(BASE_JS, 2), jsEntry(BASE_JS.replace('bar.close', 'bar.high'), 4)])
    expect(e.said).toBe(WENT_BACK_LINE)
  })
  it('a Pine undo names its inputs too (the translator reads them)', () => {
    const e = scriptUndoEntry([pineEntry(PINE_A, 2), pineEntry(PINE_B, 4)])
    expect(e.said).toBe(`${WENT_BACK_LINE} Setting gone: Show the line. Default back: Length at 14.`)
  })
  it('control: a Pine script with no inputs keeps the bare line', () => {
    const p = '//@version=5\nindicator("Sum")\nplot(close)\n'
    expect(scriptUndoEntry([pineEntry(p, 2), pineEntry(p.replace('close', 'open'), 4)]).said).toBe(WENT_BACK_LINE)
  })
  it('an opened saved script, gone back to, says it in its line', () => {
    const opened = { id: 0, role: 'uct', kind: 'opened', carried: { lane: 'js', source: BASE_JS, name: 'Band' }, lines: ['Opened.'] }
    const e = scriptUndoEntry([opened, jsEntry(CHANGED_JS, 2)])
    expect(e.lines).toEqual([`${WENT_BACK_LINE} Setting gone: Band colour. Default back: Length at 20.`])
  })
})

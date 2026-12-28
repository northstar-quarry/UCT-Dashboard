// ⭐⭐ (review of #3762) where a script opens: the toolbar's two decisions, as behaviour.
import { describe, it, expect } from 'vitest'
import { scriptOpenTarget, formulaEditorOpensStudio } from './scriptDoors'
import TOOLBAR_SRC from '../ChartToolbar.jsx?raw'

const PINE = '//@version=5\nindicator("Sum")\nplot(close)\n'
const RUNTIME_ROW = { def_id: 'u_00000000r001', version: 3, definition: { compute: { kind: 'runtime', source: PINE } } }
const JS_ROW = { def_id: 'u_00000000j001', version: 1, definition: { compute: { kind: 'script', source: 'indicator({})' } } }
const AST_ROW = { def_id: 'u_00000000a001', version: 1, definition: { compute: { kind: 'ast' } } }

describe('a script written in Create Indicator opens in the builder', () => {
  it('with the saved row: as that indicator, the changed script in the box (its next version)', () => {
    const t = scriptOpenTarget({ pine: PINE.replace('close', 'open'), editRow: RUNTIME_ROW })
    expect(t.kind).toBe('edit')
    expect(t.row).toEqual({ ...RUNTIME_ROW, editedScript: PINE.replace('close', 'open') })
  })
  it('with no row (or a row with no id): as a new script', () => {
    expect(scriptOpenTarget({ pine: PINE })).toEqual({ kind: 'new', pine: PINE })
    expect(scriptOpenTarget({ pine: PINE, editRow: { version: 1 } })).toEqual({ kind: 'new', pine: PINE })
  })
})

describe('"Edit formula" on a saved indicator', () => {
  it('a JavaScript indicator opens Create Indicator for a member with that door', () => {
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: true, hasStudio: true })).toBe(true)
  })
  // (2026-12-28) the door is "Edit code": changing the program by hand asks nobody, so it opens with the Code tab alone
  it('⭐ ...and for any member where the build has the Code tab, with or without that door', () => {
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: false, hasStudio: true, codeTab: true })).toBe(true)
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: true, hasStudio: true, codeTab: true })).toBe(true)
  })
  it('⛔ CONTROLS: the Code tab opens nothing without a studio to open, nor for a formula or a Pine script', () => {
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: false, hasStudio: false, codeTab: true })).toBe(false)
    expect(formulaEditorOpensStudio(AST_ROW, { canModify: false, hasStudio: true, codeTab: true })).toBe(false)
    expect(formulaEditorOpensStudio(RUNTIME_ROW, { canModify: false, hasStudio: true, codeTab: true })).toBe(false)
  })
  it('CONTROLS: without the door, or for a formula or a Pine script, the builder opens as before', () => {
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: false, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: true, hasStudio: false })).toBe(false)
    expect(formulaEditorOpensStudio(AST_ROW, { canModify: true, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(RUNTIME_ROW, { canModify: true, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(null, { canModify: true, hasStudio: true })).toBe(false)
  })
})

// ⭐ (2026-12-28) THE TOOLBAR'S WIRING OF THAT DOOR, read off its CODE (comments stripped: a sentence about a call is
// not the call). The behaviour on either side is tested where it lives (the rule above; the dock opened on code in
// `studio/IndicatorStudio.startCode.test.jsx`); this holds the three lines that join them.
describe('the toolbar joins the edit door to the dock’s Code tab', () => {
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')
  const SRC = code(TOOLBAR_SRC)
  const door = SRC.slice(SRC.indexOf('openFormulaEditor: (opts = null) => {'))
  const body = door.slice(0, door.indexOf('setBuilderEditRow(row)'))

  it('the rule is asked with the build’s Code tab, and a JavaScript row opens ON its code', () => {
    expect(body).toContain('codeTab: jsCodeTabEnabled()')
    expect(body).toContain('setCreateEditRow(row)')
    expect(body).toContain('setCreateOnCode(jsCodeTabEnabled())')
    expect(body.indexOf('setCreateOnCode(jsCodeTabEnabled())')).toBeLessThan(body.indexOf('setCreateOpen(true)'))
  })
  it('the dock is handed the flag whatever it opens on (a new indicator or a saved one), and hands it back', () => {
    expect(SRC).toContain('openOnCode={createOnCode}')
    expect(SRC).toContain('onOpenOnCodeTaken={() => setCreateOnCode(false)}')
  })
  it('⛔ CONTROL: the reader sees code only (the same words inside a comment are not a match)', () => {
    expect(code('// setCreateOnCode(jsCodeTabEnabled())\n/* openOnCode={createOnCode} */ const x = 1')).not.toContain('setCreateOnCode')
    expect(code('const y = 2 // openOnCode={createOnCode}')).not.toContain('openOnCode')
    expect(body.length).toBeGreaterThan(200)
  })
})

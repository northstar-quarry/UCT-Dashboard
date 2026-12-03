// ⭐⭐ (review of #3762) where a script opens: the toolbar's two decisions, as behaviour.
import { describe, it, expect } from 'vitest'
import { scriptOpenTarget, formulaEditorOpensStudio } from './scriptDoors'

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
  it('CONTROLS: without the door, or for a formula or a Pine script, the builder opens as before', () => {
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: false, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(JS_ROW, { canModify: true, hasStudio: false })).toBe(false)
    expect(formulaEditorOpensStudio(AST_ROW, { canModify: true, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(RUNTIME_ROW, { canModify: true, hasStudio: true })).toBe(false)
    expect(formulaEditorOpensStudio(null, { canModify: true, hasStudio: true })).toBe(false)
  })
})

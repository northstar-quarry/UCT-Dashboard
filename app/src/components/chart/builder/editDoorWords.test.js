// ⭐ (2026-12-28) the words of a member's own indicator's hand-edit door, and the Indicators window's use of them.
import { describe, it, expect } from 'vitest'
import { EDIT_DOOR_WORDS, editDoorWords } from './editDoorWords'
import { editDoorOf } from './definitionActions'
import WINDOW_SRC from '../ChartSettingsIndicators.jsx?raw'

const ID = 'u_0123456789ab'
const of = (kind) => ({ id: ID, meta: { name: 'x' }, compute: { kind, source: 'x' } })

describe('what each surface calls the door', () => {
  it('a JavaScript indicator: "Edit code" in a menu, "Open in code editor" in the Indicators window', () => {
    expect(editDoorWords(editDoorOf(of('script')))).toEqual({ menu: 'Edit code', window: 'Open in code editor' })
  })
  it('CONTROLS: a formula and a Pine script read as they did, and no two doors share a word', () => {
    expect(editDoorWords(editDoorOf(of('ast')))).toEqual({ menu: 'Edit formula', window: 'Open in formula builder' })
    expect(editDoorWords(editDoorOf(of('runtime')))).toEqual({ menu: 'Edit script', window: 'Open in script editor' })
    const all = Object.values(EDIT_DOOR_WORDS).flatMap((w) => [w.menu, w.window])
    expect(new Set(all).size).toBe(6)
  })
  it('a door the table does not name (a caller from before it, or none) reads as the formula’s', () => {
    expect(editDoorWords(undefined)).toBe(EDIT_DOOR_WORDS.formula)
    expect(editDoorWords(null)).toBe(EDIT_DOOR_WORDS.formula)
    expect(editDoorWords('nothing')).toBe(EDIT_DOOR_WORDS.formula)
  })
})

// The Indicators window's row, read off its CODE (comments stripped: a sentence about a call is not the call).
describe('the Indicators window’s "More actions" row', () => {
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')
  const SRC = code(WINDOW_SRC)
  const at = SRC.indexOf('data-testid="inspector-edit-formula"')
  const row = SRC.slice(SRC.lastIndexOf('editDoorOf(def)', at), SRC.indexOf('</button>', at))

  it('is drawn for whatever has a door, named by the table, and opens that door', () => {
    expect(at).toBeGreaterThan(0)
    expect(row).toContain('editDoorWords(editDoorOf(def)).window')
    expect(row).toContain('definitionDoors.editFormula(def.id)')
    expect(row.startsWith('editDoorOf(def)')).toBe(true)
  })
  it('⛔ CONTROL: the reader sees code only', () => {
    expect(code('// editDoorWords(editDoorOf(def)).window\nconst a = 1 /* doors.editFormula(def.id) */')).not.toContain('editDoor')
    expect(row.length).toBeGreaterThan(80)
  })
})

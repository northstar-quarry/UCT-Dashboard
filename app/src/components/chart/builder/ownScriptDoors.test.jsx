// ⭐⭐ (2026-12-21) AN INDICATOR THE MEMBER BUILT AS A SCRIPT KEEPS ITS DOORS. A build saved as a script (the JavaScript
// lane, or a Pine script run bar by bar) had no Modify, Edit, Run over a list, Share or custom copy on the legend chip,
// in the inspector or in "Your indicators": only a formula counted as the member's own. Behaviour: the one reader the
// three surfaces share (`definitionActions.kindOf`), the real chip menu and the real "Your indicators" doors.
// Controls: a built-in, a server indicator, a script under no stored id, and a script copied from another member's
// share keep exactly the doors they had.
// ⭐ (2026-12-28) A JAVASCRIPT INDICATOR'S HAND EDITOR IS THE CODE TAB. It had none ("changed by asking only"), a rule
// from before that tab existed: a member's own program had no door to its code from the chart, the Indicators window
// or the list. Its door is 'code' ("Edit code"), through the same handler; with the build's Code tab off it has none,
// as before (the control in each block).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { kindOf, editDoorOf, copyVerdict, ownScript, createCustomCopy } from './definitionActions'
import { chipMenuItems } from '../legend/chipMenu'
import YourIndicatorActions from '../YourIndicatorActions'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
/** The build with the dock's Code tab switched off (`studio/jsCodeTabGate.js`). */
const codeTabOff = () => vi.stubEnv('VITE_JS_CODE_TAB', '0')

const ID = 'u_0123456789ab'
const FORMULA = { id: ID, meta: { name: 'My formula' }, compute: { kind: 'ast', source: 'close' } }
const JS = { id: ID, meta: { name: 'My script' }, compute: { kind: 'script', source: 'plot(close)' } }
const PINE = { id: ID, meta: { name: 'My Pine' }, compute: { kind: 'runtime', source: '//@version=5\nindicator("x")\nplot(close)' } }
const SHARED_JS = { ...JS, origin: { def_id: 'u_ffffffffffff', version: 2 } }
const SHARED_PINE = { ...PINE, origin: { def_id: 'u_ffffffffffff', version: 2 } }
const SHARED_FORMULA = { ...FORMULA, origin: { def_id: 'u_ffffffffffff', version: 2 } }
const UNSTORED_JS = { ...JS, id: 'draft_1' }
const NATIVE = { id: 'rsi', meta: { name: 'RSI' }, compute: { kind: 'native' } }
const SERVER = { id: 'u_0123456789ab', meta: { name: 'Served' }, compute: { kind: 'server' } }

describe('whose indicator it is, and where it is edited by hand', () => {
  it.each([
    ['⭐ a JavaScript build the member saved: its Code tab', JS, 'user', 'code'],
    ['a Pine script the member saved', PINE, 'user', 'script'],
    ['CONTROL: the member’s formula, as before', FORMULA, 'user', 'formula'],
    ['CONTROL: a formula copied from a share, as before', SHARED_FORMULA, 'user', 'formula'],
    ['CONTROL: a JavaScript script copied from another member’s share', SHARED_JS, 'other', null],
    ['CONTROL: a Pine script copied from another member’s share', SHARED_PINE, 'other', null],
    ['CONTROL: a script under no stored id', UNSTORED_JS, 'other', null],
    ['CONTROL: a server indicator under a stored id', SERVER, 'other', null],
    ['CONTROL: a built-in', NATIVE, 'builtin', null],
    ['CONTROL: nothing', null, 'other', null],
  ])('%s', (_, def, kind, editor) => {
    expect(kindOf(def)).toBe(kind)
    expect(editDoorOf(def)).toBe(editor)
  })

  it('⛔ CONTROL: with the build’s Code tab off a JavaScript build has no hand editor, and the others keep theirs', () => {
    codeTabOff()
    expect([JS, PINE, FORMULA].map(editDoorOf)).toEqual([null, 'script', 'formula'])
  })

  it('only the member’s own script is an own script', () => {
    expect([JS, PINE].map(ownScript)).toEqual([true, true])
    expect([FORMULA, SHARED_JS, SHARED_PINE, UNSTORED_JS, SERVER, NATIVE, null].map(ownScript)).toEqual(Array(7).fill(false))
  })

  it('a custom copy of the member’s own script is the server’s copy of it (a fork), never a rebuilt formula', async () => {
    expect(copyVerdict(JS).ok).toBe(true)
    expect(copyVerdict(SHARED_JS).ok).toBe(false)
    const copy = { ...JS, id: 'u_aaaaaaaaaaaa', version: 1 }
    const fork = vi.fn(async () => ({ ok: true, row: { def_id: copy.id, version: 1, definition: copy } }))
    const save = vi.fn()
    const registry = { installUserDefinitions: vi.fn((defs) => ({ installed: defs.map((d) => d.id) })) }
    const res = await createCustomCopy({ def: JS, registry, fork, save })
    expect(fork).toHaveBeenCalledWith(ID)
    expect(save).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
    expect(res.row.def_id).toBe(copy.id)
    // CONTROL: a shared copy is refused before any request
    const refused = await createCustomCopy({ def: SHARED_JS, registry, fork, save })
    expect(refused.ok).toBe(false)
    expect(fork).toHaveBeenCalledTimes(1)
  })
})

describe('the legend chip’s menu', () => {
  const chip = { defId: ID, plotKey: 'value', instanceId: 'inst:1', label: 'Mine' }
  const handlers = () => ({ onSettings: vi.fn(), onToggleHidden: vi.fn(), onMove: vi.fn(), onDuplicate: vi.fn(),
    onAlerts: vi.fn(), onAbout: vi.fn(), onRemove: vi.fn(), onModify: vi.fn(), onEditFormula: vi.fn(),
    onCustomCopy: vi.fn(), onRunOverList: vi.fn() })
  /** The caps exactly as the chart derives them for this definition. */
  const capsOf = (def, canModify = true) => {
    const verdict = kindOf(def) === 'other' ? null : copyVerdict(def, {})
    return { definitionKind: kindOf(def), definitionEditor: editDoorOf(def), canModify,
      copyRefusal: verdict && !verdict.ok ? verdict.reason : undefined }
  }
  const doorsOf = (def, canModify = true, h = handlers()) => {
    const rows = chipMenuItems(chip, def, h, capsOf(def, canModify))
    const own = rows.filter((r) => ['modify', 'edit-formula', 'run-list', 'custom-copy'].includes(r.key))
    return { h, rows: own, shape: own.map((r) => `${r.key}:${r.label}${r.disabled ? ' (off)' : ''}`) }
  }

  it('⭐ a JavaScript build: Modify opens the conversation on it, Edit code its program; run and copy are offered', () => {
    const { h, rows, shape } = doorsOf(JS)
    expect(shape).toEqual(['modify:Modify with the UCT Agent', 'edit-formula:Edit code', 'run-list:Run over a list', 'custom-copy:Create custom copy'])
    rows.forEach((r) => r.onClick())
    expect(h.onModify).toHaveBeenCalledWith('inst:1')
    expect(h.onRunOverList).toHaveBeenCalledWith('inst:1')
    expect(h.onCustomCopy).toHaveBeenCalledWith('inst:1')
    expect(h.onEditFormula).toHaveBeenCalledWith('inst:1')
  })

  it('⛔ CONTROL: with the build’s Code tab off there is no Edit code, and nothing calls the edit door', () => {
    codeTabOff()
    const { h, rows, shape } = doorsOf(JS)
    expect(shape).toEqual(['modify:Modify with the UCT Agent', 'run-list:Run over a list', 'custom-copy:Create custom copy'])
    rows.forEach((r) => r.onClick())
    expect(h.onEditFormula).not.toHaveBeenCalled()
  })

  it('a Pine script: the same doors, and its hand editor is named for what it is', () => {
    const { h, rows, shape } = doorsOf(PINE)
    expect(shape).toEqual(['modify:Modify with the UCT Agent', 'edit-formula:Edit script', 'run-list:Run over a list',
      'custom-copy:Create custom copy'])
    rows.find((r) => r.key === 'edit-formula').onClick()
    expect(h.onEditFormula).toHaveBeenCalledWith('inst:1')
  })

  it('without Create Indicator access there is no Modify, for a script as for a formula; each keeps its hand editor', () => {
    expect(doorsOf(JS, false).shape).toEqual(['edit-formula:Edit code', 'run-list:Run over a list', 'custom-copy:Create custom copy'])
    expect(doorsOf(FORMULA, false).shape).toEqual(['edit-formula:Edit formula', 'run-list:Run over a list', 'custom-copy:Create custom copy'])
  })

  it('CONTROL: a formula keeps its four doors and their words', () => {
    expect(doorsOf(FORMULA).shape).toEqual(['modify:Modify with the UCT Agent', 'edit-formula:Edit formula',
      'run-list:Run over a list', 'custom-copy:Create custom copy'])
  })

  it('CONTROL: a caller that names no editor still gets "Edit formula" for a member’s own indicator', () => {
    const rows = chipMenuItems(chip, FORMULA, handlers(), { definitionKind: 'user', canModify: true })
    expect(rows.find((r) => r.key === 'edit-formula').label).toBe('Edit formula')
  })

  it.each([
    ['a script copied from another member’s share', SHARED_JS],
    ['a Pine script copied from another member’s share', SHARED_PINE],
    ['a script under no stored id', UNSTORED_JS],
    ['a server indicator', SERVER],
  ])('CONTROL: %s has none of these doors, as before', (_, def) => {
    expect(doorsOf(def).shape).toEqual([])
  })

  it('CONTROL: a built-in has a custom copy and nothing else, as before', () => {
    expect(doorsOf(NATIVE).rows.map((r) => r.key)).toEqual(['custom-copy'])
  })
})

describe('the doors in "Your indicators"', () => {
  const doors = (over = {}) => ({ canModify: () => true, modify: vi.fn(), editFormula: vi.fn(), customCopy: vi.fn(), ...over })
  const shown = () => ['modify', 'edit', 'copy', 'run', 'share']
    .filter((k) => screen.queryByTestId(`your-indicator-${k}`))
    .map((k) => `${k}:${screen.getByTestId(`your-indicator-${k}`).textContent}`)

  it('⭐ a JavaScript build: Modify opens the conversation on it, Edit code its program, with copy, run and share', () => {
    const d = doors()
    render(<YourIndicatorActions def={JS} doors={d} />)
    expect(shown()).toEqual(['modify:Modify', 'edit:Edit code', 'copy:Custom copy', 'run:Run over a list', 'share:Share'])
    fireEvent.click(screen.getByTestId('your-indicator-modify'))
    fireEvent.click(screen.getByTestId('your-indicator-copy'))
    expect(d.modify).toHaveBeenCalledWith(ID)
    expect(d.customCopy).toHaveBeenCalledWith(JS, {})
    expect(d.editFormula).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('your-indicator-edit'))
    expect(d.editFormula).toHaveBeenCalledWith(ID)
  })

  it('⛔ CONTROL: with the build’s Code tab off it has no edit button, as before', () => {
    codeTabOff()
    render(<YourIndicatorActions def={JS} doors={doors()} />)
    expect(shown()).toEqual(['modify:Modify', 'copy:Custom copy', 'run:Run over a list', 'share:Share'])
  })

  it('a Pine script: its hand editor is "Edit script" and opens through the same door', () => {
    const d = doors()
    render(<YourIndicatorActions def={PINE} doors={d} />)
    expect(shown()).toEqual(['modify:Modify', 'edit:Edit script', 'copy:Custom copy', 'run:Run over a list', 'share:Share'])
    fireEvent.click(screen.getByTestId('your-indicator-edit'))
    expect(d.editFormula).toHaveBeenCalledWith(ID)
  })

  it('CONTROL: a formula reads as it did', () => {
    render(<YourIndicatorActions def={FORMULA} doors={doors()} />)
    expect(shown()).toEqual(['modify:Modify', 'edit:Edit formula', 'copy:Custom copy', 'run:Run over a list', 'share:Share'])
  })
})

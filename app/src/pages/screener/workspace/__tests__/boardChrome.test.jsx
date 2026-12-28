// The top bar's boards and a list's small controls.
import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import BoardTabs from '../BoardTabs'
import { LayoutsMenu } from '../WorkspaceMenus'
import RowSheet from '../phone/RowSheet'
import boardItems from '../boardItems'
import ControlMenus from '../ControlMenus'
import useActs from '../useActs'
import { LEADERS } from '../../focus/__tests__/rsScreensFixture'

const BOARDS = [{ id: 'a', name: 'Board', widgets: [] }, { id: 'b', name: 'Swing', widgets: [] }, { id: 'c', name: 'Gaps', widgets: [] }]
const api = () => ({ renameBoard: vi.fn(), duplicateBoard: vi.fn(), moveBoard: vi.fn(), deleteBoard: vi.fn(), addBoard: vi.fn() })
const Tabs = p => { const [naming, setNaming] = useState(null); return <BoardTabs naming={naming} setNaming={setNaming} {...p} /> }
const tabs = (over = {}) => { const a = api(), onPick = vi.fn(); render(<Tabs boards={BOARDS} openId="b" api={a} onPick={onPick} {...over} />); return { a, onPick } }
const menuOf = name => { fireEvent.contextMenu(screen.getByRole('tab', { name })); return within(screen.getByRole('menu')) }

describe('the board tabs', () => {
  it('open a board by click and by arrow key, round the ends', () => {
    const { onPick } = tabs()
    expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    fireEvent.click(screen.getByRole('tab', { name: 'Gaps' }))
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Gaps' }), { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Swing' }), { key: 'ArrowLeft' })
    expect(onPick.mock.calls.map(c => c[0])).toEqual(['c', 'a', 'a'])
  })
  it('rename on double-click: Enter keeps it, Escape does not, and an empty name is no name', () => {
    const { a } = tabs()
    const type = (text, key) => {
      fireEvent.doubleClick(screen.getByRole('tab', { name: 'Swing' }))
      const box = screen.getByRole('textbox', { name: 'Board name' })
      fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key })
    }
    type('Leaders', 'Enter'); expect(a.renameBoard.mock.calls).toEqual([['b', 'Leaders']])
    type('Nope', 'Escape'); type('   ', 'Enter')
    expect(a.renameBoard).toHaveBeenCalledTimes(1)
  })
  it('have a menu that moves, copies and deletes the board it was opened on', () => {
    const { a } = tabs()
    fireEvent.click(menuOf('Gaps').getByRole('menuitem', { name: 'Move left' }))
    expect(a.moveBoard).toHaveBeenCalledWith('c', 1)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(menuOf('Gaps').getByRole('menuitem', { name: 'Duplicate' }))
    fireEvent.click(menuOf('Board').getByRole('menuitem', { name: 'Delete' }))
    expect(a.deleteBoard).not.toHaveBeenCalled() // the first press only asks
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete?' }))
    expect([a.duplicateBoard.mock.calls, a.deleteBoard.mock.calls]).toEqual([[['c']], [['a']]])
    expect(menuOf('Board').getByRole('menuitem', { name: 'Move left' })).toBeDisabled()
  })
  it('bring the open board back into view when the window gets smaller', () => {
    const sizes = { offsetLeft: 300, offsetWidth: 80, clientWidth: 500 }, seen = []
    const was = Object.fromEntries(Object.keys(sizes).map(k => [k, Object.getOwnPropertyDescriptor(k === 'clientWidth' ? Element.prototype : HTMLElement.prototype, k)]))
    const at = k => (k === 'clientWidth' ? Element.prototype : HTMLElement.prototype), real = globalThis.ResizeObserver
    for (const k of Object.keys(sizes)) Object.defineProperty(at(k), k, { configurable: true, get() { return k === 'offsetLeft' && this.getAttribute('role') === 'tablist' ? 0 : sizes[k] } })
    globalThis.ResizeObserver = class { constructor(f) { this.f = f } observe(el) { seen.push({ el, f: this.f }) } unobserve() {} disconnect() {} }
    try {
      tabs()
      const strip = screen.getByRole('tablist')
      expect(strip.scrollLeft).toBe(0)
      sizes.clientWidth = 200
      act(() => seen.filter(s => s.el === strip).forEach(s => s.f([])))
      expect(strip.scrollLeft).toBe(180)
    } finally {
      globalThis.ResizeObserver = real
      for (const [k, d] of Object.entries(was)) Object.defineProperty(at(k), k, d)
    }
  })
  it('never offer to delete the only board', () => {
    tabs({ boards: [BOARDS[1]] })
    expect(menuOf('Swing').getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
  })
})

describe('the Layouts menu', () => {
  const draw = over => {
    const a = { ...api(), restoreBoard: vi.fn() }, onRename = vi.fn()
    render(<LayoutsMenu workspace={{ boards: BOARDS, board: BOARDS[1], canUndo: false, deleted: [{ at: Date.UTC(2026, 11, 20, 18), board: { id: 'b-9', name: 'Old swing' } }], ...over }} api={a} presets={[]} onPick={vi.fn()} onRename={onRename} onNew={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Layouts, Swing' }))
    return { a, onRename }
  }
  const press = name => fireEvent.click(screen.getByRole('button', { name }))
  const again = () => press('Layouts, Swing')
  it('renames, copies and, on the second press, deletes the open board', () => {
    const { a, onRename } = draw()
    press('Rename'); again(); press('Duplicate'); again()
    press('Delete'); again(); again() // closed in between: asked again
    press('Delete'); expect(a.deleteBoard).not.toHaveBeenCalled()
    press('Delete this board?')
    expect([onRename.mock.calls, a.duplicateBoard.mock.calls, a.deleteBoard.mock.calls]).toEqual([[['b']], [['b']], [['b']]])
  })
  it('draws each board small beside its name, says what a ready-made one is for in its tip, and shows news on the row', () => {
    const at = (type, x, y, w, h) => ({ id: `${type}${x}`, type, x, y, w, h })
    const boards = [BOARDS[0], { ...BOARDS[1], widgets: [at('chart', 0, 0, 16, 20), at('screenResults', 16, 0, 8, 20)] }]
    const workspace = { boards, board: boards[1], canUndo: false, deleted: [] }, community = { waiting: 3, browse: vi.fn(), share: vi.fn() }
    const presets = [{ id: 'p-list', name: 'List first', blurb: 'The list on the left, a chart beside it.', widgets: [at('screenResults', 0, 0, 10, 20), at('chart', 10, 0, 14, 20), at('news', 10, 12, 14, 8)] }]
    const all = { workspace, api: api(), presets, onPick: vi.fn(), onRename: vi.fn(), onNew: vi.fn(), community }
    const { unmount } = render(<LayoutsMenu {...all} />)
    press('Layouts, Swing')
    const row = name => screen.getByText(name).closest('button'), drawn = name => { const pic = row(name).querySelector('[data-bare]'); return [pic.querySelectorAll('i').length, pic.querySelectorAll('i[data-chart]').length] }
    expect([drawn('Swing'), drawn('List first'), drawn('Board')]).toEqual([[2, 1], [3, 1], [0, 0]])
    expect(row('List first')).toHaveAttribute('title', 'The list on the left, a chart beside it.')
    expect(screen.queryByText('The list on the left, a chart beside it.')).toBeNull()
    expect(screen.getByRole('button', { name: /^Community boards/ })).toHaveTextContent('3 waiting for review')
    unmount()
    // a phone has no tip: the same rows say it under the name, and news goes before it
    render(<RowSheet open onClose={() => {}} title="Boards" groups={boardItems({ ...all, onStart: vi.fn() })} />)
    expect(screen.getByRole('button', { name: /^List first/ })).toHaveTextContent('The list on the left, a chart beside it.')
    expect(screen.getByRole('button', { name: /^Community boards/ })).toHaveTextContent(/3 waiting for review$/)
  })
  it('brings a deleted board back', () => {
    const { a } = draw()
    press(/Bring back Old swing\s*Dec 20/)
    expect(a.restoreBoard).toHaveBeenCalledWith('b-9')
  })
})

describe('a starter\'s quick controls', () => {
  const [show, min] = LEADERS.controls
  const filters = Object.fromEntries(LEADERS.spec.filters.map(({ key, ...rest }) => [key, rest]))
  const draw = f => { const onChoose = vi.fn(), onReset = vi.fn(); render(<ControlMenus controls={[show, min]} filters={f} sort={LEADERS.spec.sort} onChoose={onChoose} onReset={onReset} />); return { onChoose, onReset } }
  it('say what the open screen has, not what was last pressed', () => {
    const { onChoose } = draw(filters)
    expect(screen.getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Show: All', 'Min RS Rating: 80'])
    fireEvent.click(screen.getByRole('button', { name: 'Min RS Rating: 80' }))
    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(min.options.length) // nothing is changed, so there is no Reset
    fireEvent.click(items[0]) // the one already chosen
    expect(onChoose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Min RS Rating: 80' }))
    fireEvent.click(screen.getAllByRole('menuitem')[1])
    expect(onChoose.mock.calls).toEqual([[min, min.options[1]]])
  })
  it('a value set in Filters that no option has is Custom, marked as changed, and can be reset', () => {
    const { onReset } = draw({ ...filters, rs_rank: { op: 'gte', min: 55 } })
    fireEvent.click(screen.getByRole('button', { name: 'Min RS Rating: Custom, changed' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset' }))
    expect(onReset).toHaveBeenCalledTimes(1)
  })
})

it('functions held by a neighbour stay the same ones and run the newest render\'s', () => {
  const seen = [], held = new Set()
  function Counter() {
    const [n, setN] = useState(0)
    const acts = useActs({ tell: () => seen.push(n) })
    held.add(acts.tell)
    return <button onClick={() => { acts.tell(); setN(n + 1) }}>go</button>
  }
  render(<Counter />)
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByText('go'))
  expect(seen).toEqual([0, 1, 2])
  expect(held.size).toBe(1)
})

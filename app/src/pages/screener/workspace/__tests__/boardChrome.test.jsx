// The top bar's boards and a list's small controls.
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import BoardTabs from '../BoardTabs'
import ControlMenus from '../ControlMenus'
import useActs from '../useActs'
import { LEADERS } from '../../focus/__tests__/rsScreensFixture'

const BOARDS = [{ id: 'a', name: 'Board' }, { id: 'b', name: 'Swing' }, { id: 'c', name: 'Gaps' }]
const api = () => ({ renameBoard: vi.fn(), duplicateBoard: vi.fn(), moveBoard: vi.fn(), deleteBoard: vi.fn(), addBoard: vi.fn() })
const tabs = (over = {}) => { const a = api(), onPick = vi.fn(); render(<BoardTabs boards={BOARDS} openId="b" api={a} onPick={onPick} {...over} />); return { a, onPick } }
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
    expect([a.duplicateBoard.mock.calls, a.deleteBoard.mock.calls]).toEqual([[['c']], [['a']]])
    expect(menuOf('Board').getByRole('menuitem', { name: 'Move left' })).toBeDisabled()
  })
  it('never offer to delete the only board', () => {
    tabs({ boards: [BOARDS[1]] })
    expect(menuOf('Swing').getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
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

// Wave 13 lane 13Q-5 (click-budget: Q11, "tag and move 5 notes"). The bar's own
// action buttons form ONE roving group -- Left/Right/Up/Down move the single
// Tab stop among them, so a member already in the bar never pays a full Tab
// walk from "Tags" to "Archive". Deliberately still `role="group"`, never
// "toolbar" (BulkActionBar.test.jsx already pins that the opposite would be
// wrong) -- none of THAT file's assertions are touched here.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import BulkActionBar from './BulkActionBar'

const FOLDERS = [{ id: 'f1', name: 'Research', parentId: null }]
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: FOLDERS }) }))

function setup(over = {}) {
  const props = {
    count: 2, totalInView: 5, allSelected: false,
    onSelectAll: vi.fn(), onClear: vi.fn(), selectedTags: [], tagNodes: [],
    onMove: vi.fn(), onAddTag: vi.fn(), onRemoveTag: vi.fn(),
    onFavorite: vi.fn(), onUnfavorite: vi.fn(), onExport: vi.fn(),
    onTrash: vi.fn(), onRestore: vi.fn(), onArchive: vi.fn(), onUnarchive: vi.fn(),
    ...over,
  }
  return { ...render(<BulkActionBar {...props} />), props }
}

beforeEach(() => vi.clearAllMocks())

const btn = (name) => screen.getByRole('button', { name })
const move = () => btn(/^Move to/)
const more = () => btn('Options for the selected notes')
const actions = () => [...document.querySelectorAll('[data-bulk-action]')]

describe('BulkActionBar — roving group (13Q-5)', () => {
  it('the three actions are "Move to", "Tags" and "…"; the first is the ONE Tab stop at mount', () => {
    setup()
    expect(actions()).toEqual([move(), btn('Tags'), more()])
    expect(actions().map((el) => el.tabIndex)).toEqual([0, -1, -1])
  })

  it('ArrowRight moves the roving stop AND real focus to the next action', () => {
    setup()
    move().focus()
    fireEvent.keyDown(move(), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(btn('Tags'))
    expect(actions().map((el) => el.tabIndex)).toEqual([-1, 0, -1])
  })

  it('ArrowLeft moves back; the first stop holds rather than wrapping', () => {
    setup()
    btn('Tags').focus()
    fireEvent.keyDown(btn('Tags'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(move())
    fireEvent.keyDown(move(), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(move())
    expect(move().tabIndex).toBe(0)
  })

  // Lane FIN-A11Y (review R4, M-15): the shared roving hook has Home and End; this bar's own
  // handler had only the arrows.
  it('End jumps to the last action and Home back to the first, moving the Tab stop with them', () => {
    setup()
    move().focus()
    expect(fireEvent.keyDown(move(), { key: 'End' })).toBe(false)   // handled: default prevented
    expect(document.activeElement).toBe(more())
    expect(actions().map((el) => el.tabIndex)).toEqual([-1, -1, 0])
    expect(fireEvent.keyDown(more(), { key: 'Home' })).toBe(false)
    expect(document.activeElement).toBe(move())
    expect(actions().map((el) => el.tabIndex)).toEqual([0, -1, -1])
  })

  it('Home, End and the arrows from OUTSIDE the action group are left alone (a text field keeps them)', () => {
    setup()
    fireEvent.click(btn('Tags'))
    const field = screen.getByRole('combobox', { name: 'Tag to add to the selected notes' })
    field.focus()
    for (const key of ['End', 'Home', 'ArrowRight', 'ArrowLeft']) expect(fireEvent.keyDown(field, { key }), key).toBe(true)
    expect(document.activeElement).toBe(field)
    expect(actions().map((el) => el.tabIndex)).toEqual([0, -1, -1])
  })

  it('the last stop holds too (the "…", going right)', () => {
    // Arrow movement reads the keydown's OWN target (real DOM focus), never the
    // `activeAction` state, so this needs no setup beyond focusing the last button directly.
    setup()
    more().focus()
    fireEvent.keyDown(more(), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(more())
  })

  it('Up and Down belong to the menus: on "Move to" they open its list, on "Tags" they do nothing', () => {
    setup()
    btn('Tags').focus()
    fireEvent.keyDown(btn('Tags'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(btn('Tags'))
    expect(screen.queryByRole('menu')).toBeNull()
    move().focus()
    fireEvent.keyDown(move(), { key: 'ArrowDown' })
    expect(screen.getByRole('menu', { name: 'Folder to move the selected notes to' }).contains(document.activeElement)).toBe(true)
  })

  it('in the Trash view, Restore is the lone roving stop (no neighbours to move to)', () => {
    setup({ trashView: true })
    const restore = btn('Restore')
    expect(restore.tabIndex).toBe(0)
    restore.focus()
    fireEvent.keyDown(restore, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(restore)
  })

  // 13Q-5: NotebookTab's Ctrl+Alt+B jump reads this attribute as its stable
  // landing anchor (never the roving group's active stop).
  it('"Move to" carries the jump-shortcut anchor and names the shortcut', () => {
    setup()
    expect(move()).toHaveAttribute('data-bulk-move', '')
    expect(document.querySelectorAll('[data-bulk-move]')).toHaveLength(1)
    expect(move().getAttribute('title')).toMatch(/Ctrl\+Alt\+B jumps here/)
  })
})

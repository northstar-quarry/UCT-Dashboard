import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import BulkActionBar, { folderPathOptions } from './BulkActionBar'
import { EXPORT_FORMATS } from './export/exportFormats'
import { mediaBodiesOn } from '../../../../testing/cssMediaAt'

const FOLDERS = [
  { id: 'f2', name: 'Semis', parentId: 'f1' },
  { id: 'f1', name: 'Research', parentId: null },
]
vi.mock('../../hooks/useJ2NoteFolders', () => ({
  default: () => ({ folders: FOLDERS }),
}))

function setup(over = {}) {
  const props = {
    count: 2,
    totalInView: 5,
    allSelected: false,
    onSelectAll: vi.fn(),
    onClear: vi.fn(),
    selectedTags: ['earnings', 'swing'],
    tagNodes: [
      { path: 'earnings', key: 'earnings', own: 3, total: 3 },
      { path: 'research', key: 'research', own: 0, total: 2 },
      { path: 'research/semis', key: 'research/semis', own: 2, total: 2 },
    ],
    onMove: vi.fn(),
    onAddTag: vi.fn(),
    onRemoveTag: vi.fn(),
    onFavorite: vi.fn(),
    onUnfavorite: vi.fn(),
    onExport: vi.fn(),
    onTrash: vi.fn(),
    onRestore: vi.fn(),
    ...over,
  }
  render(<BulkActionBar {...props} />)
  return props
}

const moreBtn = () => screen.getByRole('button', { name: 'Options for the selected notes' })
const moreMenu = () => screen.getByRole('menu', { name: 'Options for the selected notes' })

beforeEach(() => vi.clearAllMocks())

describe('folderPathOptions', () => {
  it('names nested folders by their full path, sorted', () => {
    expect(folderPathOptions(FOLDERS)).toEqual([
      { id: 'f1', path: 'Research' },
      { id: 'f2', path: 'Research / Semis' },
    ])
  })
})

describe('BulkActionBar', () => {
  it('is a labelled group that says how many are selected', () => {
    setup()
    const bar = screen.getByRole('group', { name: 'Actions for the selected notes' })
    expect(within(bar).getByText('2 selected')).toBeInTheDocument()
    // N4: a "toolbar" promises roving arrow-key focus this bar does not have.
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('offers select-all-in-view only while not everything is selected', () => {
    const p = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Select all 5 shown' }))
    expect(p.onSelectAll).toHaveBeenCalled()
  })

  it('hides select-all once everything in view is selected', () => {
    setup({ allSelected: true, count: 5 })
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull()
  })

  it('Clear names its shortcut for a screen reader', () => {
    const p = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the selection (Esc)' }))
    expect(p.onClear).toHaveBeenCalled()
  })

  const moveBtn = () => screen.getByRole('button', { name: /^Move to/ })
  const folders = () => screen.getByRole('menu', { name: 'Folder to move the selected notes to' })
  const folder = (name) => within(folders()).getByRole('menuitem', { name })

  it('"Move to" lists Unfiled and every folder by its path; a press moves, with the id AND the path the sentence will name', () => {
    const p = setup()
    fireEvent.click(moveBtn())
    expect(within(folders()).getAllByRole('menuitem').map((el) => el.textContent.trim()))
      .toEqual(['Unfiled', 'Research', 'Research / Semis'])
    fireEvent.click(folder('Research / Semis'))
    expect(p.onMove).toHaveBeenCalledTimes(1)
    expect(p.onMove).toHaveBeenCalledWith('f2', 'Research / Semis')
    expect(screen.queryByRole('menu')).toBeNull()              // done: the list is closed again
  })

  it('moving to Unfiled sends null, never the sentinel', () => {
    const p = setup()
    fireEvent.click(moveBtn())
    fireEvent.click(folder('Unfiled'))
    expect(p.onMove).toHaveBeenCalledWith(null, 'Unfiled')
  })

  it('B1: reaching a folder is not moving: opening the list and every arrow in it move no note', () => {
    const p = setup()
    moveBtn().focus()
    fireEvent.keyDown(moveBtn(), { key: 'ArrowDown' })          // opens the list on its first row
    expect(document.activeElement).toBe(folder('Unfiled'))
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'Home', 'r']) {
      fireEvent.keyDown(document.activeElement, { key })
    }
    expect(folders().contains(document.activeElement)).toBe(true)
    expect(p.onMove).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(document.activeElement, { key: 'Escape' })).toBe(false)
    expect(p.onMove).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(moveBtn())
  })

  it('the Tags button opens a panel: add a trimmed tag, or remove one the selection carries', () => {
    const p = setup()
    const btn = screen.getByRole('button', { name: 'Tags' })
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    const input = screen.getByRole('combobox', { name: 'Tag to add to the selected notes' })
    const add = screen.getByRole('button', { name: 'Add tag' })
    expect(add).toBeDisabled()                 // no dead click on an empty tag
    fireEvent.change(input, { target: { value: '  research/semis  ' } })
    fireEvent.click(add)
    expect(p.onAddTag).toHaveBeenCalledWith('research/semis')
    fireEvent.click(screen.getByRole('button', { name: 'Remove the tag swing from the selected notes' }))
    expect(p.onRemoveTag).toHaveBeenCalledWith('swing')
  })

  it('says so when no selected note has a tag to remove', () => {
    setup({ selectedTags: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Tags' }))
    expect(screen.getByText('None of the selected notes has a tag yet.')).toBeInTheDocument()
  })

  it('the "…" holds the rest, once each, and every row calls its handler', () => {
    const p = setup({ onArchive: vi.fn() })
    fireEvent.click(moreBtn())
    expect(within(moreMenu()).getAllByRole('menuitem').map((el) => el.textContent.trim()))
      .toEqual(['Add to favorites', 'Remove from favorites', 'Export as', 'Archive', 'Move to Trash'])
    fireEvent.click(moreBtn())
    for (const [name, prop] of [['Add to favorites', 'onFavorite'], ['Remove from favorites', 'onUnfavorite'],
      ['Archive', 'onArchive'], ['Move to Trash', 'onTrash']]) {
      fireEvent.click(moreBtn())
      fireEvent.click(within(moreMenu()).getByRole('menuitem', { name }))
      expect(p[prop], name).toHaveBeenCalledTimes(1)
    }
    expect(p.onExport).not.toHaveBeenCalled()
  })

  it('in the Trash the only action is Restore', () => {
    const p = setup({ trashView: true })
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(p.onRestore).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Options for the selected notes' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Move to/ })).toBeNull()
  })

  it('while busy every action is disabled and it says so', () => {
    setup({ busy: true })
    expect(moreBtn()).toBeDisabled()
    expect(moveBtn()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Tags' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear the selection (Esc)' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Working…')
  })
})

describe('BulkActionBar — "Export as" offers every format (wave 9, D1)', () => {
  const formats = () => screen.queryByRole('group', { name: 'Export the selected notes as' })
  const openFormats = () => {
    fireEvent.click(moreBtn())
    fireEvent.click(within(moreMenu()).getByRole('menuitem', { name: 'Export as' }))
  }

  it('opens the menu\'s second view with EXPORT_FORMATS — every label, in order, each describing what it keeps', () => {
    setup()
    expect(formats()).toBeNull()
    openFormats()
    const rows = within(formats()).getAllByRole('menuitem')
    expect(rows.map((b) => b.textContent.trim())).toEqual(EXPORT_FORMATS.map((f) => f.menuLabel))
    // non-vacuity: the list really is the four formats the server takes
    expect(EXPORT_FORMATS.map((f) => f.id)).toEqual(['md', 'html', 'json', 'docx'])
    for (const f of EXPORT_FORMATS) {
      expect(within(formats()).getByRole('menuitem', { name: f.menuLabel })).toHaveAccessibleDescription(f.keeps)
    }
  })

  it.each(EXPORT_FORMATS.map((f) => [f.menuLabel, f.id]))('choosing %s sends %s, once, and closes the menu', (label, id) => {
    const p = setup()
    openFormats()
    fireEvent.click(within(formats()).getByRole('menuitem', { name: label }))
    expect(p.onExport).toHaveBeenCalledTimes(1)
    expect(p.onExport).toHaveBeenCalledWith(id)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(moreBtn()).toHaveAttribute('aria-expanded', 'false')
  })

  it('opening a menu closes Tags: one thing open at a time', () => {
    setup()
    const tagField = () => screen.queryByRole('combobox', { name: 'Tag to add to the selected notes' })
    fireEvent.click(screen.getByRole('button', { name: 'Tags' }))
    expect(tagField()).toBeInTheDocument()
    fireEvent.click(moreBtn())
    expect(moreMenu()).toBeInTheDocument()
    expect(tagField()).toBeNull()
  })

  // fireEvent answers false when the event was default-prevented: the page's "Esc clears the selection" skips an Esc
  // already marked handled.
  it('Escape goes back from the formats, then closes the menu with focus on "…"; both are marked handled', () => {
    setup()
    openFormats()
    const json = within(formats()).getByRole('menuitem', { name: 'JSON' })
    json.focus()
    expect(fireEvent.keyDown(json, { key: 'Escape' })).toBe(false)
    expect(formats()).toBeNull()
    expect(moreMenu()).toBeInTheDocument()
    expect(document.activeElement).toBe(within(moreMenu()).getByRole('menuitem', { name: 'Export as' }))
    expect(fireEvent.keyDown(document.activeElement, { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(moreBtn())
  })

  // F4 / A2R-04: Escape with focus still on the button that opened something reached the page's "Esc clears the
  // selection", the bar unmounted and focus fell to <body>. What is open is what Escape closes, from its button too.
  it('Escape on the "…" itself closes the menu, keeps focus there, and is marked handled', () => {
    setup()
    moreBtn().focus()
    fireEvent.click(moreBtn())
    moreBtn().focus()
    expect(fireEvent.keyDown(moreBtn(), { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(moreBtn())
  })

  it('Escape with the Tags panel open closes it and hands focus to the Tags toggle', () => {
    setup()
    const tags = screen.getByRole('button', { name: 'Tags' })
    fireEvent.click(tags)
    const input = screen.getByRole('combobox', { name: 'Tag to add to the selected notes' })
    input.focus()
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('combobox', { name: 'Tag to add to the selected notes' })).toBeNull()
    expect(document.activeElement).toBe(tags)
  })

  it('⛔ CONTROL — with nothing open, Escape is left to the page (not marked handled)', () => {
    setup()
    moreBtn().focus()
    expect(fireEvent.keyDown(moreBtn(), { key: 'Escape' })).toBe(true)
  })

  it('the Archived view leads with Unarchive; its "…" has the same four formats and the Trash, nothing else', () => {
    const p = setup({ archiveView: true, onUnarchive: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive' }))
    expect(p.onUnarchive).toHaveBeenCalledTimes(1)
    fireEvent.click(moreBtn())
    expect(within(moreMenu()).getAllByRole('menuitem').map((el) => el.textContent.trim())).toEqual(['Export as', 'Move to Trash'])
    fireEvent.click(within(moreMenu()).getByRole('menuitem', { name: 'Export as' }))
    fireEvent.click(within(formats()).getByRole('menuitem', { name: 'Word (.docx)' }))
    expect(p.onExport).toHaveBeenCalledWith('docx')
  })
})

describe('BulkActionBar — touch tier', () => {
  const css = readFileSync(
    join(process.cwd(), 'src/pages/journal-2-0/components/notebook/BulkActionBar.module.css'), 'utf8',
  ).replace(/\r\n/g, '\n')
  const touch = /@media\s*\(max-width:\s*1024px\)\s*\{([\s\S]*?)\n\}/.exec(css)

  it('a max-width:1024px block exists (non-vacuity)', () => {
    expect(touch).not.toBeNull()
  })

  it('it sticks under the list’s own bar where that one stays, and at the very top on a phone, where it scrolls away', () => {
    const list = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/tabs/NotebookTab.module.css'), 'utf8').replace(/\r\n/g, '\n')
    const top = (width) => mediaBodiesOn(css, { width }).match(/\.bar \{ top: (\d+)/g)?.at(-1)
    const phone = mediaBodiesOn(list, { width: 390 })
    expect(phone).toMatch(/\.toolbar,\s*\.wrap\.collapsed \.toolbar \{ position: static;/)
    expect([top(390), top(820)]).toEqual(['.bar { top: 0', '.bar { top: 61'])
  })

  it('every control class is floored to var(--tap-min) at the touch tier', () => {
    for (const cls of ['.action', '.icon', '.soft', '.tagChip']) {
      expect(touch[1], cls).toMatch(new RegExp(`\\${cls}[\\s,][\\s\\S]*min-height:\\s*var\\(--tap-min\\)`))
    }
  })
})

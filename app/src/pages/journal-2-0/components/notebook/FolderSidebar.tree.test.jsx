// Finish program, lane KEYS round 4. The folder panel is a tree, and a tree is ONE Tab stop.
//
// Every row, every arrow and every row action used to be its own Tab stop: with 30 folders a
// keyboard member pressed Tab about 120 times to get past the panel (Q2 and Q11 in
// docs/notebook/fin-clicks.md). The keys themselves are tested on the hook
// (lib/useTreeRoving.test.jsx). This file pins the PANEL: what is a row, what its name is,
// that nothing inside a row is a Tab stop, that a row's actions are reachable from the
// keyboard through one key, and that the pointer still does everything it did.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { installFetch, latchWave8Flags, Providers, NOTES } from '../../a11y/fixtures'
import { expectNoAxeViolations } from '../../a11y/axeHarness'
import { optionsOf, pressOption } from '../../tabs/__tests__/menuDoors'
import FolderSidebar from './FolderSidebar'

vi.mock('../../../../hooks/useBreakpoint', async (orig) => ({ ...(await orig()), useIsTouch: () => false }))

function renderSidebar(props = {}) {
  const onSelectFolder = vi.fn()
  render(
    <Providers>
      <FolderSidebar notes={NOTES} notesTotal={NOTES.length} activeFolderId={null}
        onSelectFolder={onSelectFolder} activeTag={null} onSelectTag={() => {}} {...props} />
    </Providers>,
  )
  return { onSelectFolder }
}
const tree = () => screen.findByRole('tree', { name: 'Folders' })
const pages = () => screen.findByRole('tree', { name: 'Pages' })
const row = (name) => screen.getByRole('treeitem', { name })
const key = (k, opts = {}) => fireEvent.keyDown(document.activeElement, { key: k, ...opts })

beforeEach(() => { installFetch(); latchWave8Flags(true) })

describe('the folder panel is a tree', () => {
  // The pages (All notes, Today's note ...) and the shelves (Unfiled, Archived, Trash) are one-stop trees of their own.
  it('every folder is a row of ONE tree, with its level; the pages and the shelves are not in it', async () => {
    renderSidebar({ onOpenTodaysNote: vi.fn(), onSelectToday: vi.fn() })
    const t = await tree()
    await waitFor(() => expect(within(t).getByRole('treeitem', { name: 'Theses' })).toBeTruthy())
    const names = within(t).getAllByRole('treeitem').map((el) => el.getAttribute('aria-label'))
    expect(names[0]).toBe('Theses')
    expect(names).toContain('Plans')
    expect(names.some((n) => /^(All notes|Today’s note|Daily brief|Unfiled|Archived|Trash)\b/.test(n))).toBe(false)
    expect(row('Theses').getAttribute('aria-level')).toBe('1')
  })

  it('the pages are their own tree with ONE Tab stop, and the arrows walk them', async () => {
    renderSidebar({ onOpenTodaysNote: vi.fn(), onSelectToday: vi.fn() })
    const p = await pages()
    const names = within(p).getAllByRole('treeitem').map((el) => el.getAttribute('aria-label').split(',')[0])
    expect(names.slice(0, 3)).toEqual(['All notes', 'Today’s note', 'Daily brief'])
    expect(within(p).getAllByRole('treeitem').filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
    expect([...p.querySelectorAll('button, a[href]')].filter((el) => el.tabIndex >= 0)).toEqual([])
    within(p).getAllByRole('treeitem')[0].focus()
    key('ArrowDown')
    expect(document.activeElement).toBe(row('Today’s note'))
  })

  it('Task 2: the "Other notes" fold, open, is its own tree of the three shelves with ONE Tab stop', async () => {
    window.localStorage.setItem('uct.notebook.sidebar.moreOpen', '1')
    try {
      renderSidebar()
      const more = await screen.findByRole('tree', { name: 'Other notes' })
      const names = within(more).getAllByRole('treeitem').map((el) => el.getAttribute('aria-label').split(',')[0])
      expect(names).toEqual(['Unfiled', 'Archived', 'Trash'])
      expect(within(more).getAllByRole('treeitem').filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
      expect([...more.querySelectorAll('button, a[href]')].filter((el) => el.tabIndex >= 0)).toEqual([])
    } finally {
      window.localStorage.removeItem('uct.notebook.sidebar.moreOpen')
    }
  })

  it('exactly one row is a Tab stop, and no control inside the tree is', async () => {
    renderSidebar()
    const t = await tree()
    await waitFor(() => row('Theses'))
    const rows = within(t).getAllByRole('treeitem')
    expect(rows.filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
    const inner = [...t.querySelectorAll('button, a[href], input, select')]
    expect(inner.length).toBeGreaterThan(4)                 // NON-VACUITY: a row and its "…" per folder, and an arrow
    expect(inner.filter((el) => el.tabIndex >= 0)).toEqual([])
  })

  it('a folder that holds something says whether it is open, and Right opens it into a group', async () => {
    renderSidebar()
    await tree()
    await waitFor(() => row('Plans'))
    expect(row('Plans').getAttribute('aria-expanded')).toBe('false')
    row('Plans').focus()
    key('ArrowRight')
    await waitFor(() => expect(row('Plans').getAttribute('aria-expanded')).toBe('true'))
    const child = row('Archive 2025')
    expect(child.getAttribute('aria-level')).toBe('2')
    expect(child.closest('[role="group"]')).toBeTruthy()
    expect(child.closest('[role="group"]').closest('[role="treeitem"]')).toBe(row('Plans'))
    key('ArrowRight')
    expect(document.activeElement).toBe(child)
    key('ArrowLeft')
    expect(document.activeElement).toBe(row('Plans'))
  })

  it('the folder of the days has the newest first, also before the server\'s own list is there', async () => {
    const day = (id, title, folderId) => ({ ...NOTES[0], id, title, folderId })
    installFetch([
      [/^\/api\/j2\/note-folders$/, { folders: [{ id: 'd', name: 'Daily notes', parentId: null, sortOrder: 0 }, { id: 'o', name: 'Other', parentId: null, sortOrder: 1 }] }],
      [/^\/api\/j2\/notes\/folder-counts$/, { counts: { d: 3, o: 2 }, unfiled: 0, total: 5 }],
      [/^\/api\/j2\/notes\/by-folders$/, { byFolder: {} }]])
    renderSidebar({ notes: [day('1', '2026-12-29 · Tuesday', 'd'), day('2', '2026-12-31 · Thursday', 'd'), day('3', '2026-12-30 · Wednesday', 'd'), day('4', 'B', 'o'), day('5', 'A', 'o')] })
    await waitFor(() => row('Other'))
    for (const name of ['Daily notes', 'Other']) { row(name).focus(); key('ArrowRight') }
    await waitFor(() => row('A'))
    const inside = (name) => within(row(name)).getAllByRole('treeitem').map((el) => el.getAttribute('aria-label'))
    expect(inside('Daily notes')).toEqual(['2026-12-31 · Thursday', '2026-12-30 · Wednesday', '2026-12-29 · Tuesday'])
    expect(inside('Other')).toEqual(['A', 'B'])
  })

  it('Enter on a folder row selects that folder; the selected row says so', async () => {
    const { onSelectFolder } = renderSidebar()
    await tree()
    await waitFor(() => row('Theses'))
    row('Theses').focus()
    key('Enter')
    expect(onSelectFolder).toHaveBeenCalledWith('f1')
  })

  it('a folder opened from elsewhere is in view: the folders around it open once, and can be closed again', async () => {
    renderSidebar({ activeFolderId: 'f3' })                    // Archive 2025, inside Plans
    await tree()
    await waitFor(() => expect(row('Archive 2025').getAttribute('aria-selected')).toBe('true'))
    expect(row('Plans').getAttribute('aria-expanded')).toBe('true')
    expect(row('Theses').getAttribute('aria-expanded')).not.toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Plans' }))
    await waitFor(() => expect(row('Plans').getAttribute('aria-expanded')).toBe('false'))
    expect(screen.queryByRole('treeitem', { name: 'Archive 2025' })).toBeNull()
  })

  it('the selected folder is the row marked selected', async () => {
    renderSidebar({ activeFolderId: 'f2' })
    await tree()
    await waitFor(() => row('Plans'))
    expect(row('Plans').getAttribute('aria-selected')).toBe('true')
    expect(row('Theses').getAttribute('aria-selected')).not.toBe('true')
  })

  it('Shift+F10 on a folder opens its actions as a menu: every action the row offers, named', async () => {
    renderSidebar()
    await tree()
    await waitFor(() => row('Theses'))
    row('Theses').focus()
    key('F10', { shiftKey: true })
    const menu = await screen.findByRole('menu', { name: 'Theses' })
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(
      ['Rename', 'Add subfolder', 'Delete'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }))
    expect(await screen.findByRole('textbox', { name: 'Rename folder Theses' })).toHaveValue('Theses')
  })

  // Found in a real browser (tools/notebook_fin_keys_folder_walk.py): the menu key reached the
  // handler twice, the second open replaced the menu's anchor, and the menu gave focus back to
  // the row and never took it again. A second press for the SAME folder changes nothing.
  it('the menu key pressed twice keeps ONE menu and focus stays inside it', async () => {
    renderSidebar()
    await tree()
    await waitFor(() => row('Theses'))
    const folder = row('Theses')
    folder.focus()
    fireEvent.keyDown(folder, { key: 'F10', shiftKey: true })
    const menu = await screen.findByRole('menu', { name: 'Theses' })
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(folder, { key: 'ContextMenu' })
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(screen.getByRole('menu', { name: 'Theses' }).contains(document.activeElement)).toBe(true)
  })

  // Found in a real browser: the menu, on closing, hands focus back to the row. The rename
  // field had just opened and taken focus, lost it to the row, and (it saves on blur) closed
  // at once with nothing renamed. The field must open AFTER the menu has let go, and keep focus.
  it('Rename from the menu: the field keeps focus and stays open to be typed in', async () => {
    renderSidebar()
    await tree()
    await waitFor(() => row('Theses'))
    row('Theses').focus()
    key('F10', { shiftKey: true })
    const menu = await screen.findByRole('menu', { name: 'Theses' })
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true))
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }))
    const field = await screen.findByRole('textbox', { name: 'Rename folder Theses' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await new Promise((r) => setTimeout(r, 60))
    expect(screen.getByRole('textbox', { name: 'Rename folder Theses' })).toBe(document.activeElement)
  })

  it('the menu carries the extra actions too (the folder publish door)', async () => {
    const onSelect = vi.fn()
    renderSidebar({ extraFolderActions: [{ id: 'publish', label: 'Publish', icon: 'share', onSelect }] })
    await tree()
    await waitFor(() => row('Plans'))
    row('Plans').focus()
    key('ContextMenu')
    const menu = await screen.findByRole('menu', { name: 'Plans' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Publish' }))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'f2', name: 'Plans' }))
  })

  it('a standing row (All notes) has no actions, so the key opens nothing', async () => {
    renderSidebar()
    const p = await pages()
    const allNotes = within(p).getAllByRole('treeitem')[0]
    expect(allNotes.getAttribute('aria-label')).toMatch(/^All notes/)
    allNotes.focus()
    key('F10', { shiftKey: true })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(p.querySelector('[data-row-options]')).toBeNull()
  })

  it('the pointer: the arrow, the row and its "…" are real, named buttons', async () => {
    const { onSelectFolder } = renderSidebar()
    await tree()
    await waitFor(() => row('Theses'))
    fireEvent.click(screen.getByRole('button', { name: 'Expand Plans' }))
    await waitFor(() => row('Archive 2025'))
    fireEvent.click(screen.getAllByText('Theses')[0].closest('button'))
    expect(onSelectFolder).toHaveBeenCalledWith('f1')
    pressOption('Plans', 'Delete')
    expect(screen.getByText('Delete folder “Plans”?')).toBeInTheDocument()
  })

  // The fixture holds one recent note, so this pins the wiring (a named group, one stop). Down
  // and Up between rows are tested on the hook (lib/useToolbarRoving.test.jsx, "vertical").
  it('the Recents list is a named group with one Tab stop', async () => {
    renderSidebar()
    await tree()
    const list = await screen.findByRole('group', { name: 'Recents' })
    const rows = within(list).getAllByRole('button')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((b) => b.tabIndex === 0)).toHaveLength(1)
    expect(rows[0].hasAttribute('data-roving-item')).toBe(true)
  })

  it('"New folder" is outside the tree and is its own Tab stop', async () => {
    renderSidebar()
    const t = await tree()
    const add = screen.getByRole('button', { name: 'New folder' })
    expect(t.contains(add)).toBe(false)
    expect(add.tabIndex).toBe(0)
  })

  // ── F3, screen-reader pass 2026-10-09 ──────────────────────────────────────────────────
  // NVDA switches to focus mode by itself for a focused tree view item and NOT for a focused
  // button. Measured on production: after Tab into the tree, document.activeElement was a
  // BUTTON inside the treeitem, so the arrows went to NVDA's review cursor. The contract pinned
  // here: whatever puts focus inside the tree, the focused element is the treeitem.
  describe('F3: the focused element is the treeitem', () => {
    it('Tab into the tree lands on a treeitem (Tab from the control right before it)', async () => {
      const user = userEvent.setup()
      renderSidebar()
      const t = await tree()
      await waitFor(() => row('Theses'))
      const stop = within(t).getAllByRole('treeitem').find((el) => el.getAttribute('tabindex') === '0')
      expect(stop.getAttribute('role')).toBe('treeitem')      // the ONE stop is a row, not a control
      screen.getByRole('button', { name: 'New folder' }).focus()
      await user.tab()
      expect(t.contains(document.activeElement)).toBe(true)
      expect(document.activeElement.getAttribute('role')).toBe('treeitem')
      expect(document.activeElement).toBe(stop)
    })

    it('focus given to a control inside a row (a pointer press, an AT\'s setFocus) lands on the row', async () => {
      renderSidebar()
      await tree()
      await waitFor(() => row('Plans'))
      optionsOf('Plans').focus()
      expect(document.activeElement).toBe(row('Plans'))
      screen.getByRole('button', { name: 'Expand Plans' }).focus()
      expect(document.activeElement).toBe(row('Plans'))
      const allNotes = within(await pages()).getAllByRole('button').find((b) => /^All notes/.test(b.textContent || ''))
      allNotes.focus()
      expect(document.activeElement).toBe(allNotes.closest('[role="treeitem"]'))
      expect(document.activeElement.getAttribute('role')).toBe('treeitem')
    })

    it('a real click on a folder selects it AND leaves focus on its treeitem, where the arrows work', async () => {
      const user = userEvent.setup()
      const { onSelectFolder } = renderSidebar()
      await tree()
      await waitFor(() => row('Theses'))
      await user.click(screen.getAllByText('Theses')[0].closest('button'))
      expect(onSelectFolder).toHaveBeenCalledWith('f1')      // the pointer is unchanged
      expect(document.activeElement).toBe(row('Theses'))
      key('ArrowDown')
      expect(document.activeElement).toBe(row('Plans'))
      expect(document.activeElement.getAttribute('role')).toBe('treeitem')
    })

    it('the keys, from the treeitem: Down moves, Right expands in place, Enter selects, Shift+F10 opens the menu', async () => {
      const { onSelectFolder } = renderSidebar()
      await tree()
      await waitFor(() => row('Plans'))
      row('Theses').focus()
      key('ArrowDown')
      expect(document.activeElement).toBe(row('Plans'))
      key('ArrowRight')
      await waitFor(() => expect(row('Plans').getAttribute('aria-expanded')).toBe('true'))
      expect(document.activeElement).toBe(row('Plans'))        // focus STAYS on the treeitem
      key('Enter')
      expect(onSelectFolder).toHaveBeenCalledWith('f2')       // the same handler as clicking the row
      key('F10', { shiftKey: true })
      expect(await screen.findByRole('menu', { name: 'Plans' })).toBeTruthy()
    })

    it('no control inside the tree ever reads tabindex 0, before or after focus moves through it', async () => {
      renderSidebar()
      const t = await tree()
      await waitFor(() => row('Plans'))
      const inner = () => [...t.querySelectorAll('button, a[href], input, select')]
      expect(inner().length).toBeGreaterThan(4)                // NON-VACUITY
      expect(inner().filter((el) => el.tabIndex >= 0)).toEqual([])
      row('Plans').focus(); key('ArrowRight')
      await waitFor(() => row('Archive 2025'))
      key('ArrowRight'); key('ArrowDown'); key('End'); key('Home')
      expect(inner().filter((el) => el.tabIndex >= 0)).toEqual([])
      expect(within(t).getAllByRole('treeitem').filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
    })
  })

  it('the tree passes axe, closed and with a folder open', async () => {
    renderSidebar()
    const t = await tree()
    await waitFor(() => row('Plans'))
    await expectNoAxeViolations(t, { level: 'component' })
    fireEvent.click(screen.getByRole('button', { name: 'Expand Plans' }))
    await waitFor(() => row('Archive 2025'))
    await expectNoAxeViolations(t, { level: 'component' })
  })
})

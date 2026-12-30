// app/src/pages/journal-2-0/components/notebook/FolderSidebar.folderActions.test.jsx
//
// A folder row's own actions are one "…" beside the row, named for THIS folder ("Options for Theses"), and the same menu
// opens where the pointer is on a right-click. This file pins: nothing interactive inside the row button (the actions
// were once spans nested in it, which no keyboard could reach); the "…" is a real, named button; every action of the
// menu does its work for this folder; Delete asks before it deletes and never selects the folder; the double-click
// rename still works; and the `extraFolderActions` extension point (the folder publish door, ruling D-B8) is a row of
// the same menu and hands its action the folder.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { installFetch, latchWave8Flags, Providers, NOTES } from '../../a11y/fixtures'
import { expectNoAxeViolations } from '../../a11y/axeHarness'
import { optionsOf, optionsOffered, pressOption } from '../../tabs/__tests__/menuDoors'
import FolderSidebar from './FolderSidebar'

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

const folderRowButton = async (name) => (await screen.findAllByText(name))[0].closest('button')

beforeEach(() => { installFetch(); latchWave8Flags(true) })

describe('a folder row\'s actions are sibling buttons', () => {
  it('the row button holds NO control of its own (nothing nested inside a button)', async () => {
    renderSidebar()
    const row = await folderRowButton('Theses')
    expect(row.querySelectorAll('button, [role="button"], [tabindex], [title]')).toHaveLength(0)
    expect(row.textContent).toBe('Theses')
  })

  // The panel is a tree and a tree is one Tab stop, so the "…" is out of the Tab order (-1); the keyboard opens the same
  // menu with Shift+F10 or the menu key (FolderSidebar.tree.test.jsx). It is a real, named button for the pointer.
  it('the "…" is a real button beside the row, named for THIS folder, and out of the Tab order', async () => {
    renderSidebar()
    const row = await folderRowButton('Theses')
    const btn = optionsOf('Theses')
    expect(btn.tagName).toBe('BUTTON')
    expect(btn.getAttribute('type')).toBe('button')
    expect(btn).toHaveAttribute('aria-haspopup', 'menu')
    expect(btn.tabIndex).toBe(-1)
    expect(btn.closest('[role="treeitem"]').getAttribute('aria-label')).toBe('Theses')
    expect(row.parentElement).toBe(btn.parentElement)          // a sibling of the row button, never inside it
    expect(row.contains(btn)).toBe(false)
  })

  it('the menu holds every action, once each', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    expect(optionsOffered('Theses')).toEqual(['Rename', 'Add subfolder', 'Delete'])
  })

  it('a right-click on the row opens the same menu, in place of the browser\'s own', async () => {
    renderSidebar()
    const row = await folderRowButton('Theses')
    const kept = fireEvent.contextMenu(row.parentElement, { clientX: 40, clientY: 60 })
    expect(kept).toBe(false)                                    // preventDefault: the browser's menu stays away
    const menu = await screen.findByRole('menu', { name: 'Theses' })
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Rename', 'Add subfolder', 'Delete'])
  })

  it('pressing the "…" again closes the menu', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    fireEvent.click(optionsOf('Theses'))
    expect(screen.getByRole('menu', { name: 'Theses' })).toBeInTheDocument()
    fireEvent.mouseDown(optionsOf('Theses'))                    // a real press: down (which closes it), then the click
    fireEvent.click(optionsOf('Theses'))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('Delete asks first, and pressing it never selects the folder', async () => {
    const { onSelectFolder } = renderSidebar()
    await folderRowButton('Plans')
    pressOption('Plans', 'Delete')
    expect(screen.getByText('Delete folder “Plans”?')).toBeInTheDocument()
    expect(onSelectFolder).not.toHaveBeenCalled()
  })

  it('Rename in the menu and the double-click on the row both open the rename field', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    pressOption('Theses', 'Rename')
    expect(await screen.findByRole('textbox', { name: 'Rename folder Theses' })).toHaveValue('Theses')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename folder Theses' }), { key: 'Escape' })
    fireEvent.doubleClick(await folderRowButton('Plans'))
    expect(screen.getByRole('textbox', { name: 'Rename folder Plans' })).toHaveValue('Plans')
  })

  it('Add subfolder opens the named field under that folder', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    pressOption('Theses', 'Add subfolder')
    expect(await screen.findByRole('textbox', { name: 'New subfolder in Theses' })).toBeInTheDocument()
  })

  it('axe finds no violation in the tree (the nested-control finding is closed)', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    await expectNoAxeViolations(document.body)
  })
})

describe('extraFolderActions — the wave-9 door', () => {
  it('renders nothing extra when no action is passed (wave 8 passes none)', async () => {
    renderSidebar()
    await folderRowButton('Theses')
    expect(optionsOffered('Theses')).not.toContain('Publish')
  })

  it('each action is a row of the folder\'s menu, before Delete, and is handed the folder', async () => {
    const onSelect = vi.fn()
    renderSidebar({ extraFolderActions: [{ id: 'publish', label: 'Publish', onSelect }] })
    await folderRowButton('Theses')
    expect(optionsOffered('Theses')).toEqual(['Rename', 'Add subfolder', 'Publish', 'Delete'])
    pressOption('Theses', 'Publish')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0][0]).toMatchObject({ id: 'f1', name: 'Theses' })
  })

  it('reaches nested folders too', async () => {
    const onSelect = vi.fn()
    renderSidebar({ extraFolderActions: [{ id: 'publish', label: 'Publish', onSelect }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Plans' }))
    await folderRowButton('Archive 2025')
    pressOption('Archive 2025', 'Publish')
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'f3' })))
  })

})

describe('the selected row is SAID, not only painted (wave 8, lane 8A)', () => {
  it('the active folder carries aria-current, and no other folder or All notes does', async () => {
    renderSidebar({ activeFolderId: 'f1' })
    const theses = await folderRowButton('Theses')
    expect(theses).toHaveAttribute('aria-current', 'true')
    expect(await folderRowButton('Plans')).not.toHaveAttribute('aria-current')
    const allNotes = (await screen.findByText('All notes')).closest('button')
    expect(allNotes).not.toHaveAttribute('aria-current')
  })

  it('with no folder, tag or home selected, All notes is the current row', async () => {
    renderSidebar({ activeFolderId: null, isHome: false })
    const allNotes = (await screen.findByText('All notes')).closest('button')
    expect(allNotes).toHaveAttribute('aria-current', 'true')
    expect(await folderRowButton('Theses')).not.toHaveAttribute('aria-current')
  })
})

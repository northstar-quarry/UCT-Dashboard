// Wave 9 lane 9D (D2) — the folder Publish door, WIRED: the real NotebookTab, the real
// FolderSidebar (its wave-8 `extraFolderActions` extension point, not edited — ruling D-9D3)
// and the real PublishFolderSheet, with only the network faked (a11y/fixtures.jsx).
//
// ⛔ THE GATE IS RAILED ON THE RENDERED DOM, not on state: "flag off ⇒ absent" means no
// button a member could press is in the document — whatever a prop or a hook says.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH, FOLDERS, installFetch, latchWave8Flags, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags } from '../lib/offline/notebookFlags'
import { publishedUrl } from '../lib/notePublishLink'
import NotebookTab from './NotebookTab'
import { optionsOf, optionsOffered, pressOption } from './__tests__/menuDoors'

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const PUBLIC = 'A published page can be read by anyone with its address, without signing in. Search engines are asked not to index it.'
const SCOPE = 'Publishes up to 500 notes in this folder and the folders inside it. A note added later appears when you update the page in Settings.'

let fetchSpy
let livePubs = []
beforeEach(() => {
  livePubs = []
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true })
  fetchSpy = installFetch([
    [/^\/api\/j2\/publish$/, () => ({ publications: livePubs, shares: [] })],
    [/^\/api\/j2\/publish\/folders\/f1$/, { publication: { slug: 'slugT', kind: 'folder', targetId: 'f1', path: '/p/slugT', memberCount: 1, memberCap: 500 } }],
  ])
})
afterEach(() => {
  cleanup()
  __resetNotebookFlags()
})

async function renderTab(auth = AUTH, route = '/journal/notebook') {
  render(<Providers auth={auth} route={route}><NotebookTab /></Providers>)
  // the folder tree is real: it must show the fixture folders before anything is judged absent
  await screen.findAllByText('Theses')
  await screen.findAllByText('Plans')
  await settle()
}

/** What a folder's "…" offers (opened, read, closed again). */
const offered = (folder) => {
  const rows = optionsOffered(folder)
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  return rows
}
/** The folders with a row on screen (one inside a closed folder has none). */
const shown = () => FOLDERS.map((f) => f.name).filter((name) => screen.queryByRole('treeitem', { name }))
/** Every folder whose row offers Publish, and every control outside a menu that says it. */
const publishDoors = () => [
  ...shown().filter((name) => offered(name).includes('Publish')),
  ...screen.queryAllByRole('button', { name: /^Publish/ }).map((b) => b.getAttribute('aria-label') || b.textContent),
]
const publishCalls = () => fetchSpy.mock.calls.filter(([u, o]) => String(u).startsWith('/api/j2/publish/') && o?.method === 'POST')

describe('who sees the door (rendered DOM)', () => {
  it('nobody, while no flag has latched (a tab that has not heard from the server reads as off)', async () => {
    __resetNotebookFlags()
    await renderTab()
    expect(publishDoors()).toEqual([])
  })

  it('nobody, while the publish gate is latched OFF — even with every other wave-8 flag on', async () => {
    latchWave8Flags(true, { notebook_publish_enabled: false })
    await renderTab()
    expect(publishDoors()).toEqual([])
    // non-vacuity: the folder row's own actions ARE offered — the door is absent, not the row's menu
    expect(offered('Theses')).toContain('Rename')
  })

  it('not a free member, even with the gate on (the server would only answer 402)', async () => {
    latchWave8Flags(true)
    await renderTab({ ...AUTH, isPaid: false, plan: 'free' })
    expect(publishDoors()).toEqual([])
  })

  it('a paid member with the gate on: Publish is one row of every folder\'s own "…", and nothing stands on the row itself', async () => {
    latchWave8Flags(true)
    await renderTab()
    expect(shown()).toEqual(expect.arrayContaining(['Theses', 'Plans']))
    expect(publishDoors()).toEqual(shown())
    expect(offered('Theses').filter((row) => row === 'Publish')).toHaveLength(1)
    // the "…" is named for its folder; nothing is fetched until the row is pressed
    expect(optionsOf('Theses')).toHaveAttribute('aria-haspopup', 'menu')
    expect(fetchSpy.mock.calls.some(([u]) => String(u).startsWith('/api/j2/publish'))).toBe(false)
  })
})

describe('selecting it opens the confirmation, never a publish (ruling D-9D1)', () => {
  // ⚰️ This said focus goes back to the "Publish Theses" BUTTON. Since F3 (#300, ceb38aaef5) the
  // folder tree is one Tab stop and focus that lands on a control inside a row moves to the row
  // itself (`useTreeRoving` onFocus), which NVDA verified (docs/notebook/screen-reader-pass.md, r14/r15).
  // So the window's return lands on the folder's treeitem, the row that holds the "…". Red on
  // master since #300; the second test below already expected the row (verify-1009).
  it('confirm, publish once, see the address — and focus goes back to the folder\'s row on close', async () => {
    latchWave8Flags(true)
    await renderTab()
    screen.getByRole('treeitem', { name: 'Theses' }).focus()
    pressOption('Theses', 'Publish')
    const dialog = await screen.findByRole('dialog', { name: 'Publish “Theses”' })
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeInTheDocument())
    expect(dialog).toHaveTextContent(PUBLIC)
    expect(dialog).toHaveTextContent(SCOPE)
    expect(publishCalls()).toEqual([])                       // opening it sent nothing

    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }))
    expect(await within(dialog).findByText('Published "Theses". Page link copied.')).toBeInTheDocument()
    expect(publishCalls()).toHaveLength(1)
    expect(publishCalls()[0][0]).toBe('/api/j2/publish/folders/f1')
    expect(within(dialog).getByRole('textbox', { name: 'Published folder address, Theses' })).toHaveValue(publishedUrl('slugT'))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const row = screen.getByRole('treeitem', { name: 'Theses' })
    expect(document.activeElement).toBe(row)
    expect(row.contains(optionsOf('Theses'))).toBe(true)
  })

  // Lane KEYS round 4: the folder panel is a tree (one Tab stop), so the keyboard reaches a
  // folder's actions through the row's menu, not by tabbing along the row.
  it('keyboard only: Shift+F10 on the folder, Publish in its menu, Escape closes it and returns focus to the folder', async () => {
    const user = userEvent.setup()
    latchWave8Flags(true)
    await renderTab()
    const folder = screen.getByRole('treeitem', { name: 'Theses' })
    folder.focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu = await screen.findByRole('menu', { name: 'Theses' })
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true))
    const rows = within(menu).getAllByRole('menuitem').map((el) => el.textContent.trim())
    await user.keyboard(`{Home}${'{ArrowDown}'.repeat(rows.indexOf('Publish'))}`)
    expect(document.activeElement).toHaveAccessibleName('Publish')
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Publish “Theses”' })
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Publish' })).toBeInTheDocument())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(folder)
    expect(publishCalls()).toEqual([])
  })

  // ⚰️ The sheet was first mounted inside the list branch of the pane, so on the home page and
  // beside an open note — where the folder tree is just as visible — the action was a DEAD
  // button. Found by this rail's first run; every screen the sidebar shows is covered.
  it.each([
    ['the home page', '/journal/notebook'],
    ['the notes list', '/journal/notebook?view=all'],
    ['an open note', '/journal/notebook?note=n1'],
  ])('it opens from %s', async (_label, route) => {
    latchWave8Flags(true)
    await renderTab(AUTH, route)
    pressOption('Plans', 'Publish')
    const dialog = await screen.findByRole('dialog', { name: 'Publish “Plans”' })
    expect(await within(dialog).findByRole('button', { name: 'Publish' })).toBeInTheDocument()
  })

  it('a folder with a live page shows its address instead of a second publish', async () => {
    livePubs = [{ slug: 'slugLive', kind: 'folder', targetId: 'f1', state: 'active' }]
    latchWave8Flags(true)
    await renderTab()
    pressOption('Theses', 'Publish')
    const dialog = await screen.findByRole('dialog', { name: 'Publish “Theses”' })
    expect(await within(dialog).findByRole('textbox', { name: 'Published folder address, Theses' }))
      .toHaveValue(publishedUrl('slugLive'))
    expect(within(dialog).queryByRole('button', { name: 'Publish' })).toBeNull()
    expect(publishCalls()).toEqual([])
  })
})

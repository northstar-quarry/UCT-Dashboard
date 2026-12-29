// VIS-5 (audit 2026-11-05, issue 15): an EMPTY FOLDER says so, by name, with the two things a member does
// next -- "No notes in {Folder} yet", New note here, Move notes…. ⚰️ It said "Your notebook is empty." and
// rendered the whole template gallery (536 text nodes) inside a folder of a notebook that was not empty.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AUTH, installFetch, NOTES, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags } from '../lib/offline/notebookFlags'
import NotebookTab from './NotebookTab'

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
afterEach(() => { cleanup(); __resetNotebookFlags() })

// f3 ("Archive 2025") holds no notes; every other read is the shared fixture.
async function renderAt(route) {
  const fetchSpy = installFetch([
    [/^\/api\/j2\/notes$/, (url) => (url.includes('folder_id=f3') ? { notes: [], total: 0 } : { notes: NOTES, total: NOTES.length })],
  ])
  render(<Providers auth={AUTH} route={route}><NotebookTab /></Providers>)
  await screen.findAllByText('Theses')
  await settle()
  return fetchSpy
}

describe('an empty folder (VIS-5)', () => {
  it('names the folder and offers New note here and Move notes…, never the template gallery', async () => {
    await renderAt('/journal/notebook?folder=f3')
    expect(await screen.findByText('No notes in Archive 2025 yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New note here' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move notes…' })).toBeInTheDocument()
    expect(screen.queryByText('Your notebook is empty.')).toBeNull()
    expect(document.querySelector('[data-tour="template-gallery-door"]')).toBeNull()
  })

  it('"New note here" makes the note IN that folder', async () => {
    const spy = await renderAt('/journal/notebook?folder=f3')
    fireEvent.click(await screen.findByRole('button', { name: 'New note here' }))
    await waitFor(() => {
      const post = spy.mock.calls.find(([u, init]) => String(u) === '/api/j2/notes' && init?.method === 'POST')
      expect(post, 'no create was sent').toBeTruthy()
      expect(JSON.parse(post[1].body).folderId).toBe('f3')
    })
  })

  it('"Move notes…" goes back to All notes and says how to move notes into the folder', async () => {
    await renderAt('/journal/notebook?folder=f3')
    fireEvent.click(await screen.findByRole('button', { name: 'Move notes…' }))
    expect(await screen.findByText('Select the notes you want, then choose “Archive 2025” under Move to.')).toBeInTheDocument()
    expect(screen.queryByText('No notes in Archive 2025 yet')).toBeNull()
    // Fix round 1 (review Important 3): the member lands on the LIST, where notes can be selected -- never on
    // Research Home (the notice is a global stack, so it alone could not tell the two apart).
    expect(await screen.findByRole('toolbar', { name: 'Notes list tools' })).toBeInTheDocument()
    expect(document.querySelector('[data-home-skeleton], [data-home-search-wrap]')).toBeNull()
  })

  // It turned "Select" on for good: on a computer nothing on the page turned it off again, and from then on a press on any
  // note, in any folder, ticked it instead of opening it.
  describe('"Move notes…" turns "Select" on in All notes, and there alone', () => {
    const list = () => screen.getByRole('group', { name: 'Notes' })
    const note = (id) => list().querySelector(`[data-note-card-id="${id}"]`)
    const box = (name) => screen.getByRole('checkbox', { name: `Select ${name}` })
    const begin = async () => {
      await renderAt('/journal/notebook?folder=f3')
      fireEvent.click(await screen.findByRole('button', { name: 'Move notes…' }))
      await waitFor(() => expect(note('n1')).not.toBeNull())
    }

    it('a press ticks the note, and "Done" stands there for everybody while it is on', async () => {
      await begin()
      const done = screen.getByRole('button', { name: 'Done' })
      expect(done.closest('[data-list-pick]')).toHaveAttribute('data-on')
      fireEvent.click(note('n1'))
      expect(box('NVDA thesis')).toBeChecked()
      fireEvent.click(note('n1'))
      expect(box('NVDA thesis')).not.toBeChecked()
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(screen.getByRole('button', { name: 'Select' }).closest('[data-list-pick]')).not.toHaveAttribute('data-on')
    })

    it('Escape ends it, with or without a note ticked', async () => {
      await begin()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Select' }))
      fireEvent.click(note('n1'))
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(box('NVDA thesis')).not.toBeChecked()
      expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
    })

    it('another folder is another list: there a press opens the note', async () => {
      await begin()
      fireEvent.click(screen.getByRole('treeitem', { name: 'Theses' }).querySelector('[data-tree-primary]'))
      await settle()
      await waitFor(() => expect(note('n1')).not.toBeNull())
      expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
      fireEvent.click(note('n1'))
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Notes' })).toBeNull())
    })
  })

  it('one solid primary on the screen: "New note here" is secondary beside the toolbar "+ New"', async () => {
    await renderAt('/journal/notebook?folder=f3')
    await screen.findByText('No notes in Archive 2025 yet')
    const primaries = [...document.querySelectorAll('.btn-primary')].map((b) => b.getAttribute('aria-label') || b.textContent.trim())
    expect(primaries).toEqual(['+ New', 'More ways to start a note'])
  })

  it('with a ticker filter on too, it says the filters match nothing in the folder', async () => {
    await renderAt('/journal/notebook?folder=f3&ticker=NVDA')
    expect(await screen.findByText('No notes match these filters in Archive 2025')).toBeInTheDocument()
    expect(screen.queryByText('No notes in Archive 2025 yet')).toBeNull()
  })

  it('CONTROL: a folder with notes lists them, and no empty sentence', async () => {
    await renderAt('/journal/notebook?folder=f1')
    expect(screen.queryByText(/^No notes in /)).toBeNull()
  })
})

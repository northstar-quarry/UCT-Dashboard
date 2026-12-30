import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

/**
 * Notebook P1 (Task 12): the New note window's kind picker, through the real NotebookTab. Switch on:
 * one press on a kind makes the note through the ONE create door (createNoteViaApi, mocked at that
 * boundary: Task 9 owns its wire) with `kindId`, and a chosen style goes as `styleId`. Switch off:
 * the window without kinds, and the styles list is never requested.
 */
const H = vi.hoisted(() => ({ notes: [] }))
vi.mock('../hooks/useJ2Notes', () => ({
  default: () => ({
    notes: H.notes, isLoading: false, error: null, refresh: vi.fn(), mutate: vi.fn(),
    total: H.notes.length, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
  }),
}))
vi.mock('../components/notebook/FolderSidebar', () => ({ default: () => <div data-testid="folder-sidebar" /> }))
vi.mock('../components/notebook/NoteEditorPage', () => ({
  default: ({ noteId }) => <div data-testid="note-editor" data-note-id={noteId} />,
}))
vi.mock('../components/notebook/import/ImportWizard', () => ({ default: () => null }))
vi.mock('../components/connectors/NoteConnectorsTrustStrip', () => ({ default: () => null }))
vi.mock('../lib/offline/useBlockedNotes', () => ({ useBlockedNotes: () => ({ blocked: new Set() }) }))
vi.mock('../lib/noteCreation', async (importOriginal) => ({
  ...(await importOriginal()),
  createNoteViaApi: vi.fn(async () => ({ id: 'new1', title: '', updatedAt: 'R0' })),
}))

import NotebookTab from './NotebookTab'
import { createNoteViaApi } from '../lib/noteCreation'
import { BUILTIN_NOTE_KINDS } from '../lib/noteKinds'
import { latchNotebookFlags, __resetNotebookFlags } from '../lib/offline/notebookFlags'
import { setCurrentAccountId } from '../lib/offline/currentAccount'
import { contractBody } from '../__fixtures__/contract'
import { newNoteWindow, preloadNewNoteWindow, pressToolbar } from './__tests__/toolbarDoors'

preloadNewNoteWindow()

const listBody = {
  kinds: BUILTIN_NOTE_KINDS.map((k) => ({ ...k, builtin: true })),
  styles: [
    ...BUILTIN_NOTE_KINDS.map((k) => ({ id: `builtin:${k.id}`, name: `${k.name} (starter)`, kindId: k.id,
      builtin: true, isDefault: true, version: 1, blocks: [], properties: {} })),
    { id: 's-mine', name: 'My plan', kindId: 'trade_plan', builtin: false, isDefault: false, version: 2, blocks: [], properties: {} },
  ],
  blockKinds: [],
}
// The lazy chunk is fetched once, up front: a test that races the first cold import of KindSection is
// a test of the machine's speed (review I5).
beforeAll(async () => { await import('../components/notebook/styles/StyleSurfaces') })
const T = { timeout: 20000 }
vi.setConfig({ testTimeout: 40000 })   // role queries over the whole Notebook are slow in jsdom; this is a wait, not a budget

let urls
beforeEach(() => {
  vi.clearAllMocks()
  H.notes = []
  urls = []
  setCurrentAccountId('acct-A')
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    urls.push(u)
    const ok = (body) => ({ ok: true, status: 200, json: async () => body })
    if (u === '/api/j2/journal-styles') return ok(listBody)
    if (u.startsWith('/api/j2/note-folders')) return ok({ folders: [] })
    if (u === '/api/j2/note-templates') return ok({ templates: [] })
    return ok({})
  })
})
afterEach(() => { setCurrentAccountId(null); __resetNotebookFlags() })

const renderTab = () => render(
  <MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>,
)

describe('New note: pick a kind (Notebook P1)', () => {
  // ⚰️ "the Home New-note menu gets a From a template door only while the switch is on" pinned Research Home's own
  // menu. Notebook simplify, Task 5: Research Home is not routed; the one door is the list ▾ (the last case below).

  it('switch on: a kind makes a note of that kind through the one create door', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    renderTab()
    pressToolbar('Templates')
    const [btn] = await screen.findAllByLabelText('New Trade plan', {}, T)
    fireEvent.click(btn)
    await waitFor(() => expect(createNoteViaApi).toHaveBeenCalled())
    expect(createNoteViaApi.mock.calls[0][0]).toMatchObject({ kindId: 'trade_plan' })
    expect(createNoteViaApi.mock.calls[0][0].styleId).toBeUndefined()
    await waitFor(() => expect(screen.getByTestId('note-editor')).toHaveAttribute('data-note-id', 'new1'))
  })

  it('switch on: a chosen style goes as styleId', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    renderTab()
    pressToolbar('Templates')
    const [another] = await screen.findAllByLabelText('Choose another template for Trade plan', {}, T)
    fireEvent.click(another)
    fireEvent.click(screen.getAllByRole('button', { name: 'Use My plan' })[0])
    await waitFor(() => expect(createNoteViaApi).toHaveBeenCalled())
    expect(createNoteViaApi.mock.calls[0][0]).toMatchObject({ styleId: 's-mine' })
  })

  // Final review M-3: a styled create's refusal says the SERVER's sentence (a kind deleted in another tab),
  // read from the recorded answer; a 404 (the switch, or a gone style) has none worth showing.
  it('a refused styled create shows the server\'s own sentence', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    const detail = contractBody('notes.create.kind.unknown').detail
    createNoteViaApi.mockRejectedValueOnce(Object.assign(new Error('Could not create note (400)'), { status: 400, detail }))
    renderTab()
    pressToolbar('Templates')
    const [btn] = await screen.findAllByLabelText('New Trade plan', {}, T)
    fireEvent.click(btn)
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(detail))
  })

  it('a styled create refused with a 404 keeps the plain sentence', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    createNoteViaApi.mockRejectedValueOnce(Object.assign(new Error('Could not create note (404)'), {
      status: 404, detail: contractBody('notes.create.styled.not-found').detail }))
    renderTab()
    pressToolbar('Templates')
    const [btn] = await screen.findAllByLabelText('New Trade plan', {}, T)
    fireEvent.click(btn)
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent))
      .toContain("Couldn't create that note. Nothing was saved."))
  })

  // One press on the ▾ opens the window: no menu with the same choices in between. It opens in its search field, whose
  // Up, Down and Enter drive the rows, so a member types a kind's name and presses Enter.
  it('the ▾ opens the New note window in one press, with focus in its search field', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    render(<MemoryRouter initialEntries={['/journal']}><NotebookTab /></MemoryRouter>)
    await screen.findByRole('toolbar', { name: 'Notes list tools' })
    const dialog = await newNoteWindow()
    expect(screen.queryByRole('menu')).toBeNull()
    const search = await within(dialog).findByRole('searchbox', { name: 'Search templates' })
    await waitFor(() => expect(document.activeElement).toBe(search))
    // the kinds arriving does not take the focus away from what is being typed
    await within(dialog).findByLabelText('New Trade plan', {}, T)
    expect(document.activeElement).toBe(search)
  })

  it('typing a kind and pressing Enter in that field makes the note', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    renderTab()
    const dialog = await newNoteWindow()
    await within(dialog).findByLabelText('New Trade plan', {}, T)
    const search = within(dialog).getByRole('searchbox', { name: 'Search templates' })
    fireEvent.change(search, { target: { value: 'trade plan' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(createNoteViaApi).toHaveBeenCalled())
    expect(createNoteViaApi.mock.calls[0][0]).toMatchObject({ kindId: 'trade_plan' })
  })

  it('the kinds used last stand first, under "Recent"; the others keep their order', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    H.notes = [
      { id: 'a', title: 'A', createdAt: '2026-12-01T00:00:00Z', propertiesJson: { 'builtin:note_kind': 'post_trade_review' } },
      { id: 'b', title: 'B', createdAt: '2026-12-02T00:00:00Z', propertiesJson: { 'builtin:note_kind': 'daily_prep' } },
      { id: 'c', title: 'C', createdAt: '2026-12-03T00:00:00Z' },
    ]
    renderTab()
    const dialog = await newNoteWindow()
    await within(dialog).findByLabelText('New Trade plan', {}, T)
    const recent = within(dialog).getByRole('group', { name: 'Recent' })
    expect([...recent.querySelectorAll('[data-note-kind]')].map((el) => el.dataset.noteKind)).toEqual(['daily_prep', 'post_trade_review'])
    const rest = within(dialog).getByRole('group', { name: 'Note types' })
    expect([...rest.querySelectorAll('[data-note-kind]')].map((el) => el.dataset.noteKind))
      .toEqual(BUILTIN_NOTE_KINDS.map((k) => k.id).filter((id) => !['daily_prep', 'post_trade_review'].includes(id)))
  })

  it('CONTROL: with no kind used yet there is no "Recent"', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    renderTab()
    const dialog = await newNoteWindow()
    await within(dialog).findByLabelText('New Trade plan', {}, T)
    expect(within(dialog).queryByRole('group', { name: 'Recent' })).toBeNull()
  })

  it('switch off: no kinds in the window, and the styles list is never requested', async () => {
    renderTab()
    pressToolbar('Templates')
    await screen.findAllByRole('region', { name: 'Your templates' })
    expect(document.querySelector('[data-note-kind]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New Trade plan' })).toBeNull()
    expect(screen.queryByText(/journal styles/i)).toBeNull()   // not even the picker's failure line
    expect(urls).not.toContain('/api/j2/journal-styles')
  })
})

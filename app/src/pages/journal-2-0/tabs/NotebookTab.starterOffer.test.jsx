import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

/**
 * Notebook P5 final fix, ruling P5-T10-R2: an EMPTY notebook can be asked "How do you trade?" on more than one surface
 * (the New note window, Manage templates), and the page must show ONE card. The empty notebook itself asks nothing: its
 * one line and its ways to begin are all it holds. Through the real NotebookTab, the real KindSection / StylesManager /
 * StarterPackOffer, the real preferences hook; only the network and the notes list are faked. The walk of record
 * (tools/notebook_p5_walk.py) asserts the same thing in a browser.
 */
vi.mock('../hooks/useJ2Notes', () => ({
  default: () => ({
    notes: [], isLoading: false, error: null, refresh: vi.fn(), mutate: vi.fn(),
    total: 0, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
  }),
}))
vi.mock('../components/notebook/FolderSidebar', () => ({ default: () => <div data-testid="folder-sidebar" /> }))
vi.mock('../components/notebook/NoteEditorPage', () => ({ default: () => <div data-testid="note-editor" /> }))
vi.mock('../components/notebook/import/ImportWizard', () => ({ default: () => null }))
vi.mock('../components/connectors/NoteConnectorsTrustStrip', () => ({ default: () => null }))
// S16 (audit 2026-11-05): the 60-second first run has its own rails (components/notebook/FirstRunSheet.test.jsx). Here
// the gate is left out so these walks read the offer machinery itself, for a member who has not seen the first run.
vi.mock('../components/notebook/FirstRunGate', () => ({ default: () => null, FirstRunInlineSlot: () => null }))
vi.mock('../lib/offline/useBlockedNotes', () => ({ useBlockedNotes: () => ({ blocked: new Set() }) }))

import NotebookTab from './NotebookTab'
import { latchNotebookFlags, __resetNotebookFlags } from '../lib/offline/notebookFlags'
import { setCurrentAccountId } from '../lib/offline/currentAccount'
import { contractBody } from '../__fixtures__/contract'
import { OFFER_TITLE } from '../components/notebook/styles/StarterPackOffer'
import { newNoteWindow, preloadNewNoteWindow, pressToolbar } from './__tests__/toolbarDoors'

preloadNewNoteWindow()

const EMPTY = contractBody('journal-styles.list.empty')           // built-ins only: the member has no styles
beforeAll(async () => { await import('../components/notebook/styles/StyleSurfaces') })
const T = { timeout: 20000 }
vi.setConfig({ testTimeout: 40000 })   // role queries over the whole Notebook are slow in jsdom; a wait, not a budget

const T3A = { prefs: {} }
beforeEach(() => {
  T3A.prefs = {}
  vi.clearAllMocks()
  setCurrentAccountId('acct-A')
  Element.prototype.scrollIntoView = vi.fn()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    const ok = (body) => ({ ok: true, status: 200, json: async () => body })
    if (u === '/api/j2/journal-styles') return ok(EMPTY)
    if (u.startsWith('/api/j2/note-folders')) return ok({ folders: [] })
    if (u === '/api/j2/note-templates') return ok({ templates: [] })
    if (u.includes('mapping-offer')) return ok({ offer: null })
    if (u === '/api/auth/preferences') return ok(T3A.prefs)
    return ok({})                                                   // anything else: nothing answered yet
  })
  latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_starter_packs_enabled: true })
})
afterEach(() => { setCurrentAccountId(null); __resetNotebookFlags() })

const offers = () => screen.queryAllByRole('region', { name: OFFER_TITLE })

describe('Tier 3a fix round 1 (review I3): after the first run, it is the ONE place that asks', () => {
  it('a member who has SEEN the first run (skipped it) gets no "How do you trade?" card by itself, on the page or in the New note window', async () => {
    T3A.prefs = { notebook_tips: JSON.stringify({ v: 1, seen: ['first-run', 'first-run-skipped'] }) }
    render(<MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>)
    await screen.findByText('No notes yet', {}, T)
    const dialog = await newNoteWindow()
    await within(dialog).findByRole('group', { name: 'Note types' }, T)
    await settle()
    await settle()
    expect(offers()).toHaveLength(0)
  })
})
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)) })

describe('the empty notebook shows ONE How do you trade? (P5-T10-R2)', () => {
  it('the page alone asks nothing: one line, and the ways to begin', async () => {
    render(<MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>)
    await screen.findByText('No notes yet', {}, T)
    await settle()
    expect(offers()).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Choose a template' })).toBeInTheDocument()
  })

  it('with the New note window open: one card, in the window, above the note types', async () => {
    render(<MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>)
    const dialog = await newNoteWindow()
    await waitFor(() => expect(offers().length).toBeGreaterThan(0), T)
    await settle()
    expect(offers()).toHaveLength(1)
    expect(dialog.contains(offers()[0])).toBe(true)
    const kinds = within(dialog).getByRole('group', { name: 'Note types' })
    expect(offers()[0].compareDocumentPosition(kinds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // Item 9: the Template library tour's step 1 waits for this door, and moves on when it is a NEW element
  // (b4Styles.emptyNotebook.test.jsx). So the page holds ONE library door at most: the window's.
  it('one Template library door, and only while the New note window is open', async () => {
    __resetNotebookFlags()                                                  // the latch is first-wins
    latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_starter_packs_enabled: true,
      notebook_template_gallery_enabled: true })
    render(<MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>)
    await screen.findByText('No notes yet', {}, T)
    const doors = () => [...document.querySelectorAll('[data-tour="template-gallery-door"]')]
    expect(doors()).toHaveLength(0)
    const dialog = await newNoteWindow()
    await waitFor(() => expect(doors()).toHaveLength(1), T)
    expect(dialog.contains(doors()[0])).toBe(true)
  })

  it('with the Styles manager open over it: one card, in the manager', async () => {
    render(<MemoryRouter initialEntries={['/journal?view=all']}><NotebookTab /></MemoryRouter>)
    await screen.findByText('No notes yet', {}, T)
    pressToolbar('Manage templates')   // S11: in the ⋯ menu (its trigger carries the styles-button anchor)
    const manager = await screen.findByRole('dialog', { name: 'Manage templates' }, T)
    await waitFor(() => expect(offers().some((o) => manager.contains(o))).toBe(true), T)
    await settle()
    expect(offers()).toHaveLength(1)
  })
})

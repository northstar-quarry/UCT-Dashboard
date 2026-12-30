import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { MQ } from '../../../../styles/breakpoints'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'
import { choiceButton, choices, choose } from '../../lib/testing/card.testkit'
import { aiButton, noteOption, noteOptions, openAi, optionGroups, optionsButton } from '../../lib/testing/note.testkit'

// The open note's top row and its options on a PHONE, through a REAL NoteEditorPage. The row is AI, Share and "…" at every
// width (the way back is the tab's own round button on a phone); everything else is a row of "…", in the same groups and the
// same order as on a computer. A phone's options have one row more, "Trade journal tools", because the Journal's own header
// folds away over an open note there.
//
// ⛔ WHAT THIS FILE CAN SAY. jsdom applies no stylesheet, so "not displayed on a phone" is a CSS fact
// (NoteEditorPage.calmToolbar.test.jsx, NoteEditorPage.phoneHeaderRow.test.jsx). Here:
//   1. the phone's row is there ONLY when the options were opened on a phone (the query is read at the click);
//   2. each row does what it says: Find and Outline open theirs and close the options;
//   3. focus comes back to a control that is on screen, never <body>.

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const H = (t) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] })
let NOTE
const baseNote = () => ({
  id: 'n1', title: 'Swing plan', subtitle: '', folderId: null, ticker: null, tags: [],
  heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z', isFavorite: false, locked: false,
  bodyJson: { type: 'doc', content: [H('Setup'), P('First body line.')] },
})
const AUTH = { user: { id: 'u1' }, isPaid: true }
const updateMock = vi.fn()
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: updateMock, refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => AUTH }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({
  default: () => ({ folders: [{ id: 'f1', name: 'Swing ideas' }, { id: 'f2', name: 'Earnings' }] }),
}))
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  return { default: React.forwardRef(() => null) }
})

// A controllable matchMedia: `phone` decides whether MQ.phone matches, and a change can be
// dispatched to the listeners (a rotated phone).
let phone = false
const mqListeners = new Set()
let realMatchMedia
function installMatchMedia() {
  realMatchMedia = window.matchMedia
  window.matchMedia = vi.fn((query) => ({
    get matches() { return phone && query === MQ.phone },
    media: query,
    onchange: null,
    addEventListener: (_t, fn) => { if (query === MQ.phone) mqListeners.add(fn) },
    removeEventListener: (_t, fn) => { mqListeners.delete(fn) },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

beforeEach(() => {
  NOTE = baseNote()
  phone = false
  mqListeners.clear()
  installMatchMedia()
  __resetNotebookFlags()
  latchNotebookFlags({ notebook_writing_help_enabled: true })
  updateMock.mockReset()
  updateMock.mockImplementation(async (patch) => ({ ...NOTE, ...patch, updatedAt: '2026-01-03T00:00:00Z' }))
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})
afterEach(() => {
  window.matchMedia = realMatchMedia
  __resetNotebookFlags()
  vi.clearAllMocks()
})

async function renderEditor() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
  await waitFor(() => {
    if (!document.querySelector('.ProseMirror')?.editor) throw new Error('editor not mounted')
  })
}
const header = () => document.querySelector('header')
const options = () => optionsButton()
const turn = (matches) => { phone = matches; act(() => { for (const fn of [...mqListeners]) fn({ matches }) }) }

const THIS_NOTE = ['Add to favorites', 'Duplicate note', 'Make this a thesis']
const TOOLS = ['Find in note', 'Outline', 'Version history']
// The row's keys ("Ctrl+F") are not part of its name; `optionGroups` reads them on a computer.
const named = (rows) => rows.map((r) => r.replace(/^Find in note.*$/, 'Find in note'))

describe('opened on a DESKTOP', () => {
  it('the three groups, focus on the first row, and no row that only a phone needs', async () => {
    await renderEditor()
    options().focus()
    const groups = optionGroups()
    expect(groups.map((g) => g.name)).toEqual(['This note', 'Share and export', 'Tools'])
    expect(groups[0].rows).toEqual(THIS_NOTE)
    expect(named(groups[2].rows)).toEqual(TOOLS)
    expect(document.activeElement).toHaveAccessibleName('Add to favorites')
  })

  it('and the header carries AI, Share and "…", never Find, Outline or the folder', async () => {
    await renderEditor()
    const h = within(header())
    expect(aiButton(h)).toBeTruthy()
    expect(optionsButton(h)).toBeTruthy()
    for (const name of ['Find in note', 'Outline', 'Writing help', 'Add to favorites']) expect(h.queryByRole('button', { name }), name).toBeNull()
    // The folder is on the line under the title.
    expect(h.queryByRole('button', { name: /^Folder/ })).toBeNull()
    expect(choiceButton('Folder').closest('[data-note-details-line]')).not.toBeNull()
  })
})

describe('opened on a PHONE', () => {
  beforeEach(() => { phone = true })

  it('the same groups and rows, "Trade journal tools" last among the tools, Move to Trash last of all', async () => {
    await renderEditor()
    options().focus()
    const groups = optionGroups()
    expect(groups.map((g) => g.name)).toEqual(['This note', 'Share and export', 'Tools'])
    expect(groups[0].rows).toEqual(THIS_NOTE)
    expect(groups[2].rows).toEqual([...TOOLS, 'Trade journal tools'])
    expect(document.activeElement).toHaveAccessibleName('Add to favorites')
    expect(within(noteOptions()).getAllByRole('button').at(-1)).toHaveAccessibleName('Move to Trash')
  })

  it('AI: the same button, a sheet from below; closing hands focus back to it', async () => {
    await renderEditor()
    const win = await openAi('Ask this note')
    fireEvent.click(within(win).getByRole('button', { name: 'Close AI' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI' })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(aiButton()))
  })

  it('Find: opens the find bar (the same as Ctrl+F) and closes the options', async () => {
    await renderEditor()
    fireEvent.click(noteOption('Find in note'))
    expect(await screen.findByRole('search', { name: 'Find in note' })).toBeTruthy()
    expect(options()).toHaveAttribute('aria-expanded', 'false')
  })

  it('Outline: opens the outline and closes the options; closing the outline hands focus back to the "…"', async () => {
    await renderEditor()
    const item = noteOption('Outline')
    fireEvent.click(item)
    expect(await screen.findByRole('navigation', { name: /outline/i })).toBeTruthy()
    expect(item).toHaveAttribute('aria-expanded', 'true')
    expect(options()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Close outline' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: /outline/i })).toBeNull())
    // The row is hidden with the options; the button that stays on screen takes focus, never <body>.
    expect(document.activeElement).toBe(options())
  })

  it('Version history: closes the options, and closing the history hands focus back to the "…"', async () => {
    await renderEditor()
    fireEvent.click(noteOption('Version history'))
    const win = await screen.findByRole('dialog', { name: /history/i })
    expect(options()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(within(win).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /history/i })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(options()))
  })

  it('writing help is a part of the AI window here too, and no row of the options', async () => {
    await renderEditor()
    const win = await openAi('Writing help')
    expect(within(win).getByRole('tab', { name: 'Writing help' })).toHaveAttribute('aria-selected', 'true')
    expect(aiButton().closest('[data-tour="writing-help"]')).not.toBeNull()
    fireEvent.click(within(win).getByRole('button', { name: 'Close AI' }))
    expect(within(noteOptions()).queryByRole('button', { name: /writing help|ask/i })).toBeNull()
  })

  it('the folder (under the title) moves the note, and is the only folder control', async () => {
    await renderEditor()
    expect(choices('Folder')).toEqual(['Unfiled', 'Swing ideas', 'Earnings'])
    choose('Folder', 'Earnings')
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1))
    expect(updateMock.mock.calls[0][0]).toEqual({ folderId: 'f2' })
    expect(within(noteOptions()).queryByRole('button', { name: /folder/i })).toBeNull()
  })

  it('a LOCKED note: the AI window has the two ways to ask and no writing help', async () => {
    NOTE = { ...baseNote(), locked: true }
    await renderEditor()
    const win = await openAi('Ask this note')
    expect(within(win).getAllByRole('tab').map((el) => el.textContent)).toEqual(['Ask this note', 'Ask all notes'])
  })

  it('widening past 640 while open takes the phone\'s row out (a rotated phone), and narrowing brings it back', async () => {
    await renderEditor()
    const row = () => within(noteOptions()).queryByRole('button', { name: 'Trade journal tools' })
    expect(row()).not.toBeNull()
    turn(false)
    expect(row()).toBeNull()
    turn(true)
    expect(row()).not.toBeNull()
  })
})

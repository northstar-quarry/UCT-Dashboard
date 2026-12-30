import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { widgetPaletteLoaders, widgetPaletteModule } from './EditorToolSlots'
import { MQ } from '../../../../styles/breakpoints'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'
import { pressFormat } from '../../lib/testing/note.testkit'

// Putting something into a note on a PHONE. One button does it, "Insert", which stands at the end of the sliding format bar
// (NoteEditorPage.phoneToolbarCss.test.js) and opens the ONE panel of everything a note can hold (WidgetPalette.jsx), the same
// as on a computer. The picture and the camera are tools of the bar as well, and a file is a row of "Aa".
//
// Through a REAL NoteEditorPage: Insert opens the panel and says whether it is open; each file door presses ITS OWN input;
// and before the panel's code is here its frame holds the focus and gives it back.

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
let NOTE
const baseNote = () => ({
  id: 'n1', title: 'Swing plan', subtitle: '', folderId: null, ticker: null, tags: [],
  heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z', isFavorite: false, locked: false,
  bodyJson: { type: 'doc', content: [P('First body line.')] },
})
const AUTH = { user: { id: 'u1' }, isPaid: true }
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => AUTH }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  return { default: React.forwardRef(() => null) }
})

let phone = false
let touch = false
let realMatchMedia
function installMatchMedia() {
  realMatchMedia = window.matchMedia
  window.matchMedia = vi.fn((query) => ({
    get matches() { return (phone && query === MQ.phone) || (touch && (query === MQ.tabletDown || query === '(pointer: coarse)')) },
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

beforeEach(() => {
  NOTE = baseNote()
  phone = false
  touch = false
  installMatchMedia()
  __resetNotebookFlags()
  latchNotebookFlags({})
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})
afterEach(() => {
  window.matchMedia = realMatchMedia
  __resetNotebookFlags()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function mountEditor() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
  await waitFor(() => {
    if (!document.querySelector('.ProseMirror')?.editor) throw new Error('editor not mounted')
  })
}
const toolbar = () => screen.getByRole('toolbar', { name: 'Editor toolbar' })
const insertBtn = () => within(toolbar()).getByRole('button', { name: 'Insert' })
const PANEL = { name: 'Insert into this note' }

describe('Insert on a phone', () => {
  it('is one button that says whether it is open, and opens the one panel of everything; its × closes it and gives the focus back', async () => {
    phone = true
    touch = true
    await mountEditor()
    expect(insertBtn()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(insertBtn())
    const list = await screen.findByRole('listbox', { name: 'What to insert' })
    expect(insertBtn()).toHaveAttribute('aria-expanded', 'true')
    const names = within(list).getAllByRole('option').map((o) => o.textContent)
    for (const what of ['Image', 'Attach a file', 'Scan a page', 'Chart']) expect(names.some((n) => n.startsWith(what)), what).toBe(true)
    fireEvent.click(within(screen.getByRole('dialog', PANEL)).getByRole('button', { name: 'Close insert panel' }))
    expect(screen.queryByRole('dialog', PANEL)).toBeNull()
    expect(insertBtn()).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(document.activeElement).toBe(insertBtn()))
  }, 60000)

  it('each file door presses ITS OWN input (picture -> a gallery input, camera -> a capture input, file -> the attach input)', async () => {
    phone = true
    await mountEditor()
    const clicked = []
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      clicked.push({ accept: this.accept || '', capture: this.getAttribute('capture') })
    })
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'Insert image' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'Scan a document with the camera' }))
    pressFormat('Attach a file')

    expect(clicked).toHaveLength(3)
    expect(clicked[0].capture, 'the picture door is the gallery, not the camera').toBeNull()
    expect(clicked[1].capture, 'the scan door opens the camera').not.toBeNull()
    // three DIFFERENT inputs, not one door three times
    expect(new Set(clicked.map((c) => `${c.accept}|${c.capture}`)).size).toBe(3)
  }, 60000)

  it('the same three doors are in the panel, on the same inputs', async () => {
    phone = true
    touch = true
    await mountEditor()
    const clicked = []
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      clicked.push({ accept: this.accept || '', capture: this.getAttribute('capture') })
    })
    for (const what of ['Image', 'Scan a page', 'Attach a file']) {
      fireEvent.click(insertBtn())
      const list = await screen.findByRole('listbox', { name: 'What to insert' })
      const before = clicked.length
      fireEvent.click(within(list).getAllByRole('option').find((o) => o.textContent.startsWith(what)))
      await waitFor(() => expect(clicked, what).toHaveLength(before + 1))
      expect(screen.queryByRole('dialog', PANEL), `${what}: the panel closes`).toBeNull()
    }
    expect(clicked[0].capture).toBeNull()
    expect(clicked[1].capture).not.toBeNull()
    expect(new Set(clicked.map((c) => `${c.accept}|${c.capture}`)).size).toBe(3)
  }, 60000)

  // Follow-up B fix round 2: a cold press. Until the panel's code is here its frame must hold the focus, so nothing typed
  // reaches the note, and its Close (and Escape) must hand it back to Insert.
  it('before the panel is here its frame holds focus; Close and Escape return it to Insert', async () => {
    phone = true
    touch = true
    // A fetch an earlier test started would land after a reset and draw the real panel: let it land first.
    await act(async () => { await widgetPaletteModule.warm() })
    const realLoad = widgetPaletteLoaders.palette
    widgetPaletteLoaders.palette = () => new Promise(() => {})
    widgetPaletteModule.resetForTests()
    try {
      await mountEditor()
      const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })
      for (const how of ['close', 'escape']) {
        insertBtn().focus()
        fireEvent.click(insertBtn())
        await settle()
        const frame = document.querySelector('[data-palette-stand-in]')
        expect(frame, 'the frame is drawn').not.toBeNull()
        expect(frame).toHaveAttribute('aria-label', PANEL.name)
        expect(frame.contains(document.activeElement), `${how}: focus inside the frame`).toBe(true)
        if (how === 'close') fireEvent.click(within(frame).getByRole('button', { name: 'Close insert panel' }))
        else fireEvent.keyDown(document.activeElement, { key: 'Escape' })
        await settle()
        expect(document.querySelector('[data-palette-stand-in]')).toBeNull()
        expect(document.activeElement, `${how}: focus back on Insert`).toBe(insertBtn())
      }
    } finally {
      widgetPaletteLoaders.palette = realLoad
      widgetPaletteModule.resetForTests()
    }
  }, 60000)

  it('CONTROL: a computer has the same button and the same panel', async () => {
    await mountEditor()
    fireEvent.click(insertBtn())
    const list = await screen.findByRole('listbox', { name: 'What to insert' })
    const names = within(list).getAllByRole('option').map((o) => o.textContent)
    expect(names.some((n) => n.startsWith('Chart'))).toBe(true)
    expect(names.some((n) => n.startsWith('Scan a page')), 'no camera row without a finger').toBe(false)
  }, 60000)
})

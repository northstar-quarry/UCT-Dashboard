// The gold ring round the title, the subtitle and the body is for whoever moves by keyboard. A browser calls every focus of an
// editable text "focus-visible", a click too, so the page marks the one the Tab key brought (`data-tabbed`) and the stylesheet
// draws the ring only there.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

const NOTE = {
  id: 'n1', title: 'Original Title', subtitle: 'Its second line', folderId: null, ticker: null, tags: [], heroImageUrl: null,
  updatedAt: '2026-01-01T00:00:00Z', isFavorite: false,
  bodyJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }] },
}
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(), setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))

const realFetch = globalThis.fetch
beforeEach(async () => {
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
})
afterEach(() => { globalThis.fetch = realFetch })

/** [the thing that takes the focus, the thing that carries the mark] */
const PLACES = {
  title: () => { const el = screen.getByPlaceholderText('Title'); return [el, el] },
  subtitle: () => { const el = screen.getByDisplayValue('Its second line'); return [el, el] },
  body: () => [document.querySelector('.ProseMirror'), document.querySelector('[data-tour="note-body"]')],
}

describe.each(Object.keys(PLACES))('the %s', (place) => {
  it('is marked when the Tab key brought the caret there, until the caret leaves', () => {
    const [el, marked] = PLACES[place]()
    fireEvent.focus(el)
    fireEvent.keyUp(el, { key: 'Tab' })
    expect(marked).toHaveAttribute('data-tabbed')
    fireEvent.blur(el)
    expect(marked).not.toHaveAttribute('data-tabbed')
  })

  it('is not marked by a click, nor by what is typed after it', () => {
    const [el, marked] = PLACES[place]()
    fireEvent.focus(el)
    expect(marked).not.toHaveAttribute('data-tabbed')
    fireEvent.keyDown(el, { key: 'a' })
    fireEvent.keyUp(el, { key: 'a' })
    expect(marked).not.toHaveAttribute('data-tabbed')
  })
})

describe('the stylesheet', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteEditorPage.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const body = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel.includes(selector)).map(([, , rule]) => rule).join(' ')

  it('draws no gold where the mark is missing', () => {
    for (const s of ['.titleInput:not([data-tabbed]):focus-visible', '.subtitleInput:not([data-tabbed]):focus-visible']) expect(body(s), s).toMatch(/outline-color:\s*transparent/)
    expect(body("[data-tour='note-body']:not([data-tabbed]) .proseEditor:focus-visible")).toMatch(/border-color:\s*transparent/)
  })
})

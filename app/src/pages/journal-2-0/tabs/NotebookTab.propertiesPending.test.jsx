import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

/**
 * An empty property list is not an answer until its read has landed. Seen live 2026-12-25 on an iPhone profile: the board
 * said "this notebook has none yet" while the list was on its way, though the built-in properties always exist; and a
 * saved timeline laid out by "Review date" mounted over the empty list and fell back to its default.
 * The three views are REAL here: what they say over an empty list is the thing under test.
 */
vi.mock('../hooks/useJ2Notes', () => ({
  default: () => ({
    notes: [{ id: 'n1', title: 'A', tags: [], properties: {} }], isLoading: false, error: null, refresh: vi.fn(),
    mutate: vi.fn(), total: 1, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
  }),
}))
vi.mock('../components/notebook/FolderSidebar', () => ({ default: () => <div data-testid="folder-sidebar" /> }))
vi.mock('../components/notebook/NoteEditorPage', () => ({ default: () => <div data-testid="note-editor" /> }))
vi.mock('../components/notebook/import/ImportWizard', () => ({ default: () => null }))
vi.mock('../components/connectors/NoteConnectorsTrustStrip', () => ({ default: () => null }))

import NotebookTab from './NotebookTab'
import { chooseSavedView } from './__tests__/toolbarDoors'
import { choiceBtn, chosen } from './__tests__/menuDoors'

const DEFS = [
  { id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'builtin', options: [{ id: 'o1', label: 'Watching' }] },
  { id: 'builtin:review_date', name: 'Review date', type: 'date', source: 'builtin' },
]
const SAVED = { id: 'v1', name: 'Reviews by quarter', viewType: 'timeline',
  spec: { timeline: { timeBy: 'builtin:review_date', zoom: 'quarter', groupBy: 'tag' } } }
// The views are lazy: with their code already here, what is on screen while the list is out is the tab's answer, never a
// chunk still on its way (without this three of these passed with the guard removed).
beforeAll(() => Promise.all([
  import('../components/notebook/NoteBoardView'), import('../components/notebook/NoteCalendarView'),
  import('../components/notebook/NoteTimelineView'),
]))
const settle = () => act(async () => { await new Promise((r) => { setTimeout(r, 250) }) })

let answer
beforeEach(() => {
  const defs = new Promise((resolve) => { answer = resolve })
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.startsWith('/api/j2/property-defs')) return defs
    if (u.startsWith('/api/j2/saved-views')) return { ok: true, json: async () => ({ savedViews: [SAVED] }) }
    return { ok: true, json: async () => ({}) }
  })
})
const land = () => answer({ ok: true, json: async () => ({ propertyDefs: DEFS }) })
const fail = () => answer({ ok: false, status: 500, json: async () => ({}) })
const open = (entry) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[entry]}><NotebookTab /></MemoryRouter>
  </SWRConfig>,
)

describe('a view that draws from the property list waits for that list', () => {
  it.each([['board', 'Thesis status'], ['calendar', 'Review date']])('the %s never says "none yet" before the list has landed', async (mode, name) => {
    open(`/journal?view=${mode}`)
    await settle()
    expect(screen.getByRole('status', { name: `Loading ${mode}` })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/has\s+none yet/)
    land()
    expect(await screen.findByText(name)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/has\s+none yet/)
  })

  it.each(['board', 'calendar'])('the %s says the list did not load, not that there is none', async (mode) => {
    open(`/journal?view=${mode}`)
    fail()
    expect(await screen.findByText(`The ${mode} needs your note properties, and they did not load.`)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/has\s+none yet/)
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })

  it('a saved timeline laid out by a property keeps that property when the list lands late', async () => {
    open('/journal?view=all')
    await chooseSavedView('Reviews by quarter')
    await settle()
    land()
    await waitFor(() => expect(choiceBtn('Place notes by')).toBeInTheDocument())
    expect(chosen('Place notes by')).toBe('Review date')
  })
})

import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { noteOption, noteOptions, formatRows } from '../../lib/testing/note.testkit'

// A video note whose YouTube id resolves to a Desk library session — the
// editor should wrap the note column with the Desk theater's watch rails.
const NOTE = {
  id: 'n1', title: 'Workshop — Notes', subtitle: '', folderId: null,
  ticker: null, tags: [],
  heroImageUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
  bodyJson: { type: 'doc', content: [] },
}

vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
// NoteEditorPage reads useAuth (admin-only Share button) — these tests
// render it outside the app shell, so stub the provider read.
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../../../../hooks/useDeskVideoByYoutube', () => ({
  useDeskVideoByYoutube: () => ({
    loading: false,
    video: { id: 7, title: 'Workshop with ChartMaster', youtube_id: 'abcdefghijk' },
  }),
}))
vi.mock('../../../../hooks/useVideoInsights', () => ({
  useVideoInsights: () => ({
    loading: false,
    chapters: [{ t: 0, title: 'Opening context' }],
    tickerMoments: [{ t: 61, ticker: 'GH' }],
    hasTranscript: true,
    headline: 'Sector rotation is the play',
    summary: ['Buy pullbacks into support'],
    setups: [{ setup: 'Bull Flag' }],
    posterUrl: '/api/education/videos/7/poster',
  }),
}))
vi.mock('../../../../components/TickerPopup', () => ({
  default: ({ children }) => <button type="button">{children}</button>,
}))
vi.mock('../../../../components/RsBadge', () => ({ default: () => null }))

beforeEach(() => {
  window.YT = { Player: class { constructor() { this.seekTo = vi.fn(); this.playVideo = vi.fn(); this.destroy = vi.fn() } } }
})
afterEach(() => { delete window.YT; vi.clearAllMocks() })

describe('NoteEditorPage watch rails', () => {
  it('wraps a Desk-session video note with chapters/recap/takeaways rails + transcript', async () => {
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
    // Left rail
    expect(screen.getByText('Chapters')).toBeInTheDocument()
    expect(screen.getByText('Opening context')).toBeInTheDocument()
    expect(screen.getByText('Setups covered')).toBeInTheDocument()
    expect(screen.getByText('Session recap')).toBeInTheDocument()
    // Right rail
    expect(screen.getByText('Key takeaways')).toBeInTheDocument()
    expect(screen.getByText('Tickers covered')).toBeInTheDocument()
    // Transcript search pill under the hero (it loads after the note)
    expect(await screen.findByText('Search transcript', {}, { timeout: 5000 })).toBeInTheDocument()
  })
})

// Owner ask (chart-parity round): "a box or a row up at the top with the
// font, the print, and PNG stuff." The formatting cluster and the exports
// existed but were split across one crowded header line — this pins the
// dedicated toolbar ROW that groups them, discoverable as one surface.
describe('NoteEditorPage editor toolbar row', () => {
  // ⛔ MOVED ON PURPOSE (wave 10 lane K2, design finding D-3): this rail pinned PNG and Print
  // INSIDE the toolbar row. D-3 measured five rows of controls above the title at 1200 px; the
  // file doors (picture, Print, Export) now sit in the note's "…", so the formatting row fits one
  // line. What the owner asked for -- the font and the file doors one press from the top of the
  // note -- is what this now pins, by name.
  it('the bar is the formatting cluster, the font one press away in "Aa"; the file doors are in the note\'s options (K2)', async () => {
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
    const row = await screen.findByRole('toolbar', { name: 'Editor toolbar' })
    const q = within(row)
    expect(q.getByRole('button', { name: 'Bold' })).toBeInTheDocument()
    expect(q.getByText('H1')).toBeInTheDocument()
    const words = formatRows().map((el) => el.textContent.trim())
    expect(words).toContain('Font')
    expect(words).toContain('Size')
    expect(q.queryByTitle(/PNG|Print/)).toBeNull()
    fireEvent.click(noteOption('Export'))
    // The formats are the options' second view, drawn from a chunk fetched on idle (or at the press).
    const exportMenu = within(await within(noteOptions()).findByRole('menu', { name: 'Export this note as' }))
    expect(exportMenu.getByRole('menuitem', { name: 'Picture (PNG)' })).toBeInTheDocument()
    expect(exportMenu.getByRole('menuitem', { name: 'Print or PDF' })).toBeInTheDocument()
  })

  /**
   * ⛔⛔ EVERY TOOL BUTTON NEEDS AN ACCESSIBLE NAME — `ToolButton` sets
   * `aria-label={title}`, so a button with no `title` has NO accessible name
   * at all when its visible content is an `aria-hidden` drawing.
   * Competitive audit finding UX #7, 2026-09-22.
   */
  it('every tool that is a drawing has a name', async () => {
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
    const row = await screen.findByRole('toolbar', { name: 'Editor toolbar' })
    const drawings = [...row.querySelectorAll('button')].filter((b) => b.querySelector('svg') && !b.textContent.trim())
    expect(drawings.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Undo', 'Redo', 'Bold', 'Italic', 'Bulleted list', 'Numbered list', 'Checklist', 'Insert link', 'Insert image', 'Scan a document with the camera',
    ])
  })

  /**
   * ⛔⛔ FIND HAD NO VISIBLE ENTRY POINT — Cmd/Ctrl+F was the only door.
   * Competitive audit finding UX #5, 2026-09-22.
   */
  // S10 (audit 2026-11-05, M4): Find left the header for the note's options; it is still a labelled,
  // visible button one press away (the door this rail exists for), never Ctrl+F alone.
  it('a visible Find button opens NoteFindBar, the same as Ctrl+F', async () => {
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
    expect(screen.queryByRole('search', { name: 'Find in note' })).toBeNull()
    await screen.findByRole('toolbar', { name: 'Editor toolbar' })
    fireEvent.click(noteOption('Find in note'))
    // Go-live wave 1, fix round 1: the find bar is a lazy chunk (warmed when idle), so its first open can land a tick
    // after the click, like the palette below.
    expect(await screen.findByRole('search', { name: 'Find in note' })).toBeInTheDocument()
  })
})

describe('NoteEditorPage widget palette', () => {
  it('the toolbar row opens the insert palette; closing it works', async () => {
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    const { fireEvent } = await import('@testing-library/react')
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
    const row = await screen.findByRole('toolbar', { name: 'Editor toolbar' })
    expect(screen.queryByRole('dialog', { name: 'Insert into this note' })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Insert' }))
    // F3 (R45 fallback): the palette is its own chunk. Follow-up B fix round 1: held (EditorToolSlots.jsx); on a cold
    // press a frame of the same name holds focus until the palette lands, so wait for the palette's own content.
    const panel = await waitFor(() => {
      const p = screen.getByRole('dialog', { name: 'Insert into this note' })
      expect(within(p).getByText('Chart')).toBeInTheDocument()
      return p
    })
    fireEvent.click(within(panel).getByLabelText('Close insert panel'))
    expect(screen.queryByRole('dialog', { name: 'Insert into this note' })).toBeNull()
  })
})

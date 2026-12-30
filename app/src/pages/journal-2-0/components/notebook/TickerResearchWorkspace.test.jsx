import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

let hookResult
const useTickerResearchSpy = vi.fn(() => hookResult)
vi.mock('../../hooks/useTickerResearch', () => ({ default: (symbol) => useTickerResearchSpy(symbol) }))

const createNoteViaApi = vi.fn()
const createNoteFromTemplateViaApi = vi.fn()
vi.mock('../../lib/noteCreation', () => ({
  createNoteViaApi: (...a) => createNoteViaApi(...a),
  createNoteFromTemplateViaApi: (...a) => createNoteFromTemplateViaApi(...a),
}))

// Wave J: this workspace's document rows open DocumentPreviewSheet, which now
// renders PdfDocumentViewer (real pdfjs-dist -- Worker/Canvas2D/ReadableStream,
// none of which jsdom implements). Mocked here exactly as
// DocumentPreviewSheet.test.jsx and NoteEditorPage.*.test.jsx already do, so
// this file's own concern (does a READY row open the preview at all) stays
// isolated from PDF rendering, which is live-browser-verified instead.
vi.mock('./PdfDocumentViewer', () => ({ default: () => <div data-testid="pdf-viewer-stub" /> }))

import TickerResearchWorkspace from './TickerResearchWorkspace'

const EMPTY_SUMMARY = {
  identity: { symbol: 'NVDA', entityId: null, displayName: null, symbols: ['NVDA'] },
  notes: [], activeTheses: [], pastTheses: [], facts: [], documents: [],
  tradeSummary: { openPositions: 0, closedTrades: 0 },
}

function renderWorkspace(props = {}) {
  return render(
    <MemoryRouter>
      <TickerResearchWorkspace symbol="NVDA" {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  hookResult = { summary: EMPTY_SUMMARY, isLoading: false, error: null, refresh: vi.fn() }
  useTickerResearchSpy.mockClear()
  createNoteViaApi.mockReset().mockResolvedValue({ id: 'new1' })
  createNoteFromTemplateViaApi.mockReset().mockResolvedValue({ id: 'new2' })
})

describe('TickerResearchWorkspace', () => {
  it('shows a Skeleton loading state (not bare text) before the summary resolves', () => {
    hookResult = { summary: null, isLoading: true, error: null, refresh: vi.fn() }
    renderWorkspace()
    expect(screen.getByRole('status')).toHaveAccessibleName('Loading…')
  })

  it('the loading skeleton disappears once the summary resolves', () => {
    renderWorkspace()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the honest empty state for a security with zero research', () => {
    renderWorkspace()
    const card = document.querySelector('[data-research-page] p')
    expect(card).toHaveTextContent('Nothing about NVDA yet. Write a note and it shows here.')
    fireEvent.click(within(card).getByRole('button', { name: 'Write a note' }))
    expect(createNoteViaApi).toHaveBeenCalledWith({ ticker: 'NVDA' })
  })

  it('while it loads, and when it failed, the page keeps its name, its way back and its buttons', () => {
    const refresh = vi.fn()
    hookResult = { summary: null, isLoading: false, error: Object.assign(new Error('x'), { status: 500 }), refresh }
    renderWorkspace()
    expect(screen.getByRole('heading', { name: 'NVDA' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to Notebook' })).toHaveAttribute('href', '/journal/notebook')
    expect(screen.getByRole('button', { name: 'New note' })).toBeEnabled()
    expect(screen.getByText(/Couldn't load your research on NVDA/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/500/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('an action that failed says so with a way to put the message away', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    createNoteViaApi.mockRejectedValue(new Error('boom'))
    renderWorkspace()
    fireEvent.click(screen.getByRole('button', { name: 'New note' }))
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent("Couldn't create that note. Nothing was saved")
    fireEvent.click(within(said).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
    err.mockRestore()
  })

  it('shows the company name when the entity resolves one', () => {
    hookResult = {
      summary: { ...EMPTY_SUMMARY, identity: { ...EMPTY_SUMMARY.identity, displayName: 'NVIDIA Corporation' } },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    renderWorkspace()
    expect(screen.getByText('NVIDIA Corporation')).toBeTruthy()
  })

  it('renders active theses, notes, facts, and trade summary when present', () => {
    hookResult = {
      summary: {
        identity: { symbol: 'NVDA', entityId: 'e1', displayName: null, symbols: ['NVDA'] },
        notes: [{ id: 'n1', title: 'NVDA research note', updatedAt: '2026-09-01T00:00:00Z', propertiesJson: {} }],
        activeTheses: [{ id: 't1', title: 'NVDA Thesis', updatedAt: '2026-09-01T00:00:00Z', propertiesJson: { 'builtin:thesis_status': 'active' } }],
        pastTheses: [{ id: 't2', title: 'Old thesis', updatedAt: '2026-08-01T00:00:00Z', propertiesJson: { 'builtin:thesis_status': 'invalidated' } }],
        facts: [{ id: 'f1', noteId: 'n1', factLabel: 'Price', ticker: 'NVDA', value: 142.83, unit: 'usd_per_share', observedAt: '2026-09-01T00:00:00Z' }],
        documents: [{ id: 'd1', noteId: 'n1', attachmentUrl: '/api/j2/notes/attachments/u1/n1/file/abc.pdf', name: 'Investor Deck.pdf', status: 'ready', pageCount: 12, createdAt: '2026-09-01T00:00:00Z' }],
        tradeSummary: { openPositions: 1, closedTrades: 3 },
      },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    renderWorkspace()
    expect(screen.getByText('Active thesis')).toBeTruthy()
    expect(screen.getByText('NVDA Thesis')).toBeTruthy()
    expect(screen.getByText('NVDA research note')).toBeTruthy()
    expect(screen.getByText('Price')).toBeTruthy()
    expect(screen.getByText('$142.83')).toBeTruthy()
    expect(screen.getByText('Investor Deck.pdf')).toBeTruthy()
    expect(screen.getByText('12 pages')).toBeTruthy()
    expect(screen.getByText('1 open position')).toBeTruthy()
    expect(screen.getByText('3 closed trades')).toBeTruthy()
    // Past theses stay collapsed by default (checkpoint decision 35).
    expect(screen.queryByText('Old thesis')).toBeNull()
    fireEvent.click(screen.getByText(/Past theses/))
    expect(screen.getByText('Old thesis')).toBeTruthy()
  })

  it('New Note pre-fills the workspace symbol and opens the created note', async () => {
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    fireEvent.click(screen.getByRole('button', { name: /New note/ }))
    await waitFor(() => expect(createNoteViaApi).toHaveBeenCalledWith({ ticker: 'NVDA' }))
    expect(onOpenNote).toHaveBeenCalledWith({ id: 'new1' })
  })

  it('"New note" is the one main button; every other way to start is a row of "Add"', () => {
    renderWorkspace()
    expect(document.querySelectorAll('[data-research-page] header button').length).toBe(3)       // Ask, Add, New note
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    const menu = screen.getByRole('menu', { name: 'Add' })
    // With every capability off only the thesis is there; the others join as their gates open.
    expect(within(menu).getAllByRole('menuitem').map((r) => r.textContent.trim())).toEqual(['New thesis'])
  })

  it('New Thesis reuses the shared thesis template creation path, pre-filling the symbol', async () => {
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'New thesis' }))
    await waitFor(() => expect(createNoteFromTemplateViaApi).toHaveBeenCalledWith('thesis', { ticker: 'NVDA' }))
    expect(onOpenNote).toHaveBeenCalledWith({ id: 'new2' })
  })

  it('clicking a note row calls onOpenNote', () => {
    const onOpenNote = vi.fn()
    hookResult = {
      summary: { ...EMPTY_SUMMARY, notes: [{ id: 'n1', title: 'A note', updatedAt: '2026-09-01T00:00:00Z', propertiesJson: {} }] },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    renderWorkspace({ onOpenNote })
    fireEvent.click(screen.getByText('A note'))
    expect(onOpenNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }))
  })

  it('clicking a READY document row opens the preview sheet, not the note', () => {
    hookResult = {
      summary: {
        ...EMPTY_SUMMARY,
        documents: [{ id: 'd1', noteId: 'n1', attachmentUrl: '/api/j2/notes/attachments/u1/n1/file/abc.pdf', name: 'report.pdf', status: 'ready', pageCount: 3, createdAt: '2026-09-01T00:00:00Z' }],
      },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    fireEvent.click(screen.getByText('report.pdf'))
    expect(onOpenNote).not.toHaveBeenCalled()
    // Wave J: DocumentPreviewSheet no longer renders an <iframe title="...">;
    // it renders PdfDocumentViewer inside a Sheet whose dialog carries the
    // aria-label. Same assertion swap already applied in
    // NoteEditorPage.attachments.test.jsx and DocumentPreviewSheet.test.jsx.
    expect(screen.getByRole('dialog', { name: 'Preview of report.pdf' })).toBeTruthy()
  })

  it('a captured WEB page in the Documents list opens its note, never the PDF viewer', () => {
    // ⛔ Wave N §9: the research summary lists captured web pages too, and their
    // `attachmentUrl` is a `web:<sha256>` identity, not a file. `sourceKind` is
    // the server's `is_web_capture` answer (tests/test_document_list_kind.py).
    hookResult = {
      summary: {
        ...EMPTY_SUMMARY,
        documents: [{ id: 'dw', noteId: 'n7', attachmentUrl: 'web:3f2a', name: 'Reuters: NVDA margins', status: 'ready', pageCount: 1, createdAt: '2026-09-01T00:00:00Z', sourceKind: 'web' }],
      },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    fireEvent.click(screen.getByText('Reuters: NVDA margins'))
    expect(onOpenNote).toHaveBeenCalledWith({ id: 'n7' })
    expect(screen.queryByRole('dialog', { name: 'Preview of Reuters: NVDA margins' })).toBeNull()
    expect(screen.queryByTestId('pdf-viewer-stub')).toBeNull()
  })

  it('a PENDING document shows "Processing…" and clicking it opens the owning note instead', () => {
    hookResult = {
      summary: {
        ...EMPTY_SUMMARY,
        documents: [{ id: 'd1', noteId: 'n1', attachmentUrl: '/api/j2/notes/attachments/u1/n1/file/abc.pdf', name: 'report.pdf', status: 'pending', pageCount: null, createdAt: '2026-09-01T00:00:00Z' }],
      },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    expect(screen.getByText('Processing…')).toBeTruthy()
    fireEvent.click(screen.getByText('report.pdf'))
    expect(onOpenNote).toHaveBeenCalledWith({ id: 'n1' })
  })

  it('a FAILED document shows an honest status, never a fake page count', () => {
    hookResult = {
      summary: {
        ...EMPTY_SUMMARY,
        documents: [{ id: 'd1', noteId: 'n1', attachmentUrl: '/x.pdf', name: 'bad.pdf', status: 'processing_failed', pageCount: null, createdAt: '2026-09-01T00:00:00Z' }],
      },
      isLoading: false, error: null, refresh: vi.fn(),
    }
    renderWorkspace()
    expect(screen.getByText("Text couldn't be processed")).toBeTruthy()
    expect(screen.queryByText(/pages?$/)).toBeNull()
  })

  it('shows a back link to Notebook by default, hides it when embedded (Company Page bridge)', () => {
    const { rerender } = renderWorkspace()
    expect(screen.getByRole('link', { name: 'Back to Notebook' })).toBeTruthy()
    rerender(
      <MemoryRouter>
        <TickerResearchWorkspace symbol="NVDA" showBackLink={false} />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: 'Back to Notebook' })).toBeNull()
    expect(document.querySelector('[data-research-page]')).toHaveAttribute('data-embedded')
  })
})

describe('TickerResearchWorkspace — Ask citations', () => {
  function sseBody(events) {
    const enc = new TextEncoder()
    return new ReadableStream({
      start(c) {
        for (const ev of events) c.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`))
        c.close()
      },
    })
  }
  const SOURCE = {
    n: 1, type: 'note', label: 'NVDA thesis', citation: 'exact', snippet: 'margins',
    navigation: { kind: 'note', note_id: 'n1' }, location: {}, payload: {},
    stance: null, truncated: false,
  }

  it('clicking a citation opens the cited note (it used to be a dead click)', async () => {
    const onOpenNote = vi.fn()
    renderWorkspace({ onOpenNote })
    global.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({}),
      body: sseBody([
        { type: 'sources', scope: 'security', scopeLabel: 'NVDA research', sources: [SOURCE], coverageNotice: null },
        { type: 'final', answer: 'Margins fell [1].' },
      ]),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question about this research' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'margins?' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Source 1: NVDA thesis' }))
    expect(onOpenNote).toHaveBeenCalledWith({ id: 'n1' })
  })

  it('G-064: offers "Insert into a note…" in "This research"', async () => {
    const { __resetNotebookFlags, latchNotebookFlags } = await import('../../lib/offline/notebookFlags')
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_ask_insert_on: true })
    renderWorkspace()
    global.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({}),
      body: sseBody([
        { type: 'sources', scope: 'security', scopeLabel: 'NVDA research', sources: [SOURCE], coverageNotice: null },
        { type: 'final', answer: 'Margins fell [1].' },
      ]),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question about this research' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'margins?' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }))
    expect(await within(dialog).findByRole('button', { name: 'Insert into a note…' })).toBeInTheDocument()
    __resetNotebookFlags()
  })
})

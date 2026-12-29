// The Export dialog's format choice (wave 8, lane 8C, C4, ruling D-C4): one menu, with what the chosen format keeps
// in a sentence under it.
//
// ⛔ Copy is asserted as rendered text. ⛔ `fetch` is read from `fetch.mock.calls` OUTSIDE
// any mock callback. ExportDialog.test.jsx (the original door rails) stays as it was: the
// default is still Markdown, through the same URL, byte for byte.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ExportDialog from './ExportDialog'
import { EXPORT_FORMATS, notebookExportUrl, filenameFromDisposition } from './exportFormats'
import { featureCalls, telemetryBodies } from '../../../lib/testing/telemetryFetch'
import { choices, choose, chosen } from '../../../lib/testing/card.testkit'

let clicked
beforeEach(() => {
  clicked = []
  const realCreate = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
    const el = realCreate(tag, ...rest)
    if (tag === 'a') el.click = () => { clicked.push(el.download) }
    return el
  })
  global.URL.createObjectURL = vi.fn(() => 'blob:mock')
  global.URL.revokeObjectURL = vi.fn()
  global.fetch = vi.fn()
})
afterEach(() => { vi.restoreAllMocks() })

const ok = (disposition) => ({
  ok: true,
  status: 200,
  blob: async () => new Blob(['PK']),
  headers: { get: (n) => (n.toLowerCase() === 'content-disposition' ? disposition : null) },
})

describe('the format choice', () => {
  it('is one menu named "Format", four formats, Markdown chosen by default, and one Download', () => {
    render(<ExportDialog open onClose={() => {}} />)
    expect(chosen('Format')).toBe('Markdown')
    expect(choices('Format')).toEqual(['Markdown', 'Web page (HTML)', 'JSON', 'Word (.docx)'])
    expect(screen.getAllByRole('button', { name: /download/i })).toHaveLength(1)
  })

  it('says what the chosen format keeps, that one and no other', () => {
    render(<ExportDialog open onClose={() => {}} />)
    for (const f of EXPORT_FORMATS) {
      choose('Format', f.label)
      expect(EXPORT_FORMATS.filter((x) => screen.queryByText(x.keeps)).map((x) => x.id)).toEqual([f.id])
    }
  })

  it('the member-facing sentences, verbatim', () => {
    render(<ExportDialog open onClose={() => {}} />)
    expect(screen.getByText('One note as a PDF or a picture: open it, then Export in its options.')).toBeInTheDocument()
    expect(screen.getByText(/^Every note in one zip file, in your folders, with its pictures and files\./)).toBeInTheDocument()
    expect(EXPORT_FORMATS.map((f) => f.keeps)).toEqual([
      'Plain-text files with your folders, tags and attachments. Opens in Obsidian and any Markdown app, and imports back into UCT.',
      'Each note as a page that opens in any browser, offline, with its images, tables and formatting.',
      'Every note exactly as stored, with nothing left out. The format to bring your notes back into UCT with no loss.',
      'Each note as a Word document with its headings, lists, tables and images. Blocks Word has no match for become plain text.',
    ])
  })

  for (const f of EXPORT_FORMATS) {
    it(`choosing ${f.label} downloads the ${f.id} archive`, async () => {
      global.fetch.mockResolvedValue(ok(`attachment; filename="uct-notebook-export-20260926-${f.id}.zip"`))
      render(<ExportDialog open onClose={() => {}} />)
      choose('Format', f.label)
      expect(chosen('Format')).toBe(f.label)
      fireEvent.click(screen.getByRole('button', { name: 'Download' }))
      await waitFor(() => expect(screen.getByText('Your download has started.')).toBeInTheDocument())
      expect(featureCalls(global.fetch).map((c) => c[0])).toEqual([notebookExportUrl(f.id)])
      // ⭐ Wave 10 (10D, R-16): and the whole-notebook export is counted — the format only.
      expect(telemetryBodies(global.fetch)).toEqual([
        { event: 'export_used', props: { format: f.id, scope: 'notebook' } },
      ])
      expect(clicked).toEqual([`uct-notebook-export-20260926-${f.id}.zip`])
    })
  }

  it('the URLs: Markdown keeps its original door; the rest take format=', () => {
    expect(notebookExportUrl('md')).toBe('/api/j2/notes/export')
    expect(notebookExportUrl('html')).toBe('/api/j2/export/notebook?format=html')
    expect(notebookExportUrl('json')).toBe('/api/j2/export/notebook?format=json')
    expect(notebookExportUrl('docx')).toBe('/api/j2/export/notebook?format=docx')
  })

  it('the 429 sentence is the busy sentence, rendered', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) })
    render(<ExportDialog open onClose={() => {}} />)
    choose('Format', 'JSON')
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('An export of your notes is running already. Wait a moment and try again.')
    expect(telemetryBodies(global.fetch)).toEqual([])   // a refused export is not counted
    // The choice is kept, and choosing again takes the message away.
    expect(chosen('Format')).toBe('JSON')
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
    choose('Format', 'Markdown')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('filenameFromDisposition', () => {
  it('prefers the UTF-8 filename*, falls back to filename, then to the fallback', () => {
    expect(filenameFromDisposition(`attachment; filename="a_b.md"; filename*=UTF-8''${encodeURIComponent('a—b.md')}`, 'x')).toBe('a—b.md')
    expect(filenameFromDisposition('attachment; filename="plain.zip"', 'x')).toBe('plain.zip')
    expect(filenameFromDisposition(null, 'fallback.zip')).toBe('fallback.zip')
    // A malformed escape falls through to the plain name rather than throwing.
    expect(filenameFromDisposition(`attachment; filename="safe.md"; filename*=UTF-8''%E0%A4%A`, 'x')).toBe('safe.md')
  })
})

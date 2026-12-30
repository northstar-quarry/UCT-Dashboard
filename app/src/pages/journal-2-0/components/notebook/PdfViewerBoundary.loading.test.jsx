/**
 * G-106 (Wave B lower-frequency sweep, competitive-gap-ledger.md): the
 * Suspense fallback shown while the `PdfDocumentViewer` chunk itself is
 * loading -- deliberately a SEPARATE file from PdfViewerBoundary.test.jsx,
 * which is about the ERROR boundary and mocks the module to throw at
 * evaluation. A module that throws settles (rejects) almost immediately,
 * leaving no reliable window to observe the fallback; this file mocks the
 * module to resolve via a promise that is never settled during the test, so
 * the Suspense fallback has a stable, non-racy state to assert against.
 */
import { render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('./PdfDocumentViewer', () => new Promise(() => {})) // never settles

describe('PdfViewerBoundary — Suspense fallback (G-106)', () => {
  it('says that it is opening the file, in the words the viewer itself uses, while the viewer chunk loads', async () => {
    const { default: PdfViewerBoundary } = await import('./PdfViewerBoundary')
    render(<PdfViewerBoundary url="/x.pdf" />)
    const line = screen.getByRole('status').textContent
    expect(line).toBe('Opening the PDF…')
    const viewer = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/PdfDocumentViewer.jsx'), 'utf8')
    expect(viewer).toContain(`<p role="status">${line}</p>`)
  })
})

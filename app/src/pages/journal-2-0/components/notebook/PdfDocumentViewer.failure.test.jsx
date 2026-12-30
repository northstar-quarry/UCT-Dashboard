// A PDF that does not open: what the member is told, and whether asking again is offered.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import PdfDocumentViewer from './PdfDocumentViewer'

const { load } = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../../lib/pdfjs', () => ({ pdfjsLib: {}, loadPdfDocument: (...args) => load(...args) }))

const named = (name, message) => Object.assign(new Error(message), { name })
const show = () => render(<PdfDocumentViewer href="/api/j2/documents/doc1/file" />)
beforeEach(() => { load.mockReset() })

describe('PdfDocumentViewer', () => {
  it('says that it is opening the file', () => {
    load.mockReturnValue(new Promise(() => {}))
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Opening the PDF…')
  })

  it.each([
    ['a file that is no PDF', named('InvalidPDFException', 'Invalid PDF structure.'), 'This file is damaged or is not a PDF, so it cannot be shown here. You can still download it.'],
    ['a file with a password', named('PasswordException', 'No password given'), 'This PDF is locked with a password, so it cannot be shown here. You can still download it.'],
  ])('%s: a sentence, and no "Try again", which would change nothing', async (_, error, said) => {
    load.mockRejectedValue(error)
    show()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(said))
    expect(document.body).not.toHaveTextContent(error.message)
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('a read that failed can be tried again', async () => {
    load.mockRejectedValueOnce(named('UnexpectedResponseException', 'Unexpected server response (500) while retrieving PDF'))
    load.mockReturnValue(new Promise(() => {}))
    show()
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(document.body).not.toHaveTextContent('500')
    fireEvent.click(again)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('status')).toHaveTextContent('Opening the PDF…')
  })
})

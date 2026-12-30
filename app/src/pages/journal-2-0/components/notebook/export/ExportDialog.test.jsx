import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ExportDialog from './ExportDialog'

// The export existed for a full wave with NO UI door — 549 lines of service,
// 718 lines of tests, a live route, and `grep -rn "notes/export" app/src/`
// returning nothing. These tests exist to keep that from recurring: they
// assert the door is REACHABLE and that pressing it actually hits the
// endpoint, which is the one thing a service-level test structurally cannot
// prove.
//
// ⛔ Every assertion on `fetch` reads `fetch.mock.calls` OUTSIDE any mock
// callback. An assertion written inside a mock's `json()`/`blob()` body is
// swallowed by the caller's `.catch` and passes while the wire is cut — a
// mistake that has shipped in this codebase before.

function zipResponse({ filename = 'uct-notebook-export-20260902.zip' } = {}) {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob(['PK'], { type: 'application/zip' }),
    headers: {
      get: (name) =>
        name.toLowerCase() === 'content-disposition'
          ? `attachment; filename="${filename}"`
          : null,
    },
  }
}

let clickedAnchors

beforeEach(() => {
  clickedAnchors = []
  // jsdom has no download manager: capture the anchor the component builds
  // rather than letting it no-op silently, so "a download was handed off" is
  // an assertable fact instead of an assumption.
  const realCreate = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
    const el = realCreate(tag, ...rest)
    if (tag === 'a') {
      el.click = () => { clickedAnchors.push({ href: el.href, download: el.download }) }
    }
    return el
  })
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url')
  globalThis.URL.revokeObjectURL = vi.fn()
  globalThis.fetch = vi.fn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ExportDialog', () => {
  it('does not fetch anything until the member asks for the download', () => {
    render(<ExportDialog open onClose={() => {}} />)
    // Opening the dialog must not start an export — the archive is expensive
    // to build and this is a single-replica pod.
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('requests the export endpoint when the download is pressed', async () => {
    globalThis.fetch.mockResolvedValue(zipResponse())
    render(<ExportDialog open onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /download/i }))

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    // Asserted OUTSIDE the mock, on the recorded calls.
    const [url] = globalThis.fetch.mock.calls[0]
    expect(url).toBe('/api/j2/notes/export')
  })

  it('hands the browser a download named by the server, not a guess', async () => {
    globalThis.fetch.mockResolvedValue(
      zipResponse({ filename: 'uct-notebook-export-19991231.zip' }),
    )
    render(<ExportDialog open onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /download/i }))

    await waitFor(() => expect(clickedAnchors.length).toBe(1))
    // The filename must come from Content-Disposition. A component that
    // invented its own name would pass a weaker assertion; this one pins the
    // server as the authority.
    expect(clickedAnchors[0].download).toBe('uct-notebook-export-19991231.zip')
  })

  it('surfaces a failed export instead of looking like it worked', async () => {
    globalThis.fetch.mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: () => null },
      json: async () => ({ detail: 'Your notebook is too large for one file. Export it folder by folder.' }),
    })
    render(<ExportDialog open onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /download/i }))

    // Silence after a failure is the defect: a member who sees nothing
    // assumes the file is coming. Assert the server's own reason is shown —
    // not a generic message — and that the button is there to press again.
    expect(await screen.findByRole('alert')).toHaveTextContent('Your notebook is too large for one file. Export it folder by folder.')
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
    expect(screen.queryByText('Your download has started.')).toBeNull()
    expect(clickedAnchors.length).toBe(0)
  })

  it('a reason that is not a sentence for a member (a code, a page of the server) is said in plain words', async () => {
    globalThis.fetch.mockResolvedValue({ ok: false, status: 502, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected token <') } })
    render(<ExportDialog open onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /download/i }))
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent("Your notes couldn't be put together just now. Try again.")
    expect(said.textContent).not.toMatch(/502|token|server returned/i)
  })

  it('while the file is made a line says so, and Cancel stops it: nothing is downloaded and the window stays', async () => {
    let signal
    globalThis.fetch.mockImplementation((url, opts) => {
      signal = opts?.signal
      return new Promise((resolve, reject) => { opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))) })
    })
    const onClose = vi.fn()
    render(<ExportDialog open onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(screen.getByRole('status')).toHaveTextContent('Getting your notes ready. A big notebook can take a minute.')
    expect(screen.getByRole('button', { name: 'Preparing…' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(signal.aborted).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(clickedAnchors.length).toBe(0)
    // A second Cancel leaves.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape while the file is made stops it and keeps the window, so it never looks like a finished export', async () => {
    let signal
    globalThis.fetch.mockImplementation((url, opts) => { signal = opts?.signal; return new Promise(() => {}) })
    const onClose = vi.fn()
    render(<ExportDialog open onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(signal.aborted).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Export your notebook' })).toBeInTheDocument()
  })
})

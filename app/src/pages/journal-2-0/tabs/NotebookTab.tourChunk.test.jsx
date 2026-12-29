// Wave 8 final review, fix I-2, end to end: the REAL Notebook, with onboarding on and a
// member the tour is for, whose tour chunk cannot be loaded. Before the fix the tour rode
// `lazyChunk` in a bare <Suspense>: its failure reloaded the page (offline: the browser's
// offline page) or, with the session's reload spent, replaced the Notebook with the route's
// error screen. Now the Notebook stays, and nothing reloads.
//
// The chunk's failure is the module itself refusing to load (vi.mock's factory throws), so
// the gate's real `import('./NotebookTour')` is what rejects -- nothing here stubs the gate.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../components/notebook/onboarding/NotebookTour', () => {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/NotebookTour-abc123.js')
})

import NotebookTab from './NotebookTab'
import { installFetch, latchWave8Flags, Providers } from '../a11y/fixtures'
import { RELOAD_FLAG } from '../../../utils/lazyWithRetry'

const realLocation = window.location
let errorSpy

beforeEach(() => {
  // a member with no notes at all: the empty Notebook, the one the tour is for
  installFetch([[/^\/api\/j2\/notes$/, { notes: [], total: 0 }]])
  latchWave8Flags(true)
  try { sessionStorage.removeItem(RELOAD_FLAG) } catch { /* private mode */ }
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, reload: vi.fn(), href: String(realLocation.href) },
  })
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
  try { sessionStorage.removeItem(RELOAD_FLAG) } catch { /* private mode */ }
  errorSpy.mockRestore()
})

describe('the Notebook survives a tour chunk that cannot load', () => {
  // Notebook simplify, Task 5: the bare Notebook is the notes list (it was Research Home's first-run screen), so what
  // must stay is the list's own empty state and its doors.
  const asked = () => errorSpy.mock.calls.some(([m]) => String(m).includes('[NotebookTourGate]'))
  const stillHere = () => {
    expect(screen.getByText('No notes yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Import notes/ })).toBeInTheDocument()
    expect(screen.getByRole('toolbar', { name: 'Notes list tools' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.location.reload).not.toHaveBeenCalled()
  }

  it('the empty Notebook stays, and the page is never reloaded', async () => {
    render(<Providers route="/journal/notebook"><NotebookTab /></Providers>)
    expect(await screen.findByText('No notes yet')).toBeInTheDocument()
    // the gate asked for the chunk (the tour is for this member) and its boundary caught the failure
    await waitFor(() => expect(asked()).toBe(true))
    // ...and the Notebook is still there, doors and all
    stillHere()
  })

  it('with the list of first steps on, the tour is asked for by its step alone, and its failure costs nothing else', async () => {
    latchWave8Flags(true, { notebook_getting_started_enabled: true })
    render(<Providers route="/journal/notebook"><NotebookTab /></Providers>)
    const step = await screen.findByRole('button', { name: /Take the Notebook basics tour/ })
    await act(async () => { await new Promise((r) => { setTimeout(r, 100) }) })
    expect(asked()).toBe(false)                                    // one thing at a time: the list, and no tour over it
    fireEvent.click(step)
    await waitFor(() => expect(asked()).toBe(true))
    stillHere()
  })
})

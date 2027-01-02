/**
 * The board's small note editor and a note that could not be read (2027-01-02), with the real reading hook: what SWR still knows of an
 * earlier visit is part of it.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../journal-2-0/hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPrefs: () => {}, loading: false }) }))
vi.mock('../../../hooks/usePlacedTheme', () => ({ default: () => null }))

import NotebookWidget from './NotebookWidget'

const NOTE = { id: 'n1', title: 'Plan', folderId: null, updatedAt: '2027-01-04T15:00:00+00:00', bodyJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Buy the dip' }] }] } }
const COULD_NOT = "Couldn't reach the server to load this note."
const SLOW = 600
let line
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  line = 'down'
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (!String(url).startsWith('/api/j2/notes/n1')) return { ok: true, status: 200, json: async () => ({ notes: [], total: 0 }) }
    await new Promise((r) => { setTimeout(r, SLOW) })
    if (line === 'down') throw new TypeError('Failed to fetch')
    return { ok: true, status: 200, json: async () => ({ note: structuredClone(NOTE) }) }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** A memory of its own for each test, and the same one for both visits. */
function Board({ memory }) {
  const [opts, setOpts] = useState({ noteId: 'n1' })
  return (
    <SWRConfig value={{ provider: () => memory, dedupingInterval: 0 }}>
      <NotebookWidget color="A" opts={opts} onOptsChange={setOpts} />
      <button type="button" onClick={() => setOpts({ noteId: 'n1' })}>open it again</button>
    </SWRConfig>
  )
}
const shown = (view) => [Boolean(screen.queryByText(COULD_NOT)), Boolean(screen.queryByText('Loading…')), view.container.querySelector('.ProseMirror')?.textContent]

it('opened again when the line is back: "Loading…" and then the note, not the failure of the visit before', async () => {
  const view = render(<Board memory={new Map()} />)
  await pass(SLOW + 50)
  expect(shown(view)).toEqual([true, false, undefined])
  fireEvent.click(screen.getByRole('button', { name: '‹ Notes' })); await pass(50)
  line = 'up'
  fireEvent.click(screen.getByRole('button', { name: 'open it again' })); await pass(100)
  expect(shown(view)).toEqual([false, true, undefined])
  await pass(SLOW)
  expect(shown(view)).toEqual([false, false, 'Buy the dip'])
})

it('"Try again" says "Trying…" in its place and keeps the keyboard, and the sentence stays until there is an answer', async () => {
  const view = render(<Board memory={new Map()} />)
  await pass(SLOW + 50)
  const button = screen.getByRole('button', { name: 'Try again' })
  fireEvent.click(button); await pass(100)
  expect([button.isConnected, button.textContent, ...shown(view)]).toEqual([true, 'Trying…', true, false, undefined])
  await pass(SLOW)
  expect([button.isConnected, button.textContent]).toEqual([true, 'Try again'])
  line = 'up'
  fireEvent.click(button); await pass(SLOW + 50)
  expect(shown(view)).toEqual([false, false, 'Buy the dip'])
})

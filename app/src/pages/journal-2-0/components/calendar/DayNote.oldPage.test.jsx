// A day's page that stood open over a release: the editor's build file is gone from the server, and trying again cannot bring it. The card
// says so, keeps what was typed, and offers the reload that helps. Everything of the card is REAL here but the build file and the network.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig, mutate } from 'swr'

const at = vi.hoisted(() => ({ error: '', unsent: { unsent: false, why: null } }))
vi.mock('../../lib/lazyChunk', async (real) => ({ ...(await real()), importWithOneRetry: () => Promise.reject(new TypeError(at.error)) }))
vi.mock('../../lib/offline/noteHasUnsentWork', async (real) => ({ ...(await real()), noteHasUnsentWork: async () => at.unsent }))
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, loading: false }) }))
import DayNote from './DayNote'
import { AuthContext } from '../../../../context/AuthContext'
import { pageReload } from '../../lib/heldModule'
import { setCurrentAccountId } from '../../lib/offline/currentAccount'

const DAY = '2026-11-12'
const KEY = `uct.j2.dayWords.m1.${DAY}`
let order, answer
beforeEach(() => {
  at.unsent = { unsent: false, why: null }
  localStorage.clear()
  setCurrentAccountId('m1')
  order = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(pageReload, 'run').mockImplementation(() => { order.push(`reload, and the device holds "${localStorage.getItem(KEY)}"`) })
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    if (String(url).endsWith('/words')) { order.push('sent'); return new Promise((r) => { answer = () => r({ ok: true }) }) }   // after the page is gone
    return { ok: true, json: async () => ({ note: { id: 'n1', title: DAY, lines: [{ kind: 'text', text: 'Long NVDA' }] }, ...(init.method ? { created: false } : {}) }) }
  }))
})
afterEach(async () => {
  cleanup()
  await mutate(() => true, undefined, { revalidate: false })                    // the app's own store: it is there longer than the card
  setCurrentAccountId(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const open = () => render(
  <AuthContext.Provider value={{ user: { id: 'm1' } }}><SWRConfig value={{ dedupingInterval: 0 }}>
    <MemoryRouter><DayNote date={DAY} /></MemoryRouter>
  </SWRConfig></AuthContext.Provider>,
)

it.each([
  ['Chrome', 'Failed to fetch dynamically imported module: https://uctintelligence.com/assets/NotebookSurface-a1.js'],
  ['Safari', 'Importing a module script failed.'],
  ['its stylesheet', 'Unable to preload CSS for /assets/NotebookSurface-a1.css'],
])('offers a reload, and what was typed is on the device before it (%s)', async (_who, error) => {
  at.error = error
  open()
  await screen.findByText('Long NVDA')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Write' })) })
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the note. Your words are still here. Reload the page')
  expect(screen.getByText('Long NVDA')).toBeInTheDocument()
  await act(async () => { fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Sold half' } }) })
  fireEvent.click(screen.getByRole('button', { name: 'Reload the page' }))
  expect(order).toEqual(['sent', 'reload, and the device holds "Sold half"'])
  await act(async () => { answer() })
})

it('also when the note was to open by itself', async () => {
  at.error = 'Importing a module script failed.'
  at.unsent = { unsent: true, why: 'dirty' }
  open()
  expect(await screen.findByRole('button', { name: 'Reload the page' })).toBeInTheDocument()
  expect(screen.getByText('Long NVDA')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Write' })).toBeEnabled()
})

it('without a connection a reload would lose the page: there it is "Try again"', async () => {
  at.error = 'Importing a module script failed.'
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  open()
  await screen.findByText('Long NVDA')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Write' })) })
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Try again$/))
})

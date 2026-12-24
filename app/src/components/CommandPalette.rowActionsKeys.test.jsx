// Lane FU: keyboard reach for the palette's row actions (paletteRowKeys.js).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import CommandPalette, { PALETTE_DEBOUNCE_MS } from './CommandPalette'
import { AuthContext } from '../context/AuthContext'

function RouteSpy() {
  const location = useLocation()
  return <div data-testid="route-spy">{location.pathname}{location.search}</div>
}

function renderPalette() {
  return render(
    <AuthContext.Provider value={{ user: null }}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <CommandPalette />
        <RouteSpy />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

const openPalette = async () => {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })) })
  const input = await screen.findByRole('combobox')
  // The search extras are their own chunk, loaded on the first open (paletteSearchKit.js); Popular is drawn once it lands.
  await screen.findByText('Popular')
  return input
}

let tickerAnswer
let gate
const tickerCalls = () => global.fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/ticker-search'))

beforeEach(() => {
  localStorage.clear()
  tickerAnswer = () => []
  gate = null
  global.fetch = vi.fn((url, opts) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-search')) {
      const q = new URL(u, 'http://x').searchParams.get('q')
      const answer = () => ({ ok: true, json: () => Promise.resolve({ results: tickerAnswer(q) }) })
      if (gate) {
        return new Promise((resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
          gate.then(() => resolve(answer()))
        })
      }
      return Promise.resolve(answer())
    }
    if (u.startsWith('/api/j2/notes/switcher')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ notes: [], hasMore: false }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.matchMedia
})


// Lane FU (2026-12-23): the ☆ / 🔔 row actions were mouse-only (tabIndex -1, and the palette pins Tab to its input).
// Now → at the end of the text, or Tab, reaches the highlighted row's actions (components/search/paletteRowKeys.js).
async function nvdaHighlighted() {
  tickerAnswer = () => [{ ticker: 'NVDA', name: 'Nvidia Corp' }]
  renderPalette()
  const input = await openPalette()
  fireEvent.change(input, { target: { value: 'nvda' } })
  await screen.findByTestId('search-star-NVDA')
  const row = screen.getAllByRole('option').find((o) => /^NVDA —/.test(o.getAttribute('aria-label') || ''))
  for (let i = 0; i < 10 && input.getAttribute('aria-activedescendant') !== row.id; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(input.getAttribute('aria-activedescendant')).toBe(row.id)
  input.setSelectionRange(input.value.length, input.value.length)
  return { input, row }
}
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey })

describe('row actions by keyboard', () => {
  it('→ at the end of the text moves to ☆, → again to 🔔, ← back, ← from ☆ to the input', async () => {
    const { input } = await nvdaHighlighted()
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    const star = screen.getByTestId('search-star-NVDA')
    const bell = screen.getByTestId('search-bell-NVDA')
    expect(document.activeElement).toBe(star)
    expect(star).toHaveAccessibleName('Add NVDA to Flagged')
    fireEvent.keyDown(star, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(bell)
    expect(bell).toHaveAccessibleName('Set a price alert for NVDA')
    fireEvent.keyDown(bell, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(star)
    fireEvent.keyDown(star, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(input)
  })

  it('→ inside the text still moves the caret (nothing is taken)', async () => {
    const { input } = await nvdaHighlighted()
    input.setSelectionRange(1, 1)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(input)
  })

  it('pressing ☆ from the keyboard flags it, and the palette stays open on the row', async () => {
    const { input } = await nvdaHighlighted()
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    document.activeElement.click() // Enter / Space on a focused native button
    expect(JSON.parse(localStorage.getItem('uct_flagged') || '[]')).toContain('NVDA')
    expect(screen.getByTestId('route-spy').textContent).toBe('/dashboard')
  })

  it('🔔 from the keyboard opens the form with focus in the price field; Tab walks the form and returns to the input', async () => {
    const { input } = await nvdaHighlighted()
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' })
    act(() => { document.activeElement.click() })
    const form = screen.getByTestId('search-alert-form-NVDA')
    const price = form.querySelector('input')
    expect(document.activeElement).toBe(price)
    tab()
    expect(document.activeElement).toBe(form.querySelector('button[type="submit"]'))
    tab()
    expect(document.activeElement).toBe(input)
    tab(true)
    expect(document.activeElement).toBe(form.querySelector('button[type="submit"]'))
  })

  it('Tab from the input walks ☆, 🔔, then back to the input (Tab never leaves the dialog)', async () => {
    const { input } = await nvdaHighlighted()
    tab()
    expect(document.activeElement).toBe(screen.getByTestId('search-star-NVDA'))
    tab()
    expect(document.activeElement).toBe(screen.getByTestId('search-bell-NVDA'))
    tab()
    expect(document.activeElement).toBe(input)
  })

  it('↑ / ↓ on an action go back to the input and move the highlight; a typed letter lands in the input', async () => {
    const { input, row } = await nvdaHighlighted()
    const rows = screen.getAllByRole('option')
    const at = rows.indexOf(row)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(input)
    if (at > 0) expect(input.getAttribute('aria-activedescendant')).toBe(rows[at - 1].id)
    else expect(input.getAttribute('aria-activedescendant')).toBe(row.id)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    input.setSelectionRange(input.value.length, input.value.length)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.keyDown(document.activeElement, { key: 'x' })
    expect(document.activeElement).toBe(input)
  })

  it('a row without actions (the typed "Go to" row) keeps → and Tab on the input', async () => {
    tickerAnswer = () => []
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'zzzq' } })
    await screen.findByText(/Go to/)
    input.setSelectionRange(4, 4)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(input)
    tab()
    expect(document.activeElement).toBe(input)
  })
})

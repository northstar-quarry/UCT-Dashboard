// Fix round 2 (2026-12-23): the Help rows in the REAL command bar. pageCommands.test.js holds the rows this kit
// returns; this file holds where they land once the palette has ranked them beside its own commands, the tickers and
// the notes (CommandPalette.jsx and orderPaletteRows, neither mocked), and what Enter then does.
//
// What was wrong on the real screen: "report" put "Earnings prep: reporting soon" first (its phrase "reporting soon"
// starts with the word), so Enter missed the report; "idea" and "ask" listed their rows under six or seven tickers;
// "help", "support" and "feedback" offered no door at all.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import CommandPalette from '../CommandPalette'
import { AuthContext } from '../../context/AuthContext'
import { HELP_DOORS } from '../feedbackDoor'
import { NOTEBOOK_PREP_FLAG, onNotebookDoor } from '../../pages/journal-2-0/lib/notebookDoors'
import { latchNotebookFlags, __resetNotebookFlags } from '../../pages/journal-2-0/lib/offline/notebookFlags'

function RouteSpy() {
  const l = useLocation()
  return <div data-testid="route-spy">{l.pathname}{l.search}{l.hash}</div>
}
const START = '/charts'
const where = () => screen.getByTestId('route-spy').textContent
function renderPalette() {
  return render(
    <AuthContext.Provider value={{ user: null }}>
      <MemoryRouter initialEntries={[START]}><CommandPalette /><RouteSpy /></MemoryRouter>
    </AuthContext.Provider>,
  )
}
async function openAndType(q) {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })) })
  const box = await screen.findByRole('combobox')
  await screen.findByText('Popular')            // the search kit (its own chunk) has landed: the page and Help rows come from it
  fireEvent.change(box, { target: { value: q } })
  return box
}
/** The rows as a member reads them, top to bottom: a command by its label, a ticker by its symbol. */
const rows = () => screen.getAllByRole('option').map((o) => {
  const name = o.getAttribute('aria-label') || o.textContent
  return /^(Report a problem|Share an idea|Ask a question|Your reports|Go to |Earnings prep|Write a formula|Look up a function)/.test(name)
    ? name.replace(/\. .*$/, '') : name.split(/[.,\s]/)[0]
})

let tickers
let heard
let offs
beforeEach(() => {
  __resetNotebookFlags()
  localStorage.clear()
  tickers = []
  heard = { problem: vi.fn(), idea: vi.fn(), question: vi.fn() }
  offs = Object.keys(heard).map((k) => onNotebookDoor(HELP_DOORS[k], heard[k]))
  globalThis.fetch = vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-search')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: tickers }) })
    if (u.startsWith('/api/j2/notes/switcher')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ notes: [], hasMore: false }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  })
})
afterEach(() => { offs.forEach((off) => off()); __resetNotebookFlags(); vi.restoreAllMocks() })

const enter = (box) => fireEvent.keyDown(box, { key: 'Enter' })
/** The door `kind` was asked for once, nothing else was, nothing navigated, and the palette closed. */
async function ranDoor(kind) {
  await waitFor(() => expect(heard[kind]).toHaveBeenCalledTimes(1))
  for (const k of Object.keys(heard)) if (k !== kind) expect(heard[k]).not.toHaveBeenCalled()
  expect(where()).toBe(START)
  expect(screen.queryByRole('combobox')).toBeNull()
}

describe('"report" in the command bar', () => {
  it('with the earnings prep switch ON: "Report a problem" is first, the earnings row is still offered under it, and Enter opens the report', async () => {
    latchNotebookFlags({ [NOTEBOOK_PREP_FLAG]: true })
    renderPalette()
    const box = await openAndType('report')
    await waitFor(() => expect(rows().slice(0, 3)).toEqual(['Report a problem', 'Earnings prep: reporting soon', 'Your reports']))
    enter(box)
    await ranDoor('problem')
  })

  it('with the switch off: the same first row and the same Enter', async () => {
    renderPalette()
    const box = await openAndType('report')
    await waitFor(() => expect(rows().slice(0, 2)).toEqual(['Report a problem', 'Your reports']))
    expect(rows()).not.toContain('Earnings prep: reporting soon')
    enter(box)
    await ranDoor('problem')
  })

  it('CONTROL: only a row the text names moves up. "earnings" still leads with the earnings row, above the page that mentions it', async () => {
    latchNotebookFlags({ [NOTEBOOK_PREP_FLAG]: true })
    renderPalette()
    await openAndType('earnings')
    await waitFor(() => expect(rows().slice(0, 2)).toEqual(['Earnings prep: reporting soon', 'Go to UCT Terminal']))
  })

  it('CONTROL: the palette\'s own commands keep their place above a page: "formula" is still "Write a formula" first', async () => {
    renderPalette()
    await openAndType('formula')
    await waitFor(() => expect(rows()[0]).toBe('Write a formula'))
    expect(rows().indexOf('Go to Formula Reference')).toBeGreaterThan(rows().indexOf('Write a formula'))
  })
})

describe('a Help row\'s own word, typed in full, leads the tickers', () => {
  it.each([
    ['bug', 'problem', 'Report a problem', [{ ticker: 'BUGS', name: 'Bugs Inc' }]],
    ['problem', 'problem', 'Report a problem', []],
    ['broken', 'problem', 'Report a problem', []],
    ['idea', 'idea', 'Share an idea', [{ ticker: 'IDA', name: 'Idacorp' }, { ticker: 'IDYA', name: 'Ideaya' }, { ticker: 'IDEX', name: 'Ideanomics' }]],
    ['suggest', 'idea', 'Share an idea', []],
    ['feature', 'idea', 'Share an idea', []],
    ['question', 'question', 'Ask a question', []],
    ['ask', 'question', 'Ask a question', [{ ticker: 'ASKH', name: 'Ask Holdings' }]],
  ])('"%s" + Enter opens the %s door: "%s" is the first row, before and after the tickers answer', async (q, kind, label, found) => {
    tickers = found
    renderPalette()
    const box = await openAndType(q)
    await waitFor(() => expect(rows()[0]).toBe(label))
    // the tickers have answered, and the typed symbol is still offered, under the Help row
    for (const t of found) await screen.findByRole('option', { name: new RegExp(`^${t.ticker}\\b`) })
    expect(rows()[0]).toBe(label)
    if (q.length <= 5) expect(rows().indexOf(`Go to ${q.toUpperCase()}`)).toBeGreaterThan(0)
    enter(box)
    await ranDoor(kind)
  })

  it('part of a word stays under the tickers, where Enter still opens the symbol: "prob"', async () => {
    tickers = [{ ticker: 'PROB', name: 'Probe Corp' }]
    renderPalette()
    const box = await openAndType('prob')
    await screen.findByRole('option', { name: /^PROB\b/ })
    await waitFor(() => expect(rows()[0]).toBe('PROB'))
    expect(rows()[rows().length - 1]).toBe('Report a problem')
    enter(box)
    await waitFor(() => expect(where()).toBe('/research/PROB'))
    expect(heard.problem).not.toHaveBeenCalled()
  })
})

describe('"help", "support" and "feedback" find the Help doors', () => {
  const DOORS = ['Report a problem', 'Share an idea', 'Ask a question']

  it.each(['help', 'feedback'])('"%s": the three doors lead, above the tickers', async (q) => {
    tickers = [{ ticker: 'HELE', name: 'Helen of Troy' }]
    renderPalette()
    await openAndType(q)
    await waitFor(() => expect(rows().slice(0, 3)).toEqual(DOORS))
    if (q === 'help') {
      await screen.findByRole('option', { name: /^HELE\b/ })
      expect(rows().slice(0, 3)).toEqual(DOORS)
      expect(rows()).toContain('Go to Support')                // the Support page, under the tickers as before
      expect(rows().indexOf('Go to Support')).toBeGreaterThan(rows().indexOf('HELE'))
    }
  })

  it('"support": Enter still opens the Support page, and the three doors follow it', async () => {
    renderPalette()
    const box = await openAndType('support')
    await waitFor(() => expect(rows().slice(0, 4)).toEqual(['Go to Support', ...DOORS]))
    enter(box)
    await waitFor(() => expect(where()).toBe('/support'))
    for (const k of Object.keys(heard)) expect(heard[k]).not.toHaveBeenCalled()
  })
})

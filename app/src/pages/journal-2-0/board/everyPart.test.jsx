// Every piece of the Journal stands in its real card. A piece may tell its card things (its menu, its name) and the card may hand
// it things (its options): what one makes of the other must come to rest. Market breadth built its menu from a function the card
// made anew each time it was drawn, so card and piece drew each other for ever: "Market breadth stopped working." (2026-12-29).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { standAt } from '../../../testing/clock'

vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1', name: 'Default' }, accounts: [], isLoading: false }) }))
// A canvas chart and the whole Notebook have boards of tests of their own, and neither draws in jsdom.
vi.mock('./JournalChart', () => ({ default: () => <p>the chart</p> }))
vi.mock('../surfaces/NotebookSurface', () => ({ default: () => <p>the notebook</p> }))

import { AuthContext } from '../../../context/AuthContext'
import JournalBoard from './JournalBoard'
import { PARTS } from './parts'

standAt('2026-12-28T15:00:00Z')
const VIEW = { range: { kind: 'all' }, accountId: 'a1', scope: null }
const API = { setWidget() {}, setFilter() {}, clearFilters() {}, removeWidget() {} }
const realFetch = globalThis.fetch
let answer
beforeEach(() => { answer = () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); globalThis.fetch = vi.fn(async (u) => answer(String(u))) })
afterEach(() => { cleanup(); globalThis.fetch = realFetch })

const board = (part, opts) => ({ id: 'b-1', name: 'Mine', widgets: [{ id: 'w1', type: part.id, x: 0, y: 0, w: part.w, h: part.h, ...(opts ? { opts } : {}) }] })
async function stand(part, opts) {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter>
      <AuthContext.Provider value={{ user: { id: 'u1', plan: 'pro', role: 'admin' } }}>
        <JournalBoard board={board(part, opts)} cards={{}} view={VIEW} api={API} onSettings={() => {}} />
      </AuthContext.Provider>
    </MemoryRouter></SWRConfig>)
  // the piece's own file has arrived (its waiting shape is gone), then its answers
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(r => setTimeout(r, 5)) })
    expect(screen.getByTestId('board-widget').querySelector('[data-testid="part-widget"] > [role="status"][data-kind]')).toBeNull()
  }, { timeout: 20000 })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
}

describe('a piece comes to rest in its card', () => {
  it.each(PARTS.map(p => [p.name, p]))('%s', async (_name, part) => {
    await stand(part)
    expect(screen.getByTestId('board-widget').textContent).not.toMatch(/stopped working/)
  }, 30000)
  it.each(PARTS.map(p => [p.name, p]))('%s, when nothing answers', async (_name, part) => {
    answer = () => new Response('{"detail":"down"}', { status: 503, headers: { 'content-type': 'application/json' } })
    await stand(part)
    expect(screen.getByTestId('board-widget').textContent).not.toMatch(/stopped working/)
  }, 30000)
  it.each([['market-breadth', { view: 'ratio' }], ['market-breadth', { view: 'trend', hiddenMetrics: ['health'] }], ['market-indexes', { hiddenSymbols: ['SPY'] }]])('%s with choices of its own %j', async (id, opts) => {
    await stand(PARTS.find(p => p.id === id), opts)
    expect(screen.getByTestId('board-widget').textContent).not.toMatch(/stopped working/)
  }, 30000)
})

// The menu of a ticker with the REAL symbol search: "Compare NVDA with..." drew it UNDER the menu on every page but the
// Screener (9000 under 10000), where it could be neither seen in full nor clicked. And the keyboard: the menu heard no Esc.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AuthContext } from '../context/AuthContext'
import TickerActionsMenu, { useTickerActions } from './TickerActions'

const beyond = vi.fn()
beforeEach(() => {
  beyond.mockClear(); localStorage.clear(); document.addEventListener('keydown', beyond)
  globalThis.fetch = vi.fn(async url => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this },
    json: async () => String(url).startsWith('/api/auth/preferences') ? { preferences: {} } : String(url).startsWith('/api/watchlist') ? [] : {} }))
})
afterEach(() => { cleanup(); document.removeEventListener('keydown', beyond) })

const Where = () => <output data-testid="at">{useLocation().pathname}</output>
function Page() {
  const t = useTickerActions()
  return <><button onContextMenu={e => t.openMenu(e, 'NVDA')}>NVDA</button><Where />
    {t.menu && <TickerActionsMenu menu={t.menu} onClose={t.closeMenu} />}</>
}
const open = () => {
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Page /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  const at = screen.getByRole('button', { name: 'NVDA' })
  act(() => at.focus()); fireEvent.contextMenu(at, { clientX: 40, clientY: 60 })
  return at
}
const line = () => screen.queryByRole('button', { name: /Compare NVDA with/ })
const search = () => screen.queryByRole('dialog', { name: /symbol search/i })
const layer = (file, name) => Number(readFileSync(resolve(globalThis.process.cwd(), 'src/components', file), 'utf8')
  .match(new RegExp(`^\\.${name} \\{[^}]*?z-index: (\\d+)`, 'm'))[1])

test('Compare opens the search in one press, over the menu', async () => {
  open(); fireEvent.click(line())
  const box = await screen.findByRole('dialog', { name: /symbol search/i })
  expect(box.parentElement.className).toMatch(/overMenu/)
  for (const part of ['menu', 'backdrop']) expect(layer('chart/SymbolSearch.module.css', 'overMenu')).toBeGreaterThan(layer('TickerActions.module.css', part))
  expect(screen.queryByText('+ Compare')?.closest('[hidden]')).toBeTruthy() // the line is the door: no second button to press
  expect(within(box).getByRole('textbox')).toHaveFocus()
})

test('Esc closes the search and leaves the menu; the next Esc closes the menu and gives the keyboard back', async () => {
  const at = open(); fireEvent.click(line())
  const box = await screen.findByRole('dialog', { name: /symbol search/i })
  fireEvent.keyDown(within(box).getByRole('textbox'), { key: 'Escape' })
  await waitFor(() => expect(search()).toBeNull())
  expect(line()).toBeTruthy()
  await waitFor(() => expect(document.activeElement).not.toBe(document.body))
  fireEvent.keyDown(document.activeElement, { key: 'Escape' })
  expect(line()).toBeNull()
  expect(at).toHaveFocus()
  expect(beyond).not.toHaveBeenCalled() // the page behind closes nothing of its own
})

test('it opens again after it was closed', async () => {
  open(); fireEvent.click(line())
  fireEvent.keyDown(within(await screen.findByRole('dialog', { name: /symbol search/i })).getByRole('textbox'), { key: 'Escape' })
  await waitFor(() => expect(search()).toBeNull())
  fireEvent.click(line())
  expect(await screen.findByRole('dialog', { name: /symbol search/i })).toBeTruthy()
})

test('a symbol picked there opens the comparison', async () => {
  open(); fireEvent.click(line())
  const box = within(await screen.findByRole('dialog', { name: /symbol search/i })).getByRole('textbox')
  fireEvent.change(box, { target: { value: 'amd' } }); fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/research/NVDA/compare/AMD'))
  expect(line()).toBeNull()
})

test('a click on the page closes the menu and gives the keyboard back', () => {
  const at = open()
  expect(at).not.toHaveFocus()
  fireEvent.click(line().closest('[class*="backdrop"]'))
  expect(line()).toBeNull(); expect(at).toHaveFocus()
})

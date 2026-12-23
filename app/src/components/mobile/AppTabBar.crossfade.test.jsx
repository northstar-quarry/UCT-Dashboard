// Lane M (top-tier audit round 2): a tab switch crossfades the page in (motion.js crossFade, a View Transition), and
// without it (no API, Reduce Motion, the chunk not loaded yet) the tab still navigates, at once.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import AppTabBar from './AppTabBar'
import { motion } from './motionLoader'

function Where() { return <div data-testid="where">{useLocation().pathname}</div> }
function renderBar() {
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: true }) }))
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', role: 'member' }, isPaid: true }}>
        <MemoryRouter initialEntries={['/charts']}>
          <AppTabBar />
          <Routes><Route path="*" element={<Where />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

let updates
beforeAll(async () => {
  motion()
  await vi.dynamicImportSettled()
  expect(motion()).toBeTruthy()
})
beforeEach(() => {
  updates = []
  document.startViewTransition = vi.fn((update) => { updates.push(update()); return {} })
})
afterEach(() => { delete document.startViewTransition; vi.restoreAllMocks() })

test('a tab switch runs inside a View Transition, and still lands on the tab', async () => {
  renderBar()
  await act(async () => { fireEvent.click(screen.getByText('Options Flow')) })
  expect(document.startViewTransition).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('where').textContent).toBe('/options-flow')
  await act(() => Promise.race([updates[0], new Promise((r) => setTimeout(r, 400))]))
})

test('CONTROL: without View Transitions the tab navigates plainly', () => {
  delete document.startViewTransition
  renderBar()
  fireEvent.click(screen.getByText('Journal'))
  expect(screen.getByTestId('where').textContent).toBe('/journal')
})

test('Reduce Motion: no transition, the tab still navigates', () => {
  vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({
    matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }))
  renderBar()
  fireEvent.click(screen.getByText('Journal'))
  expect(document.startViewTransition).not.toHaveBeenCalled()
  expect(screen.getByTestId('where').textContent).toBe('/journal')
})

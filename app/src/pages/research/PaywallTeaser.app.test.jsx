// Owner decision 2026-12-22 (App Store 3.1.1 / 3.1.3(b); top-tier audit round 2, R-1), superseding QA pass 2's
// "Not included in your current plan" copy: inside the phone apps a locked feature is not drawn at all. The Research
// teaser and the Compass teaser send an account without access to the upgrade path (the app's no-access screen), and
// the Journal rails leave the locked Compass item out. The website keeps every teaser and lock.
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { vi, afterEach, test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import PaywallTeaser from './PaywallTeaser'

vi.mock('../../context/AuthContext', () => ({ useIsPaid: () => false, useAuth: () => ({ isPaid: false }) }))
import CompassSurface from '../journal-2-0/surfaces/CompassSurface'
import JournalMobileNav from '../journal-2-0/JournalMobileNav'

afterEach(() => { delete window.uctNative })
const inApp = () => { window.uctNative = { platform: 'android', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }

function at(el, path = '/research/NVDA') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/subscribe" element={<p data-testid="no-access">no access screen</p>} />
        <Route path="*" element={el} />
      </Routes>
    </MemoryRouter>,
  )
}

test('Research teaser in the app: no teaser at all, the account goes to the no-access screen', () => {
  inApp()
  const { container } = at(<PaywallTeaser sym="NVDA" />)
  expect(screen.getByTestId('no-access')).toBeInTheDocument()
  expect(container.textContent).not.toMatch(/research|unlock|upgrade|not included|plan/i)
})

test('Research teaser on the web keeps its upgrade copy', () => {
  at(<PaywallTeaser sym="NVDA" />)
  expect(screen.getByRole('heading', { name: 'Unlock NVDA Research' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Upgrade to unlock/ })).toBeInTheDocument()
})

test('Compass surface for an account without access in the app: no teaser, the no-access screen', () => {
  inApp()
  const { container } = at(<CompassSurface />, '/journal/compass')
  expect(screen.getByTestId('no-access')).toBeInTheDocument()
  expect(container.textContent).not.toMatch(/compass|upgrade|not included/i)
})

test('Compass surface on the web keeps its teaser', () => {
  const { container } = at(<CompassSurface />, '/journal/compass')
  expect(container.textContent).toMatch(/Upgrade to unlock Compass\./)
})

test('the phone Journal rail leaves the locked Compass item out in the app and keeps it, locked, on the web', () => {
  inApp()
  const app = at(<JournalMobileNav />, '/journal')
  expect(app.container.querySelector('[data-locked="true"]')).toBeNull()
  expect(app.container.textContent).not.toMatch(/compass/i)
  expect(screen.getByText('Today')).toBeInTheDocument()
  app.unmount()
  delete window.uctNative
  const web = at(<JournalMobileNav />, '/journal')
  const locked = web.container.querySelector('[data-locked="true"]')
  expect(locked?.textContent).toMatch(/Compass/)
  expect(locked?.getAttribute('title')).toBe('Compass — upgrade to unlock AI coaching')
})

test('the desktop Journal rail skips its locked item where the client may not sell (same rule as the phone rail)', () => {
  const src = readFileSync('src/pages/journal-2-0/JournalLayout.jsx', 'utf8')
  expect(src).toContain('if (locked && !canSellOnWeb()) return null')
  expect(src).not.toMatch(/Not included|NOT_IN_PLAN/)
})

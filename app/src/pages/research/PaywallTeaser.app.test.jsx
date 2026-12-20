// QA pass 2 (2026-12-21), owner decision 3: the locked Research teaser and Compass surface are neutral in the apps.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, afterEach, test, expect } from 'vitest'
import PaywallTeaser from './PaywallTeaser'

vi.mock('../../context/AuthContext', () => ({ useIsPaid: () => false }))
import CompassSurface from '../journal-2-0/surfaces/CompassSurface'

afterEach(() => { delete window.uctNative })
const inApp = () => { window.uctNative = { platform: 'android', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }

test('Research teaser in the app: no "Unlock", no upgrade button, says it is not in the plan', () => {
  inApp()
  const { container } = render(<MemoryRouter><PaywallTeaser sym="NVDA" /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'NVDA Research' })).toBeInTheDocument()
  expect(screen.getByText('Not included in your current plan.')).toBeInTheDocument()
  expect(container.textContent).not.toMatch(/unlock|upgrade/i)
  expect(screen.queryByRole('button')).toBeNull()
})

test('Research teaser on the web keeps its upgrade copy', () => {
  render(<MemoryRouter><PaywallTeaser sym="NVDA" /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'Unlock NVDA Research' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Upgrade to unlock/ })).toBeInTheDocument()
})

test('Compass surface for a free member in the app says it is not in the plan, without "Upgrade"', () => {
  inApp()
  const { container } = render(<CompassSurface />)
  expect(container.textContent).toMatch(/Not included in your current plan\./)
  expect(container.textContent).not.toMatch(/upgrade/i)
})

test('the Journal rails title the locked Compass item neutrally where the client may not sell', async () => {
  const { readFileSync } = await import('node:fs')
  for (const f of ['JournalLayout.jsx', 'JournalMobileNav.jsx']) {
    const src = readFileSync(`src/pages/journal-2-0/${f}`, 'utf8')
    expect(src, f).toContain("title={canSellOnWeb() ? 'Compass — upgrade to unlock AI coaching' : `Compass — ${NOT_IN_PLAN}`}")
    expect(src.match(/upgrade to unlock AI coaching/g), f).toHaveLength(1)
  }
})

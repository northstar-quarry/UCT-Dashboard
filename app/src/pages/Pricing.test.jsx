import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, test, expect } from 'vitest'

// Controllable auth state (mirrors the JournalLayout.test pattern).
let mockAuth
vi.mock('../context/AuthContext', () => ({
  useAuth: () => mockAuth,
}))
// UIcon → inert span so the test is isolated from the SVG registry.
vi.mock('../components/ui/UIcon', () => ({
  default: ({ name }) => <span data-icon={name} />,
}))

import Pricing from './Pricing'

function renderPricing() {
  return render(
    <MemoryRouter>
      <Pricing />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mockAuth = {
    user: null,
    plan: 'free',
    trial: null,
    subscription: null,
    annualAvailable: false,
    startCheckout: vi.fn(),
  }
})

test('renders the single UCT Intelligence plan — no free tier card', () => {
  renderPricing()
  expect(screen.getByRole('heading', { name: /UCT Intelligence/i })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: /Free forever/i })).toBeNull()
})

test('shows the annual $2,000 headline and reveals $200 monthly on toggle', () => {
  renderPricing()
  expect(screen.getByText('$2,000')).toBeInTheDocument()
  expect(screen.getByText(/two months free vs monthly/i)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /Monthly/i }))
  expect(screen.getByText('$200')).toBeInTheDocument()
})

test('offers no free trial anywhere on the page (owner decision 2026-12-19)', () => {
  const { container } = renderPricing()
  expect(container.textContent).not.toMatch(/free trial|\$0 today|7-day/i)
  expect(screen.getAllByText(/Full access the moment you subscribe/i).length).toBeGreaterThan(0)
  const subscribe = screen.getAllByRole('link', { name: /^Subscribe$/ })
  expect(subscribe.length).toBeGreaterThan(0)
  subscribe.forEach((l) => expect(l).toHaveAttribute('href', '/signup'))
})

test('states one-click cancel, published refunds, and data export', () => {
  renderPricing()
  expect(screen.getAllByText(/Cancel in one click/i).length).toBeGreaterThan(0)
  expect(screen.getByText(/access runs to the end of the period you paid for/i)).toBeInTheDocument()
  expect(screen.getByText(/Your data exports completely, always/i)).toBeInTheDocument()
})

test('includes the honest scope line', () => {
  renderPricing()
  expect(screen.getByText(/Built for US stock & options traders/i)).toBeInTheDocument()
})

test('includes the TradeZella comparison line', () => {
  renderPricing()
  expect(screen.getByText(/TradeZella sells a journal for \$399\/yr/i)).toBeInTheDocument()
})

test('signed-out CTAs point at /signup', () => {
  renderPricing()
  const signupLinks = screen.getAllByRole('link').filter((l) => l.getAttribute('href') === '/signup')
  expect(signupLinks.length).toBeGreaterThan(0)
})

test('shows the annual-billing-coming-online note when annual is not configured', () => {
  renderPricing()
  expect(screen.getByText(/Annual billing is coming online/i)).toBeInTheDocument()
})

test('paid user sees the "You\'re in" state, not a checkout button', () => {
  mockAuth = { user: { role: 'member' }, plan: 'pro', trial: null, annualAvailable: true, startCheckout: vi.fn() }
  renderPricing()
  expect(screen.getByText(/You're in\./i)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Subscribe/i })).toBeNull()
})

test('a member still inside a legacy trial window sees days-left + the plain Subscribe CTA', () => {
  mockAuth = { user: { role: 'member' }, plan: 'free', trial: { active: true, days_left: 3 }, subscription: null, annualAvailable: true, startCheckout: vi.fn() }
  renderPricing()
  expect(screen.getByText(/3 days left/i)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Subscribe — \$2,000\/yr/i })).toBeInTheDocument()
})

test('never-subscribed logged-in user gets the plain Subscribe CTA and it starts checkout', () => {
  const startCheckout = vi.fn()
  mockAuth = { user: { role: 'member' }, plan: 'free', trial: null, subscription: null, annualAvailable: true, startCheckout }
  renderPricing()
  const btn = screen.getByRole('button', { name: /^Subscribe — \$2,000\/yr billed annually/i })
  fireEvent.click(btn)
  expect(startCheckout).toHaveBeenCalledWith('annual')
  expect(screen.queryByText(/free trial/i)).toBeNull()
})

test('ex-subscriber sees the same plain Subscribe CTA', () => {
  mockAuth = { user: { role: 'member' }, plan: 'free', trial: null, subscription: { status: 'canceled', current_period_end: null }, annualAvailable: true, startCheckout: vi.fn() }
  renderPricing()
  expect(screen.getByRole('button', { name: /^Subscribe — /i })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /free trial/i })).toBeNull()
})

test('contains no emoji', () => {
  const { container } = renderPricing()
  const text = container.textContent || ''
  const emojiRe = /[\u{1F000}-\u{1FAFF}☀-➿]/u
  expect(emojiRe.test(text)).toBe(false)
  expect(text.includes('✓')).toBe(false)
  expect(text.includes('✗')).toBe(false)
})

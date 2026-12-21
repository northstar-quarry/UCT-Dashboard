// S9 CP1 follow-up — Login.jsx's post-login routing check was a second,
// independent copy of the paid-plan literal that dropped the active-trial
// clause AuthContext.jsx's canonical isPaid carries. A member on an active
// trial got routed to the free page immediately after signing in. Fixed by
// reading `data.paid_equiv` (the backend's own `_access_payload` answer,
// already on the login response) instead of re-deriving anything.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, test, expect } from 'vitest'

const navigateSpy = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return { ...actual, useNavigate: () => navigateSpy }
})

let loginImpl
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login: (...a) => loginImpl(...a), verifyTotp: vi.fn() }),
}))

import Login from './Login'

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <Login />
    </MemoryRouter>,
  )
}

async function submit() {
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.com' } })
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'pw' } })
  fireEvent.click(screen.getByRole('button', { name: /log in/i }))
  await waitFor(() => expect(navigateSpy).toHaveBeenCalled())
}

beforeEach(() => {
  navigateSpy.mockClear()
})

test('an active-trial member is routed to /dashboard, not the free page', async () => {
  // ⭐ THE DEFECT, AS AN INEQUALITY. Before the fix this routed to
  // /morning-wire: role is neither admin nor a paid plan, and the old check
  // never looked at trial at all.
  loginImpl = async () => ({
    user: { role: 'member' }, plan: 'free',
    trial: { active: true, days_left: 5 }, paid_equiv: true,
  })
  renderLogin()
  await submit()
  expect(navigateSpy).toHaveBeenCalledWith('/charts', { replace: true })
})

test('a genuinely free, non-trial member lands on the upgrade screen (no free page since 2026-10-02)', async () => {
  loginImpl = async () => ({
    user: { role: 'member' }, plan: 'free',
    trial: { active: false, days_left: 0 }, paid_equiv: false,
  })
  renderLogin()
  await submit()
  expect(navigateSpy).toHaveBeenCalledWith('/subscribe', { replace: true })
})

test('a paid-plan member still lands on /dashboard', async () => {
  loginImpl = async () => ({
    user: { role: 'member' }, plan: 'pro',
    trial: { active: false, days_left: 0 }, paid_equiv: true,
  })
  renderLogin()
  await submit()
  expect(navigateSpy).toHaveBeenCalledWith('/charts', { replace: true })
})

test('an admin still lands on /dashboard', async () => {
  loginImpl = async () => ({
    user: { role: 'admin' }, plan: 'free',
    trial: { active: false, days_left: 0 }, paid_equiv: true,
  })
  renderLogin()
  await submit()
  expect(navigateSpy).toHaveBeenCalledWith('/charts', { replace: true })
})

// App Store audit rank 10: inside the iPhone/iPad app the launch-list / sign-up line looped to /login
// (NoSaleInApp). There it is a members-only line pointing at the public /help page.
test('in the iOS app: no launch list and no sign-up link, a members line pointing at /help', () => {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [] }
  try {
    renderLogin()
    expect(screen.queryByText(/launch list/i)).toBeNull()
    expect(screen.queryByRole('link', { name: /create an account/i })).toBeNull()
    expect(screen.getByText(/UCT Intelligence is for members/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Help and support' }).getAttribute('href')).toBe('/help')
  } finally {
    delete window.uctNative
  }
})

test('in a browser the line is unchanged (launch list pre-launch, else create an account)', () => {
  renderLogin()
  expect(screen.queryByText(/UCT Intelligence is for members/)).toBeNull()
  const link = screen.queryByRole('link', { name: /join the launch list|create an account/i })
  expect(link).toBeTruthy()
})

// Lane X12 (owner decision D2, 2026-12-20): a device signed out because the account signed in on another device of
// the same kind lands here TOLD why (lib/signedOutReason.js), not on a bare form.
test('a device the guard signed out is told why; a plain visit is not', async () => {
  sessionStorage.setItem('uct-signed-out-reason', JSON.stringify({ reason: 'device_limit', by: 'web' }))
  const { unmount } = renderLogin()
  expect(screen.getByTestId('signed-out-why').textContent).toContain('another web browser')
  unmount()
  renderLogin()
  expect(screen.queryByTestId('signed-out-why')).toBeNull()
})

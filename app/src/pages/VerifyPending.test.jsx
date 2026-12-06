// /verify-pending showed "We sent a link to ." with a blank where the email belongs: the route is outside AuthGuard,
// so a signed-out visit (or a refresh while /me is loading) rendered the page with no user.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

let auth
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../components/auth/AuthShell', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../components/BrandSplash', () => ({ default: () => <div data-testid="splash" /> }))

import VerifyPending from './VerifyPending'

const at = () => render(
  <MemoryRouter initialEntries={['/verify-pending']}>
    <Routes>
      <Route path="/verify-pending" element={<VerifyPending />} />
      <Route path="/login" element={<div>LOGIN PAGE</div>} />
      <Route path="/" element={<div>HOME PAGE</div>} />
    </Routes>
  </MemoryRouter>,
)

beforeEach(() => { auth = { user: null, loading: false, logout: vi.fn() } })

describe('/verify-pending', () => {
  it('names the address the link went to', () => {
    auth.user = { email: 'new@example.com', email_verified: false }
    at()
    expect(screen.getByText('new@example.com')).toBeTruthy()
  })

  it('while the session is still loading: a splash, never a blank address', () => {
    auth.loading = true
    at()
    expect(screen.getByTestId('splash')).toBeTruthy()
    expect(screen.queryByText(/We sent a link to/)).toBeNull()
  })

  it('signed out: sends them to log in instead of a blank address', () => {
    at()
    expect(screen.getByText('LOGIN PAGE')).toBeTruthy()
  })

  it('already verified: nothing to wait for, straight into the app', () => {
    auth.user = { email: 'done@example.com', email_verified: true }
    at()
    expect(screen.getByText('HOME PAGE')).toBeTruthy()
  })

  it('a user with no email on file: plain wording, never an empty bold gap', () => {
    auth.user = { email_verified: false }
    at()
    expect(screen.getByText(/We sent a link to your email/)).toBeTruthy()
  })
})

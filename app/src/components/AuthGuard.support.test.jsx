// /support opens for EVERY signed-in member, paid or not (owner default 2026-12-23, provisional): a member whose plan
// lapsed can still read our reply and write to us. It is a door like /account/delete, not a free page: every other
// member page still sends a member without a plan to the upgrade screen.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import AuthGuard from './AuthGuard'
import { FREE_PAGES } from '../constants/freePages'

vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ maintenance: false }) })))

const auth = { user: { role: 'user', email_verified: true }, isPaid: false, loading: false }
// the login page of these tests says where it was asked to send the member after sign-in
function LoginPage() {
  const next = new URLSearchParams(useLocation().search).get('next')
  return <div>login page<span data-testid="next">{next ?? 'none'}</span></div>
}
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth, AuthProvider: ({ children }) => children }))

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AuthGuard />}>
          <Route path="/support" element={<div>support page</div>} />
          <Route path="/supporters" element={<div>some other page</div>} />
          <Route path="/dashboard" element={<div>dashboard page</div>} />
          <Route path="/settings" element={<div>settings page</div>} />
          <Route path="/admin" element={<div>admin page</div>} />
          <Route path="/charts" element={<div>charts page</div>} />
        </Route>
        <Route path="/subscribe" element={<div>upgrade screen</div>} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/verify-pending" element={<div>verify page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('AuthGuard: /support', () => {
  it('a member without a plan reaches Support', async () => {
    renderAt('/support')
    expect(await screen.findByText('support page')).toBeInTheDocument()
    expect(screen.queryByText('upgrade screen')).toBeNull()
  })

  it('the link in a reply email (/support?t=<id>) opens for them too', async () => {
    renderAt('/support?t=11111111-2222-3333-4444-555555555555')
    expect(await screen.findByText('support page')).toBeInTheDocument()
  })

  for (const paidPage of ['/dashboard', '/settings', '/supporters']) {
    it(`CONTROL: the same member is still sent to the upgrade screen from ${paidPage}`, async () => {
      renderAt(paidPage)
      expect(await screen.findByText('upgrade screen')).toBeInTheDocument()
      expect(screen.queryByText(/dashboard page|settings page|some other page/)).toBeNull()
    })
  }

  it('it is a door, not a free page: FREE_PAGES stays empty', () => {
    expect(FREE_PAGES).toEqual([])
  })

  it('signed out, Support still asks for sign-in', async () => {
    const saved = auth.user
    auth.user = null
    try {
      renderAt('/support')
      expect(await screen.findByText('login page')).toBeInTheDocument()
      expect(screen.queryByText('support page')).toBeNull()
    } finally { auth.user = saved }
  })

  // 2026-12-27: the button in a reply email is /support?t=<id>. Signed out, the sign-in used to end on the home
  // page and the conversation was lost. The way back now rides the login address, as a quick action's does.
  describe('signed out, a link into Support comes back to it after sign-in', () => {
    const signedOut = async (path) => {
      const saved = auth.user
      auth.user = null
      try {
        renderAt(path)
        expect(await screen.findByText('login page')).toBeInTheDocument()
        return screen.getByTestId('next').textContent
      } finally { auth.user = saved }
    }

    it('the reply email (/support?t=<id>) keeps its conversation', async () => {
      expect(await signedOut('/support?t=11111111-2222-3333-4444-555555555555')).toBe('/support?t=11111111-2222-3333-4444-555555555555')
    })

    it('plain /support comes back to Support', async () => {
      expect(await signedOut('/support')).toBe('/support')
    })

    it("the owner's notice (/admin?section=support&t=<id>) keeps its conversation", async () => {
      expect(await signedOut('/admin?section=support&t=11111111-2222-3333-4444-555555555555'))
        .toBe('/admin?section=support&t=11111111-2222-3333-4444-555555555555')
    })

    it("the digest's link to a card of the inbox keeps the card (#from-discord)", async () => {
      expect(await signedOut('/admin?section=support#from-discord')).toBe('/admin?section=support#from-discord')
    })

    for (const other of ['/dashboard', '/settings', '/admin', '/admin?section=members', '/supporters', '/charts?t=1']) {
      it(`CONTROL: ${other} still goes to plain /login`, async () => {
        expect(await signedOut(other)).toBe('none')
      })
    }
  })

  it('an unverified member is still asked to verify first', async () => {
    const saved = auth.user
    auth.user = { role: 'user', email_verified: false }
    try {
      renderAt('/support')
      expect(await screen.findByText('verify page')).toBeInTheDocument()
      expect(screen.queryByText('support page')).toBeNull()
    } finally { auth.user = saved }
  })
})

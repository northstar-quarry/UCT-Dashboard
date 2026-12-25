// /support opens for EVERY signed-in member, paid or not (owner default 2026-12-23, provisional): a member whose plan
// lapsed can still read our reply and write to us. It is a door like /account/delete, not a free page: every other
// member page still sends a member without a plan to the upgrade screen.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import AuthGuard from './AuthGuard'
import { FREE_PAGES } from '../constants/freePages'

vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ maintenance: false }) })))

const auth = { user: { role: 'user', email_verified: true }, isPaid: false, loading: false }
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
        </Route>
        <Route path="/subscribe" element={<div>upgrade screen</div>} />
        <Route path="/login" element={<div>login page</div>} />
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

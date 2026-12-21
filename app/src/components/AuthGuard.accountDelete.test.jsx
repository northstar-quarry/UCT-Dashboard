// /account/delete is reachable for EVERY signed-in member, paid or not (iOS app program PR-7b;
// App Store Guideline 5.1.1(v): deleting an account must not need a plan).
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import AuthGuard from './AuthGuard'

vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))

const auth = { user: { role: 'user', email_verified: true }, isPaid: false, loading: false }
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth, AuthProvider: ({ children }) => children }))

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AuthGuard />}>
          <Route path="/account/delete" element={<div>delete page</div>} />
          <Route path="/settings" element={<div>settings page</div>} />
        </Route>
        <Route path="/subscribe" element={<div>subscribe page</div>} />
        <Route path="/login" element={<div>login page</div>} />
        <Route path="*" element={<div>bounced</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('AuthGuard: /account/delete', () => {
  it('a member without a plan reaches the delete page', async () => {
    renderAt('/account/delete')
    expect(await screen.findByText('delete page')).toBeTruthy()
  })

  it('CONTROL: the same member is still turned away from a paid page', async () => {
    renderAt('/settings')
    expect(await screen.findByText(/bounced|subscribe page/)).toBeTruthy()
    expect(screen.queryByText('settings page')).toBeNull()
  })

  it('signed out, the delete page still asks for sign-in', async () => {
    const saved = auth.user
    auth.user = null
    try {
      renderAt('/account/delete')
      expect(await screen.findByText('login page')).toBeTruthy()
    } finally { auth.user = saved }
  })
})

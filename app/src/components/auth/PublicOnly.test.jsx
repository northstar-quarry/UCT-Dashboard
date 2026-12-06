// Review finding #1 (2026-12-05): login() sets the user BEFORE it returns, and /login sits inside PublicOnly. Without a
// hold, PublicOnly redirected to /charts in the same render, the flare never showed, and the flare's timer then fired a
// SECOND navigation (a ?next= login bounced through /charts). This rail renders the REAL route wrapper.
import { createContext, useContext, useState } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { describe, it, expect, vi, afterEach } from 'vitest'

const Ctx = createContext(null)
vi.mock('../../context/AuthContext', () => ({ useAuth: () => useContext(Ctx) }))
vi.mock('../../utils/comingSoon', () => ({ COMING_SOON: false }))

import PublicOnly from './PublicOnly'
import Login from '../../pages/Login'

function FakeAuth({ children }) {
  const [user, setUser] = useState(null)
  const login = async () => { const data = { paid_equiv: true, user: { id: 1 } }; setUser(data.user); return data }
  return <Ctx.Provider value={{ user, isPaid: !!user, loading: false, login, verifyTotp: vi.fn() }}>{children}</Ctx.Provider>
}
const visits = []
function Where({ name }) { const l = useLocation(); visits.push(name + l.pathname); return <p>{name}</p> }

afterEach(() => { vi.useRealTimers(); visits.length = 0 })

describe('a correct log in inside the real PublicOnly route', () => {
  it('shows the flare, then opens ?next= directly (never /charts first)', async () => {
    vi.useFakeTimers()
    const { container } = render(
      <FakeAuth>
        <MemoryRouter initialEntries={['/login?next=/capture/authorize']}>
          <Routes>
            <Route path="/login" element={<PublicOnly><Login /></PublicOnly>} />
            <Route path="/charts" element={<Where name="charts" />} />
            <Route path="/capture/authorize" element={<Where name="capture" />} />
          </Routes>
        </MemoryRouter>
      </FakeAuth>,
    )
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Log in' })) })
    expect(container.querySelector('[data-auth-mark]')).toHaveAttribute('data-celebrating', 'true')
    await act(async () => { vi.advanceTimersByTime(400) })
    expect(screen.getByText('capture')).toBeInTheDocument()
    expect(visits.some((v) => v.startsWith('charts'))).toBe(false)
  })
})

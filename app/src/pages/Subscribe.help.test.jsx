// The upgrade screen says where to ask (2026-12-28). A member with no plan lands here from every page, and the only
// way to reach us was the small "Help" in the footer.
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'm@local.dev' }, startCheckout: vi.fn(), logout: vi.fn() }),
}))

import Subscribe from './Subscribe'

describe('Subscribe: a clear way to ask', () => {
  it('has a line of its own with a link to Help, above Log out', () => {
    render(<MemoryRouter><Subscribe /></MemoryRouter>)
    const ask = screen.getByRole('link', { name: 'Ask us' })
    expect(ask.getAttribute('href')).toBe('/help')
    expect(ask.closest('p').textContent).toMatch(/Have a question, or something is not working\?/)
    const logOut = screen.getByRole('button', { name: 'Log out' })
    expect(ask.compareDocumentPosition(logOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // the subscribe button is still the first thing to press
    const subscribe = screen.getByRole('button', { name: /Subscribe/ })
    expect(subscribe.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

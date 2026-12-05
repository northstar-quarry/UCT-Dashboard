// The sign-in screens on the Signature shell (owner's pick D5, 2026-12-05).
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const nav = vi.fn()
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => nav }))

const login = vi.fn()
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login, verifyTotp: vi.fn(), signup: vi.fn(), refetch: vi.fn(), logout: vi.fn(), user: { email: 'a@b.co' } }),
}))

let comingSoon = false
vi.mock('../utils/comingSoon', () => ({ get COMING_SOON() { return comingSoon } }))

import Login from './Login'
import Signup from './Signup'
import ForgotPassword from './ForgotPassword'
import ResetPassword from './ResetPassword'
import PasswordField from './PasswordField'

const at = (el, path = '/') => render(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>)

beforeEach(() => { vi.clearAllMocks(); comingSoon = false; sessionStorage.clear() })

describe('Show / Hide on a password', () => {
  it('flips the field between hidden and shown, and says which', () => {
    at(<PasswordField id="pw" label="Password" value="" onChange={() => {}} autoComplete="current-password" />)
    const input = screen.getByLabelText('Password')
    const btn = screen.getByRole('button', { name: 'Show password' })
    expect(input).toHaveAttribute('type', 'password')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(btn)
    expect(input).toHaveAttribute('type', 'text')
    // One fixed name plus the pressed state: never "Hide password, pressed" (review minor #6).
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true')
    expect(btn).toHaveTextContent('Hide')
  })
})

describe('busy versus unavailable buttons (review minor #4)', () => {
  it('a button that is only unavailable is not marked busy; a working one is', async () => {
    let finish
    login.mockReturnValue(new Promise((r) => { finish = r }))
    at(<Login />, '/login')
    expect(screen.getByRole('button', { name: 'Log in' })).not.toHaveAttribute('aria-busy', 'true')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /logging in/i })).toHaveAttribute('aria-busy', 'true'))
    finish({ requires_totp: true, challenge_token: 'c' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Verify' })).toHaveAttribute('aria-busy', 'false')
  })
})

describe('Log in', () => {
  it('says "Log in" in sentence case and starts the cursor in Email', () => {
    at(<Login />, '/login')
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveFocus()
  })

  it('pre-launch still points new people at the launch list on the holding page', () => {
    comingSoon = true
    at(<Login />, '/login')
    expect(screen.getByRole('link', { name: 'Join the launch list' })).toHaveAttribute('href', '/')
  })

  it('after launch the footer offers Create an account', () => {
    at(<Login />, '/login')
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup')
  })

  it('a correct log in flares the mark, then opens the app', async () => {
    login.mockResolvedValue({ paid_equiv: true })
    const { container } = at(<Login />, '/login')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
    await waitFor(() => expect(container.querySelector('[data-auth-mark]')).toHaveAttribute('data-celebrating', 'true'))
    await waitFor(() => expect(nav).toHaveBeenCalledWith('/charts', { replace: true }))
  })
})

describe('Create account', () => {
  it('tells the truth about what comes next (no free accounts since 2026-10-02)', () => {
    at(<Signup />, '/signup')
    expect(screen.getByText("It takes a minute. You'll choose your plan next.")).toBeInTheDocument()
    expect(screen.queryByText(/free account/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument()
  })

  it('ticks "At least 8 characters" once the password is long enough', () => {
    at(<Signup />, '/signup')
    const hint = screen.getByText('At least 8 characters').closest('[data-ok]')
    expect(hint).toHaveAttribute('data-ok', 'false')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: '1234567' } })
    expect(hint).toHaveAttribute('data-ok', 'false')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: '12345678' } })
    expect(hint).toHaveAttribute('data-ok', 'true')
  })

  it('links the Terms and Privacy policy it asks people to agree to', () => {
    at(<Signup />, '/signup')
    const legal = screen.getByText(/by creating an account/i)
    expect(legal.querySelector('a[href="/terms"]')).not.toBeNull()
    expect(legal.querySelector('a[href="/privacy"]')).not.toBeNull()
  })
})

describe('the other screens', () => {
  it('Reset your password: one email field and "Send reset link"', () => {
    at(<ForgotPassword />, '/forgot-password')
    expect(screen.getByRole('button', { name: 'Send reset link' })).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveFocus()
  })

  it('Set a new password: the 8-character square and both fields', () => {
    at(<ResetPassword />, '/reset-password?token=t')
    expect(screen.getByText('At least 8 characters')).toBeInTheDocument()
    expect(screen.getByLabelText('New password')).toBeInTheDocument()
    expect(screen.getByLabelText('Confirm new password')).toBeInTheDocument()
  })
})

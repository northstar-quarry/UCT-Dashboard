// The phone app's no-access screen: no price, no trial, no buy button or link; Sign out + Delete account.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const auth = { user: { email: 'member@example.test' }, isPaid: false, loading: false, logout: vi.fn(async () => {}) }
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))

import NoAccessInApp from './NoAccessInApp'
import PlanAccess from './settings/PlanAccess'
import AuthShell from '../components/auth/AuthShell'

const SELLING = /\$|subscribe|pricing|trial|whop|manage billing|upgrade|plans?\b/i

afterEach(() => {
  cleanup()
  delete window.uctNative
  vi.restoreAllMocks()
})

describe('NoAccessInApp', () => {
  it('says what is true and offers only Sign out and Delete account', () => {
    render(<MemoryRouter><NoAccessInApp /></MemoryRouter>)
    const text = document.body.textContent
    expect(text).toMatch(/doesn.t include access/)
    expect(text).not.toMatch(SELLING)
    // only the shell's own links (logo home, Help, Terms, Privacy): nothing that points to a place to buy. DERIVED from
    // AuthShell, never restated: the shell gained /help (2fac4e349e, App Store lane G2) and a hand-typed list went red.
    const hrefs = () => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href')).sort()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeTruthy()
    const page = hrefs()
    cleanup()
    render(<MemoryRouter><AuthShell /></MemoryRouter>)
    const shell = hrefs()
    expect(shell).toContain('/terms')   // control: the shell's links were read at all
    expect(page).toEqual(shell)
    expect(page.filter((h) => SELLING.test(h))).toEqual([])
  })

  it('Delete account sends the same request as Settings, with the password and the typed sentence', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"request_id":"r"}', { status: 200 }))
    render(<MemoryRouter><NoAccessInApp /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }))
    const submit = screen.getAllByRole('button', { name: 'Delete account' }).find((b) => b.type === 'submit')
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'delete my account' } })
    fireEvent.click(submit)
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Deletion requested/))
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe('/api/auth/request-deletion')
    expect(JSON.parse(init.body)).toEqual({ password: 'pw', reason: '', confirmation: 'delete my account' })
  })
})

describe('PlanAccess inside the iOS app', () => {
  it('states the plan and shows no price and no subscribe button', () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 1, billingMode: 'none', capabilities: [] }
    for (const [plan, trial] of [['free', { active: true, days_left: 3 }], ['free', null]]) {
      render(<PlanAccess user={{ role: 'member' }} plan={plan} trial={trial} onSubscribe={vi.fn()} />)
      const card = screen.getByTestId('settings-plan-access')
      expect(card.textContent).not.toMatch(/\$|Subscribe to Pro/)
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
  })
})

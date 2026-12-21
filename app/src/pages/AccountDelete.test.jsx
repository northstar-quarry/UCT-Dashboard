// /account/delete (iOS app program PR-7b; App Store Guideline 5.1.1(v)). Asserted by rendered text
// and by the request the server receives.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const auth = { user: { email: 'member@example.test' }, loading: false, logout: vi.fn(async () => {}) }
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))

import AccountDelete from './AccountDelete'
import { scheduledCopy, deletionDate } from '../lib/accountDeletion'

const calls = []
function serve(status, replies = {}) {
  calls.length = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push([init?.method || 'GET', url, init?.body ? JSON.parse(init.body) : undefined])
    if (url === '/api/auth/delete-account/status') return new Response(JSON.stringify(status), { status: 200 })
    const [code, body] = replies[url] || [200, {}]
    return new Response(JSON.stringify(body), { status: code })
  })
}

function fill({ totp } = {}) {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
  if (totp) fireEvent.change(screen.getByLabelText('Two-factor code'), { target: { value: totp } })
  fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'delete my account' } })
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); auth.logout.mockClear() })

describe('AccountDelete', () => {
  it('the sentence names the date, the cancellation and how to undo it', () => {
    expect(deletionDate('2027-01-18T03:00:00Z')).toBe('January 18, 2027')
    expect(scheduledCopy('2027-01-18T03:00:00Z')).toBe(
      'Your account and data will be permanently deleted on January 18, 2027. Your subscription is cancelled now '
      + 'and won\u2019t renew. You can cancel the deletion until then by signing in.')
  })

  it('self-serve: schedules, signs this device out, and shows the date', async () => {
    serve({ enabled: true, grace_days: 30, totp_enabled: false, request: null },
      { '/api/auth/delete-account': [200, { status: 'scheduled', scheduled_for: '2027-01-18T03:00:00Z' }] })
    render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    expect(await screen.findByText(/permanently deleted within 30 days\. Nothing is erased before then/)).toBeTruthy()
    const submit = screen.getByRole('button', { name: 'Delete my account' })
    expect(submit.disabled).toBe(true)
    fill()
    fireEvent.click(submit)
    expect(await screen.findByText(/permanently deleted on January 18, 2027/)).toBeTruthy()
    expect(screen.getByText(/signed out on every device/)).toBeTruthy()
    expect(calls.find((c) => c[1] === '/api/auth/delete-account')).toEqual(
      ['POST', '/api/auth/delete-account', { password: 'pw', reason: '', confirmation: 'delete my account', totp_code: null }])
    expect(auth.logout).toHaveBeenCalled()
  })

  it('asks two-factor members for their code', async () => {
    serve({ enabled: true, grace_days: 30, totp_enabled: true, request: null })
    render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    await screen.findByLabelText('Two-factor code')
    fill()
    expect(screen.getByRole('button', { name: 'Delete my account' }).disabled).toBe(true)
    fill({ totp: '123456' })
    expect(screen.getByRole('button', { name: 'Delete my account' }).disabled).toBe(false)
  })

  it('a scheduled deletion shows the date and cancels', async () => {
    serve({ enabled: true, grace_days: 30, request: { status: 'scheduled', scheduled_for: '2027-01-18T03:00:00Z' } },
      { '/api/auth/delete-account/cancel': [200, { canceled: true }] })
    render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    expect(await screen.findByText(/permanently deleted on January 18, 2027/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel deletion' }))
    expect(await screen.findByText(/Deletion cancelled. Your account stays/)).toBeTruthy()
    expect(calls.map((c) => c[0] + ' ' + c[1])).toContain('POST /api/auth/delete-account/cancel')
  })

  it('flag off: files the support-ticket request and never signs out', async () => {
    serve({ enabled: false, grace_days: 30, request: null },
      { '/api/auth/request-deletion': [200, { request_id: 'r', ticket_id: 't' }] })
    render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    await screen.findByText('Delete your account')
    expect(screen.queryByText(/deleted within/)).toBeNull()
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }))
    expect(await screen.findByText(/Deletion requested/)).toBeTruthy()
    expect(calls.map((c) => c[1])).toContain('/api/auth/request-deletion')
    expect(auth.logout).not.toHaveBeenCalled()
  })

  it('a refusal is shown and nothing changes', async () => {
    serve({ enabled: true, grace_days: 30, request: null },
      { '/api/auth/delete-account': [401, { detail: 'Password is incorrect' }] })
    render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    await screen.findByText('Delete your account')
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Password is incorrect'))
    expect(auth.logout).not.toHaveBeenCalled()
  })

  // QA pass 1 (2026-12-20): the phone app names no payment service (App Store 3.1.1); the web keeps the Whop line.
  it('names Whop on the web, and no payment service inside the phone app', async () => {
    serve({ enabled: true, grace_days: 30, request: null })
    const { unmount } = render(<MemoryRouter><AccountDelete /></MemoryRouter>)
    await screen.findByText('Delete your account')
    expect(screen.getByText(/If you pay through Whop, cancel that billing on Whop\./)).toBeTruthy()
    unmount()
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    try {
      render(<MemoryRouter><AccountDelete /></MemoryRouter>)
      await screen.findByText('Delete your account')
      expect(screen.queryByText(/Whop/)).toBeNull()
      expect(screen.getByText(/If you pay for a plan outside this app, cancel that billing where you started it\./)).toBeTruthy()
    } finally {
      delete window.uctNative
    }
  })
})

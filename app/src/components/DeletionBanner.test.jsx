// The site banner while a deletion is scheduled (iOS app program PR-7b).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const auth = { user: { id: 'u', email: 'm@example.test' } }
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))

import DeletionBanner from './DeletionBanner'

function serve(status) {
  const calls = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push([init?.method || 'GET', url])
    if (url === '/api/auth/delete-account/status') return new Response(JSON.stringify(status), { status: 200 })
    return new Response('{"canceled":true}', { status: 200 })
  })
  return calls
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('DeletionBanner', () => {
  it('shows the date with Cancel deletion, and leaves when cancelled', async () => {
    const calls = serve({ enabled: true, request: { status: 'scheduled', scheduled_for: '2027-01-18T03:00:00Z' } })
    render(<DeletionBanner />)
    expect(await screen.findByText('Your account will be deleted on January 18, 2027.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel deletion' }))
    await waitFor(() => expect(screen.queryByTestId('deletion-banner')).toBeNull())
    expect(calls).toContainEqual(['POST', '/api/auth/delete-account/cancel'])
  })

  it('renders nothing with no scheduled deletion or with the flag off', async () => {
    for (const status of [{ enabled: true, request: null },
      { enabled: false, request: { status: 'scheduled', scheduled_for: '2027-01-18T03:00:00Z' } }]) {
      serve(status)
      const { container } = render(<DeletionBanner />)
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
      expect(container.textContent).toBe('')
      cleanup(); vi.restoreAllMocks()
    }
  })
})

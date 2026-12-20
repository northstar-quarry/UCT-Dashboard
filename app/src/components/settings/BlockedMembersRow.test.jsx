// iOS PR-6: Settings > Profile > Blocked members. Absent while blocking is off (404).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BlockedMembersRow from './BlockedMembersRow'

afterEach(() => vi.restoreAllMocks())

describe('BlockedMembersRow', () => {
  it('renders nothing while blocking is off', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    const { container } = render(<BlockedMembersRow />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('lists blocked members and unblocks one', async () => {
    const calls = []
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push([init?.method || 'GET', url])
      return { ok: true, json: async () => ({ blocks: [{ member_id: 'u-b', name: 'Bob' }] }) }
    })
    render(<BlockedMembersRow />)
    expect(await screen.findByText('Bob')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unblock Bob' }))
    expect(await screen.findByText("Bob is unblocked. You'll see their posts again.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unblock Bob' })).toBeNull()
    expect(calls).toContainEqual(['DELETE', '/api/community/blocks/u-b'])
  })
})

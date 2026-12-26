// The shared read of the public service status (2026-12-26): asked for only while something that shows it is open,
// one request however many places show it, and "unknown" (null) rather than a made-up answer when the read fails.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useSupportStatus, { SUPPORT_STATUS_KEY } from './useSupportStatus'

let answer

beforeEach(() => {
  answer = () => ({ ok: true, json: async () => ({ status: 'operational', components: [], notice: { text: 'Charts are slow right now.' } }) })
  globalThis.fetch = vi.fn(async () => answer())
})
afterEach(() => { vi.restoreAllMocks() })

function Shows({ on, name = 'one' }) {
  const status = useSupportStatus(on)
  return <output data-testid={name}>{status ? status.notice?.text || status.status : 'unknown'}</output>
}
const mount = (ui) => render(<SWRConfig value={{ provider: () => new Map() }}>{ui}</SWRConfig>)

describe('useSupportStatus', () => {
  it('asks nothing while nothing that shows it is open', async () => {
    mount(<Shows on={false} />)
    await new Promise((r) => setTimeout(r, 30))
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(screen.getByTestId('one').textContent).toBe('unknown')
  })

  it('once open, reads the public status route and hands the body over', async () => {
    mount(<Shows on />)
    await waitFor(() => expect(screen.getByTestId('one').textContent).toBe('Charts are slow right now.'))
    expect(globalThis.fetch).toHaveBeenCalledWith(SUPPORT_STATUS_KEY)
    expect(SUPPORT_STATUS_KEY).toBe('/api/support/status')
  })

  it('two places that show it share one request', async () => {
    mount(<><Shows on name="one" /><Shows on name="two" /></>)
    await waitFor(() => expect(screen.getByTestId('two').textContent).toBe('Charts are slow right now.'))
    expect(screen.getByTestId('one').textContent).toBe('Charts are slow right now.')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the server refuses', () => ({ ok: false, status: 503, json: async () => ({}) })],
    ['the request never arrives', () => { throw new TypeError('Failed to fetch') }],
  ])('when %s the status stays unknown: nothing is said to be wrong, or right', async (_what, fails) => {
    answer = fails
    mount(<Shows on />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.getByTestId('one').textContent).toBe('unknown')
  })
})

// Quiet hours (Settings > Notifications, owner's pick B, 2026-12-06): push and email held back in a daily ET window.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import QuietHoursRow, { toHHMM, toMinutes } from './QuietHoursRow'

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
const rule = (patch = {}) => ({ email: true, push: true, webhook: true, suspended: false, quiet_start: null, quiet_end: null, quiet_now: false, ...patch })

describe('<QuietHoursRow>', () => {
  it('converts between minutes and HH:MM', () => {
    expect(toHHMM(1260)).toBe('21:00'); expect(toHHMM(5)).toBe('00:05')
    expect(toMinutes('07:30')).toBe(450)
  })
  it('renders nothing while the routing surface is dark (404)', async () => {
    const fetcher = vi.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }))
    const { container } = render(<QuietHoursRow fetcher={fetcher} />)
    await waitFor(() => expect(fetcher).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
  it('off by default; turning it on saves 8 PM to 7 AM ET', async () => {
    const fetcher = vi.fn((url, init) => (init?.method === 'PUT'
      ? ok(rule({ quiet_start: 1200, quiet_end: 420 })) : ok(rule())))
    render(<QuietHoursRow fetcher={fetcher} />)
    const sw = await screen.findByRole('checkbox', { name: 'Quiet hours' })
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Quiet hours' }).getAttribute('aria-checked')).toBe('true'))
    const put = fetcher.mock.calls.find(([, i]) => i?.method === 'PUT')
    expect(put[0]).toBe('/api/alerts/routing/quiet')
    expect(JSON.parse(put[1].body)).toEqual({ start: 1200, end: 420 })
    expect(screen.getByLabelText('Quiet from').value).toBe('20:00')
  })
  it('editing a time saves the window; turning off clears it', async () => {
    let cur = rule({ quiet_start: 1200, quiet_end: 420 })
    const fetcher = vi.fn((url, init) => {
      if (init?.method === 'PUT') { const b = JSON.parse(init.body); cur = rule({ quiet_start: b.start, quiet_end: b.end }) }
      return ok(cur)
    })
    render(<QuietHoursRow fetcher={fetcher} />)
    fireEvent.change(await screen.findByLabelText('Quiet until'), { target: { value: '06:30' } })
    await waitFor(() => expect(cur.quiet_end).toBe(390))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Quiet hours' }))
    await waitFor(() => expect(cur.quiet_start).toBe(null))
  })
  it('says when quiet hours are on right now', async () => {
    const fetcher = vi.fn(() => ok(rule({ quiet_start: 1200, quiet_end: 420, quiet_now: true })))
    render(<QuietHoursRow fetcher={fetcher} />)
    expect(await screen.findByText(/Quiet now/)).toBeTruthy()
  })
})

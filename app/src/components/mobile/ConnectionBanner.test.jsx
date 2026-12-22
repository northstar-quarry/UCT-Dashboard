import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ConnectionBanner, { OFFLINE_DELAY_MS, RECOVERING_DELAY_MS } from './ConnectionBanner'

function fakeRecovery(initial = 'idle') {
  let state = initial
  const ls = new Set()
  return {
    getState: () => state,
    subscribe: (l) => { ls.add(l); return () => ls.delete(l) },
    set: (s) => { state = s; for (const l of ls) l(s) },
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test('idle: nothing is drawn', () => {
  render(<ConnectionBanner recovery={fakeRecovery()} desktop={false} />)
  expect(screen.queryByRole('status')).toBeNull()
})

test('a brief reconnect that finishes inside the delay never shows', () => {
  const r = fakeRecovery()
  render(<ConnectionBanner recovery={r} desktop={false} />)
  act(() => r.set('recovering'))
  act(() => { vi.advanceTimersByTime(RECOVERING_DELAY_MS - 100) })
  expect(screen.queryByRole('status')).toBeNull()
  act(() => r.set('idle'))
  act(() => { vi.advanceTimersByTime(5000) })
  expect(screen.queryByRole('status')).toBeNull()
})

test('a blip offline shorter than the delay never shows', () => {
  const r = fakeRecovery()
  render(<ConnectionBanner recovery={r} desktop={false} />)
  act(() => r.set('offline'))
  act(() => { vi.advanceTimersByTime(OFFLINE_DELAY_MS - 100) })
  expect(screen.queryByRole('status')).toBeNull()
  act(() => r.set('idle'))
  act(() => { vi.advanceTimersByTime(5000) })
  expect(screen.queryByRole('status')).toBeNull()
})

test('offline that lasts shows, switches straight to Reconnecting, and leaves when idle', () => {
  const r = fakeRecovery()
  render(<ConnectionBanner recovery={r} desktop={false} />)
  act(() => r.set('offline'))
  act(() => { vi.advanceTimersByTime(OFFLINE_DELAY_MS) })
  expect(screen.getByRole('status')).toHaveTextContent(/Offline/)
  act(() => r.set('recovering'))
  expect(screen.getByRole('status')).toHaveTextContent('Reconnecting')
  act(() => r.set('idle'))
  expect(screen.queryByRole('status')).toBeNull()
})

test('offline at load shows after the delay', () => {
  render(<ConnectionBanner recovery={fakeRecovery('offline')} desktop={false} />)
  expect(screen.queryByRole('status')).toBeNull()
  act(() => { vi.advanceTimersByTime(OFFLINE_DELAY_MS) })
  expect(screen.getByRole('status')).toHaveAttribute('data-connection', 'offline')
})

test('the desktop app draws nothing here (its own DesktopStaleBanner does)', () => {
  render(<ConnectionBanner recovery={fakeRecovery('offline')} desktop />)
  act(() => { vi.advanceTimersByTime(OFFLINE_DELAY_MS) })
  expect(screen.queryByRole('status')).toBeNull()
})

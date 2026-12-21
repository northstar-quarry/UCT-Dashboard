// QA pass 3 (2026-12-21): offline in the phone app, a tab tap onto a page never opened showed "Something went wrong on
// this page · Error type: Error". Offline is not an error of the page: the fallback says so and names no error type.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import AppErrorFallback from './AppErrorFallback'

const setOnline = (v) => vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(v)

afterEach(() => vi.restoreAllMocks())

describe('AppErrorFallback', () => {
  it('offline: says the member is offline, no error type, and a 44 px Try again', () => {
    setOnline(false)
    render(<AppErrorFallback error={new Error('Importing a module script failed.')} />)
    expect(screen.getByRole('heading').textContent).toBe('You are offline')
    expect(screen.queryByText(/Error type/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' }).style.minHeight).toBe('44px')
  })

  it('follows the connection: back online it is the ordinary error screen', () => {
    const spy = setOnline(false)
    render(<AppErrorFallback error={new Error('x')} />)
    spy.mockReturnValue(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(screen.getByRole('heading').textContent).toBe('Something went wrong on this page')
  })

  it('CONTROL: online, an error shows its type', () => {
    setOnline(true)
    render(<AppErrorFallback error={new TypeError('boom')} />)
    expect(screen.getByRole('heading').textContent).toBe('Something went wrong on this page')
    expect(screen.getByText('TypeError')).toBeTruthy()
  })
})

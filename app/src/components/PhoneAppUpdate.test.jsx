// The phone app's minimum-version prompt (iOS app lane E): shown only when the server's floor for this
// platform is above the shell's version; anything unknown shows nothing.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import PhoneAppUpdate, { TITLE } from './PhoneAppUpdate'

const config = (ios) => ({ min_version: { ios, android: null }, store_url: { ios: 'https://apps.apple.com/app/id1', android: '' } })
function setup({ version = '1.0.0', floor = '1.2.0', caps = ['app-update'], ok = true } = {}) {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: caps, shellVersion: version, openAppStore: vi.fn() }
  globalThis.fetch = vi.fn(async () => ({ ok, json: async () => config(floor) }))
}
afterEach(() => { delete window.uctNative; vi.restoreAllMocks() })

describe('PhoneAppUpdate', () => {
  it('a shell below the floor is asked to update, through the shell\'s own store page', async () => {
    setup()
    render(<PhoneAppUpdate />)
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/app/config', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(window.uctNative.openAppStore).toHaveBeenCalled()
  })

  it('a shell without the app-update capability gets the store link', async () => {
    setup({ caps: [] })
    render(<PhoneAppUpdate />)
    expect(await screen.findByRole('link', { name: 'Update' })).toHaveAttribute('href', 'https://apps.apple.com/app/id1')
  })

  it.each([
    ['at the floor', { version: '1.2.0' }],
    ['above the floor', { version: '2.0.0' }],
    ['no floor set', { floor: null }],
    ['config unreadable', { ok: false }],
    ['shell cannot say its version', { version: null }],
  ])('%s: nothing shows', async (_name, opts) => {
    setup(opts)
    const { container } = render(<PhoneAppUpdate />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(container.innerHTML).toBe('')
  })
})

describe('PhoneAppUpdate in the desktop app (APP_MIN_VERSION_DESKTOP)', () => {
  const desk = { min_version: { ios: null, android: null, desktop: '0.1.22' }, store_url: { desktop: 'https://github.com/x/releases/latest' } }
  function desktop({ version = '0.1.21', update = null, cfg = desk } = {}) {
    const listeners = new Set()
    window.uctDesktop = {
      bridgeVersion: 1, capabilities: ['app-update'],
      getInfo: async () => ({ appVersion: version, platform: 'win32' }),
      getAppUpdate: vi.fn(async () => update),
      onAppUpdate: vi.fn((cb) => { listeners.add(cb); return () => listeners.delete(cb) }),
      restartToUpdate: vi.fn(),
    }
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => cfg }))
    return { push: (u) => listeners.forEach((cb) => cb(u)) }
  }
  afterEach(() => { delete window.uctDesktop })

  it('below the floor: download link first, then "Restart to update" once the shell has the update', async () => {
    const s = desktop()
    render(<PhoneAppUpdate />)
    expect(await screen.findByRole('link', { name: 'Download the latest version' })).toHaveAttribute('href', 'https://github.com/x/releases/latest')
    act(() => s.push({ version: '0.1.22' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }))
    expect(window.uctDesktop.restartToUpdate).toHaveBeenCalled()
  })

  it('an update already downloaded offers the restart at once', async () => {
    desktop({ update: { version: '0.1.22' } })
    render(<PhoneAppUpdate />)
    expect(await screen.findByRole('button', { name: 'Restart to update' })).toBeInTheDocument()
  })

  it.each([
    ['at the floor', { version: '0.1.22' }],
    ['no desktop floor (a phone floor never applies)', { cfg: { min_version: { ios: '9.0.0', android: '9.0.0' }, store_url: {} } }],
  ])('%s: nothing shows', async (_n, opts) => {
    desktop(opts)
    const { container } = render(<PhoneAppUpdate />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(container.innerHTML).toBe('')
  })
})

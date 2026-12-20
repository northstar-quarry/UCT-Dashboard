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

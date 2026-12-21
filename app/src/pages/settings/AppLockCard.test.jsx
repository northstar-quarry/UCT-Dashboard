import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import AppLockCard, { lockMethodName } from './AppLockCard'

// the shape of uct-ios bridge/uctNative.js biometric (tests/fixtures/ios_bridge.json)
const iosShell = ({ capabilities = ['biometric'], available = true, biometryType = 2, on = false, setLock } = {}) => ({
  platform: 'ios',
  bridgeVersion: 3,
  capabilities,
  biometric: {
    isAvailable: vi.fn(async () => ({ available, biometryType })),
    getLock: vi.fn(async () => ({ on })),
    setLock: setLock || vi.fn(async (flag) => ({ on: flag })),
  },
})

afterEach(() => { cleanup(); delete window.uctNative; delete window.uctDesktop })

describe('AppLockCard', () => {
  it('renders nothing in a browser (web Settings unchanged)', () => {
    const { container } = render(<AppLockCard />)
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing in an iOS shell that does not declare biometric', async () => {
    window.uctNative = iosShell({ capabilities: [] })
    const { container } = render(<AppLockCard />)
    await new Promise((r) => setTimeout(r, 0))
    expect(container.innerHTML).toBe('')
    expect(window.uctNative.biometric.getLock).not.toHaveBeenCalled()
  })

  it('in the app: shows the shell state and turns the lock on through the bridge', async () => {
    window.uctNative = iosShell({ on: false })
    render(<AppLockCard />)
    const box = await screen.findByRole('checkbox', { name: 'Require Face ID to open UCT' })
    expect(box.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(box)
    await waitFor(() => expect(window.uctNative.biometric.setLock).toHaveBeenCalledWith(true))
    await waitFor(() => expect(box.getAttribute('aria-checked')).toBe('true'))
  })

  it('a cancelled Face ID prompt (shell answers still on) keeps it on and says so', async () => {
    window.uctNative = iosShell({ on: true, setLock: vi.fn(async () => ({ on: true })) })
    render(<AppLockCard />)
    const box = await screen.findByRole('checkbox', { name: 'Require Face ID to open UCT' })
    expect(box.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(box)
    expect(await screen.findByText('Not changed.')).toBeTruthy()
    expect(box.getAttribute('aria-checked')).toBe('true')
  })

  it('a failing shell leaves the state and shows an error', async () => {
    window.uctNative = iosShell({ on: false, setLock: vi.fn(async () => { throw new Error('x') }) })
    render(<AppLockCard />)
    const box = await screen.findByRole('checkbox', { name: 'Require Face ID to open UCT' })
    fireEvent.click(box)
    expect(await screen.findByText('Could not change the app lock. Try again.')).toBeTruthy()
    expect(box.getAttribute('aria-checked')).toBe('false')
  })

  it('no Face ID or passcode set up: the switch is disabled with the way to fix it', async () => {
    window.uctNative = iosShell({ available: false, biometryType: 0 })
    render(<AppLockCard />)
    const box = await screen.findByRole('checkbox', { name: 'Require your passcode to open UCT' })
    expect(box.disabled).toBe(true)
    expect(screen.getByText(/Set up Face ID or a passcode/)).toBeTruthy()
  })

  it('in the Android app: names a fingerprint and points at the phone settings, never at iPhone', async () => {
    window.uctNative = { ...iosShell({ biometryType: 3 }), platform: 'android' }
    render(<AppLockCard />)
    const box = await screen.findByRole('checkbox', { name: 'Require your fingerprint to open UCT' })
    expect(box).toBeTruthy()
    expect(screen.getByText(/Your fingerprint stays on this device/)).toBeTruthy()
    cleanup()
    window.uctNative = { ...iosShell({ available: false, biometryType: 0 }), platform: 'android' }
    render(<AppLockCard />)
    await screen.findByRole('checkbox', { name: 'Require your passcode to open UCT' })
    expect(screen.getByText(/fingerprint, face unlock or a screen lock in your phone's settings/)).toBeTruthy()
    expect(screen.queryByText(/iPhone|Face ID/)).toBeNull()
  })

  it('names the method the device has', () => {
    expect(lockMethodName(3)).toBe('your fingerprint')
    expect(lockMethodName(4)).toBe('face unlock')
    expect(lockMethodName(6)).toBe('your fingerprint or face')
    expect(lockMethodName(2)).toBe('Face ID')
    expect(lockMethodName(1)).toBe('Touch ID')
    expect(lockMethodName(0)).toBe('your passcode')
    expect(lockMethodName(undefined)).toBe('your passcode')
  })

  it('Settings mounts it under Account & security and hides its search entry without the capability', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const src = fs.readFileSync(path.join(here, '..', 'Settings.jsx'), 'utf8')
    expect(src).toMatch(/card\('appLock', <AppLockCard \/>\)/)
    expect(src).toMatch(/card: 'appLock',[^\n]*capability: 'biometric'/)
    expect(src).toMatch(/!e\.capability \|\| hasNativeCapability\(e\.capability\)/)
  })
})

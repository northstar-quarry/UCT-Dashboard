// The mounts of "Send to my phone" (components/SendToPhone.jsx): neither lazy chunk is even fetched in an app that
// receives the member's notifications itself, and both are fetched everywhere else. Each chunk is replaced by a module
// that counts its own load, so the count is the fetch.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

const loads = vi.hoisted(() => ({ button: 0, wire: 0 }))
vi.mock('./SendToPhoneButton', () => { loads.button += 1; return { default: () => <span data-testid="button-chunk" /> } })
vi.mock('./wire/WireSectionSend', () => { loads.wire += 1; return { default: () => <span data-testid="wire-chunk" /> } })

const pushShell = () => ({
  platform: 'ios', bridgeVersion: 6, capabilities: ['native-push'],
  push: Object.fromEntries(['getPermission', 'requestPermission', 'register', 'onToken', 'onRegistrationError', 'onTap',
    'onForeground', 'clearDelivered', 'getToken'].map((k) => [k, vi.fn()])),
})

beforeEach(() => { vi.resetModules(); loads.button = 0; loads.wire = 0 })
afterEach(() => { cleanup(); delete window.uctNative })

async function mounts() {
  const mod = await import('./SendToPhone')
  return render(<><mod.default ticker="NVDA" /><mod.SendToPhoneWire rootRef={{ current: null }} html="" /></>)
}

test('a browser or the desktop app: both chunks load', async () => {
  await mounts()
  expect(await screen.findByTestId('button-chunk')).toBeTruthy()
  expect(await screen.findByTestId('wire-chunk')).toBeTruthy()
  expect(loads).toEqual({ button: 1, wire: 1 })
})

test('an app that receives the notifications itself: nothing is drawn and neither chunk is fetched', async () => {
  window.uctNative = pushShell()
  const { container } = await mounts()
  await act(async () => { await new Promise((r) => setTimeout(r, 40)) })
  expect(container.innerHTML).toBe('')
  expect(loads).toEqual({ button: 0, wire: 0 })
})

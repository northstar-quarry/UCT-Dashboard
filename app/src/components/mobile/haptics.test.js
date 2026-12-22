import { afterEach, vi } from 'vitest'
import { tap, light, impact, success, warn } from './haptics'

// the shape of uct-ios bridge/uctNative.js (tests/fixtures/ios_bridge.json)
const iosShell = (capabilities = ['haptics']) => ({
  platform: 'ios',
  bridgeVersion: 3,
  capabilities,
  haptics: { impact: vi.fn(), notify: vi.fn(), select: vi.fn() },
})

afterEach(() => { vi.restoreAllMocks(); delete navigator.vibrate; delete window.uctNative })

test('tap calls navigator.vibrate with a short pulse', () => {
  navigator.vibrate = vi.fn(() => true)
  tap()
  expect(navigator.vibrate).toHaveBeenCalledWith(10)
})

test('success uses a multi-pulse pattern', () => {
  navigator.vibrate = vi.fn(() => true)
  success()
  expect(navigator.vibrate).toHaveBeenCalledWith([10, 40, 12])
})

test('no-ops (no throw) when vibrate is unsupported', () => {
  delete navigator.vibrate
  expect(() => tap()).not.toThrow()
  expect(tap()).toBe(false)
})

test('inside the iOS app every cue is the shell haptic, never navigator.vibrate', () => {
  window.uctNative = iosShell()
  navigator.vibrate = vi.fn(() => true)
  expect(tap()).toBe(true)
  expect(impact()).toBe(true)
  expect(success()).toBe(true)
  expect(warn()).toBe(true)
  const h = window.uctNative.haptics
  expect(h.select).toHaveBeenCalledTimes(1)
  expect(h.impact).toHaveBeenCalledWith('MEDIUM')
  expect(h.notify.mock.calls).toEqual([['SUCCESS'], ['WARNING']])
  expect(navigator.vibrate).not.toHaveBeenCalled()
})

test('an iOS shell without the haptics capability keeps the web path', () => {
  window.uctNative = iosShell([])
  navigator.vibrate = vi.fn(() => true)
  tap()
  expect(window.uctNative.haptics.select).not.toHaveBeenCalled()
  expect(navigator.vibrate).toHaveBeenCalledWith(10)
})

test('light is the shell\'s light impact in the app and a very short pulse on the web', () => {
  window.uctNative = iosShell()
  navigator.vibrate = vi.fn(() => true)
  expect(light()).toBe(true)
  expect(window.uctNative.haptics.impact).toHaveBeenCalledWith('LIGHT')
  expect(navigator.vibrate).not.toHaveBeenCalled()
  delete window.uctNative
  light()
  expect(navigator.vibrate).toHaveBeenCalledWith(8)
})

// The iOS app's status bar follows the theme (iOS app program PR-11).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { statusBarStyleFor, syncStatusBar, _resetStatusBarForTests } from './statusBar'

const el = (theme) => ({ dataset: { theme } })
function shell() {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['status-bar'],
    statusBar: { setStyle: vi.fn(async () => {}) } }
  return window.uctNative.statusBar.setStyle
}

afterEach(() => { delete window.uctNative; _resetStatusBarForTests() })

describe('status bar', () => {
  it('dark text on the light theme, light text on every other', () => {
    expect(statusBarStyleFor(el('light'))).toBe('LIGHT')
    for (const t of ['oled', 'dark', undefined]) expect(statusBarStyleFor(el(t))).toBe('DARK')
  })

  it('tells the shell on a theme change, once per change', () => {
    const setStyle = shell()
    syncStatusBar(el('oled'))
    syncStatusBar(el('dark'))
    syncStatusBar(el('light'))
    expect(setStyle.mock.calls).toEqual([['DARK'], ['LIGHT']])
  })

  it('a browser: nothing to call, nothing thrown', () => {
    expect(syncStatusBar(el('light'))).toBe('LIGHT')
  })
})

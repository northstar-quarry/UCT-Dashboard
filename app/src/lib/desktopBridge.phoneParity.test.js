// The desktop app's 0.1.22 capabilities (phone parity): badge, alert-notify, quick-actions. Each degrades to nothing on
// an older shell and in a browser, and only a same-origin app path ever crosses.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onDesktopOpenPath, setDesktopBadge, showDesktopNotification } from './desktopBridge'
import { clearAppBadge, hasNativeCapability, onNativeRoute, setAppBadge } from './nativeBridge'

function shell(overrides = {}) {
  const openPath = new Set()
  window.uctDesktop = {
    bridgeVersion: 1,
    capabilities: ['badge', 'alert-notify', 'quick-actions'],
    setBadge: vi.fn(),
    showNotification: vi.fn(async () => true),
    onOpenPath: vi.fn((cb) => { openPath.add(cb); return () => openPath.delete(cb) }),
    ...overrides,
  }
  return { emit: (e) => [...openPath].forEach((cb) => cb(e)), openPath }
}
afterEach(() => { delete window.uctDesktop; delete window.uctNative })

describe('outside the app, and on an older desktop shell', () => {
  it('does nothing and says so', async () => {
    expect(() => setDesktopBadge(3)).not.toThrow()
    await expect(showDesktopNotification({ title: 't' })).resolves.toBeNull()
    expect(() => onDesktopOpenPath(() => {})()).not.toThrow()
    shell({ capabilities: ['window-state'] })
    setDesktopBadge(3)
    expect(window.uctDesktop.setBadge).not.toHaveBeenCalled()
    await expect(showDesktopNotification({ title: 't' })).resolves.toBeNull()
    expect(hasNativeCapability('alert-notify')).toBe(false)
  })
})

describe('a 0.1.22 desktop shell', () => {
  it('the badge: setAppBadge / clearAppBadge reach the taskbar, bounded', () => {
    shell()
    setAppBadge(4)
    setAppBadge(12345)
    setAppBadge(-2)
    clearAppBadge()
    expect(window.uctDesktop.setBadge.mock.calls).toEqual([[4], [9999], [0], [0]])
    expect(hasNativeCapability('badge')).toBe(true)
  })

  it('a notification: bounded strings, an app path or null, the shell\'s answer', async () => {
    shell()
    await expect(showDesktopNotification({ title: 'T', body: 'B', path: '/charts?sym=NVDA', tag: 'uct-alert-1' })).resolves.toBe(true)
    expect(window.uctDesktop.showNotification).toHaveBeenLastCalledWith({ title: 'T', body: 'B', path: '/charts?sym=NVDA', tag: 'uct-alert-1' })
    await showDesktopNotification({ title: 'T', path: '//evil.example/x' })
    expect(window.uctDesktop.showNotification.mock.calls[1][0].path).toBeNull()
    await showDesktopNotification({ title: 'T', path: '/a\\b' })
    expect(window.uctDesktop.showNotification.mock.calls[2][0].path).toBeNull()
    window.uctDesktop.showNotification = vi.fn(async () => false)
    await expect(showDesktopNotification({ title: 'T' })).resolves.toBe(false) // already shown by another tab
    window.uctDesktop.showNotification = vi.fn(async () => 'odd')
    await expect(showDesktopNotification({ title: 'T' })).resolves.toBeNull()
  })

  it('a notification\'s buttons: only the server\'s four checked keys cross (an older shell drops them)', async () => {
    shell()
    const actions = { category: 'UCT_ALERT_SNOOZE', chart: '/charts?sym=NVDA&tf=D', alert: 'indicator_alert_1_ab', snooze: 'indicator:42' }
    await showDesktopNotification({ title: 'T', tag: 'uct-alert-1', actions: { ...actions, extra: 'x' } })
    expect(window.uctDesktop.showNotification).toHaveBeenLastCalledWith({ title: 'T', body: '', path: null, tag: 'uct-alert-1', actions })
    await showDesktopNotification({ title: 'T', actions: { ...actions, snooze: 'Indicator:42; x', alert: 'a b' } })
    expect(window.uctDesktop.showNotification.mock.calls[1][0].actions).toEqual({ ...actions, category: 'UCT_ALERT', snooze: null, alert: null })
    for (const bad of [null, 'x', { ...actions, chart: '/today' }, { ...actions, chart: 'https://evil.example/charts' }, { ...actions, category: 'X' }]) {
      await showDesktopNotification({ title: 'T', actions: bad })
      expect(window.uctDesktop.showNotification.mock.lastCall[0]).not.toHaveProperty('actions')
    }
  })

  it('an opened path routes through onNativeRoute (NativeRouteListener), never a foreign one', () => {
    const s = shell()
    const got = []
    const off = onNativeRoute((e) => got.push(e))
    s.emit({ path: '/today?qa=alerts' })
    s.emit({ path: '//evil.example' })
    s.emit({ path: 'https://evil.example/' })
    s.emit('/charts')
    expect(got).toEqual([{ path: '/today?qa=alerts' }, { path: '/charts' }])
    off()
    expect(s.openPath.size).toBe(0)
    expect(hasNativeCapability('quick-actions')).toBe(true)
  })
})

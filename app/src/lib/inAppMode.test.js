import { isMobileAppShell, stampInAppMode } from './inAppMode'

const bridge = { platform: 'ios', bridgeVersion: 1, capabilities: [] }

describe('inAppMode — the stand-in for Lane A\'s nativeBridge.isMobileApp()', () => {
  afterEach(() => { delete window.uctNative; document.documentElement.removeAttribute('data-native') })

  test('a browser (no bridge) is not the app', () => {
    expect(isMobileAppShell()).toBe(false)
    expect(stampInAppMode()).toBe(false)
    expect(document.documentElement.hasAttribute('data-native')).toBe(false)
  })

  test('a valid iOS bridge is the app, and stamps html[data-native]', () => {
    window.uctNative = bridge
    expect(isMobileAppShell()).toBe(true)
    expect(stampInAppMode()).toBe(true)
    expect(document.documentElement.getAttribute('data-native')).toBe('ios')
  })

  test('the desktop app and malformed bridges are not', () => {
    expect(isMobileAppShell({ uctNative: { platform: 'desktop', bridgeVersion: 1, capabilities: [] } })).toBe(false)
    expect(isMobileAppShell({ uctNative: { platform: 'ios' } })).toBe(false)
    expect(isMobileAppShell({ get uctNative() { throw new Error('x') } })).toBe(false)
  })
})

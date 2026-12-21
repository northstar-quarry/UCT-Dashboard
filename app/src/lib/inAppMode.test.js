import { stampInAppMode } from './inAppMode'
import { isMobileApp } from './nativeBridge'

const bridge = { platform: 'ios', bridgeVersion: 1, capabilities: [] }

describe('inAppMode — html[data-native] from nativeBridge.isMobileApp()', () => {
  afterEach(() => { delete window.uctNative; document.documentElement.removeAttribute('data-native') })

  test('a browser (no bridge) is not stamped', () => {
    expect(stampInAppMode()).toBe(false)
    expect(document.documentElement.hasAttribute('data-native')).toBe(false)
  })

  test('a valid iOS bridge stamps html[data-native="ios"]', () => {
    window.uctNative = bridge
    expect(isMobileApp()).toBe(true)
    expect(stampInAppMode()).toBe(true)
    expect(document.documentElement.getAttribute('data-native')).toBe('ios')
  })

  test('a malformed bridge is not the app', () => {
    window.uctNative = { platform: 'ios' }
    expect(stampInAppMode()).toBe(false)
  })
})

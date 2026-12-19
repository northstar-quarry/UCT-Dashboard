import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDesktopApp } from './desktopBridge'
import {
  getNativeInfo, hasNativeCapability, haptic, isMobileApp, isNativeApp, nativeBridgeInfo, nativePlatform,
  onPushToken, openExternal, reportAppEvent, share,
} from './nativeBridge'

const desktop = () => ({
  bridgeVersion: 1,
  capabilities: ['site-events'],
  reportEvent: vi.fn(),
  getInfo: async () => ({ appVersion: '1.4.0', platform: 'win32' }),
})
const ios = (over = {}) => ({
  platform: 'ios',
  bridgeVersion: 1,
  appVersion: '1.0.0',
  capabilities: ['haptics', 'share', 'site-events', 'native-push', 'open-external'],
  haptic: vi.fn(),
  share: vi.fn(async () => {}),
  reportEvent: vi.fn(),
  getPushStatus: vi.fn(),
  requestPush: vi.fn(),
  onPushToken: vi.fn(() => () => {}),
  openExternal: vi.fn(async () => {}),
  ...over,
})

afterEach(() => {
  delete window.uctDesktop
  delete window.uctNative
})

describe('nativeBridge in a browser', () => {
  it('answers no and does nothing', async () => {
    expect(nativePlatform()).toBe(null)
    expect(isNativeApp()).toBe(false)
    expect(isMobileApp()).toBe(false)
    expect(nativeBridgeInfo()).toBe(null)
    expect(hasNativeCapability('haptics')).toBe(false)
    expect(() => haptic('light')).not.toThrow()
    expect(await share({ url: 'x' })).toBe(false)
    expect(await openExternal('https://example.com')).toBe(false)
    expect(await getNativeInfo()).toBe(null)
    expect(typeof onPushToken(() => {})).toBe('function')
  })

  it('treats a half-built phone bridge as absent', () => {
    window.uctNative = { platform: 'ios', capabilities: ['haptics'], haptic: vi.fn() }  // no bridgeVersion
    expect(nativePlatform()).toBe(null)
    window.uctNative = { platform: 'windows-phone', bridgeVersion: 1, capabilities: [] }
    expect(isNativeApp()).toBe(false)
  })
})

describe('nativeBridge in the desktop app', () => {
  it('reports desktop and is not a mobile app', async () => {
    window.uctDesktop = desktop()
    expect(nativePlatform()).toBe('desktop')
    expect(isNativeApp()).toBe(true)
    expect(isMobileApp()).toBe(false)
    expect(nativeBridgeInfo()).toEqual({ platform: 'desktop', bridgeVersion: 1, capabilities: ['site-events'] })
    expect(hasNativeCapability('site-events')).toBe(true)
    expect(hasNativeCapability('haptics')).toBe(false)
    reportAppEvent('signed_in')
    expect(window.uctDesktop.reportEvent).toHaveBeenCalledWith('signed_in')
    expect(await getNativeInfo()).toEqual({ platform: 'desktop', appVersion: '1.4.0', bridgeVersion: 1 })
  })
})

describe('nativeBridge in the iOS app', () => {
  it('reports ios, and isDesktopApp() stays FALSE (phones never get desktop speed paths)', () => {
    window.uctNative = ios()
    expect(isDesktopApp()).toBe(false)
    expect(nativePlatform()).toBe('ios')
    expect(isNativeApp()).toBe(true)
    expect(isMobileApp()).toBe(true)
  })

  it('needs both the capability and every method behind it', () => {
    window.uctNative = ios({ share: undefined })
    expect(hasNativeCapability('haptics')).toBe(true)
    expect(hasNativeCapability('share')).toBe(false)          // declared, method missing
    expect(hasNativeCapability('biometric')).toBe(false)      // not declared
    expect(hasNativeCapability('teleport')).toBe(false)       // unknown
  })

  it('calls through, and a throwing shell never breaks the page', async () => {
    window.uctNative = ios()
    haptic('success')
    expect(window.uctNative.haptic).toHaveBeenCalledWith('success')
    expect(await share({ url: 'u' })).toBe(true)
    expect(await openExternal('https://x.test')).toBe(true)
    reportAppEvent('signed_in')
    expect(window.uctNative.reportEvent).toHaveBeenCalledWith('signed_in')
    window.uctNative = ios({ share: vi.fn(async () => { throw new Error('cancelled') }), haptic: () => { throw new Error('x') } })
    expect(await share({ url: 'u' })).toBe(false)
    expect(() => haptic()).not.toThrow()
    expect(await getNativeInfo()).toEqual({ platform: 'ios', appVersion: '1.0.0', bridgeVersion: 1 })
  })
})

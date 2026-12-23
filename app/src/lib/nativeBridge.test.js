import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDesktopApp } from './desktopBridge'
import {
  getNativeInfo, hasNativeCapability, haptic, isMobileApp, isNativeApp, nativeBridgeInfo, nativePlatform,
  getPushToken, getSessionStatus, onPushToken, openExternal, reportAppEvent, sessionRecover, sessionSignOut, share,
  shellBillingMode, onStatusBarTap, setNativeKeyCommands, onNativeKeyCommand,
} from './nativeBridge'
import { nativeDeviceWords } from './nativeDeviceWords'

const desktop = () => ({
  bridgeVersion: 1,
  capabilities: ['site-events'],
  reportEvent: vi.fn(),
  getInfo: async () => ({ appVersion: '1.4.0', platform: 'win32' }),
})
// the shape of uct-ios bridge/uctNative.js (tests/fixtures/ios_bridge.json): namespaced methods
const ios = (over = {}) => ({
  platform: 'ios',
  bridgeVersion: 1,
  shellVersion: '0.1.0',
  billingMode: 'none',
  capabilities: ['haptics', 'share', 'native-push', 'openExternal', 'billing-mode'],
  getAppInfo: vi.fn(async () => ({ version: '1.0.0', build: '7' })),
  haptics: { impact: vi.fn(), notify: vi.fn(), select: vi.fn() },
  share: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
  push: {
    getPermission: vi.fn(), requestPermission: vi.fn(), register: vi.fn(), onToken: vi.fn(() => () => {}),
    onRegistrationError: vi.fn(), onTap: vi.fn(), onForeground: vi.fn(), clearDelivered: vi.fn(),
    getToken: vi.fn(async () => ({ value: '' })),   // bridge v3: native-push needs it
  },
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
    expect(shellBillingMode()).toBe(null)
    expect(hasNativeCapability('haptics')).toBe(false)
    expect(() => haptic('light')).not.toThrow()
    expect(await share({ url: 'x' })).toBe(false)
    expect(await openExternal('https://example.com')).toBe(false)
    expect(await getNativeInfo()).toBe(null)
    expect(typeof onPushToken(() => {})).toBe('function')
  })

  it('treats a half-built phone bridge as absent', () => {
    window.uctNative = { platform: 'ios', capabilities: ['haptics'] }  // no bridgeVersion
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
    expect(shellBillingMode()).toBe('none')
  })

  it('needs both the capability and every (dotted) method behind it', () => {
    window.uctNative = ios({ haptics: { impact: vi.fn(), notify: vi.fn() } })
    expect(hasNativeCapability('haptics')).toBe(false)        // haptics.select missing
    expect(hasNativeCapability('native-push')).toBe(true)
    expect(hasNativeCapability('share')).toBe(true)
    expect(hasNativeCapability('biometric')).toBe(false)      // not declared
    expect(hasNativeCapability('teleport')).toBe(false)       // unknown
    expect(hasNativeCapability('billing-mode')).toBe(true)    // a capability with no methods
  })

  it('calls through, maps haptic kinds, and a throwing shell never breaks the page', async () => {
    window.uctNative = ios()
    haptic('success')
    haptic('heavy')
    haptic('selection')
    expect(window.uctNative.haptics.notify).toHaveBeenCalledWith('SUCCESS')
    expect(window.uctNative.haptics.impact).toHaveBeenCalledWith('HEAVY')
    expect(window.uctNative.haptics.select).toHaveBeenCalled()
    expect(await share({ url: 'https://x.test' })).toBe(true)
    expect(await openExternal('https://x.test')).toBe(true)
    const cb = () => {}
    onPushToken(cb)
    expect(window.uctNative.push.onToken).toHaveBeenCalledWith(cb)
    reportAppEvent('signed_in')                                // a v1 phone shell has no site-events: a no-op
    expect(await getNativeInfo()).toEqual({ platform: 'ios', appVersion: '1.0.0', bridgeVersion: 1 })
    window.uctNative = ios({
      share: vi.fn(async () => { throw new Error('cancelled') }),
      haptics: { impact: () => { throw new Error('x') }, notify: vi.fn(), select: vi.fn() },
    })
    expect(await share({ url: 'u' })).toBe(false)
    expect(() => haptic()).not.toThrow()
  })
})

describe('site-events on a phone shell (iOS bridge v2)', () => {
  afterEach(() => { delete window.uctNative })
  it('forwards reportAppEvent to uctNative.reportEvent only when the shell declares site-events', () => {
    const reportEvent = vi.fn(async () => true)
    window.uctNative = ios({ bridgeVersion: 2, capabilities: ['site-events'], reportEvent })
    reportAppEvent('signed_in')
    expect(reportEvent).toHaveBeenCalledWith('signed_in')
    window.uctNative = ios({ bridgeVersion: 2, capabilities: [], reportEvent })
    reportAppEvent('signed_in')
    expect(reportEvent).toHaveBeenCalledTimes(1)
  })
  it('a rejecting or throwing shell never breaks the page', () => {
    window.uctNative = ios({ bridgeVersion: 2, capabilities: ['site-events'], reportEvent: vi.fn(async () => { throw new Error('x') }) })
    expect(() => reportAppEvent('signed_in')).not.toThrow()
    window.uctNative = ios({ bridgeVersion: 2, capabilities: ['site-events'], reportEvent: () => { throw new Error('x') } })
    expect(() => reportAppEvent('signed_in')).not.toThrow()
  })
})

describe('session-keeper on a phone shell (iOS bridge v3, server PR-10)', () => {
  afterEach(() => { delete window.uctNative })
  const session = () => ({ enroll: vi.fn(async () => {}), recover: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}), status: vi.fn(async () => ({ enrolled: true, available: true })) })

  it('asks the shell only when it declares session-keeper with every method', async () => {
    const s = session()
    window.uctNative = ios({ bridgeVersion: 3, capabilities: ['session-keeper'], session: s })
    expect(await sessionSignOut()).toBe(true)
    expect(await sessionRecover()).toBe(true)
    expect(await getSessionStatus()).toEqual({ enrolled: true, available: true })
    expect(s.signOut).toHaveBeenCalledTimes(1)
    expect(s.recover).toHaveBeenCalledTimes(1)
    window.uctNative = ios({ bridgeVersion: 3, capabilities: [], session: s })          // not declared
    expect(await sessionSignOut()).toBe(false)
    window.uctNative = ios({ bridgeVersion: 3, capabilities: ['session-keeper'],
      session: { ...s, status: undefined } })                                            // half-built shell
    expect(await sessionRecover()).toBe(false)
    expect(s.recover).toHaveBeenCalledTimes(1)
  })

  it('is a no-op in a browser, and a throwing shell never blocks a sign-out', async () => {
    expect(await sessionSignOut()).toBe(false)
    expect(await getSessionStatus()).toBe(null)
    window.uctNative = ios({ bridgeVersion: 3, capabilities: ['session-keeper'],
      session: { ...session(), signOut: vi.fn(async () => { throw new Error('keychain') }) } })
    expect(await sessionSignOut()).toBe(false)
  })

  it('getPushToken hands back the shell registration as is', async () => {
    const tok = { value: 'AB'.repeat(32), platform: 'ios', environment: 'production', bundleId: 'b', appVersion: '1.0.0' }
    window.uctNative = ios({ bridgeVersion: 3, push: { ...ios().push, getToken: vi.fn(async () => tok) } })
    expect(await getPushToken()).toEqual(tok)
  })
})

describe('iOS bridge v3 capabilities (badge, session-keeper, push.getToken)', () => {
  afterEach(() => { delete window.uctNative })
  const v3 = (over = {}) => ios({
    bridgeVersion: 3,
    capabilities: ['native-push', 'badge', 'session-keeper'],
    badge: { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
    session: { enroll: vi.fn(), recover: vi.fn(), signOut: vi.fn(), status: vi.fn() },
    ...over,
  })
  it('counts a capability only when every method is there', () => {
    window.uctNative = v3()
    expect(hasNativeCapability('badge')).toBe(true)
    expect(hasNativeCapability('session-keeper')).toBe(true)
    expect(hasNativeCapability('native-push')).toBe(true)
    const v2Push = { ...ios().push }
    delete v2Push.getToken
    window.uctNative = v3({ session: { enroll: vi.fn() }, push: v2Push })
    expect(hasNativeCapability('session-keeper')).toBe(false)
    expect(hasNativeCapability('native-push')).toBe(false) // a shell without push.getToken
  })
})

describe('the Android app (tests/fixtures/android_bridge.json, bridge v3)', () => {
  afterEach(() => { delete window.uctNative })
  // the Android facade carries every method (badge.* reject) but lists only the capabilities it serves
  const android = (over = {}) => ios({
    platform: 'android',
    bridgeVersion: 3,
    capabilities: ['biometric', 'haptics', 'share', 'saveFile', 'openExternal', 'status-bar', 'app-update',
      'billing-mode', 'site-events', 'session-keeper'],
    badge: { set: vi.fn(async () => { throw new Error('unsupported') }), clear: vi.fn() },
    session: { enroll: vi.fn(), recover: vi.fn(), signOut: vi.fn(), status: vi.fn() },
    ...over,
  })

  it('is a mobile app like iOS, never the desktop app', () => {
    window.uctNative = android()
    expect(nativePlatform()).toBe('android')
    expect(isMobileApp()).toBe(true)
    expect(isDesktopApp()).toBe(false)
    expect(shellBillingMode()).toBe('none')
  })

  it('badge is absent on Android even though the methods exist, so a badge control hides', () => {
    window.uctNative = android()
    expect(hasNativeCapability('badge')).toBe(false)
    expect(hasNativeCapability('session-keeper')).toBe(true)
    expect(hasNativeCapability('native-push')).toBe(false)   // conditional: only a google-services build lists it
    window.uctNative = android({ capabilities: ['native-push'] })
    expect(hasNativeCapability('native-push')).toBe(true)
  })

  it('device words follow the shell: iPhone, phone, else neutral', () => {
    window.uctNative = android()
    expect(nativeDeviceWords()).toMatchObject({ device: 'phone', pushSource: 'Google', focus: false })
    window.uctNative = ios()
    expect(nativeDeviceWords()).toMatchObject({ device: 'iPhone', pushSource: 'Apple', focus: true })
    delete window.uctNative
    expect(nativeDeviceWords()).toMatchObject({ device: 'device', focus: false })
  })
})

describe('status-bar tap (bridge v9, iOS only)', () => {
  it('subscribes through the shell when it reports status-bar-tap, and unsubscribes', () => {
    const off = vi.fn()
    const onTap = vi.fn(() => off)
    window.uctNative = ios({ bridgeVersion: 9, capabilities: ['status-bar-tap'], statusBar: { setStyle: vi.fn(), onTap } })
    const cb = vi.fn()
    const unsubscribe = onStatusBarTap(cb)
    expect(onTap).toHaveBeenCalledWith(cb)
    unsubscribe()
    expect(off).toHaveBeenCalled()
  })
  it('is a no-op in a browser, on Android and on an older iPhone app (no capability)', () => {
    expect(onStatusBarTap(() => {})).toBeTypeOf('function')
    const onTap = vi.fn(() => () => {})
    window.uctNative = ios({ bridgeVersion: 8, statusBar: { setStyle: vi.fn(), onTap } })
    expect(() => onStatusBarTap(() => {})()).not.toThrow()
    window.uctNative = { ...ios({ statusBar: { setStyle: vi.fn(), onTap } }), platform: 'android', bridgeVersion: 9 }
    onStatusBarTap(() => {})
    expect(onTap).not.toHaveBeenCalled()
  })
})

describe('the iPad keyboard menu (bridge v10, key-commands)', () => {
  afterEach(() => { delete window.uctNative })
  const menu = [{ id: 'search', title: 'Search', input: 'k', modifiers: ['command'] }]
  it('sends the menu and listens for presses in an app that has it', async () => {
    const off = vi.fn()
    const keyCommands = { set: vi.fn(async (l) => ({ count: l.length })), onCommand: vi.fn(() => off) }
    window.uctNative = ios({ bridgeVersion: 10, capabilities: ['key-commands'], keyCommands })
    await expect(setNativeKeyCommands(menu)).resolves.toEqual({ count: 1 })
    expect(keyCommands.set).toHaveBeenCalledWith(menu)
    const cb = vi.fn()
    const unsubscribe = onNativeKeyCommand(cb)
    expect(keyCommands.onCommand).toHaveBeenCalledWith(cb)
    unsubscribe()
    expect(off).toHaveBeenCalled()
  })
  it('answers null / a no-op in a browser, on Android and in an older app', async () => {
    await expect(setNativeKeyCommands(menu)).resolves.toBeNull()
    expect(onNativeKeyCommand(() => {})).toBeTypeOf('function')
    const keyCommands = { set: vi.fn(), onCommand: vi.fn() }
    window.uctNative = ios({ bridgeVersion: 9, keyCommands })
    await expect(setNativeKeyCommands(menu)).resolves.toBeNull()
    window.uctNative = { ...ios({ keyCommands }), platform: 'android', bridgeVersion: 10 }
    onNativeKeyCommand(() => {})
    expect(keyCommands.set).not.toHaveBeenCalled()
    expect(keyCommands.onCommand).not.toHaveBeenCalled()
  })
})

describe('system-search on a phone shell (uct-ios bridge v13, lane SH)', () => {
  const searchShell = () => ios({
    bridgeVersion: 13,
    capabilities: ['system-search', 'quick-actions', 'badge'],
    systemSearch: { viewed: vi.fn(async () => ({ indexed: 1 })), setWatchlist: vi.fn(async () => ({ indexed: 1 })), clear: vi.fn(async () => true) },
    quickActions: { setRecent: vi.fn(async () => ({ symbols: [] })) },
    badge: { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
  })
  it('passes the member\'s tickers through and clears them at sign-out', async () => {
    const { systemSearchViewed, setSystemSearchWatchlist, forgetAppMember } = await import('./nativeBridge')
    window.uctNative = searchShell()
    systemSearchViewed('NVDA')
    setSystemSearchWatchlist([{ symbol: 'AMD' }])
    setSystemSearchWatchlist('junk')
    forgetAppMember()
    expect(window.uctNative.systemSearch.viewed).toHaveBeenCalledWith('NVDA')
    expect(window.uctNative.systemSearch.setWatchlist.mock.calls).toEqual([[[{ symbol: 'AMD' }]], [[]]])
    expect(window.uctNative.systemSearch.clear).toHaveBeenCalledTimes(1)
  })
  it('is a no-op in a browser and on an older shell, and a rejecting shell never breaks the page', async () => {
    const { systemSearchViewed, clearSystemSearch } = await import('./nativeBridge')
    expect(() => { systemSearchViewed('NVDA'); clearSystemSearch() }).not.toThrow()
    window.uctNative = ios({ bridgeVersion: 12 })
    expect(() => systemSearchViewed('NVDA')).not.toThrow()
    window.uctNative = searchShell()
    window.uctNative.systemSearch.viewed = vi.fn(async () => { throw new Error('native gone') })
    expect(() => systemSearchViewed('NVDA')).not.toThrow()
  })
})

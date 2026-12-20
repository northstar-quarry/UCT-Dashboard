// Home-screen quick actions + the unread badge (owner decision D4, 2026-12-20): the site half.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QA_PARAM, quickActionLoginPath, readQuickAction, routeInPlace, stripQuickAction } from './quickActions'
import { clearAppBadge, onNativeRoute, setAppBadge, setQuickActionSymbols } from './nativeBridge'

// The shape of uct-ios bridge/uctNative.js v4 (tests/fixtures/ios_bridge.json).
const phone = (over = {}) => ({
  platform: 'ios',
  bridgeVersion: 4,
  shellVersion: '0.1.0',
  billingMode: 'none',
  capabilities: ['badge', 'quick-actions'],
  badge: { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
  quickActions: { setRecent: vi.fn(async () => ({ symbols: [] })) },
  onRoute: vi.fn(() => () => {}),
  ...over,
})

afterEach(() => { delete window.uctNative })

describe('the qa= instruction', () => {
  it('reads only the shell\'s names', () => {
    expect(QA_PARAM).toBe('qa')
    expect(readQuickAction('?qa=search')).toBe('search')
    expect(readQuickAction('?sym=NVDA&qa=symbol')).toBe('symbol')
    for (const v of ['?qa=alerts', '?qa=today', '?qa=charts']) expect(readQuickAction(v)).not.toBeNull()
    expect(readQuickAction('?qa=delete-account')).toBeNull()
    expect(readQuickAction('')).toBeNull()
    expect(readQuickAction(undefined)).toBeNull()
  })
  it('strips only qa', () => {
    expect(stripQuickAction('?qa=alerts')).toBe('')
    expect(stripQuickAction('?sym=NVDA&qa=symbol')).toBe('?sym=NVDA')
  })
  it('a signed-out member goes to /login with the whole target as next; any other address gets null', () => {
    expect(quickActionLoginPath({ pathname: '/charts', search: '?sym=NVDA&qa=symbol' }))
      .toBe('/login?next=%2Fcharts%3Fsym%3DNVDA%26qa%3Dsymbol')
    expect(quickActionLoginPath({ pathname: '/charts', search: '?sym=NVDA' })).toBeNull()
    expect(quickActionLoginPath(null)).toBeNull()
  })
})

describe('badge + quick-action symbols through the one door', () => {
  it('a no-op in a browser', () => {
    expect(() => { setAppBadge(3); clearAppBadge(); setQuickActionSymbols(['NVDA']) }).not.toThrow()
    expect(typeof onNativeRoute(() => {})).toBe('function')
  })
  it('sends a whole, bounded count and the symbol list', () => {
    const n = phone()
    window.uctNative = n
    setAppBadge(3)
    setAppBadge(-2)
    setAppBadge(12.7)
    setAppBadge(1e9)
    clearAppBadge()
    setQuickActionSymbols(['NVDA', 'AMD'])
    setQuickActionSymbols('NVDA') // not a list: an empty one
    expect(n.badge.set.mock.calls).toEqual([[3], [0], [12], [9999]])
    expect(n.badge.clear).toHaveBeenCalledTimes(1)
    expect(n.quickActions.setRecent.mock.calls).toEqual([[['NVDA', 'AMD']], [[]]])
  })
  it('an older shell without the capabilities is never called (Android: no badge)', () => {
    const n = phone({ platform: 'android', capabilities: ['quick-actions'] })
    window.uctNative = n
    setAppBadge(5)
    clearAppBadge()
    expect(n.badge.set).not.toHaveBeenCalled()
    expect(n.badge.clear).not.toHaveBeenCalled()
    window.uctNative = undefined
    const old = phone({ bridgeVersion: 3, capabilities: ['badge'], quickActions: undefined })
    window.uctNative = old
    expect(() => setQuickActionSymbols(['NVDA'])).not.toThrow()
  })
  it('onNativeRoute passes same-origin paths only and unsubscribes', () => {
    let handler
    const off = vi.fn()
    window.uctNative = phone({ onRoute: vi.fn((cb) => { handler = cb; return off }) })
    const seen = []
    const unsub = onNativeRoute((e) => seen.push(e.path))
    handler({ url: 'https://uctintelligence.com/today?qa=alerts', path: '/today?qa=alerts' })
    handler({ url: 'https://evil.example/', path: null })
    handler({ path: '//evil.example/x' })
    expect(seen).toEqual(['/today?qa=alerts'])
    unsub()
    expect(off).toHaveBeenCalledTimes(1)
  })
})

describe('routeInPlace', () => {
  const at = (pathname, search = '', hash = '') => ({ pathname, search, hash, assign: vi.fn() })
  it('navigates in the app, skips the page it is on, and loads server paths as a document', () => {
    const navigate = vi.fn()
    routeInPlace('/today?qa=alerts', { navigate, location: at('/today') })
    routeInPlace('/today', { navigate, location: at('/today') })
    const loc = at('/today')
    routeInPlace('/api/app/session/claim?code=x', { navigate, location: loc })
    routeInPlace('//evil.example', { navigate, location: loc })
    expect(navigate.mock.calls).toEqual([['/today?qa=alerts']])
    expect(loc.assign).toHaveBeenCalledWith('/api/app/session/claim?code=x')
  })
})

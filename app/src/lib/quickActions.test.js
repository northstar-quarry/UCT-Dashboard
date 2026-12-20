// Home-screen quick actions + the unread badge (owner decision D4, 2026-12-20): the site half.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QA_PARAM, QUICK_ACTION_OPEN_ALERTS, applyQuickAction, quickActionLoginPath, readQuickAction, routeInPlace, stripQuickAction } from './quickActions'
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
  it('onNativeRoute subscribes from v4 (quick-actions) and unsubscribes; an older shell keeps its fallback load', () => {
    let handler
    const off = vi.fn()
    window.uctNative = phone({ onRoute: vi.fn((cb) => { handler = cb; return off }) })
    const seen = []
    const unsub = onNativeRoute((e) => seen.push(e.path))
    handler({ url: 'https://uctintelligence.com/today?qa=alerts', path: '/today?qa=alerts' })
    expect(seen).toEqual(['/today?qa=alerts'])
    unsub()
    expect(off).toHaveBeenCalledTimes(1)
    const old = phone({ bridgeVersion: 3, capabilities: ['badge'], onRoute: vi.fn(() => () => {}) })
    window.uctNative = old
    onNativeRoute(() => {})
    expect(old.onRoute).not.toHaveBeenCalled()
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
  it('ignores what the shell can never send: no path, another origin', () => {
    const navigate = vi.fn()
    for (const p of [undefined, null, 'https://evil.example/', '//evil.example/x']) routeInPlace(p, { navigate, location: at('/') })
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('applyQuickAction', () => {
  afterEach(() => { window.history.replaceState(null, '', '/') })
  it('strips qa once, keeps the rest of the address and history.state, then opens the palette or the alert list', () => {
    window.history.replaceState({ keep: 1 }, '', '/today?x=1&qa=search#h')
    const openPalette = vi.fn()
    expect(applyQuickAction({ pathname: '/today', search: '?x=1&qa=search', hash: '#h' }, { openPalette })).toBe('search')
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/today?x=1#h')
    expect(window.history.state).toEqual({ keep: 1 })
    expect(openPalette).toHaveBeenCalledTimes(1)
    const heard = vi.fn()
    window.addEventListener(QUICK_ACTION_OPEN_ALERTS, heard)
    expect(applyQuickAction({ pathname: '/today', search: '?qa=alerts' }, { openPalette })).toBe('alerts')
    window.removeEventListener(QUICK_ACTION_OPEN_ALERTS, heard)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(openPalette).toHaveBeenCalledTimes(1)
  })
  it('does nothing without a known action', () => {
    window.history.replaceState(null, '', '/today?qa=nope')
    expect(applyQuickAction({ pathname: '/today', search: '?qa=nope' })).toBeNull()
    expect(applyQuickAction({ pathname: '/charts', search: '' })).toBeNull()
    expect(window.location.search).toBe('?qa=nope')
  })
})

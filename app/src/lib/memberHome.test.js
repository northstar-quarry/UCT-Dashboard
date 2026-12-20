import { memberHome } from './memberHome'

const win = (touch) => ({
  matchMedia: (q) => ({ matches: q === '(max-width: 1024px)' && touch }),
})

describe('memberHome — Today on a phone, tablet or in the app; Charts on desktop (owner, 2026-12-19)', () => {
  test('desktop browser keeps Charts', () => { expect(memberHome(win(false))).toBe('/charts') })
  test('phone or tablet browser opens Today', () => { expect(memberHome(win(true))).toBe('/today') })
  test('the app (nativeBridge.isMobileApp) opens Today whatever the width', () => {
    const mm = window.matchMedia
    window.matchMedia = () => ({ matches: false })
    window.uctNative = { platform: 'ios', bridgeVersion: 1, capabilities: [] }
    try { expect(memberHome()).toBe('/today') } finally { delete window.uctNative; window.matchMedia = mm }
    expect(memberHome(win(false))).toBe('/charts')
  })
  test('no window (SSR, a test) is the desktop answer', () => { expect(memberHome(null)).toBe('/charts') })
})

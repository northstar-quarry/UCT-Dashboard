import { memberHome } from './memberHome'

const win = (touch, bridge) => ({
  matchMedia: (q) => ({ matches: q === '(max-width: 1024px)' && touch }),
  ...(bridge ? { uctNative: { platform: 'ios', bridgeVersion: 1, capabilities: [] } } : {}),
})

describe('memberHome — Today on a phone, tablet or in the app; Charts on desktop (owner, 2026-12-19)', () => {
  test('desktop browser keeps Charts', () => { expect(memberHome(win(false))).toBe('/charts') })
  test('phone or tablet browser opens Today', () => { expect(memberHome(win(true))).toBe('/today') })
  test('the app opens Today whatever the width', () => { expect(memberHome(win(false, true))).toBe('/today') })
  test('no window (SSR, a test) is the desktop answer', () => { expect(memberHome(null)).toBe('/charts') })
})

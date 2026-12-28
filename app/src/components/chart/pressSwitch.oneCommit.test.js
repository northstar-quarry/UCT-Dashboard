// (2026-12-28, press design B) DESIGN B'S SWITCHES (pressSwitch.js `pressOn`), under the module's one rule: off unless this browser
// or the build asks, the browser's key over the build both ways, read once a page.
//   B1 nothing set: every one off
//   B2 each key turns its own piece on ('1') and no other
//   B3 each build variable turns its own piece on ('1' alone), and a browser's '0' turns it off again
//   B4 read once a page; the test override forces a piece and null reads it again
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { pressOn, resolvePressSwitch, __setPressSwitchForTests } from './pressSwitch'

const PIECES = {
  afterPaint: ['uct.press.afterPaint', 'VITE_PRESS_AFTER_PAINT'],
  tfOnePass: ['uct.press.tfOnePass', 'VITE_PRESS_TF_ONE_PASS'],
  heldSpan: ['uct.press.heldSpan', 'VITE_PRESS_HELD_SPAN'],
  headerInRender: ['uct.press.headerInRender', 'VITE_PRESS_HEADER_IN_RENDER'],
  quietResets: ['uct.press.quietResets', 'VITE_PRESS_QUIET_RESETS'],
  tfUnsplit: ['uct.press.tfUnsplit', 'VITE_PRESS_TF_UNSPLIT'],
}
const NAMES = Object.keys(PIECES)
const page = () => { for (const n of NAMES) __setPressSwitchForTests(n, null) }   // a new page load
const on = () => { page(); return NAMES.filter((n) => pressOn(n)) }
const clean = () => { localStorage.clear(); vi.unstubAllEnvs(); page() }
beforeEach(clean)
afterEach(clean)

describe("design B's switches", () => {
  it('B1 a browser and a build that set nothing: every piece off', () => {
    expect(on()).toEqual([])
    expect(pressOn('noSuchPiece')).toBe(false)
  })
  it('B2 a key turns its own piece on and no other; anything but 1 does not', () => {
    for (const n of NAMES) {
      localStorage.clear()
      localStorage.setItem(PIECES[n][0], '1')
      expect(on(), PIECES[n][0]).toEqual([n])
      localStorage.setItem(PIECES[n][0], 'yes')
      expect(on()).toEqual([])
    }
  })
  it("B3 a build variable of 1 turns its own piece on, and a browser's 0 wins over it", () => {
    for (const n of NAMES) {
      vi.unstubAllEnvs(); localStorage.clear()
      for (const v of ['', '0', 'true']) { vi.stubEnv(PIECES[n][1], v); expect(on(), `${PIECES[n][1]}=${v}`).toEqual([]) }
      vi.stubEnv(PIECES[n][1], '1')
      expect(on(), PIECES[n][1]).toEqual([n])
      localStorage.setItem(PIECES[n][0], '0')
      expect(on(), `${PIECES[n][0]}: the browser could not turn the build off`).toEqual([])
    }
    expect(resolvePressSwitch({ stored: '1', buildConst: '0' })).toBe(true)
  })
  it('B4 read once a page; the test override forces it, null reads it again', () => {
    expect(pressOn('heldSpan')).toBe(false)
    localStorage.setItem('uct.press.heldSpan', '1')
    expect(pressOn('heldSpan'), 'read again inside one page').toBe(false)
    __setPressSwitchForTests('heldSpan', null)
    expect(pressOn('heldSpan')).toBe(true)
    __setPressSwitchForTests('heldSpan', false)
    expect(pressOn('heldSpan')).toBe(false)
  })
})

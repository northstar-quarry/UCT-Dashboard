// (2026-12-28, the chart-speed sprint, press design A) THE PRESS'S SWITCHES (pressSwitch.js): off unless this browser or
// the build asks; the browser's key wins both ways; read once a page.
//   S1 the rule: stored '1' on, '0' off, both over the build; no stored value: on only for a build constant of '1'
//   S2 pressFreshenOn reads its own key, once (a later write is not seen until the page loads again)
//   S3 the test override forces it, and null reads the key again
import { describe, it, expect, afterEach } from 'vitest'
import { resolvePressSwitch, pressFreshenOn, PRESS_FRESHEN_KEY, __setPressFreshenForTests } from './pressSwitch'

afterEach(() => { try { localStorage.removeItem(PRESS_FRESHEN_KEY) } catch { /* no storage */ } __setPressFreshenForTests(null) })

describe('the press switches', () => {
  it('S1 off unless asked: the stored value wins over the build, and only a build constant of 1 turns it on', () => {
    expect(resolvePressSwitch()).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: undefined })).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: '' })).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: '0' })).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: 'true' })).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: '1' })).toBe(true)
    expect(resolvePressSwitch({ stored: '1', buildConst: undefined })).toBe(true)
    expect(resolvePressSwitch({ stored: '1', buildConst: '0' })).toBe(true)
    expect(resolvePressSwitch({ stored: '0', buildConst: '1' }), 'the browser could not turn the build off').toBe(false)
    expect(resolvePressSwitch({ stored: 'yes', buildConst: undefined }), 'anything but 1 turned it on').toBe(false)
    expect(resolvePressSwitch({ stored: 'yes', buildConst: '1' })).toBe(true)
  })

  it('S2 pressFreshenOn reads uct.press.freshen, once a page', () => {
    __setPressFreshenForTests(null)
    expect(PRESS_FRESHEN_KEY).toBe('uct.press.freshen')
    expect(pressFreshenOn(), 'on with no key and no build constant').toBe(false)
    localStorage.setItem(PRESS_FRESHEN_KEY, '1')
    expect(pressFreshenOn(), 'read again inside one page').toBe(false)
    __setPressFreshenForTests(null)
    expect(pressFreshenOn(), 'the key did not turn it on').toBe(true)
    localStorage.setItem(PRESS_FRESHEN_KEY, '0')
    __setPressFreshenForTests(null)
    expect(pressFreshenOn()).toBe(false)
  })

  it('S3 the test override forces it; null reads the key again', () => {
    __setPressFreshenForTests(true)
    expect(pressFreshenOn()).toBe(true)
    __setPressFreshenForTests(false)
    expect(pressFreshenOn()).toBe(false)
    localStorage.setItem(PRESS_FRESHEN_KEY, '1')
    __setPressFreshenForTests(null)
    expect(pressFreshenOn()).toBe(true)
  })
})

// (2026-12-28, the chart-speed sprint, press design A) THE PRESS'S SWITCHES (pressSwitch.js): off unless this browser or
// the build asks; the browser's key wins both ways; read once a page.
//   S1 the rule: stored '1' on, '0' off, both over the build; no stored value: on only for a build constant of '1'
//   S2 pressFreshenOn reads its own key, once (a later write is not seen until the page loads again)
//   S3 the test override forces it, and null reads the key again
//   S4 each switch reads its OWN key: one turned on turns no other on
//   S5 the server's kill (CHART_SPEED_ENABLED=0, the cookie it writes) turns `uct.press.samePicture` and `ownDraw` off over their own '1'
import { describe, it, expect, afterEach } from 'vitest'
import { resolvePressSwitch, pressFreshenOn, PRESS_FRESHEN_KEY, __setPressFreshenForTests,
  pressLateCatchUpOn, PRESS_LATE_CATCHUP_KEY, __setPressLateCatchUpForTests,
  pressEarlyFitOn, PRESS_EARLY_FIT_KEY, __setPressEarlyFitForTests,
  pressWholeCopyOn, PRESS_WHOLE_COPY_KEY, __setPressWholeCopyForTests,
  pressSamePictureOn, PRESS_SAME_PICTURE_KEY, __setPressSamePictureForTests,
  pressOwnDrawOn, PRESS_OWN_DRAW_KEY, __setPressOwnDrawForTests } from './pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'

const SWITCHES = [
  ['freshen', PRESS_FRESHEN_KEY, 'uct.press.freshen', pressFreshenOn, __setPressFreshenForTests],
  ['lateCatchUp', PRESS_LATE_CATCHUP_KEY, 'uct.press.lateCatchUp', pressLateCatchUpOn, __setPressLateCatchUpForTests],
  ['earlyFit', PRESS_EARLY_FIT_KEY, 'uct.press.earlyFit', pressEarlyFitOn, __setPressEarlyFitForTests],
  ['wholeCopy', PRESS_WHOLE_COPY_KEY, 'uct.press.wholeCopy', pressWholeCopyOn, __setPressWholeCopyForTests],
  ['samePicture', PRESS_SAME_PICTURE_KEY, 'uct.press.samePicture', pressSamePictureOn, __setPressSamePictureForTests],
  ['ownDraw', PRESS_OWN_DRAW_KEY, 'uct.press.ownDraw', pressOwnDrawOn, __setPressOwnDrawForTests],
]
afterEach(() => { for (const [, key, , , reset] of SWITCHES) { try { localStorage.removeItem(key) } catch { /* no storage */ } reset(null) } })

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

  it('S4 each switch reads its own key, once a page, and turns no other on', () => {
    expect(new Set(SWITCHES.map((x) => x[1])).size, 'two switches share a key').toBe(SWITCHES.length)
    for (const [name, key, literal, on, reset] of SWITCHES) {
      expect(key, name).toBe(literal)
      for (const [, k, , , r] of SWITCHES) { localStorage.removeItem(k); r(null) }
      expect(on(), `${name} is on with no key and no build constant`).toBe(false)
      localStorage.setItem(key, '1')
      expect(on(), `${name} was read again inside one page`).toBe(false)
      for (const [, , , , r] of SWITCHES) r(null)
      expect(on(), `${name}: its key did not turn it on`).toBe(true)
      for (const [other, , , otherOn] of SWITCHES) if (other !== name) expect(otherOn(), `${name}'s key turned ${other} on`).toBe(false)
      localStorage.setItem(key, '0')
      reset(null)
      expect(on(), `${name}: 0 did not turn it off`).toBe(false)
    }
  })

  it.each([['samePicture', PRESS_SAME_PICTURE_KEY, pressSamePictureOn, __setPressSamePictureForTests],
    ['ownDraw', PRESS_OWN_DRAW_KEY, pressOwnDrawOn, __setPressOwnDrawForTests]])('S5 the server\'s kill turns %s off over the browser\'s own 1', (_name, key, on, reset) => {
    const page = () => { __resetChartSpeedForTests(); reset(null) }
    localStorage.setItem(key, '1')
    try {
      page()
      expect(on(), 'NON-VACUITY: on without the kill').toBe(true)
      document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`
      page()
      expect(on()).toBe(false)
    } finally { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`; page() }
    expect(on(), 'the kill lifted: the browser\'s own choice again').toBe(true)
  })
})

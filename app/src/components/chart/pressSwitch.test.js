// (2026-12-28, the chart-speed sprint, press design A) THE PRESS'S SWITCHES (pressSwitch.js): off unless this browser or
// the build asks; the browser's key wins both ways; read once a page. (2026-12-29) THE EARLY FIT IS ON FOR EVERYONE:
//   S5 its rule (resolvePressSwitchOn): on unless the browser's key says '0' or, with no key, the build's constant does
//   S6 pressEarlyFitOn: on with no key and no build constant; '0' off; '1' on; the freshen keeps its own rule (off)
//   S7 THE SERVER'S KILL (CHART_SPEED_ENABLED=0: the cookie uct_chart_speed=0) turns the early fit off over the
//      member's own '1' and over a forced on; the device store's own kill is not this switch's; lifted, it is on again
//   S1 the rule: stored '1' on, '0' off, both over the build; no stored value: on only for a build constant of '1'
//   S2 pressFreshenOn reads its own key, once (a later write is not seen until the page loads again)
//   S3 the test override forces it, and null reads the key again
//   S4 each switch reads its OWN key: one turned on turns no other on
//   S8 the server's kill (CHART_SPEED_ENABLED=0, the cookie it writes) turns `uct.press.samePicture`, `samePictureWide` and `ownDraw` off over their own '1'
//   S9 (2026-12-30) the kept clip is on for everyone by the same rule, and the kill turns it off over its own '1'
//   S10 each switch reads its own build constant (VITE_PRESS_...), and no other
import { describe, it, expect, afterEach, vi } from 'vitest'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE, DEVICE_STORE_COOKIE } from '../../lib/chartSpeed'
import { resolvePressSwitch, resolvePressSwitchOn, pressFreshenOn, PRESS_FRESHEN_KEY, __setPressFreshenForTests,
  pressEarlyFitOn, PRESS_EARLY_FIT_KEY, __setPressEarlyFitForTests,
  pressKeptClipOn, PRESS_KEPT_CLIP_KEY, __setPressKeptClipForTests,
  pressWholeCopyOn, PRESS_WHOLE_COPY_KEY, __setPressWholeCopyForTests,
  pressSamePictureOn, PRESS_SAME_PICTURE_KEY, __setPressSamePictureForTests,
  pressSamePictureWideOn, PRESS_SAME_PICTURE_WIDE_KEY, __setPressSamePictureWideForTests,
  pressOwnDrawOn, PRESS_OWN_DRAW_KEY, __setPressOwnDrawForTests } from './pressSwitch'

// (the last: what it answers with no key and no build constant)
const SWITCHES = [
  ['freshen', PRESS_FRESHEN_KEY, 'uct.press.freshen', pressFreshenOn, __setPressFreshenForTests, false],
  ['earlyFit', PRESS_EARLY_FIT_KEY, 'uct.press.earlyFit', pressEarlyFitOn, __setPressEarlyFitForTests, true],
  ['keptClip', PRESS_KEPT_CLIP_KEY, 'uct.press.keptClip', pressKeptClipOn, __setPressKeptClipForTests, true],
  ['wholeCopy', PRESS_WHOLE_COPY_KEY, 'uct.press.wholeCopy', pressWholeCopyOn, __setPressWholeCopyForTests, false],
  ['samePicture', PRESS_SAME_PICTURE_KEY, 'uct.press.samePicture', pressSamePictureOn, __setPressSamePictureForTests, false],
  ['samePictureWide', PRESS_SAME_PICTURE_WIDE_KEY, 'uct.press.samePictureWide', pressSamePictureWideOn, __setPressSamePictureWideForTests, false],
  ['ownDraw', PRESS_OWN_DRAW_KEY, 'uct.press.ownDraw', pressOwnDrawOn, __setPressOwnDrawForTests, false],
]
const cookie = (name, value) => { document.cookie = value === null ? `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/` : `${name}=${value}; path=/` }
/** a new page load: every latch read again */
const reload = () => { __resetChartSpeedForTests(); for (const [, , , , reset] of SWITCHES) reset(null) }
afterEach(() => {
  for (const [, key] of SWITCHES) { try { localStorage.removeItem(key) } catch { /* no storage */ } }
  cookie(CHART_SPEED_COOKIE, null); cookie(DEVICE_STORE_COOKIE, null)
  reload()
})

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

  it('S4 each switch reads its own key, once a page, and moves no other', () => {
    expect(new Set(SWITCHES.map((x) => x[1])).size, 'two switches share a key').toBe(SWITCHES.length)
    for (const [name, key, literal, on, reset, dflt] of SWITCHES) {
      expect(key, name).toBe(literal)
      for (const [, k, , , r] of SWITCHES) { localStorage.removeItem(k); r(null) }
      expect(on(), `${name} with no key and no build constant`).toBe(dflt)
      // the value that moves it off its default
      localStorage.setItem(key, dflt ? '0' : '1')
      expect(on(), `${name} was read again inside one page`).toBe(dflt)
      for (const [, , , , r] of SWITCHES) r(null)
      expect(on(), `${name}: its key did not move it`).toBe(!dflt)
      for (const [other, , , otherOn, , otherDflt] of SWITCHES) if (other !== name) expect(otherOn(), `${name}'s key moved ${other}`).toBe(otherDflt)
      localStorage.setItem(key, dflt ? '1' : '0')
      reset(null)
      expect(on(), `${name}: its key did not put it back`).toBe(dflt)
    }
  })

  it('S5 a switch that is on for everyone: off only for 0 in the browser key, or with no key for a build constant of 0', () => {
    expect(resolvePressSwitchOn(), 'no key and no build constant').toBe(true)
    expect(resolvePressSwitchOn({ stored: null, buildConst: undefined })).toBe(true)
    expect(resolvePressSwitchOn({ stored: null, buildConst: '' }), 'the empty value the Dockerfile mirrors for an unset variable').toBe(true)
    expect(resolvePressSwitchOn({ stored: null, buildConst: '1' })).toBe(true)
    expect(resolvePressSwitchOn({ stored: null, buildConst: 'false' }), 'only 0 is the build off word').toBe(true)
    expect(resolvePressSwitchOn({ stored: null, buildConst: '0' }), 'the build could not turn it off').toBe(false)
    expect(resolvePressSwitchOn({ stored: '0', buildConst: undefined }), 'the browser could not turn it off').toBe(false)
    expect(resolvePressSwitchOn({ stored: '0', buildConst: '1' })).toBe(false)
    expect(resolvePressSwitchOn({ stored: '1', buildConst: '0' }), 'the browser could not turn it back on over the build').toBe(true)
    expect(resolvePressSwitchOn({ stored: 'off', buildConst: undefined }), 'anything but 0 turned it off').toBe(true)
    expect(resolvePressSwitchOn({ stored: 'off', buildConst: '0' })).toBe(false)
    // CONTROL: the other rule is unchanged (off unless asked)
    expect(resolvePressSwitch()).toBe(false)
    expect(resolvePressSwitch({ stored: null, buildConst: '' })).toBe(false)
  })

  it('S10 each switch reads its OWN build constant, and that alone turns its default round', async () => {
    const BUILD = { freshen: ['VITE_PRESS_FRESHEN', 'pressFreshenOn'], earlyFit: ['VITE_PRESS_EARLY_FIT', 'pressEarlyFitOn'], wholeCopy: ['VITE_PRESS_WHOLE_COPY', 'pressWholeCopyOn'],
      samePicture: ['VITE_PRESS_SAME_PICTURE', 'pressSamePictureOn'], samePictureWide: ['VITE_PRESS_SAME_PICTURE_WIDE', 'pressSamePictureWideOn'],
      ownDraw: ['VITE_PRESS_OWN_DRAW', 'pressOwnDrawOn'], keptClip: ['VITE_PRESS_KEPT_CLIP', 'pressKeptClipOn'] }
    expect(Object.keys(BUILD).sort(), 'a switch of the table has no row here').toEqual(SWITCHES.map(([name]) => name).sort())
    for (const [name, , , , , byDefault] of SWITCHES) {
      vi.stubEnv(BUILD[name][0], byDefault ? '0' : '1')
      vi.resetModules()   // (the constant is read when the module loads, as in a build)
      try {
        const m = await import('./pressSwitch')
        for (const [other, , , , , d] of SWITCHES) expect(m[BUILD[other][1]](), `${BUILD[name][0]} set: ${other}`).toBe(other === name ? !byDefault : d)
      } finally { vi.unstubAllEnvs(); vi.resetModules() }
    }
  })

  it('S9 the kept clip is on with no key; 0 turns it off in this browser; the kill of the server turns it off over a stored 1', () => {
    expect(pressKeptClipOn(), 'off for a browser that set nothing').toBe(true)
    localStorage.setItem(PRESS_KEPT_CLIP_KEY, '0')
    reload()
    expect(pressKeptClipOn(), 'the browser could not turn it off').toBe(false)
    localStorage.setItem(PRESS_KEPT_CLIP_KEY, '1')
    cookie(CHART_SPEED_COOKIE, '0')
    reload()
    expect(pressKeptClipOn(), 'the kill did not win').toBe(false)
    cookie(CHART_SPEED_COOKIE, null)
    reload()
    expect(pressKeptClipOn(), 'the kill was lifted').toBe(true)
  })

  it('S6 the early fit is on with no key; 0 turns it off in this browser; the freshen is still off unless asked', () => {
    expect(pressEarlyFitOn(), 'off for a browser that set nothing').toBe(true)
    expect(pressFreshenOn(), 'the freshen came on with it').toBe(false)
    localStorage.setItem(PRESS_EARLY_FIT_KEY, '0')
    reload()
    expect(pressEarlyFitOn(), 'the browser key did not turn it off').toBe(false)
    localStorage.setItem(PRESS_EARLY_FIT_KEY, '1')
    reload()
    expect(pressEarlyFitOn()).toBe(true)
    localStorage.removeItem(PRESS_EARLY_FIT_KEY)
    reload()
    expect(pressEarlyFitOn()).toBe(true)
  })

  it('S7 the server kill (the cookie uct_chart_speed=0) turns the early fit off over the member own 1; lifted, it is on again', () => {
    expect(CHART_SPEED_COOKIE).toBe('uct_chart_speed')
    expect(pressEarlyFitOn(), 'NON-VACUITY: on before the kill').toBe(true)
    cookie(CHART_SPEED_COOKIE, '0')
    expect(pressEarlyFitOn(), 'the kill was read again inside one page (it is latched, like the switch)').toBe(true)
    reload()
    expect(pressEarlyFitOn(), 'the kill did not reach the early fit').toBe(false)
    // over the member's own '1'
    localStorage.setItem(PRESS_EARLY_FIT_KEY, '1')
    reload()
    expect(pressEarlyFitOn(), 'a local 1 beat the server kill').toBe(false)
    // ...and over a forced on
    __setPressEarlyFitForTests(true)
    expect(pressEarlyFitOn(), 'a forced on beat the server kill').toBe(false)
    // another value of the cookie is no kill; the device store's own kill is not this switch's
    cookie(CHART_SPEED_COOKIE, '1')
    reload()
    expect(pressEarlyFitOn()).toBe(true)
    cookie(CHART_SPEED_COOKIE, null)
    cookie(DEVICE_STORE_COOKIE, '0')
    reload()
    expect(pressEarlyFitOn(), 'the device store own kill turned the early fit off').toBe(true)
    // lifted (the next auth answer clears the cookie): on again from the next page load
    cookie(DEVICE_STORE_COOKIE, null)
    cookie(CHART_SPEED_COOKIE, '0')
    reload()
    expect(pressEarlyFitOn()).toBe(false)
    cookie(CHART_SPEED_COOKIE, null)
    reload()
    expect(pressEarlyFitOn(), 'the kill outlived its cookie').toBe(true)
  })

  it.each([
    ['the regular-hours view', PRESS_SAME_PICTURE_KEY, pressSamePictureOn, __setPressSamePictureForTests],
    ['the extended view and D / W / M', PRESS_SAME_PICTURE_WIDE_KEY, pressSamePictureWideOn, __setPressSamePictureWideForTests],
    ['a hover\'s own drawing', PRESS_OWN_DRAW_KEY, pressOwnDrawOn, __setPressOwnDrawForTests],
  ])('S8 the server\'s kill turns a switch off over the browser\'s own 1: %s', (_, key, on, reset) => {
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

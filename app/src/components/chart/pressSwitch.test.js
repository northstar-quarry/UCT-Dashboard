// (2026-12-28, the chart-speed sprint, press design A) THE PRESS'S SWITCHES (pressSwitch.js): off unless this browser or
// the build asks; the browser's key wins both ways; read once a page.
//   S1 the rule: stored '1' on, '0' off, both over the build; no stored value: on only for a build constant of '1'
//   S2 pressFreshenOn reads its own key, once (a later write is not seen until the page loads again)
//   S3 the test override forces it, and null reads the key again
//   S4 each switch reads its OWN key: one turned on turns no other on
//   S5 the quiet daily has two rules: '1' (or the build) the word and a witness, 'word' this browser only
//   S6 the day mark is ON by itself; this browser's '0' turns it off, and so does the server's chart-speed kill, over a '1': the
//      cookie at the page's load, or a kill seen on the open page
import { describe, it, expect, afterEach } from 'vitest'
import { resolvePressSwitch, pressFreshenOn, PRESS_FRESHEN_KEY, __setPressFreshenForTests,
  pressLateCatchUpOn, PRESS_LATE_CATCHUP_KEY, __setPressLateCatchUpForTests,
  pressEarlyFitOn, PRESS_EARLY_FIT_KEY, __setPressEarlyFitForTests,
  pressWholeCopyOn, PRESS_WHOLE_COPY_KEY, __setPressWholeCopyForTests,
  pressQuietDaily, PRESS_QUIET_DAILY_KEY, __setPressQuietDailyForTests,
  pressDayMarkOn, PRESS_DAY_MARK_KEY, __setPressDayMarkForTests } from './pressSwitch'
import { CHART_SPEED_COOKIE, deviceStoreKilledNow, __resetChartSpeedForTests } from '../../lib/chartSpeed'

const SWITCHES = [
  ['freshen', PRESS_FRESHEN_KEY, 'uct.press.freshen', pressFreshenOn, __setPressFreshenForTests],
  ['lateCatchUp', PRESS_LATE_CATCHUP_KEY, 'uct.press.lateCatchUp', pressLateCatchUpOn, __setPressLateCatchUpForTests],
  ['earlyFit', PRESS_EARLY_FIT_KEY, 'uct.press.earlyFit', pressEarlyFitOn, __setPressEarlyFitForTests],
  ['wholeCopy', PRESS_WHOLE_COPY_KEY, 'uct.press.wholeCopy', pressWholeCopyOn, __setPressWholeCopyForTests],
  ['quietDaily', PRESS_QUIET_DAILY_KEY, 'uct.press.quietDaily', () => pressQuietDaily() !== 'off', __setPressQuietDailyForTests],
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

  it('S5 the quiet daily: off, the word and a witness, the word alone', () => {
    const read = (v) => { localStorage.removeItem(PRESS_QUIET_DAILY_KEY); if (v != null) localStorage.setItem(PRESS_QUIET_DAILY_KEY, v); __setPressQuietDailyForTests(null); return pressQuietDaily() }
    expect([null, '0', '1', 'word', 'yes'].map(read)).toEqual(['off', 'off', 'two', 'word', 'off'])
  })

  it('S6 the day mark: on by itself, off by the key and by the chart-speed kill', () => {
    const kill = (on) => { document.cookie = on ? `${CHART_SPEED_COOKIE}=0` : `${CHART_SPEED_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT` }
    /** A page load with this key and this cookie. */
    const load = (v, killed = false) => {
      localStorage.removeItem(PRESS_DAY_MARK_KEY); if (v != null) localStorage.setItem(PRESS_DAY_MARK_KEY, v)
      kill(killed); __resetChartSpeedForTests(); __setPressDayMarkForTests(null)
      return pressDayMarkOn()
    }
    try {
      expect(PRESS_DAY_MARK_KEY).toBe('uct.press.dayMark')
      expect([null, '1', 'yes', '0'].map((v) => load(v))).toEqual([true, true, true, false])
      expect([null, '1'].map((v) => load(v, true)), 'the kill, over a browser that says 1').toEqual([false, false])
      // read once a page...
      expect(load(null)).toBe(true)
      localStorage.setItem(PRESS_DAY_MARK_KEY, '0')
      expect(pressDayMarkOn()).toBe(true)
      // ...but a kill that reaches the open page ends it there (deviceStore/client.js reads the cookie on its beat)
      kill(true)
      expect(pressDayMarkOn()).toBe(true)
      expect(deviceStoreKilledNow()).toBe(true)
      expect(pressDayMarkOn()).toBe(false)
      for (const [name, , , on, reset] of SWITCHES) { reset(null); expect(on(), `${name} follows the day mark`).toBe(false) }
    } finally { load(null); localStorage.removeItem(PRESS_DAY_MARK_KEY) }
  })
})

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
//   S8 the server's kill (CHART_SPEED_ENABLED=0, the cookie it writes) turns `uct.press.samePicture`, `samePictureWide`, `ownDraw`, `wholeName` and `leftWork` off over their own '1'
//   S12 the index clock at 'open': on, without the five minutes an index's day is good for in the session
//   S9 the quiet daily has two rules: '1' (or the build) the word and a witness, 'word' this browser only
//   S11 a typed text's first completions: on by itself; each of the two kills turns it off over a '1'
//   S10 the day mark: on by itself; the server's kill turns it off over a '1', at the page's load or when it is seen on the open page
import { describe, it, expect, afterEach, vi } from 'vitest'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE, DEVICE_STORE_COOKIE, deviceStoreKilledNow, noteDeviceStoreStopped } from '../../lib/chartSpeed'
import { resolvePressSwitch, resolvePressSwitchOn, pressFreshenOn, PRESS_FRESHEN_KEY, __setPressFreshenForTests,
  pressEarlyFitOn, PRESS_EARLY_FIT_KEY, __setPressEarlyFitForTests,
  pressExtHourOn, pressExtHourMode, resolvePressExtHour, PRESS_EXT_HOUR_KEY, __setPressExtHourForTests,
  pressWholeCopyOn, PRESS_WHOLE_COPY_KEY, __setPressWholeCopyForTests,
  pressWholeNameOn, PRESS_WHOLE_NAME_KEY, __setPressWholeNameForTests,
  pressListingDayOn, PRESS_LISTING_DAY_KEY, __setPressListingDayForTests,
  pressDayReturnOn, PRESS_DAY_RETURN_KEY, __setPressDayReturnForTests,
  pressPriceDisputeOn, PRESS_PRICE_DISPUTE_KEY, __setPressPriceDisputeForTests,
  pressSamePictureOn, PRESS_SAME_PICTURE_KEY, __setPressSamePictureForTests,
  pressQuietDaily, PRESS_QUIET_DAILY_KEY, __setPressQuietDailyForTests,
  pressDayMarkOn, PRESS_DAY_MARK_KEY, __setPressDayMarkForTests,
  pressNameAheadOn, PRESS_NAME_AHEAD_KEY, __setPressNameAheadForTests,
  pressLeftWorkOn, PRESS_LEFT_WORK_KEY, __setPressLeftWorkForTests,
  pressIndexClockOn, PRESS_INDEX_CLOCK_KEY, __setPressIndexClockForTests,
  pressTurnOn, PRESS_TURN_KEY, __setPressTurnForTests,
  pressDeviceWordOn, PRESS_DEVICE_WORD_KEY, __setPressDeviceWordForTests,
  pressDeviceSpanOn, PRESS_DEVICE_SPAN_KEY, __setPressDeviceSpanForTests,
  pressDeviceRegularOn, PRESS_DEVICE_REGULAR_KEY, __setPressDeviceRegularForTests,
  pressDeviceSavedOn, PRESS_DEVICE_SAVED_KEY, __setPressDeviceSavedForTests,
  pressTfShortOn, PRESS_TF_SHORT_KEY, __setPressTfShortForTests,
  pressSamePictureWideOn, PRESS_SAME_PICTURE_WIDE_KEY, __setPressSamePictureWideForTests,
  gridAxisKeepOn, GRID_AXIS_KEEP_KEY, __setGridAxisKeepForTests,
  gridTypedLayerOn, GRID_TYPED_LAYER_KEY, __setGridTypedLayerForTests,
  pressRowAfterOn, PRESS_ROW_AFTER_KEY, __setPressRowAfterForTests,
  pressHandScaleOn, PRESS_HAND_SCALE_KEY, __setPressHandScaleForTests,
  pressReplayDayOn, PRESS_REPLAY_DAY_KEY, __setPressReplayDayForTests,
  gridOwnFrameOn, GRID_OWN_FRAME_KEY, __setGridOwnFrameForTests,
  pressOwnDrawOn, PRESS_OWN_DRAW_KEY, __setPressOwnDrawForTests, resolvePressIndexDay, pressIndexDayOn } from './pressSwitch'

// (the last: what it answers with no key and no build constant)
const SWITCHES = [
  ['freshen', PRESS_FRESHEN_KEY, 'uct.press.freshen', pressFreshenOn, __setPressFreshenForTests, false],
  ['earlyFit', PRESS_EARLY_FIT_KEY, 'uct.press.earlyFit', pressEarlyFitOn, __setPressEarlyFitForTests, true],
  ['extHour', PRESS_EXT_HOUR_KEY, 'uct.press.extHour', pressExtHourOn, __setPressExtHourForTests, true],
  ['dayReturn', PRESS_DAY_RETURN_KEY, 'uct.press.dayReturn', pressDayReturnOn, __setPressDayReturnForTests, true],
  ['priceDispute', PRESS_PRICE_DISPUTE_KEY, 'uct.press.priceDispute', pressPriceDisputeOn, __setPressPriceDisputeForTests, true],
  ['wholeCopy', PRESS_WHOLE_COPY_KEY, 'uct.press.wholeCopy', pressWholeCopyOn, __setPressWholeCopyForTests, false],
  ['wholeName', PRESS_WHOLE_NAME_KEY, 'uct.press.wholeName', pressWholeNameOn, __setPressWholeNameForTests, true],
  ['listingDay', PRESS_LISTING_DAY_KEY, 'uct.press.listingDay', pressListingDayOn, __setPressListingDayForTests, true],
  ['indexClock', PRESS_INDEX_CLOCK_KEY, 'uct.press.indexClock', pressIndexClockOn, __setPressIndexClockForTests, true],
  ['turn', PRESS_TURN_KEY, 'uct.press.turn', pressTurnOn, __setPressTurnForTests, true],
  ['deviceWord', PRESS_DEVICE_WORD_KEY, 'uct.press.deviceWord', pressDeviceWordOn, __setPressDeviceWordForTests, true],
  ['deviceSpan', PRESS_DEVICE_SPAN_KEY, 'uct.press.deviceSpan', pressDeviceSpanOn, __setPressDeviceSpanForTests, true],
  ['deviceRegular', PRESS_DEVICE_REGULAR_KEY, 'uct.press.deviceRegular', pressDeviceRegularOn, __setPressDeviceRegularForTests, true],
  ['deviceSaved', PRESS_DEVICE_SAVED_KEY, 'uct.press.deviceSaved', pressDeviceSavedOn, __setPressDeviceSavedForTests, true],
  ['tfShort', PRESS_TF_SHORT_KEY, 'uct.press.tfShort', pressTfShortOn, __setPressTfShortForTests, true],
  ['samePicture', PRESS_SAME_PICTURE_KEY, 'uct.press.samePicture', pressSamePictureOn, __setPressSamePictureForTests, true],
  ['quietDaily', PRESS_QUIET_DAILY_KEY, 'uct.press.quietDaily', () => pressQuietDaily() !== 'off', __setPressQuietDailyForTests, false],
  ['nameAhead', PRESS_NAME_AHEAD_KEY, 'uct.press.nameAhead', pressNameAheadOn, __setPressNameAheadForTests, false],
  ['dayMark', PRESS_DAY_MARK_KEY, 'uct.press.dayMark', pressDayMarkOn, __setPressDayMarkForTests, true],
  ['leftWork', PRESS_LEFT_WORK_KEY, 'uct.press.leftWork', pressLeftWorkOn, __setPressLeftWorkForTests, true],
  ['samePictureWide', PRESS_SAME_PICTURE_WIDE_KEY, 'uct.press.samePictureWide', pressSamePictureWideOn, __setPressSamePictureWideForTests, false],
  ['ownDraw', PRESS_OWN_DRAW_KEY, 'uct.press.ownDraw', pressOwnDrawOn, __setPressOwnDrawForTests, false],
  ['rowAfter', PRESS_ROW_AFTER_KEY, 'uct.press.rowAfter', pressRowAfterOn, __setPressRowAfterForTests, true],
  ['handScale', PRESS_HAND_SCALE_KEY, 'uct.press.handScale', pressHandScaleOn, __setPressHandScaleForTests, true],
  ['replayDay', PRESS_REPLAY_DAY_KEY, 'uct.press.replayDay', pressReplayDayOn, __setPressReplayDayForTests, true],
  ['gridAxisKeep', GRID_AXIS_KEEP_KEY, 'uct.grid.axisKeep', gridAxisKeepOn, __setGridAxisKeepForTests, true],
  ['gridTypedLayer', GRID_TYPED_LAYER_KEY, 'uct.grid.typedLayer', gridTypedLayerOn, __setGridTypedLayerForTests, true],
  ['gridOwnFrame', GRID_OWN_FRAME_KEY, 'uct.grid.ownFrame', gridOwnFrameOn, __setGridOwnFrameForTests, true],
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

  it('S9 the extended 1h chart\'s hours: on with no key; \'all\' by the key or the build, the key first; 0 and the server\'s kill turn it off', () => {
    const table = [
      [null, undefined, '1'], [null, '', '1'], [null, '1', '1'], [null, 'yes', '1'], [null, 'all', 'all'], [null, '0', null],
      ['1', 'all', '1'], ['1', '0', '1'], ['all', undefined, 'all'], ['all', '0', 'all'], ['0', 'all', null], ['0', undefined, null],
      ['off', undefined, '1'], ['off', '0', null],
    ]
    for (const [stored, buildConst, want] of table) expect([stored, buildConst, resolvePressExtHour({ stored, buildConst })]).toEqual([stored, buildConst, want])
    expect([resolvePressExtHour(), pressExtHourMode()]).toEqual(['1', '1'])
    localStorage.setItem(PRESS_EXT_HOUR_KEY, 'all')
    expect(pressExtHourMode(), 'read again inside one page').toBe('1')
    reload()
    expect(pressExtHourMode()).toBe('all')
    cookie(CHART_SPEED_COOKIE, '0')
    reload()
    expect([pressExtHourMode(), pressExtHourOn()]).toEqual([null, false])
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
    ['indexClock', PRESS_INDEX_CLOCK_KEY, pressIndexClockOn, __setPressIndexClockForTests],
    ['turn', PRESS_TURN_KEY, pressTurnOn, __setPressTurnForTests],
    ['deviceWord', PRESS_DEVICE_WORD_KEY, pressDeviceWordOn, __setPressDeviceWordForTests],
    ['deviceSpan', PRESS_DEVICE_SPAN_KEY, pressDeviceSpanOn, __setPressDeviceSpanForTests],
    ['deviceRegular', PRESS_DEVICE_REGULAR_KEY, pressDeviceRegularOn, __setPressDeviceRegularForTests],
    ['deviceSaved', PRESS_DEVICE_SAVED_KEY, pressDeviceSavedOn, __setPressDeviceSavedForTests],
    ['tfShort', PRESS_TF_SHORT_KEY, pressTfShortOn, __setPressTfShortForTests],
    ['a hover\'s own drawing', PRESS_OWN_DRAW_KEY, pressOwnDrawOn, __setPressOwnDrawForTests],
    ['the grid\'s lasting axis share', GRID_AXIS_KEEP_KEY, gridAxisKeepOn, __setGridAxisKeepForTests],
    ['the grid\'s typed layer', GRID_TYPED_LAYER_KEY, gridTypedLayerOn, __setGridTypedLayerForTests],
    ['the grid\'s swap in the press', GRID_OWN_FRAME_KEY, gridOwnFrameOn, __setGridOwnFrameForTests],
    ['wholeName', PRESS_WHOLE_NAME_KEY, pressWholeNameOn, __setPressWholeNameForTests],
    ['listingDay', PRESS_LISTING_DAY_KEY, pressListingDayOn, __setPressListingDayForTests],
    ['work for tickers left', PRESS_LEFT_WORK_KEY, pressLeftWorkOn, __setPressLeftWorkForTests],
    ['a clicked row marked after the picture', PRESS_ROW_AFTER_KEY, pressRowAfterOn, __setPressRowAfterForTests],
    ['the prepared chart under a dragged price scale', PRESS_HAND_SCALE_KEY, pressHandScaleOn, __setPressHandScaleForTests],
    ['the prepared chart while a date replay stands', PRESS_REPLAY_DAY_KEY, pressReplayDayOn, __setPressReplayDayForTests],
    ['dayReturn', PRESS_DAY_RETURN_KEY, pressDayReturnOn, __setPressDayReturnForTests],
    ['priceDispute', PRESS_PRICE_DISPUTE_KEY, pressPriceDisputeOn, __setPressPriceDisputeForTests],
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

  it('S9 the quiet daily: off, the word and a witness, the word alone', () => {
    const read = (v) => { localStorage.removeItem(PRESS_QUIET_DAILY_KEY); if (v != null) localStorage.setItem(PRESS_QUIET_DAILY_KEY, v); __setPressQuietDailyForTests(null); return pressQuietDaily() }
    expect([null, '0', '1', 'word', 'yes'].map(read)).toEqual(['off', 'off', 'two', 'word', 'off'])
  })

  it('S12 the index clock at \'open\', by the key or the build, the key first: on, but for the five minutes an index\'s day is good for in the session', () => {
    const day = (stored, buildConst) => resolvePressIndexDay({ stored, buildConst })
    expect([day(null), day(null, ''), day(null, '1'), day('1', 'open')]).toEqual([true, true, true, true])
    expect([day('open'), day('open', '1'), day(null, 'open'), day('yes', 'open')]).toEqual([false, false, false, false])
    expect(resolvePressSwitchOn({ stored: null, buildConst: 'open' }), 'the rest stays on').toBe(true)
    const on = () => [pressIndexClockOn(), pressIndexDayOn()]
    const read = (v) => { localStorage.removeItem(PRESS_INDEX_CLOCK_KEY); if (v != null) localStorage.setItem(PRESS_INDEX_CLOCK_KEY, v); __setPressIndexClockForTests(null); return on() }
    expect([null, '1', 'open', '0'].map(read)).toEqual([[true, true], [true, true], [true, false], [false, false]])
    expect([true, 'open', false].map((v) => { __setPressIndexClockForTests(v); return on() }), 'forced').toEqual([[true, true], [true, false], [false, false]])
    read('1'); cookie(CHART_SPEED_COOKIE, '0'); reload()
    expect(on(), 'the server\'s kill').toEqual([false, false])
  })

  it("S13 the grid's lasting axis share: the build's 0 turns it off for a browser that has stored nothing; a stored 1 wins; the build's empty value is on", async () => {
    const read = async (build, stored) => {
      if (stored === null) localStorage.removeItem(GRID_AXIS_KEEP_KEY); else localStorage.setItem(GRID_AXIS_KEEP_KEY, stored)
      vi.stubEnv('VITE_GRID_AXIS_KEEP', build); vi.resetModules()
      try { return (await import('./pressSwitch')).gridAxisKeepOn() } finally { vi.unstubAllEnvs(); localStorage.removeItem(GRID_AXIS_KEEP_KEY) }
    }
    expect(await read('', null), 'the empty value the Dockerfile bakes').toBe(true)
    expect(await read('0', null), 'VITE_... = 0').toBe(false)
    expect(await read('0', '1')).toBe(true)
    vi.resetModules()
  })

  it("S14 the grid's typed layer: the build's 0 turns it off for a browser that has stored nothing; a stored 1 wins; the build's empty value is on", async () => {
    const read = async (build, stored) => {
      if (stored === null) localStorage.removeItem(GRID_TYPED_LAYER_KEY); else localStorage.setItem(GRID_TYPED_LAYER_KEY, stored)
      vi.stubEnv('VITE_GRID_TYPED_LAYER', build); vi.resetModules()
      try { return (await import('./pressSwitch')).gridTypedLayerOn() } finally { vi.unstubAllEnvs(); localStorage.removeItem(GRID_TYPED_LAYER_KEY) }
    }
    expect(await read('', null), 'the empty value the Dockerfile bakes').toBe(true)
    expect(await read('0', null), 'VITE_... = 0').toBe(false)
    expect(await read('0', '1')).toBe(true)
    vi.resetModules()
  })

  it("S11 a typed text's first completions: off under the speed kill at the load, and under the device store's once it is seen", () => {
    localStorage.setItem(PRESS_NAME_AHEAD_KEY, '1')
    expect(pressNameAheadOn(), 'NON-VACUITY: on at the load').toBe(true)
    cookie(CHART_SPEED_COOKIE, '0'); reload()
    expect(pressNameAheadOn(), 'the speed kill, on the next page load').toBe(false)
    cookie(CHART_SPEED_COOKIE, null); reload()
    expect(pressNameAheadOn()).toBe(true)
    noteDeviceStoreStopped()
    expect(pressNameAheadOn(), 'the device store stopped on the open page').toBe(false)
    reload()
    expect(pressNameAheadOn()).toBe(true)
  })

  it("S10 the day mark: the server's kill turns it off over a '1', and on the open page once it is seen", () => {
    localStorage.setItem(PRESS_DAY_MARK_KEY, '1')
    expect(pressDayMarkOn(), 'NON-VACUITY: on at the load').toBe(true)
    cookie(CHART_SPEED_COOKIE, '0')
    expect(pressDayMarkOn(), 'the cookie was read again by the switch itself').toBe(true)
    expect(deviceStoreKilledNow(), "the device client's beat reads it").toBe(true)
    expect(pressDayMarkOn(), 'the open page').toBe(false)
    reload()
    expect(pressDayMarkOn(), 'the next page load').toBe(false)
    cookie(CHART_SPEED_COOKIE, null)
    reload()
    expect(pressDayMarkOn()).toBe(true)
  })
})

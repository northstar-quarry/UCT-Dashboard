// THE SWITCH OF "NOTHING TRADED SINCE", AND ITS LOADER (2026-12-29, heldVouchSwitch.js, `uct.press.vouch`).
//   V1 what each stored value and each build value means; nothing set is on, with both witnesses (since 2027-01-01)
//   V2 off: nothing is loaded, watched or put on the window
//   V3 on: the rule is loaded after the page's first chart paint, never before; until then nobody vouches
//   V4 a rule that does not load is said and kept, and every switch is decided as with the switch off
//   V5 the server's kill, over a member's own '1'               V6 the bar store holds the rule of this page's switch
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PRESS_VOUCH_KEY, resolvePressVouch, pressVouchMode, appHeldVouch, __setPressVouchForTests } from './heldVouchSwitch'
import { createPrefetch } from './prefetch'
import { FIRST_CHART_PAINT_EVENT, PACK_START_MAX_WAIT_MS, markFirstChartPaint, __resetFirstChartPaint } from '../../lib/firstChartPaint'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const reset = () => {
  __setPressVouchForTests(undefined); __resetFirstChartPaint(); __resetChartSpeedForTests()
  localStorage.removeItem(PRESS_VOUCH_KEY); delete window.__uctHeldVouch
  document.cookie = 'uct_chart_speed=; Max-Age=0; path=/'
  performance.clearMarks(FIRST_CHART_PAINT_EVENT)
}
beforeEach(reset)
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); reset() })

/** A stand-in for the rule's chunk. */
const chunk = () => {
  const rule = { witness: vi.fn(() => 'device'), landed: vi.fn(), status: () => ({ words: 3 }) }
  const create = vi.fn(() => rule)
  return { rule, create, load: vi.fn(async () => ({ createHeldVouch: create })) }
}

describe('the switch', () => {
  it('V1 the browser\'s own value wins; \'0\' is off, the browser\'s over the build too; anything else counts as not set; nothing set is on', () => {
    const table = [
      [null, undefined, '1'], [null, '', '1'], [null, '0', null], [null, 'yes', '1'],
      [null, '1', '1'], [null, 'device', 'device'], [null, 'server', 'server'],
      ['1', undefined, '1'], ['device', '1', 'device'], ['server', 'device', 'server'],
      ['0', '1', null], ['0', 'server', null], ['0', undefined, null], ['1', '0', '1'], ['device', '0', 'device'],
      ['', '1', '1'], ['on', undefined, '1'], ['on', 'device', 'device'], ['on', '0', null], ['', '', '1'],
    ]
    for (const [stored, buildConst, want] of table) expect([stored, buildConst, resolvePressVouch({ stored, buildConst })]).toEqual([stored, buildConst, want])
    expect(resolvePressVouch()).toBe('1')
  })

  it('V1b read once a page', () => {
    localStorage.setItem(PRESS_VOUCH_KEY, 'device')
    expect(pressVouchMode()).toBe('device')
    localStorage.setItem(PRESS_VOUCH_KEY, '0')
    expect(pressVouchMode()).toBe('device')
    __setPressVouchForTests(undefined)
    expect(pressVouchMode()).toBe(null)
    localStorage.removeItem(PRESS_VOUCH_KEY)
    __setPressVouchForTests(undefined)
    expect(pressVouchMode(), 'a browser that set nothing').toBe('1')
  })

  it('V2 off (\'0\' in the browser): no handle, nothing loaded, nothing on the window', async () => {
    localStorage.setItem(PRESS_VOUCH_KEY, '0')
    const c = chunk()
    markFirstChartPaint()
    expect(appHeldVouch({}, { load: c.load })).toBe(null)
    await settle()
    expect([c.load.mock.calls.length, window.__uctHeldVouch]).toEqual([0, undefined])
  })

  it('V3 on: loaded after the first chart paint, with this page\'s mode; until it is here nobody vouches', async () => {
    __setPressVouchForTests('server')
    const c = chunk()
    const deps = { peek: () => null }
    const v = appHeldVouch(deps, { load: c.load })
    await settle()
    expect(c.load, 'no chart has painted').not.toHaveBeenCalled()
    expect([v.witness('QQ_5', {}, false), v.landed('QQ_5')]).toEqual([null, undefined])
    expect(window.__uctHeldVouch.status()).toEqual({ mode: 'server', loadError: null })
    markFirstChartPaint()
    await settle()
    expect(c.create).toHaveBeenCalledWith({ ...deps, mode: 'server' })
    const s = {}
    expect(v.witness('QQ_5', s, true)).toBe('device')
    expect(c.rule.witness).toHaveBeenCalledWith('QQ_5', s, true)
    v.landed('QQ_5')
    expect(c.rule.landed).toHaveBeenCalledWith('QQ_5')
    expect(window.__uctHeldVouch.status()).toEqual({ mode: 'server', loadError: null, words: 3 })
  })

  it('V3b a page where no chart paints: after the start\'s longest wait', async () => {
    vi.useFakeTimers()
    __setPressVouchForTests('1')
    const load = vi.fn(async () => ({ createHeldVouch: () => ({ status: () => ({}) }) }))
    appHeldVouch({}, { load })
    await vi.advanceTimersByTimeAsync(PACK_START_MAX_WAIT_MS - 1)
    expect(load).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('V4 a rule that does not load: said once, kept for a measurement, nobody vouches', async () => {
    __setPressVouchForTests('1')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    markFirstChartPaint()
    const v = appHeldVouch({}, { load: async () => { throw new Error('404') } })
    await settle()
    expect([v.witness('QQ_5', {}, false), v.landed('QQ_5')]).toEqual([null, undefined])
    expect(window.__uctHeldVouch.status()).toEqual({ mode: '1', loadError: '404' })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('V5 the server\'s kill turns it off, over the browser\'s own \'1\' and where nothing is set', () => {
    for (const own of ['1', null]) {
      reset()
      if (own) localStorage.setItem(PRESS_VOUCH_KEY, own)
      expect(pressVouchMode()).toBe('1')
      document.cookie = 'uct_chart_speed=0; path=/'
      __resetChartSpeedForTests()
      expect([own, pressVouchMode(), appHeldVouch({})]).toEqual([own, null, null])
    }
  })

  it('V6 the bar store\'s facade asks this page\'s switch, once, and holds the real rule: with nothing set, too', async () => {
    const store = { peek: () => null, registry: { keys: () => [], subscribe: () => () => {} }, network: {} }
    const o = { store, tickerMeta: () => {}, deviceSource: () => null }
    localStorage.setItem(PRESS_VOUCH_KEY, '0')
    createPrefetch(o)
    expect(window.__uctHeldVouch, 'off').toBe(undefined)
    localStorage.removeItem(PRESS_VOUCH_KEY)
    __setPressVouchForTests(undefined)
    markFirstChartPaint()
    createPrefetch(o)
    await vi.waitFor(() => expect(window.__uctHeldVouch.status()).toEqual({ mode: '1', loadError: null, device: false, words: 0, asks: 0, names: 0 }), { timeout: 10_000 })
  })
})

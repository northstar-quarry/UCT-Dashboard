// The switch of "the server's rows start where the device's whole copy starts" (copyStartSwitch.js): on by default, off with the
// member's '0', off under the server's chart-speed kill over any key; read once a page.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { copyStartOn, COPY_START_KEY, __resetCopyStartForTests } from './copyStartSwitch'

const kill = () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/` }
const clear = () => { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/` }
const newPageLoad = () => { __resetChartSpeedForTests(); __resetCopyStartForTests() }

beforeEach(() => { clear(); localStorage.clear(); newPageLoad() })
afterEach(() => { vi.restoreAllMocks(); clear(); localStorage.clear(); newPageLoad() })

describe('copyStartOn', () => {
  it('its key', () => { expect(COPY_START_KEY).toBe('uct.copyStart') })

  it.each([[null, true], ['1', true], ['yes', true], ['0', false]])('the key %j -> %s', (v, on) => {
    if (v !== null) localStorage.setItem(COPY_START_KEY, v)
    expect(copyStartOn()).toBe(on)
  })

  it('storage refused: on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(copyStartOn()).toBe(true)
  })

  it("the server's kill at page load wins over the member's own '1'; lifted, it is on again from the next page load", () => {
    localStorage.setItem(COPY_START_KEY, '1'); kill(); newPageLoad()
    expect(copyStartOn()).toBe(false)
    clear()
    expect(copyStartOn(), 'read again inside one page').toBe(false)
    newPageLoad()
    expect(copyStartOn()).toBe(true)
  })

  it('a later key is heard from the next page load on', () => {
    expect(copyStartOn()).toBe(true)
    localStorage.setItem(COPY_START_KEY, '0')
    expect(copyStartOn(), 'read again inside one page').toBe(true)
    newPageLoad()
    expect(copyStartOn()).toBe(false)
  })
})

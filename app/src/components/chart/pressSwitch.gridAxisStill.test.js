// (2027-01-01) THE STILL COLUMN'S SWITCH (`uct.grid.axisStill`): on by itself, a browser's '0' turns it off, the server's kill
// (CHART_SPEED_ENABLED=0, the cookie it writes) turns it off over a browser's '1', and it moves no other switch.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as sw from './pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'

const KEY = 'uct.grid.axisStill'
const cookie = (v) => { document.cookie = v === null ? `${CHART_SPEED_COOKIE}=; max-age=0; path=/` : `${CHART_SPEED_COOKIE}=${v}; path=/` }
/** a new page load: every latch read again */
const load = () => { __resetChartSpeedForTests(); for (const [k, f] of Object.entries(sw)) if (/^__set.*ForTests$/.test(k)) f(null) }
const clean = () => { cookie(null); localStorage.removeItem(KEY); load() }
beforeEach(clean)
afterEach(() => { vi.restoreAllMocks(); clean() })

describe('uct.grid.axisStill', () => {
  it.each([[null, true], ['1', true], ['0', false], ['yes', true]])('the key %j: %s', (v, on) => {
    if (v !== null) localStorage.setItem(KEY, v)
    expect(sw.gridAxisStillOn()).toBe(on)
    expect(sw.GRID_AXIS_STILL_KEY).toBe(KEY)
  })
  it('storage refused: on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(sw.gridAxisStillOn()).toBe(true)
  })
  it('read once a page load', () => {
    expect(sw.gridAxisStillOn()).toBe(true)
    localStorage.setItem(KEY, '0')
    expect(sw.gridAxisStillOn()).toBe(true)
    load()
    expect(sw.gridAxisStillOn()).toBe(false)
  })
  it('the server\'s kill turns it off over a 1 and over a forced on; lifted, it is on again', () => {
    localStorage.setItem(KEY, '1'); cookie('0'); load()
    expect(sw.gridAxisStillOn()).toBe(false)
    sw.__setGridAxisStillForTests(true)
    expect(sw.gridAxisStillOn()).toBe(false)
    cookie(null); load()
    expect(sw.gridAxisStillOn()).toBe(true)
  })
  it('its key moves no other switch', () => {
    const others = () => Object.entries(sw).filter(([k, f]) => /^(press|grid)\w+On$/.test(k) && k !== 'gridAxisStillOn' && f.length === 0).map(([k, f]) => [k, f()])
    const before = others()
    expect(before.length, 'NON-VACUITY').toBeGreaterThan(10)
    localStorage.setItem(KEY, '0'); load()
    expect([sw.gridAxisStillOn(), others()]).toEqual([false, before])
  })
})

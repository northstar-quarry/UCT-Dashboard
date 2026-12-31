// (2026-12-31) THE QUIET-COPY SWITCH (`uct.press.quietCopy`): on by itself, a browser's '0' turns it off, the server's kill
// (CHART_SPEED_ENABLED=0, the cookie it writes) turns it off over a browser's '1', and it moves no other switch.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as sw from './pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'

const KEY = 'uct.press.quietCopy'
const cookie = (v) => { document.cookie = v === null ? `${CHART_SPEED_COOKIE}=; max-age=0; path=/` : `${CHART_SPEED_COOKIE}=${v}; path=/` }
/** a new page load: every latch read again */
const load = () => { __resetChartSpeedForTests(); for (const [k, f] of Object.entries(sw)) if (/^__set.*ForTests$/.test(k)) f(null) }
const clean = () => { cookie(null); localStorage.removeItem(KEY); load() }
beforeEach(clean)
afterEach(() => { vi.restoreAllMocks(); clean() })

describe('uct.press.quietCopy', () => {
  it.each([[null, true], ['1', true], ['0', false], ['yes', true]])('the key %j: %s', (v, on) => {
    if (v !== null) localStorage.setItem(KEY, v)
    expect(sw.pressQuietCopyOn()).toBe(on)
    expect(sw.PRESS_QUIET_COPY_KEY).toBe(KEY)
  })
  it('storage refused: on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(sw.pressQuietCopyOn()).toBe(true)
  })
  it('read once a page load', () => {
    expect(sw.pressQuietCopyOn()).toBe(true)
    localStorage.setItem(KEY, '0')
    expect(sw.pressQuietCopyOn()).toBe(true)
    load()
    expect(sw.pressQuietCopyOn()).toBe(false)
  })
  it('the server\'s kill turns it off over a 1 and over a forced on; lifted, it is on again', () => {
    localStorage.setItem(KEY, '1'); cookie('0'); load()
    expect(sw.pressQuietCopyOn()).toBe(false)
    sw.__setPressQuietCopyForTests(true)
    expect(sw.pressQuietCopyOn()).toBe(false)
    cookie(null); load()
    expect(sw.pressQuietCopyOn()).toBe(true)
  })
  it('its key moves no other switch', () => {
    const others = () => Object.entries(sw).filter(([k, f]) => /^(press|grid)\w+On$/.test(k) && k !== 'pressQuietCopyOn' && f.length === 0).map(([k, f]) => [k, f()])
    const before = others()
    expect(before.length, 'NON-VACUITY').toBeGreaterThan(10)
    localStorage.setItem(KEY, '0'); load()
    expect([sw.pressQuietCopyOn(), others()]).toEqual([false, before])
  })
})

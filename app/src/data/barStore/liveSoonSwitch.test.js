// The switch of a chart's own live connection (liveSoonSwitch.js): on by default, off with the member's '0', off under the
// server's chart-speed kill over any key, and a page left open hears that kill too.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { liveSoonOn, LIVE_SOON_KEY, KILL_REREAD_MS, __resetLiveSoonForTests } from './liveSoonSwitch'

const kill = () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/` }
const clear = () => { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/` }
const newPageLoad = () => { __resetChartSpeedForTests(); __resetLiveSoonForTests() }

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_800_000_000_000); clear(); localStorage.clear(); newPageLoad() })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); clear(); localStorage.clear(); newPageLoad() })

describe('liveSoonOn', () => {
  it.each([[null, true], ['1', true], ['yes', true], ['0', false]])('the key %j -> %s', (v, on) => {
    if (v !== null) localStorage.setItem(LIVE_SOON_KEY, v)
    expect(liveSoonOn()).toBe(on)
  })

  it('storage refused: on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(liveSoonOn()).toBe(true)
  })

  it("the server's kill at page load wins over the member's own '1'", () => {
    localStorage.setItem(LIVE_SOON_KEY, '1'); kill(); newPageLoad()
    expect(liveSoonOn()).toBe(false)
  })

  it('a page left open hears the kill within KILL_REREAD_MS, and stays off until the next page load', () => {
    expect(liveSoonOn()).toBe(true)
    kill()
    expect(liveSoonOn()).toBe(true)
    vi.setSystemTime(Date.now() + KILL_REREAD_MS)
    expect(liveSoonOn()).toBe(false)
    clear(); vi.setSystemTime(Date.now() + 10 * KILL_REREAD_MS)
    expect(liveSoonOn()).toBe(false)
    newPageLoad()
    expect(liveSoonOn()).toBe(true)
  })

  it('a scan reads the cookie once a window, not once a row', () => {
    liveSoonOn()
    const jar = vi.spyOn(document, 'cookie', 'get')
    for (let i = 0; i < 600; i++) { vi.setSystemTime(Date.now() + 200); liveSoonOn() }      // two minutes at five rows a second
    expect(jar).toHaveBeenCalledTimes(120_000 / KILL_REREAD_MS)
  })
})

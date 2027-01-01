// The switch of a chart's own live connection (liveSoonSwitch.js): on by default, off with the member's '0', off under the
// server's chart-speed kill over any key, and a page left open hears that kill too.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { dayLiveOn, dayOpensOn, liveSoonOn, renewOn, shortProofOn, wholeFirstOn, DAY_LIVE_KEY, DAY_OPENS_KEY, LIVE_SOON_KEY, RENEW_KEY, SHORT_PROOF_KEY, WHOLE_FIRST_KEY, KILL_REREAD_MS, __resetLiveSoonForTests } from './liveSoonSwitch'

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

describe('the rules with a switch of their own (2026-12-30, 2027-01-01)', () => {
  it.each([[null, true], ['1', true], ['0', false]])('the key %j -> %s, each alone', (v, on) => {
    for (const [key, mine, other] of [[SHORT_PROOF_KEY, shortProofOn, wholeFirstOn], [WHOLE_FIRST_KEY, wholeFirstOn, shortProofOn], [DAY_OPENS_KEY, dayOpensOn, shortProofOn]]) {
      localStorage.clear(); newPageLoad()
      if (v !== null) localStorage.setItem(key, v)
      expect([mine(), other(), liveSoonOn()], key).toEqual([on, true, true])
    }
  })

  it('storage refused: all on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect([shortProofOn(), wholeFirstOn(), dayOpensOn()]).toEqual([true, true, true])
  })

  it.each([['the proof of a kept copy is read', shortProofOn], ['the candle of a new day is asked for', dayOpensOn]])('%s as before with the early joining off, and under the server\'s kill, on a page left open too', (_, mine) => {
    localStorage.setItem(LIVE_SOON_KEY, '0')
    expect(mine()).toBe(false)
    localStorage.clear(); newPageLoad()
    expect(mine()).toBe(true)
    kill(); vi.setSystemTime(Date.now() + KILL_REREAD_MS)
    expect(mine()).toBe(false)
  })
})

describe('the running day keeps up (2027-01-01): off until a browser asks for it', () => {
  it.each([[null, false], ['0', false], ['yes', false], ['1', true]])('the key %j -> %s, the other rules as they are', (v, on) => {
    if (v !== null) localStorage.setItem('uct.dayLive', v)
    expect([dayLiveOn(), dayOpensOn(), liveSoonOn()]).toEqual([on, true, true])
  })
  it('storage refused: off', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(dayLiveOn()).toBe(false)
  })
  it('off with the early joining off, and under the server\'s kill', () => {
    localStorage.setItem(DAY_LIVE_KEY, '1'); localStorage.setItem(LIVE_SOON_KEY, '0')
    expect(dayLiveOn()).toBe(false)
    localStorage.removeItem(LIVE_SOON_KEY); newPageLoad()
    expect(dayLiveOn()).toBe(true)
    kill(); vi.setSystemTime(Date.now() + KILL_REREAD_MS)
    expect(dayLiveOn()).toBe(false)
  })
})

describe('the connection that is replaced before the host ends it (2026-12-31)', () => {
  it.each([[null, true], ['1', true], ['0', false]])('the key %j -> %s, alone', (v, on) => {
    if (v !== null) localStorage.setItem(RENEW_KEY, v)
    expect([renewOn(), liveSoonOn(), shortProofOn(), wholeFirstOn()]).toEqual([on, true, true, true])
  })

  it('storage refused: on', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused') })
    expect(renewOn()).toBe(true)
  })

  it('off with the early joining off, and under the server\'s kill, on a page left alone for hours too', () => {
    localStorage.setItem(LIVE_SOON_KEY, '0')
    expect(renewOn()).toBe(false)
    localStorage.clear(); newPageLoad()
    expect(renewOn()).toBe(true)
    vi.setSystemTime(Date.now() + 6 * 3_600_000); expect(renewOn()).toBe(true)
    kill(); vi.setSystemTime(Date.now() + KILL_REREAD_MS)
    expect(renewOn()).toBe(false)
  })
})

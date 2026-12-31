// The lists' price connection is replaced before the servers' host ends it at 15 minutes (lib/quotePush.js `_renew`, 2026-12-31).
//
//   Q1  past 13 minutes a second one opens beside it, and the first closes when the second has said hello and that its feed is live: the
//       health never changes, nobody is told, the prices of both land, none older over a newer one. Then the second is replaced in its turn
//   Q2  each in a minute of its own, 13:00 to 14:10
//   Q3  one that is refused, or is cut before it stands: the old one goes on, and it is tried again. The cut, if it comes: as before,
//       and the 13 minutes start anew. One that is lost and stays away is asked for at its own pace, not by this
//   Q4  one that opens and never says hello, says another version's, has no live feed, or never opens: given up after 20 seconds, the
//       old one goes on
//   Q5  the old one is cut while the new one is on its way: the new one takes its place, and no third one stays. A server that never says
//       whether its feed is live: its hello is enough
//   Q6  other names, no names, the page hidden, the kill switch: the one on its way goes with the old one
//   Q7  two connections (more names than one carries): each is replaced by itself
//   Q8  switched off (this browser's key, the charts' switch, the server's kill, also on a page left open): the cut, as before
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as qp from './quotePush'
import { renewOn, __resetLiveSoonForTests } from '../data/barStore/liveSoonSwitch'
import { __resetChartSpeedForTests } from './chartSpeed'
import { STREAM_WATCHDOG_TICK_MS } from '../utils/streamStatus'

const MIN = 60_000
let made = []
class FakeEventSource {
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; this.readyState = 0; made.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true; this.readyState = 2 }
  open() { this.readyState = 1; this.onopen?.() }
  say(type, obj) { for (const fn of this.listeners[type] || []) fn({ data: JSON.stringify(obj) }) }
  stand(live = true) { this.open(); this.say('hello', { v: qp.WIRE_VERSION }); if (live !== null) this.say('status', { live }) }
  quote(...quotes) { this.onmessage?.({ data: JSON.stringify([Date.now(), ...quotes]) }) }
  refuse() { this.readyState = 2; this.onerror?.() }
  cut() { this.readyState = 0; this.onerror?.() }
}
const open = () => made.filter((e) => !e.closed)
const kill = () => { document.cookie = 'uct_chart_speed=0; path=/' }
const newPageLoad = () => { document.cookie = 'uct_chart_speed=; max-age=0; path=/'; __resetChartSpeedForTests(); __resetLiveSoonForTests() }
let frames = [], told = [], seen = {}, hidden = false
const frame = () => { const q = frames; frames = []; for (const cb of q) cb(performance.now()) }
/** Time goes by; every connection that stands hears the server's heartbeat, as it does every few seconds. */
function pass(ms) {
  for (let left = ms; left > 0; left -= 1000) {
    vi.advanceTimersByTime(Math.min(left, 1000))
    for (const e of open()) if (e.readyState === 1) e.say('heartbeat', {})
  }
}
/** One connection for `names`, standing, the clock at its first second. */
function start(names = ['AAPL', 'MSFT'], live = true) {
  qp.setTickers('rest', names)
  vi.advanceTimersByTime(qp.SET_DEBOUNCE_MS + 5)
  for (const e of open()) e.stand(live)
  told = []
  return open()
}

beforeEach(() => {
  vi.useFakeTimers()
  made = []; frames = []; told = []; seen = {}; hidden = false
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
  vi.spyOn(Math, 'random').mockReturnValue(0)
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  localStorage.clear()
  newPageLoad()
  qp._resetForTests()
  qp.onHealth((h) => told.push(h), 'test')
  qp.onQuotes((batch) => { for (const [s, q] of Object.entries(batch)) seen[s] = q.price }, 'test')
})
afterEach(() => {
  qp._resetForTests()
  newPageLoad()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a connection of the lists is replaced before the host ends it', () => {
  it('Q1 the second one opens beside the first, and the first closes when the second stands', () => {
    const [a] = start()
    pass(qp.RENEW_MS - 5000)
    expect(made).toHaveLength(1)
    pass(5000 + STREAM_WATCHDOG_TICK_MS)
    expect(made).toHaveLength(2)
    const b = made[1]
    expect(b.url).toBe(a.url)
    expect(open()).toEqual([a, b])
    a.quote(['AAPL', 231.45, 100, 5000]); frame()
    expect(seen.AAPL).toBe(231.45)
    b.open()
    expect(a.closed, 'open is not yet standing').toBe(false)
    b.quote(['AAPL', 230, 90, 4000], ['MSFT', 480.5, 70, 6000]); frame()
    expect(seen, 'an older one never over a newer').toEqual({ AAPL: 231.45, MSFT: 480.5 })
    b.say('hello', { v: qp.WIRE_VERSION })
    expect(a.closed, 'its feed: not yet known').toBe(false)
    b.say('status', { live: true })
    expect(open()).toEqual([b])
    b.quote(['AAPL', 232, 110, 7000]); frame()
    expect(seen.AAPL).toBe(232)
    expect(qp.isHealthy()).toBe(true)
    expect(told, 'nobody polls').toEqual([])
    expect(qp.getPushStats()).toMatchObject({ connections: 1, symbols: 2, healthy: true })
    pass(qp.RENEW_MS - 5000)
    expect(made).toHaveLength(2)
    pass(5000 + STREAM_WATCHDOG_TICK_MS)
    expect(made).toHaveLength(3)
    made[2].stand()
    expect(open()).toEqual([made[2]])
    expect(told).toEqual([])
    made[2].cut()                                     // and one that took a place is a connection like any other
    pass(2000)
    expect(made).toHaveLength(4)
  })

  it.each([[0, 13 * MIN], [0.5, 13.5 * MIN], [0.999, 14 * MIN]])('Q2 at %d of its minute', (r, due) => {
    Math.random.mockReturnValue(r)
    start()
    pass(due - 1000)
    expect(made).toHaveLength(1)
    pass(1000 + STREAM_WATCHDOG_TICK_MS)
    expect(made).toHaveLength(2)
  })

  it.each(['refuse', 'cut'])('Q3 the new one: %s. The old one goes on, and it is tried again', (how) => {
    const [a] = start()
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    if (how === 'cut') made[1].open()
    made[1][how]()
    expect(open()).toEqual([a])
    pass(qp.RENEW_AGAIN_MS - 1000)
    expect(made).toHaveLength(2)
    pass(1000 + STREAM_WATCHDOG_TICK_MS)
    expect(made).toHaveLength(3)
    made[2][how]()
    a.quote(['AAPL', 231, 1, 1]); frame()
    expect(seen.AAPL).toBe(231)
    expect([qp.isHealthy(), told]).toEqual([true, []])
    a.cut()                                           // the host's cut after all: the poll at once, and a new one two seconds later
    vi.advanceTimersByTime(0)
    expect([qp.isHealthy(), told]).toEqual([false, [false]])
    pass(1000)
    expect(made).toHaveLength(3)
    pass(1000)
    expect(made).toHaveLength(4)
    made[3].stand()
    expect([open(), told]).toEqual([[made[3]], [false, true]])
    pass(5 * MIN)
    expect(made).toHaveLength(4)
  })

  it('Q3 one that is lost and stays away is asked for at its own pace', () => {
    const [a] = start()
    pass(12 * MIN)
    a.cut()
    for (let s = 0; s < 300; s++) { pass(1000); for (const e of open()) if (e.readyState === 0) e.cut() }
    expect(made.length, 'after 2, 4, 8, 16, 32 and then every 60 seconds').toBeLessThan(11)
    expect(made.length).toBeGreaterThan(6)
  })

  it.each([
    ['opens and says nothing', (e) => e.open()],
    ["says another version's hello", (e) => { e.open(); e.say('hello', { v: qp.WIRE_VERSION + 1 }); e.say('status', { live: true }) }],
    ['stands without a live feed', (e) => e.stand(false)],
    ['never opens', () => {}],
  ])('Q4 the new one %s: given up', (_name, act) => {
    const [a] = start()
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    act(made[1])
    pass(qp.RENEW_AGAIN_MS - 1000)
    expect(open()).toEqual([a, made[1]])
    pass(1000 + STREAM_WATCHDOG_TICK_MS)
    expect(open()).toEqual([a])
    expect([qp.isHealthy(), told]).toEqual([true, []])
    pass(qp.RENEW_AGAIN_MS + STREAM_WATCHDOG_TICK_MS)
    expect(open()).toHaveLength(2)
    made.at(-1).stand()
    expect(open()).toEqual([made.at(-1)])
  })

  it.each([[500, 2], [2500, 3]])('Q5 the old one is cut meanwhile, the new one stands %d ms later', (ms, all) => {
    const [a] = start()
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    const b = made[1]
    a.cut()
    pass(ms)
    b.stand()
    expect(open()).toEqual([b])
    expect(qp.isHealthy()).toBe(true)
    pass(MIN)
    expect(made).toHaveLength(all)
    expect(open()).toEqual([b])
  })

  it('Q5 a server that never says whether its feed is live: its hello is enough', () => {
    start(['AAPL', 'MSFT'], null)
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    made[1].stand(null)
    expect(open()).toEqual([made[1]])
    expect([qp.isHealthy(), told]).toEqual([true, []])
  })

  it.each([
    ['other names', () => qp.setTickers('rest', ['NVDA']), 1],
    ['no names', () => qp.setTickers('rest', []), 0],
    ['the kill switch', () => { localStorage.setItem('uct.quotePush.disabled', '1'); qp.setTickers('rest', ['AAPL', 'MSFT']) }, 0],
  ])('Q6 %s', (_name, act, left) => {
    start()
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    expect(open()).toHaveLength(2)
    act()
    vi.advanceTimersByTime(qp.SET_DEBOUNCE_MS + 5)
    expect(made[1].closed, 'the one on its way').toBe(true)
    if (left) made.at(-1).stand()
    expect(open()).toHaveLength(left)
    made[1].stand()                                                   // a late word of it
    pass(MIN)
    expect(open().map((e) => e.url)).toEqual(left ? [expect.stringContaining('tickers=NVDA&')] : [])
  })

  it('Q6 the page hidden for a minute', () => {
    start()
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(qp.HIDDEN_CLOSE_MS)
    expect(open()).toEqual([])
  })

  it('Q7 more names than one connection carries: each is replaced by itself', () => {
    const names = Array.from({ length: qp.MAX_QUOTE_SYMBOLS + 10 }, (_, i) => `T${String(i).padStart(4, '0')}`)
    const [a, b] = start(names)
    pass(qp.RENEW_MS + STREAM_WATCHDOG_TICK_MS)
    expect(made).toHaveLength(4)
    const [a2, b2] = made.slice(2)
    expect([a2.url, b2.url]).toEqual([a.url, b.url])
    b2.stand()
    expect(open()).toEqual([a, a2, b2])
    a2.refuse()
    expect(open()).toEqual([a, b2])
    expect([qp.isHealthy(), told, qp.getPushStats().symbols]).toEqual([true, [], names.length])
  })

  it.each([
    ["this browser's key", () => localStorage.setItem('uct.liveRenew', '0')],
    ["the charts' switch", () => localStorage.setItem('uct.liveSoon', '0')],
    ["the server's kill", kill],
    ["the server's kill on a page left open", null],
  ])('Q8 %s: no second one, the cut as before', (_name, act) => {
    act?.()
    const [a] = start()
    if (!act) { expect(renewOn(), 'a chart of the page asked').toBe(true); pass(5 * MIN); kill() }
    pass((act ? 15 : 10) * MIN - 1000)
    expect(made).toHaveLength(1)
    a.cut()
    vi.advanceTimersByTime(0)
    expect(told).toEqual([false])
    pass(2000)
    expect(made).toHaveLength(2)
  })
})

// The switch report's `live` rows (2026-12-30): of the samples whose charts' price is moving, the time from the press to the picture AND
// its current candle. (A member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
// price"; every other number of the report ends at the picture.) The page names where a chart stands with its candle (setSwitchEnv
// `live`, hooks/useSymbolHandoff liveCandleOf). The server's list is pinned equal by tests/test_perf_beacon_live.py.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_LIVE, SWITCH_TRIGGER, LIVE_STATE, LIVE_OPEN_MS, LIVE_WAIT_MS, LIVE_REST_MS, switchObserver, chartPainted, chartPress, viewMoved, setSwitchEnv,
  takeSwitchCounts, peekSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'
import { switchesField } from './perfBeacon'

const { NOBODY, ASKED, OPEN, THERE, AFTER } = LIVE_STATE
const G = 'charts:A'
let frames, clock
/** where each chart stands, by its name: what the page answers */
let at, asked

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  __resetSwitchSpeedForTests()
  frames = []; clock = 0; at = {}; asked = []
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  setSwitchEnv({ live: (key, sym, tf, ago) => { asked.push([key.name, sym, tf, Math.round(ago)]); return at[key.name] } })
})
afterEach(() => { vi.unstubAllGlobals(); setSwitchEnv(); __resetSwitchSpeedForTests(); vi.useRealTimers() })

const chart = (name, tf = '5') => ({ key: { name }, tf: () => tf })
function clicking(fn, t = null) {
  const ev = new MouseEvent('click', { bubbles: true })
  if (t !== null) Object.defineProperty(ev, 'timeStamp', { value: t })
  document.body.addEventListener('click', () => fn(ev), { once: true })
  document.body.dispatchEvent(ev)
  return ev.timeStamp
}
const press = (sym, charts, g = G, t = null) => clicking(() => switchObserver.press({}, g, sym, new Map(charts.map((c, i) => [i + 1, c]))), t)
/** The next frame, `now` on the clock; a look that waited for its timer has it before. */
async function frame(now) {
  await Promise.resolve(); await Promise.resolve()
  clock = now
  if (vi.getTimerCount()) vi.advanceTimersByTime(LIVE_REST_MS)
  frames.splice(0).forEach((cb) => cb(now))
}
/** A press whose charts are drawn `ms` after it. */
async function drawn(sym, ms, charts, g = G, t = null) {
  const t0 = press(sym, charts, g, t)
  for (const c of charts) chartPainted(c.key, sym, 300, 'full')
  await frame(t0 + ms)
  return t0
}
const CLICK = SWITCH_TRIGGER.indexOf('click'), TF = SWITCH_TRIGGER.indexOf('tf')
const row = (what, bucket, { trig = CLICK, rth = 0, n = 1 } = {}) => { const r = [trig, rth, SWITCH_LIVE.indexOf(what), ...Array(11).fill(0)]; r[3 + bucket] = n; return r }
const LAST = 10

describe('the picture and its current candle', () => {
  it('the lists', () => { expect([SWITCH_LIVE, LIVE_STATE]).toEqual([['picture', 'candle', 'quiet', 'left'], { NOBODY: 0, ASKED: 1, OPEN: 2, THERE: 3, AFTER: 4 }]) })

  it('there with the picture: the picture\'s own time, by trigger and session; asked in the picture\'s frame only', async () => {
    at = { a: THERE, b: AFTER }
    const a = chart('a'), t0 = press('AAA', [a])
    chartPainted(a.key, 'AAA', 300, 'full')
    expect(asked, 'neither at the press nor at the paint').toEqual([])
    await frame(t0 + 21)
    expect(asked).toEqual([['a', 'AAA', '5', 21]])
    expect(frames, 'no frame asked for beyond it').toEqual([])
    setSwitchEnv({ rth: () => true, live: (key) => at[key.name] })
    await drawn('BBB', 45, [chart('b')])
    expect(takeSwitchCounts().live).toEqual([row('picture', 1), row('candle', 1), row('picture', 4, { rth: 1 }), row('candle', 4, { rth: 1 })])
  })

  it('after the picture: the frame in which it is there', async () => {
    at = { a: ASKED }
    const t0 = await drawn('AAA', 21, [chart('a')])
    expect(peekSwitchCounts().live, 'nothing counted yet').toBeUndefined()
    at.a = OPEN; await frame(t0 + 40)
    await frame(t0 + 57)
    at.a = THERE; await frame(t0 + 130)
    expect(asked.map((x) => x[3])).toEqual([21, 40, 57, 130])
    expect(frames).toEqual([])
    expect(takeSwitchCounts().live).toEqual([row('picture', 1), row('candle', 7)])
  })

  it('a look a frame only while a candle can still make a bucket of its own; then one every LIVE_REST_MS, and none when nothing waits', async () => {
    at = { a: OPEN }
    const t0 = await drawn('AAA', 21, [chart('a')])
    await frame(t0 + 499)
    expect([frames.length, vi.getTimerCount()]).toEqual([1, 0])
    await frame(t0 + 500)
    expect([frames.length, vi.getTimerCount()], 'no frame is asked for any more').toEqual([0, 1])
    asked = []
    clock = t0 + 749; vi.advanceTimersByTime(LIVE_REST_MS - 1)
    expect(asked).toEqual([])
    clock = t0 + 750; vi.advanceTimersByTime(1)
    expect([asked.map((x) => x[3]), frames.length, vi.getTimerCount()]).toEqual([[750], 0, 1])
    // another group's press is looked at a frame again, and the resting one with it: one timer, never two
    at.b = OPEN
    const t1 = await drawn('BBB', 10, [chart('b')], 'g2', t0 + 760)
    expect([frames.length, vi.getTimerCount()]).toEqual([1, 1])
    at.b = THERE; await frame(t1 + 30)
    expect([frames.length, vi.getTimerCount()]).toEqual([0, 1])
    at.a = THERE; clock = t0 + 1250; vi.advanceTimersByTime(LIVE_REST_MS)
    expect([frames.length, vi.getTimerCount()], 'nothing waits: nothing is asked for').toEqual([0, 0])
    const pictures = row('picture', 0), candles = row('candle', 2)
    pictures[3 + 1] = 1; candles[3 + LAST] = 1
    expect(takeSwitchCounts().live).toEqual([pictures, candles])
    // left while it rests: the timer finds nothing
    at.a = OPEN
    const t2 = await drawn('CCC', 21, [chart('a')])
    await frame(t2 + 600)
    takeSwitchCounts(); asked = []
    vi.advanceTimersByTime(2000)
    expect([asked.length, frames.length, vi.getTimerCount()]).toEqual([0, 0, 0])
  })

  it('a group waits for the last of its charts; a chart with no candle to wait for says nothing; none at all: no row', async () => {
    at = { one: THERE, five: ASKED, hour: OPEN, day: null }
    const charts = [chart('one', '1'), chart('five'), chart('hour', '60'), chart('day', 'D')]
    const t0 = await drawn('AAA', 10, charts)
    at.five = THERE; await frame(t0 + 70)
    at.hour = AFTER; await frame(t0 + 90)
    expect(takeSwitchCounts().live).toEqual([row('picture', 0), row('candle', 6)])
    await drawn('BBB', 10, [charts[3]])
    const got = takeSwitchCounts()
    expect([got.cells.length, 'live' in got]).toEqual([1, false])
  })

  it('nothing traded: the connection open all along, no candle in LIVE_WAIT_MS', async () => {
    at = { a: ASKED }
    const t0 = await drawn('AAA', 21, [chart('a')])
    at.a = OPEN; await frame(t0 + 200)
    await frame(t0 + 20 + LIVE_WAIT_MS)
    expect(peekSwitchCounts().live, 'not before').toBeUndefined()
    await frame(t0 + 21 + LIVE_WAIT_MS)
    expect(takeSwitchCounts().live).toEqual([row('quiet', 1)])
    expect(frames).toEqual([])
  })

  it('nothing had traded: the first candle comes long after the opening, by a trade made after the press', async () => {
    at = { a: OPEN }
    const t0 = await drawn('AAA', 21, [chart('a')])
    at.a = AFTER; await frame(t0 + 21 + LIVE_OPEN_MS)
    // CONTROL sooner than that, or by a trade from before the press: the candle was there and came late
    at.a = OPEN
    const t1 = await drawn('BBB', 21, [chart('a')])
    at.a = AFTER; await frame(t1 + 20 + LIVE_OPEN_MS)
    at.a = OPEN
    const t2 = await drawn('CCC', 21, [chart('a')])
    at.a = THERE; await frame(t2 + 3000)
    expect(takeSwitchCounts().live).toEqual([row('picture', 1, { n: 2 }), row('candle', LAST, { n: 2 }), row('quiet', 1)])
  })

  it('late, never quiet: its connection does not open, opens too late to tell, or another chart of the group had the candle', async () => {
    at = { a: ASKED }
    let t = await drawn('AAA', 21, [chart('a')])
    await frame(t + 21 + LIVE_WAIT_MS)
    t = await drawn('BBB', 21, [chart('a')])
    at.a = OPEN; await frame(t + 22 + LIVE_WAIT_MS - LIVE_OPEN_MS)
    await frame(t + 21 + LIVE_WAIT_MS)
    at = { a: NOBODY }                                                    // (never asked for: that is no closed chart)
    t = await drawn('CCC', 21, [chart('a')])
    await frame(t + 21 + LIVE_WAIT_MS)
    at = { a: THERE, b: OPEN }
    t = await drawn('DDD', 21, [chart('a'), chart('b', '60')])
    await frame(t + 21 + LIVE_WAIT_MS)
    at = { a: OPEN, b: OPEN }
    t = await drawn('EEE', 21, [chart('a'), chart('b', '60')])
    at.a = THERE; await frame(t + 60)
    at.b = AFTER; await frame(t + 2000)
    // a connection that opened, broke and stands open again: counted from the last opening
    at = { a: OPEN }
    t = await drawn('FFF', 21, [chart('a')])
    at.a = ASKED; await frame(t + 4000)
    at.a = OPEN; await frame(t + 4100)
    await frame(t + 21 + LIVE_WAIT_MS)
    expect(takeSwitchCounts().live).toEqual([row('picture', 1, { n: 6 }), row('candle', LAST, { n: 6 })])
  })

  it('left before it came: a newer press on the group or on one of its charts, a chart closed, a hidden page, the report', async () => {
    const [a, b] = [chart('a'), chart('b', '60')]
    at = { a: ASKED, b: THERE }
    await drawn('AAA', 21, [a, b])
    press('BBB', [a, b])                                                  // 1: the next ticker
    expect(peekSwitchCounts().live).toEqual([row('left', 1)])
    for (const c of [a, b]) chartPainted(c.key, 'BBB', 300, 'full')
    await frame(clock + 5000)
    clicking(() => chartPress('tf', b.key, '15'))                         // 2: a timeframe of one of its charts
    const both = row('left', 1); both[3 + LAST] = 1
    expect(peekSwitchCounts().live).toEqual([both])
    at = { b: ASKED }
    chartPainted(b.key, 'BBB', 300, 'full', '15')
    await frame(clock + 5000)
    clicking(() => chartPress('range', b.key, '15'))                      // CONTROL a range press leaves nothing
    viewMoved(b.key); await frame(clock + 30)
    expect(peekSwitchCounts().live.some((r) => r[0] === TF)).toBe(false)
    press('CCC', [a, b])                                                  // 3: a ticker over a chart's own timeframe press
    expect(peekSwitchCounts().live.filter((r) => r[0] === TF).map((r) => r[2])).toEqual([SWITCH_LIVE.indexOf('left')])
    __resetSwitchSpeedForTests(); __setSwitchClockForTests(() => clock)
    at = { a: ASKED }
    let t = await drawn('DDD', 21, [a])
    at.a = NOBODY; await frame(t + 60)                                    // 4: the chart was closed
    at.a = ASKED
    t = await drawn('EEE', 21, [a])
    at.a = null; await frame(t + 60)                                      // 5: ...or sent to a date, or its session ended
    at.a = ASKED
    await drawn('FFF', 21, [a])
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))                 // 6: the page is hidden
    vi.restoreAllMocks()
    await drawn('GGG', 21, [a])
    expect(peekSwitchCounts().live).toEqual([row('left', 1, { n: 3 })])
    const got = takeSwitchCounts()                                        // 7: the report is built: it goes with its own cell
    expect(got.live).toEqual([row('left', 1, { n: 4 })])
    expect(got.cells.reduce((n, c) => n + c.slice(5).reduce((x, y) => x + y, 0), 0)).toBe(4)
    at.a = THERE; await frame(clock + 30)
    expect(takeSwitchCounts(), 'nothing left over for the next').toBeNull()
  })

  it('two groups wait each for its own', async () => {
    at = { a: ASKED, b: ASKED }
    const t0 = await drawn('AAA', 10, [chart('a')], 'g1')
    const t1 = await drawn('BBB', 10, [chart('b')], 'g2')
    at.b = THERE; await frame(t1 + 45)
    expect(takeSwitchCounts().live).toEqual([row('picture', 0), row('candle', 4), row('left', 0)])
    expect(t0).toBeLessThanOrEqual(t1)
  })

  it('a timeframe press: its own chart, the timeframe pressed and the ticker it drew', async () => {
    at = { own: ASKED }
    const own = { name: 'own' }
    const t0 = clicking(() => chartPress('tf', own, '15'))
    chartPainted(own, 'AAA', 300, 'flip', '15')
    await frame(t0 + 18)
    at.own = THERE; await frame(t0 + 70)
    expect(asked).toEqual([['own', 'AAA', '15', 18], ['own', 'AAA', '15', 70]])
    expect(takeSwitchCounts().live).toEqual([row('picture', 1, { trig: TF }), row('candle', 6, { trig: TF })])
  })

  it('no function, no word, another word or a throw: the sample is counted as ever, in no live row, and no frame is asked for', async () => {
    const boom = () => { throw new Error('x') }
    for (const live of [undefined, null, 3, () => null, () => undefined, () => 'there', () => -1, () => 5, () => NaN, boom]) {
      setSwitchEnv({ live })
      await drawn('AAA', 21, [chart('x')])
      expect(frames).toEqual([])
      const got = takeSwitchCounts()
      expect([got.cells.length, 'live' in got]).toEqual([1, false])
    }
  })

  it('every followed press is in exactly one of candle, quiet and left, and never more than the cells', async () => {
    at = { a: ASKED }
    for (let i = 0; i < 40; i++) {
      const t0 = await drawn(`S${i}`, 5 + i * 7, [chart('a')])
      if (i % 3) { at.a = i % 3 === 1 ? THERE : OPEN; await frame(t0 + 400 + i); at.a = ASKED }
    }
    const got = takeSwitchCounts()
    const sum = (w) => got.live.filter((r) => w.includes(SWITCH_LIVE[r[2]])).reduce((n, r) => n + r.slice(3).reduce((x, y) => x + y, 0), 0)
    expect(sum(['candle', 'quiet', 'left'])).toBe(40)
    expect(sum(['picture'])).toBe(sum(['candle']))
    const cells = got.cells.reduce((acc, c) => acc.map((n, i) => n + c[5 + i]), Array(11).fill(0))
    const pictures = got.live.filter((r) => SWITCH_LIVE[r[2]] !== 'candle').reduce((acc, r) => acc.map((n, i) => n + r[3 + i]), Array(11).fill(0))
    expect(pictures).toEqual(cells)
  })
})

describe('the beacon carries them', () => {
  const all = [0, 1, 2, 3, 4, 5].flatMap((t) => [0, 1].flatMap((s) => [0, 1, 2, 3].map((w) => [t, s, w, ...Array(11).fill(1)])))
  const raw = (live) => ({ v: 1, cells: [[1, 1, 0, 2, 0, ...Array(11).fill(9)]], counters: [0, 0, 0, 0, 0, 0, 0], ...(live === undefined ? {} : { live }) })
  it('rebuilt from whole numbers; anything else sends nothing at all', () => {
    expect(all).toHaveLength(48)
    const field = switchesField(raw(all))
    expect(field).toEqual(raw(all))
    expect(field.live[0]).not.toBe(all[0])
    expect('live' in switchesField(raw(undefined))).toBe(false)
    const one = all[0]
    for (const bad of ['NVDA', [one, 'NVDA'], [[...one.slice(0, -1), 0.5]], [[...one.slice(0, -1), 'NVDA']], [[...one.slice(0, -1), -1]], [...all, one], null]) {
      expect(switchesField(raw(bad)), JSON.stringify(bad)).toBeUndefined()
    }
  })
})

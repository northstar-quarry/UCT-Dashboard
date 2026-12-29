// The switch report's `scr` rows and its `eth` bit (2026-12-29), and the beacon's rebuild, which must carry every part
// the instrument hands over (until this file it dropped `ds`).
//   scr   the same samples once more, split by the SCREEN the press was made on (switchSpeed switchScreenOf: a host that
//         names itself, else the route)
//   eth   one number for the report: are the extended-hours copies switched on for this device
// The server's lists are pinned equal by tests/test_perf_beacon_screen.py. Each scenario takes the two modules under test,
// so one run can also be made on a changed copy.
import { describe, it, expect, vi } from 'vitest'
import * as switchSpeed from './switchSpeed'
import * as perfBeacon from './perfBeacon'

const G = 'charts:A'

/** The helpers of one scenario, over the switch-speed module `m`. */
function kit(m) {
  let frames = []
  let clock = 0
  const S = (name) => m.SWITCH_SCREEN.indexOf(name)
  const open = () => {
    m.__resetSwitchSpeedForTests()
    m.setSwitchEnv()
    frames = []
    clock = 0
    m.__setSwitchClockForTests(() => clock)
    vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
    document.body.innerHTML = ''
    window.history.pushState({}, '', '/')
  }
  const close = () => { vi.unstubAllGlobals(); m.setSwitchEnv(); m.__resetSwitchSpeedForTests(); document.body.innerHTML = ''; window.history.pushState({}, '', '/') }
  const member = (tf = '5') => ({ key: {}, tf: () => tf })
  const group = (...members) => new Map(members.map((x, i) => [i + 1, x]))
  /** `fn` inside the dispatch of a real click on `el` (the event in flight, its target `el`); returns its timeStamp. */
  const clickOn = (el, fn) => {
    const ev = new MouseEvent('click', { bubbles: true })
    el.addEventListener('click', () => fn(ev), { once: true })
    el.dispatchEvent(ev)
    return ev.timeStamp
  }
  const frame = async (at) => {
    await Promise.resolve()
    await Promise.resolve()
    clock = at
    frames.splice(0).forEach((cb) => cb(at))
  }
  /** One symbol switch pressed on `el`, drawn `ms` later. */
  const switchOn = async (el, sym, ms) => {
    const x = member()
    const t0 = clickOn(el, () => m.switchObserver.press({}, G, sym, group(x)))
    m.chartPainted(x.key, sym, 300, 'full')
    await frame(t0 + ms)
  }
  /** A button inside a host that names itself `screen` (null: no host), in the page. */
  const buttonIn = (screen) => {
    const host = document.createElement('div')
    if (screen !== null) host.setAttribute(m.SWITCH_SCREEN_ATTR, screen)
    const button = host.appendChild(document.createElement('div')).appendChild(document.createElement('button'))
    document.body.appendChild(host)
    return button
  }
  const row = (screen, bucket, n = 1) => { const r = [S(screen), ...Array(11).fill(0)]; r[1 + bucket] = n; return r }
  /** A snapshot that holds every optional part: ds (the page names a state), scr, holds (a daily hold with its rule). */
  const full = async () => {
    m.setSwitchEnv({ store: true, ds: () => 'ready' })
    window.history.pushState({}, '', '/screener')
    const x = member('D')
    const t0 = clickOn(document.body, () => m.switchObserver.press({}, G, 'AAA', group(x)))
    m.noteSwitchRoute(G, 'AAA', m.ROUTE_DAILY_HOLD, m.SWITCH_HOLD_WHY.indexOf('deep-device'))
    m.chartPainted(x.key, 'AAA', 300, 'full')
    await frame(t0 + 80)
    return m.takeSwitchCounts()
  }
  return { S, open, close, member, group, clickOn, frame, switchOn, buttonIn, row, full }
}
/** A scenario body run between the kit's open and close. */
const scene = (body) => async ({ ss, pb }) => {
  const k = kit(ss)
  k.open()
  try { await body(ss, pb, k) } finally { k.close() }
}

export const scenarios = {
  'the list is fixed names only: unknown first (never sent by a page), other last, each once': scene(async (m) => {
    expect(m.SWITCH_SCREEN).toEqual(['unknown', 'charts', 'screener', 'themes', 'terminal', 'popup', 'dark-pool', 'review', 'research', 'breadth', 'other'])
    expect(new Set(m.SWITCH_SCREEN).size).toBe(m.SWITCH_SCREEN.length)
    for (const n of m.SWITCH_SCREEN) expect(n).toMatch(/^[a-z-]{5,9}$/)
    expect(m.SWITCH_SCREEN_ATTR).toBe('data-switch-screen')
  }),

  'a press is filed under the screen of its route, by index, with no part of the path': scene(async (m, pb, k) => {
    const routes = [
      ['/charts', 'charts'], ['/charts/NVDA', 'charts'], ['/screener', 'screener'], ['/terminal/calendar', 'terminal'],
      ['/dark-pool', 'dark-pool'], ['/research/NVDA', 'research'], ['/breadth', 'breadth'],
      ['/journal', 'other'], ['/options-flow', 'other'], ['/', 'other'], ['/CHARTS', 'other'],
    ]
    for (const [path, screen] of routes) {
      window.history.pushState({}, '', path)
      await k.switchOn(document.body, 'AAA', 21)               // 16-25
      const got = m.takeSwitchCounts()
      expect(got.scr, path).toEqual([k.row(screen, 1)])
      expect(JSON.stringify(got)).not.toMatch(/NVDA|calendar|journal/i)
    }
  }),

  'a host that names itself wins over the route, from anywhere inside it; a value outside the list is no name': scene(async (m, pb, k) => {
    window.history.pushState({}, '', '/charts')
    await k.switchOn(k.buttonIn('popup'), 'AAA', 10)           // the ticker popup, opened on the charts page
    await k.switchOn(k.buttonIn('themes'), 'BBB', 10)          // a row of the Themes widget
    await k.switchOn(k.buttonIn('review'), 'CCC', 10)
    await k.switchOn(k.buttonIn(null), 'DDD', 10)              // a list of the board itself
    await k.switchOn(k.buttonIn('NVDA'), 'EEE', 10)            // whatever a host might write there: the route decides
    await k.switchOn(k.buttonIn('unknown'), 'FFF', 10)         // ...and index 0 is never a page's to send
    expect(m.takeSwitchCounts().scr).toEqual([k.row('charts', 0, 3), k.row('themes', 0), k.row('popup', 0), k.row('review', 0)])
  }),

  'the screen is that of the PRESS: a route that changes before the frame, or a host that is gone, changes nothing': scene(async (m, pb, k) => {
    window.history.pushState({}, '', '/screener')
    const x = k.member()
    const button = k.buttonIn('popup')
    const t0 = k.clickOn(button, () => m.switchObserver.press({}, G, 'AAA', k.group(x)))
    document.body.innerHTML = ''                               // the popup closed with the press
    window.history.pushState({}, '', '/charts')
    m.chartPainted(x.key, 'AAA', 300, 'full')
    await k.frame(t0 + 70)                                     // 60-100
    expect(m.takeSwitchCounts().scr).toEqual([k.row('popup', 6)])
  }),

  'a timeframe press of one chart carries its screen too': scene(async (m, pb, k) => {
    window.history.pushState({}, '', '/dark-pool')
    const chart = {}
    const t0 = k.clickOn(document.body, () => m.chartPress('tf', chart, '60'))
    m.chartPainted(chart, 'AAA', 300, 'full', '60')
    await k.frame(t0 + 45)                                     // 40-50
    const inPopup = {}
    const t1 = k.clickOn(k.buttonIn('popup'), () => m.chartPress('tf', inPopup, 'D'))
    m.chartPainted(inPopup, 'AAA', 300, 'full', 'D')
    await k.frame(t1 + 45)
    expect(m.takeSwitchCounts().scr).toEqual([k.row('popup', 4), k.row('dark-pool', 4)])
  }),

  'the screens are the same samples as the cells, bucket by bucket, read by peek and forgotten by take': scene(async (m, pb, k) => {
    window.history.pushState({}, '', '/screener')
    await k.switchOn(document.body, 'AAA', 21)
    await k.switchOn(document.body, 'BBB', 130)                // 100-150
    window.history.pushState({}, '', '/charts')
    await k.switchOn(document.body, 'CCC', 21)
    const seen = m.peekSwitchCounts()
    const screener = k.row('screener', 1)
    screener[1 + 7] = 1
    expect(seen.scr).toEqual([k.row('charts', 1), screener])
    const perBucket = (rows, from) => Array.from({ length: 11 }, (_, b) => rows.reduce((a, r) => a + r[from + b], 0))
    expect(perBucket(seen.scr, 1)).toEqual(perBucket(seen.cells, 5))
    expect(m.takeSwitchCounts()).toEqual(seen)
    expect(m.takeSwitchCounts()).toBeNull()
    await k.switchOn(document.body, 'DDD', 21)                 // after a take: this sample alone, nothing carried over
    expect(m.takeSwitchCounts().scr).toEqual([k.row('charts', 1)])
  }),

  'a press with no element to walk up from, and a host that throws, is the route or other: never a throw': scene(async (m, pb, k) => {
    expect(m.switchScreenOf(null)).toBe(k.S('other'))
    expect(m.switchScreenOf({ target: null })).toBe(k.S('other'))
    expect(m.switchScreenOf({ target: document })).toBe(k.S('other'))                     // a document has no closest()
    expect(m.switchScreenOf({ target: { closest: () => { throw new Error('detached') } } })).toBe(k.S('other'))
    window.history.pushState({}, '', '/breadth')
    expect(m.switchScreenOf({ target: window })).toBe(k.S('breadth'))
  }),

  'the extended-hours copies bit: ASKED ONLY AS A REPORT IS BUILT, never before; 1 or 0 as answered; the beacon rebuilds it and refuses any other': scene(async (m, pb, k) => {
    for (const [answer, sent] of [[true, 1], [false, 0]]) {
      const ask = vi.fn(() => answer)
      m.setSwitchEnv({ eth: ask })
      expect(m.peekSwitchCounts()).toBeNull()                  // nothing counted: no report is built, so nobody is asked
      await k.switchOn(document.body, 'AAA', 21)
      // ⛔ the page's first ask fixes its answer for the page load: not at the env, not at the press, not at the frame
      expect(ask).not.toHaveBeenCalled()
      const raw = m.takeSwitchCounts()
      expect(ask).toHaveBeenCalledTimes(1)
      expect(raw.eth).toBe(sent)
      expect(pb.switchesField(raw).eth).toBe(sent)
    }
    // a VALUE (it would have been read too early), another answer, or a throw: the report goes, without the bit
    const boom = () => { throw new Error('x') }
    for (const notSaid of [undefined, null, true, false, 1, 0, 'on', () => 1, () => 'on', () => null, boom]) {
      m.setSwitchEnv({ eth: notSaid })
      await k.switchOn(document.body, 'AAA', 21)
      const raw = m.takeSwitchCounts()
      expect(raw.cells).toHaveLength(1)
      expect('eth' in raw).toBe(false)
      expect('eth' in pb.switchesField(raw)).toBe(false)
      for (const bad of [2, -1, 0.5, '1', true, null]) expect(pb.switchesField({ ...raw, eth: bad })).toBeUndefined()
    }
  }),

  'ds and scr reach the report, rebuilt from whole numbers (ds was counted and never sent until 2026-12-29)': scene(async (m, pb, k) => {
    const raw = await k.full()
    expect(raw.ds).toEqual([[2, m.SWITCH_DS.indexOf('ready'), 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]])
    expect(raw.scr).toEqual([k.row('screener', 6)])
    const field = pb.switchesField(raw)
    expect(field).toEqual(raw)
    expect(field.ds).not.toBe(raw.ds)                          // a rebuild, never a pass-through
    expect(field.scr[0]).not.toBe(raw.scr[0])
    // ⛔ THE GUARD THAT WAS MISSING: whatever part the instrument adds next, the transport must name it or this fails
    expect(Object.keys(field).sort()).toEqual(Object.keys(raw).sort())
    expect(Object.keys(raw).sort()).toEqual(['cells', 'counters', 'ds', 'holds', 'rest', 'scr', 'v'])
  }),

  // (review of #6721) A `ds` row of a state a server does not know refuses the WHOLE report, and the page has forgotten
  // the counts by then: in the minutes of a deploy and after a rollback of web, every report with the new state was lost
  'a device-store state added after the base list rides under dsx and never in ds: a server from before it ignores the key and keeps the report': scene(async (m, pb, k) => {
    // the base list: the 20 states a server from before 2026-12-29 knows, in its order; 'held:expired' is the first after it
    expect(m.SWITCH_DS.slice(0, 20)).toEqual(['unknown', 'off:killed', 'off:stored-0', 'off:stored-other', 'off:rollout', 'off:metered',
      'off:no-media', 'off:media-pointer', 'off:media-hover', 'off:media-width', 'off:media', 'no-worker', 'no-opfs', 'no-quota',
      'starting', 'seeding', 'gap', 'ready', 'unserved', 'held:no-room'])
    expect(m.SWITCH_DS.slice(20)).toEqual(['held:expired'])
    m.setSwitchEnv({ store: true, ds: (tf) => (tf === 'D' ? 'held:expired' : 'ready') })
    for (const [tf, sym] of [['D', 'AAA'], ['5', 'BBB']]) {            // a daily chart on an expired copy, an intraday one that serves
      const x = k.member(tf)
      const t0 = k.clickOn(document.body, () => m.switchObserver.press({}, G, sym, k.group(x)))
      m.chartPainted(x.key, sym, 300, 'full')
      await k.frame(t0 + 21)
    }
    const raw = m.takeSwitchCounts()
    expect(raw.ds.map((r) => r[1]).sort()).toEqual([17, 20])           // the instrument: one list, both states
    const field = pb.switchesField(raw)
    expect(field.ds).toEqual(raw.ds.filter((r) => r[1] === 17))
    expect(field.dsx).toEqual(raw.ds.filter((r) => r[1] === 20))
    // ⛔ nothing in `ds` an older server would refuse
    expect(field.ds.every((r) => r[1] < 20)).toBe(true)
    // only a later state: no `ds` key at all; only base states: no `dsx` key
    const onlyLater = pb.switchesField({ ...raw, ds: raw.ds.filter((r) => r[1] === 20) })
    expect(['ds' in onlyLater, onlyLater.dsx]).toEqual([false, raw.ds.filter((r) => r[1] === 20)])
    expect('dsx' in pb.switchesField({ ...raw, ds: raw.ds.filter((r) => r[1] === 17) })).toBe(false)
  }),

  'a part that is not whole numbers in range, or too long, sends nothing at all; a report with neither sends neither': scene(async (m, pb, k) => {
    const raw = await k.full()
    for (const part of ['ds', 'scr']) {
      expect(pb.switchesField({ ...raw, [part]: [[...raw[part][0].slice(0, -1), 0.5]] })).toBeUndefined()
      expect(pb.switchesField({ ...raw, [part]: [[...raw[part][0].slice(0, -1), 'NVDA']] })).toBeUndefined()
      expect(pb.switchesField({ ...raw, [part]: [[...raw[part][0].slice(0, -1), -1]] })).toBeUndefined()
      expect(pb.switchesField({ ...raw, [part]: 'NVDA' })).toBeUndefined()
      expect(pb.switchesField({ ...raw, [part]: [raw[part][0], 'NVDA'] })).toBeUndefined()
      expect(pb.switchesField({ ...raw, [part]: [Array(33).fill(1)] })).toBeUndefined()            // a row longer than a cell may be
      expect(pb.switchesField({ ...raw, [part]: Array(65).fill(raw[part][0]) })).toBeUndefined()   // more rows than the lists hold
    }
    const { ds, scr, rest, holds, ...old } = raw
    expect(Object.keys(pb.switchesField(old)).sort()).toEqual(['cells', 'counters', 'v'])
    expect([ds, scr, rest, holds].every(Array.isArray)).toBe(true)
  }),

  'a report over the body cap of the server lets its optional splits go, ds then scr; the cells always ride': scene(async (m, pb) => {
    // the most a page can hold: 64 cells, 60 device-store rows and 11 screens, every count six digits long
    const big = (ds, scr, counts = 11, later = 0) => ({
      v: 1, counters: [0, 0, 0, 0, 0, 0, 0],
      cells: Array.from({ length: 64 }, (_, i) => [i % 3, 1, i % 6, i % 6, 1, ...Array(counts).fill(100000)]),
      ...(ds || later ? { ds: [...Array.from({ length: ds }, (_, i) => [i % 3, i % 20, ...Array(11).fill(100000)]),
        ...Array.from({ length: later }, (_, i) => [i % 3, 20, ...Array(11).fill(100000)])] } : {}),
      ...(scr ? { scr: Array.from({ length: scr }, (_, i) => [i, ...Array(11).fill(100000)]) } : {}),
    })
    /** What a hidden page sends for an instrument holding `counts`: the switches report's text. */
    const sentBy = async (counts) => {
      const sent = []
      const listeners = {}
      const win = {
        location: { pathname: '/charts', origin: 'https://uctintelligence.com' },
        navigator: { sendBeacon: (url, blob) => { sent.push(blob); return true } },
        PerformanceObserver: class { observe() {} disconnect() {} },
        setTimeout: () => 0, clearTimeout: () => {},
        addEventListener: (t, fn) => { listeners[t] = fn }, removeEventListener: () => {},
        [pb.SWITCH_SPEED_GLOBAL]: { peek: () => counts, take: () => counts },
      }
      const doc = { visibilityState: 'hidden', addEventListener: (t, fn) => { listeners[`doc:${t}`] = fn }, removeEventListener: () => {} }
      pb.startPerfBeacon({ win, doc, perf: { now: () => 1000, getEntriesByType: () => [] }, desktop: false })
      listeners['doc:visibilitychange']()
      const texts = await Promise.all(sent.map((blob) => blob.text()))
      const text = texts.find((t) => t.includes('"kind":"switches"'))
      return { bytes: text.length, switches: JSON.parse(text).switches }
    }
    const small = await sentBy({ ...big(0, 0), cells: [[0, 1, 0, 1, 1, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]], ds: [[0, 17, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]], scr: [[1, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]] })
    expect(Object.keys(small.switches).sort(), 'a report that fits keeps both').toEqual(['cells', 'counters', 'ds', 'scr', 'v'])
    // the real worst case: over the cap only because of ds. Without it the cells and every screen fit
    expect(JSON.stringify(big(60, 11)).length, 'NON-VACUITY: whole, it would have been refused').toBeGreaterThan(pb.MAX_BODY_BYTES)
    const noDs = await sentBy(big(60, 11))
    expect(Object.keys(noDs.switches).sort()).toEqual(['cells', 'counters', 'scr', 'v'])
    expect(noDs.switches.scr).toHaveLength(11)
    expect(noDs.bytes).toBeLessThanOrEqual(pb.MAX_BODY_BYTES)
    // ...and the rows of the later states (`dsx`) stay when `ds` alone was too much: they give way second, the screens third
    const laterKept = await sentBy(big(57, 11, 11, 3))
    expect(Object.keys(laterKept.switches).sort()).toEqual(['cells', 'counters', 'dsx', 'scr', 'v'])
    expect(laterKept.switches.dsx).toHaveLength(3)
    // ...and they give way too when the cells with them are still over (16 counts a cell, three later rows, no screen)
    expect(JSON.stringify(pb.switchesField(big(0, 0, 16, 3))).length + 60, 'NON-VACUITY: with them it would be refused').toBeGreaterThan(pb.MAX_BODY_BYTES)
    const laterGone = await sentBy(big(0, 0, 16, 3))
    expect(Object.keys(laterGone.switches).sort()).toEqual(['cells', 'counters', 'v'])
    expect(laterGone.bytes).toBeLessThanOrEqual(pb.MAX_BODY_BYTES)
    // wider cells than the instrument makes (the transport's own bound is looser): still over with the screens, so they go too
    const cellsOnly = await sentBy(big(0, 11, 15))
    expect(Object.keys(cellsOnly.switches).sort()).toEqual(['cells', 'counters', 'v'])
    expect(cellsOnly.switches.cells).toHaveLength(64)
    expect(cellsOnly.bytes).toBeLessThanOrEqual(pb.MAX_BODY_BYTES)
  }),
}

describe('the screen a switch was made on, the eth bit, and the report that carries them', () => {
  for (const [name, run] of Object.entries(scenarios)) it(name, () => run({ ss: switchSpeed, pb: perfBeacon }))
})

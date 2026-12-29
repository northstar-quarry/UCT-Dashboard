import { describe, expect, it, vi } from 'vitest'
import { FIRST_CANDLES_MARK, INTERACTION_GLOBAL, MAX_API, MAX_BODY_BYTES, MAX_SWITCH_SENDS, REPORT_AFTER_MS, SWITCH_SEND_GAP_MS, SWITCH_SPEED_GLOBAL, apiTemplate, buildReport, formFactor, perfClient, interactionsBody, interactionsField, pageTemplate, startPerfBeacon, switchesField } from './perfBeacon'
import { INTERACTION_GLOBAL as RUM_GLOBAL, RUM_BUFFER, RUM_RIG_KEY, RUM_TYPES, RUM_WIDGETS } from './interactionSpeed'
import { FIRST_CHART_PAINT_EVENT } from './barsPackClient'
import { SWITCH_SPEED_GLOBAL as INSTRUMENT_GLOBAL } from './switchSpeed'

const O = 'https://uctintelligence.com'

describe('perfBeacon: what may leave the page', () => {
  it('a page is its first path segment only', () => {
    expect(pageTemplate('/charts/NVDA')).toBe('/charts')
    expect(pageTemplate('/options-flow')).toBe('/options-flow')
    expect(pageTemplate('/')).toBe('/')
    expect(pageTemplate('/Charts')).toBe('/') // anything unexpected collapses to "/"
    expect(pageTemplate('/journal%20x')).toBe('/')
  })

  it('an API call keeps at most two lowercase words: no tickers, ids, dates or query strings', () => {
    expect(apiTemplate(`${O}/api/bars/NVDA?tf=D`, O)).toBe('/api/bars')
    expect(apiTemplate(`${O}/api/breadth-monitor/session/2026-11-11`, O)).toBe('/api/breadth-monitor/session')
    expect(apiTemplate(`${O}/api/j2/notes/123`, O)).toBe('/api/j2/notes')
    expect(apiTemplate(`${O}/api/j2/a1b2c3d4`, O)).toBe('/api/j2')
    expect(apiTemplate('/api/live-prices?syms=AAPL,MSFT', O)).toBe('/api/live-prices')
    expect(apiTemplate('https://other.example/api/bars', O)).toBeNull()
    expect(apiTemplate(`${O}/assets/index-abc.js`, O)).toBeNull()
    expect(apiTemplate(`${O}/api/9bad`, O)).toBeNull()
  })

  it('builds a report of numbers, the page and the client', () => {
    const r = buildReport({
      pathname: '/charts/NVDA', origin: O, desktop: true,
      nav: { responseStart: 120.4, domContentLoadedEventEnd: 700, loadEventEnd: 1500 },
      fcp: 600, lcp: 900.6, longTasks: [{ duration: 60 }, { duration: 90 }],
      resources: [
        { name: `${O}/api/bars/NVDA`, initiatorType: 'fetch', duration: 140, responseStatus: 200 },
        { name: `${O}/api/watchlists`, initiatorType: 'fetch', duration: 80, responseStatus: 500 },
        { name: `${O}/assets/x.js`, initiatorType: 'script', duration: 30 },
        { name: `${O}/api/notes`, initiatorType: 'img', duration: 5 },
      ],
    })
    expect(r).toEqual({
      page: '/charts', client: 'desktop', ttfb: 120, fcp: 600, lcp: 901, dom_ready: 700, load: 1500,
      long_task_ms: 150, long_tasks: 2,
      api: [{ route: '/api/bars', ms: 140, ok: true }, { route: '/api/watchlists', ms: 80, ok: false }],
    })
    expect(JSON.stringify(r)).not.toMatch(/NVDA/)
  })

  it('with Early Hints the first byte is the real page, not the 103', () => {
    const nav = { responseStart: 79, finalResponseHeadersStart: 168, domContentLoadedEventEnd: 300, loadEventEnd: 500 }
    expect(buildReport({ pathname: '/', origin: O, desktop: false, nav, resources: [] }).ttfb).toBe(168)
    const noHint = { responseStart: 140, finalResponseHeadersStart: 0, domContentLoadedEventEnd: 300, loadEventEnd: 500 }
    expect(buildReport({ pathname: '/', origin: O, desktop: false, nav: noHint, resources: [] }).ttfb).toBe(140)
  })

  it('signed out, forbidden or missing is an answer; 5xx, timeout and rate limit are failures', () => {
    const call = (responseStatus) => ({ name: `${O}/api/auth/me`, initiatorType: 'fetch', duration: 50, responseStatus })
    const r = buildReport({ pathname: '/', origin: O, desktop: false, resources: [401, 403, 404, 200, undefined, 500, 503, 408, 429].map(call) })
    expect(r.api.map((a) => a.ok)).toEqual([true, true, true, true, true, false, false, false, false])
  })

  it('caps the API list and clamps absurd numbers', () => {
    const resources = Array.from({ length: MAX_API + 10 }, () => ({ name: `${O}/api/bars`, initiatorType: 'fetch', duration: 10 }))
    const r = buildReport({ pathname: '/', origin: O, desktop: false, nav: { responseStart: -5, domContentLoadedEventEnd: 1e9, loadEventEnd: NaN }, resources })
    expect(r.api).toHaveLength(MAX_API)
    expect(r.ttfb).toBeUndefined()
    expect(r.dom_ready).toBe(120000)
    expect(r.load).toBeUndefined()
  })
})

function fakeEnv() {
  const listeners = {}
  const beacons = []
  const win = {
    location: { pathname: '/dashboard', origin: O },
    navigator: { sendBeacon: vi.fn((url, blob) => { beacons.push({ url, blob }); return true }) },
    PerformanceObserver: class { constructor(cb) { this.cb = cb } observe() {} disconnect() {} },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h),
    addEventListener: (t, fn) => { listeners[t] = fn },
    removeEventListener: (t) => { delete listeners[t] },
  }
  const doc = { visibilityState: 'visible', addEventListener: (t, fn) => { listeners[`doc:${t}`] = fn }, removeEventListener: (t) => { delete listeners[`doc:${t}`] } }
  const perf = { now: () => 1000, getEntriesByType: (t) => (t === 'navigation' ? [{ responseStart: 50, domContentLoadedEventEnd: 300, loadEventEnd: 600 }] : []) }
  return { win, doc, perf, beacons, listeners }
}

describe('startPerfBeacon', () => {
  it('reports time to first candles from the mark the first chart sets, and omits it on pages with no chart', async () => {
    expect(FIRST_CANDLES_MARK).toBe(FIRST_CHART_PAINT_EVENT)
    vi.useFakeTimers()
    const withChart = fakeEnv()
    withChart.perf.getEntriesByName = (name, type) => (name === FIRST_CANDLES_MARK && type === 'mark' ? [{ startTime: 612.4 }] : [])
    startPerfBeacon({ ...withChart, desktop: true })
    const noChart = fakeEnv()
    noChart.perf.getEntriesByName = () => []
    startPerfBeacon({ ...noChart, desktop: false })
    vi.advanceTimersByTime(REPORT_AFTER_MS)
    vi.useRealTimers()
    expect(JSON.parse(await withChart.beacons[0].blob.text())).toMatchObject({ client: 'desktop', candles: 612 })
    expect(JSON.parse(await noChart.beacons[0].blob.text()).candles).toBeUndefined()
  })

  it('names the client from the shell (ios/android are clients too) and keeps desktop: true working', async () => {
    expect(perfClient()).toBe('browser')
    window.uctNative = { platform: 'ios', bridgeVersion: 1, capabilities: [] }
    try {
      expect(perfClient()).toBe('ios')
      vi.useFakeTimers()
      const env = fakeEnv()
      startPerfBeacon({ ...env })
      vi.advanceTimersByTime(REPORT_AFTER_MS)
      vi.useRealTimers()
      expect(JSON.parse(await env.beacons[0].blob.text())).toMatchObject({ client: 'ios' })
    } finally {
      delete window.uctNative
    }
    expect(buildReport({ pathname: '/', origin: O, client: 'android', resources: [] }).client).toBe('android')
  })

  it('tells a phone, a tablet and a desktop apart by touch and screen, not by viewport', () => {
    const w = (touch, sw, sh, fine = false, ua = '') => ({
      navigator: { maxTouchPoints: touch, userAgent: ua },
      screen: { width: sw, height: sh },
      matchMedia: () => ({ matches: fine }),
    })
    expect(formFactor(w(5, 390, 844))).toBe('phone')
    expect(formFactor(w(5, 844, 390))).toBe('phone')
    expect(formFactor(w(5, 820, 1180))).toBe('tablet')
    expect(formFactor(w(5, 1024, 1366, true, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'))).toBe('tablet')
    expect(formFactor(w(0, 1440, 900, true, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'))).toBe('desktop')
    expect(formFactor(w(0, 390, 844))).toBe('desktop')              // a narrow desktop window is still a desktop
    expect(formFactor(w(10, 1920, 1080, true))).toBe('desktop')      // a touchscreen laptop with a mouse
    expect(formFactor({ get navigator() { throw new Error('x') } })).toBeUndefined()
  })

  it('sends exactly once, after the report delay', async () => {
    vi.useFakeTimers()
    const env = fakeEnv()
    startPerfBeacon({ ...env, desktop: false })
    vi.advanceTimersByTime(REPORT_AFTER_MS - 1000 - 1)
    expect(env.beacons).toHaveLength(0)
    vi.advanceTimersByTime(2)
    expect(env.beacons).toHaveLength(1)
    expect(env.beacons[0].url).toBe('/api/perf/beacon')
    const body = JSON.parse(await env.beacons[0].blob.text())
    expect(body).toMatchObject({ page: '/dashboard', client: 'browser', ttfb: 50, load: 600 })
    env.listeners.pagehide?.()
    vi.advanceTimersByTime(REPORT_AFTER_MS)
    expect(env.beacons).toHaveLength(1)
    vi.useRealTimers()
  })

  it('sends early when the member leaves or hides the page, and never twice', () => {
    vi.useFakeTimers()
    const env = fakeEnv()
    startPerfBeacon({ ...env, desktop: true })
    env.doc.visibilityState = 'hidden'
    env.listeners['doc:visibilitychange']()
    expect(env.beacons).toHaveLength(1)
    vi.advanceTimersByTime(REPORT_AFTER_MS)
    expect(env.beacons).toHaveLength(1)
    vi.useRealTimers()
  })

  it('a hide and a page-leave arriving together still send once', () => {
    const env = fakeEnv()
    startPerfBeacon({ ...env, desktop: false })
    const onHide = env.listeners['doc:visibilitychange']
    const onLeave = env.listeners.pagehide
    env.doc.visibilityState = 'hidden'
    onHide()
    onLeave() // the browser had already queued it before our listener was removed
    expect(env.beacons).toHaveLength(1)
  })

  it('does nothing where sendBeacon is missing', () => {
    const env = fakeEnv()
    delete env.win.navigator.sendBeacon
    startPerfBeacon({ ...env, desktop: false })
    expect(env.beacons).toHaveLength(0)
  })
})

// ── chart-switch speed (2026-11-23): the counts lib/switchSpeed.js keeps are sent when the page is hidden or left ──
const COUNTS = () => ({ v: 1, cells: [[0, 1, 0, 1, 1, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]], counters: [4, 0, 2, 0, 0, 0] })
/** A page whose instrument hands over `next()` each time it is asked (null: nothing counted since the last send). */
function switchEnv(next) {
  const env = fakeEnv()
  let now = 1000
  env.perf.now = () => now
  env.at = (t) => { now = t }
  env.peeks = 0
  env.takes = 0
  env.win.location.pathname = '/charts'
  // the instrument: `peek` reads the counts, `take` reads AND forgets them
  env.win[SWITCH_SPEED_GLOBAL] = { peek: () => { env.peeks += 1; return next() }, take: () => { env.takes += 1; return next() } }
  env.hide = () => { env.doc.visibilityState = 'hidden'; env.listeners['doc:visibilitychange']() }
  env.show = () => { env.doc.visibilityState = 'visible'; env.listeners['doc:visibilitychange']() }
  env.bodies = () => Promise.all(env.beacons.map(async (b) => JSON.parse(await b.blob.text())))
  return env
}

describe('the chart-switch counts ride the same door', () => {
  it('the name the instrument is found under is the one it leaves itself under', () => {
    expect(SWITCH_SPEED_GLOBAL).toBe(INSTRUMENT_GLOBAL)
  })

  it('a hidden page sends ONE switches report beside its page-load report, and the page-load report carries none', async () => {
    const env = switchEnv(COUNTS)
    startPerfBeacon({ ...env, desktop: true })
    env.hide()
    const [load, sw] = await env.bodies()
    expect(env.beacons).toHaveLength(2)
    expect(env.beacons[1].url).toBe('/api/perf/beacon')
    expect(load.kind).toBeUndefined()
    expect(load.switches).toBeUndefined()
    expect(sw).toEqual({ page: '/charts', client: 'desktop', kind: 'switches', switches: COUNTS() })
    expect([env.peeks, env.takes]).toEqual([1, 1])       // read to build the report; forgotten once it was queued
  })

  it('an AUTOMATED browser (webdriver, or localStorage uct.rum.rig = 1) marks its switches report `rig: 1`; a member page sends no mark', async () => {
    expect(RUM_RIG_KEY).toBe('uct.rum.rig')                // the key the speed rig and the A/B testers set
    const marked = async (setup) => {
      const env = switchEnv(COUNTS)
      setup(env.win)
      startPerfBeacon({ ...env, desktop: false })
      env.hide()
      return (await env.bodies())[1].switches
    }
    expect(await marked((w) => { w.navigator.webdriver = true })).toEqual({ ...COUNTS(), rig: 1 })
    expect(await marked((w) => { w.localStorage = { getItem: (k) => (k === 'uct.rum.rig' ? '1' : null) } })).toEqual({ ...COUNTS(), rig: 1 })
    expect(await marked((w) => { w.localStorage = { getItem: () => '0' }; w.navigator.webdriver = false })).toEqual(COUNTS())
    expect(await marked((w) => { w.localStorage = { getItem: () => { throw new Error('blocked') } } })).toEqual(COUNTS())
  })

  it('a report the browser REFUSES keeps its counts: they are forgotten only once a report is queued', async () => {
    const env = switchEnv(COUNTS)
    let accept = false
    env.win.navigator.sendBeacon = vi.fn((url, blob) => { if (accept) env.beacons.push({ url, blob }); return accept })
    startPerfBeacon({ ...env, desktop: false })
    env.hide()                                           // the browser's queue is full: nothing goes
    expect(env.beacons).toHaveLength(0)
    expect([env.peeks, env.takes]).toEqual([1, 0])       // the counts stay with the instrument
    accept = true
    env.show()
    env.at(1000 + 5)                                     // nothing was sent, so there is no gap to wait out
    env.hide()
    expect(env.beacons).toHaveLength(1)
    expect((await env.bodies())[0]).toMatchObject({ kind: 'switches', switches: COUNTS() })
    expect([env.peeks, env.takes]).toEqual([2, 1])
    // a sendBeacon that THROWS is a refusal too
    const thrower = switchEnv(COUNTS)
    thrower.win.navigator.sendBeacon = vi.fn(() => { throw new Error('no') })
    startPerfBeacon({ ...thrower, desktop: false })
    thrower.hide()
    expect([thrower.peeks, thrower.takes]).toEqual([1, 0])
  })

  it('a report over the server\'s body cap lets its optional splits go, ds then scr; the cells always ride', async () => {
    // the most a page can hold: 64 cells, 60 device-store rows and 11 screens, every count six digits long
    const big = (ds, scr, counts = 11) => () => ({
      v: 1, counters: [0, 0, 0, 0, 0, 0, 0],
      cells: Array.from({ length: 64 }, (_, i) => [i % 3, 1, i % 6, i % 6, 1, ...Array(counts).fill(100000)]),
      ...(ds ? { ds: Array.from({ length: ds }, (_, i) => [i % 3, i % 20, ...Array(11).fill(100000)]) } : {}),
      ...(scr ? { scr: Array.from({ length: scr }, (_, i) => [i, ...Array(11).fill(100000)]) } : {}),
    })
    const sentBy = async (next) => {
      const env = switchEnv(next)
      startPerfBeacon({ ...env, desktop: false })
      env.hide()
      const text = await env.beacons[1].blob.text()
      return { bytes: text.length, switches: JSON.parse(text).switches }
    }
    const small = await sentBy(() => ({ ...COUNTS(), ds: [[0, 17, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]], scr: [[1, 2, 14, 9, 3, 0, 0, 0, 0, 0, 0, 0]] }))
    expect(Object.keys(small.switches).sort(), 'a report that fits keeps both').toEqual(['cells', 'counters', 'ds', 'scr', 'v'])
    // the real worst case: over the cap only because of ds. Without it the cells and every screen fit
    const noDs = await sentBy(big(60, 11))
    expect(Object.keys(noDs.switches).sort()).toEqual(['cells', 'counters', 'scr', 'v'])
    expect(noDs.switches.scr).toHaveLength(11)
    expect(noDs.bytes).toBeLessThanOrEqual(MAX_BODY_BYTES)
    expect(JSON.stringify(big(60, 11)()).length, 'NON-VACUITY: whole, it would have been refused').toBeGreaterThan(MAX_BODY_BYTES)
    // wider cells than the instrument makes (the transport's own bound is looser): still over with the screens, so they go too
    const cellsOnly = await sentBy(big(0, 11, 15))
    expect(Object.keys(cellsOnly.switches).sort()).toEqual(['cells', 'counters', 'v'])
    expect(cellsOnly.switches.cells).toHaveLength(64)
    expect(cellsOnly.bytes).toBeLessThanOrEqual(MAX_BODY_BYTES)
  })

  it('nothing counted: nothing sent, however often the page is hidden', () => {
    const env = switchEnv(() => null)
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    env.show()
    env.at(1000 + SWITCH_SEND_GAP_MS + 1)
    env.hide()
    env.listeners.pagehide()
    expect(env.beacons).toHaveLength(1)                  // the page-load report alone
  })

  it('a page hidden again inside the gap keeps its counts; past the gap, or as it is left, it sends them', () => {
    const env = switchEnv(COUNTS)
    startPerfBeacon({ ...env, desktop: false })
    env.hide()                                           // the page-load report + the first switches report
    expect(env.beacons).toHaveLength(2)
    env.show()
    env.at(1000 + SWITCH_SEND_GAP_MS - 1)
    env.hide()
    expect(env.beacons).toHaveLength(2)
    expect([env.peeks, env.takes]).toEqual([1, 1])       // not even asked: the counts stay with the instrument
    env.show()
    env.at(1000 + SWITCH_SEND_GAP_MS)
    env.hide()
    expect(env.beacons).toHaveLength(3)
    env.show()
    env.at(1000 + SWITCH_SEND_GAP_MS + 5)
    env.listeners.pagehide()                             // leaving: the gap does not hold the last counts back
    expect(env.beacons).toHaveLength(4)
  })

  it('a page sends at most MAX_SWITCH_SENDS switches reports in its life', () => {
    const env = switchEnv(COUNTS)
    startPerfBeacon({ ...env, desktop: false })
    for (let i = 0; i < MAX_SWITCH_SENDS + 5; i++) env.listeners.pagehide()
    expect(env.beacons).toHaveLength(1 + MAX_SWITCH_SENDS)
  })

  it('the field is REBUILT from whole numbers: anything else, anywhere in it, and nothing is sent', () => {
    expect(switchesField(COUNTS())).toEqual(COUNTS())
    const built = switchesField({ ...COUNTS(), sym: 'NVDA', cells: Object.assign([[0, 1, 0, 1, 1, 2]], { note: 'x' }) })
    expect(built).toEqual({ v: 1, cells: [[0, 1, 0, 1, 1, 2]], counters: [4, 0, 2, 0, 0, 0] })   // only the three keys, rebuilt
    const bad = [
      null, undefined, 'x', 7, [],
      { ...COUNTS(), v: '1' },
      { ...COUNTS(), cells: [[0, 1, 0, 1, 1, 'NVDA']] },
      { ...COUNTS(), cells: [[0, 1, 0, 1, 1, 2.5]] },
      { ...COUNTS(), cells: [[0, 1, 0, 1, 1, -1]] },
      { ...COUNTS(), cells: [[0, 1, 0, 1, 1, NaN]] },
      { ...COUNTS(), cells: [[0, 1, 0, 1, 1, 1e9]] },
      { ...COUNTS(), cells: [{ 0: 1 }] },
      { ...COUNTS(), cells: 'cells' },
      { ...COUNTS(), cells: Array.from({ length: 65 }, () => [0]) },
      { ...COUNTS(), cells: [Array.from({ length: 33 }, () => 0)] },
      { ...COUNTS(), counters: [1, 'two'] },
      { ...COUNTS(), counters: Array.from({ length: 17 }, () => 0) },
      { v: 1, cells: [] },
    ]
    for (const raw of bad) expect(switchesField(raw), JSON.stringify(raw)).toBeUndefined()
    const env = switchEnv(() => ({ ...COUNTS(), cells: [[0, 1, 0, 1, 1, 'NVDA']] }))
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    expect(env.beacons).toHaveLength(1)
    // an instrument that throws costs nothing either
    const thrower = switchEnv(() => { throw new Error('no') })
    startPerfBeacon({ ...thrower, desktop: false })
    thrower.hide()
    expect(thrower.beacons).toHaveLength(1)
  })

  it('a page with no instrument (no chart was ever loaded) sends only its page-load report', () => {
    const env = fakeEnv()
    startPerfBeacon({ ...env, desktop: false })
    env.doc.visibilityState = 'hidden'
    env.listeners['doc:visibilitychange']()
    env.listeners.pagehide()
    expect(env.beacons).toHaveLength(1)
  })
})

// ── the interaction counts (lib/interactionSpeed.js, zero-network C1) ───────────────────────────────────────────────
const RUM = () => ({
  v: 1, env: [4, 3, 3, 4, 1], build: 'AbC12_-9',
  cells: [[0, 0, 2, 3, 1, 2, 2, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 40]],
  counters: [0, 1, 0, 0, 0],
  loaf: { s: 10, opt: 0, scripts: [['StockChart', 'Ur.setData', 12345, 3, 300, 140, 20]] },
})
function rumEnv(next) {
  const env = switchEnv(() => null)
  env.rumPeeks = 0
  env.rumTakes = 0
  env.win[INTERACTION_GLOBAL] = { peek: () => { env.rumPeeks += 1; return next() }, take: () => { env.rumTakes += 1; return next() } }
  return env
}

describe('the interaction counts ride the same door', () => {
  it('the instrument the beacon starts is the one it reads, under the same name', () => {
    expect(INTERACTION_GLOBAL).toBe(RUM_GLOBAL)
    const env = fakeEnv()
    startPerfBeacon({ ...env, desktop: false })
    expect(typeof env.win[INTERACTION_GLOBAL].peek).toBe('function')
    expect(env.win[INTERACTION_GLOBAL].peek()).toBeNull()      // nothing happened: nothing to send
  })

  it('a hidden page sends ONE interactions report, REBUILT, and forgets the counts once it is queued', async () => {
    const env = rumEnv(RUM)
    startPerfBeacon({ ...env, desktop: true })
    env.hide()
    const [load, rum] = await env.bodies()
    expect(load.kind).toBeUndefined()
    expect(rum).toEqual({ page: '/charts', client: 'desktop', kind: 'interactions', interactions: RUM() })
    expect([env.rumPeeks, env.rumTakes]).toEqual([1, 1])
    env.show()
    env.at(1000 + SWITCH_SEND_GAP_MS - 1)
    env.hide()
    expect(env.beacons).toHaveLength(2)                        // inside the gap: held
    env.listeners.pagehide()
    expect(env.beacons).toHaveLength(3)                        // leaving: sent
  })

  it('a refused report keeps the counts', () => {
    const env = rumEnv(RUM)
    env.win.navigator.sendBeacon = vi.fn(() => false)
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    expect([env.rumPeeks, env.rumTakes]).toEqual([1, 0])
  })

  it('the field is REBUILT: a string, a fraction, a URL or a key out of place anywhere, and nothing is sent', () => {
    expect(interactionsField(RUM())).toEqual(RUM())
    expect(interactionsField({ ...RUM(), sym: 'NVDA' })).toEqual(RUM())          // only the known keys, rebuilt
    const withCell = (i, v) => { const r = RUM(); r.cells[0][i] = v; return r }
    const withScript = (i, v) => { const r = RUM(); r.loaf.scripts[0][i] = v; return r }
    const bad = [
      null, 'x', { ...RUM(), v: 2 }, { ...RUM(), build: 'NVDA' }, { ...RUM(), build: 'https://x/a.js' },
      { ...RUM(), env: [4, 3, 3, 4] }, { ...RUM(), env: [4, 3, 3, 4, 32] }, { ...RUM(), env: [5, 3, 3, 4, 0] },
      { ...RUM(), counters: [0, 0, 0, 0] }, { ...RUM(), counters: [0, 0, 0, 0, 'x'] },
      withCell(7, 'NVDA'), withCell(7, 1.5), withCell(0, 2), withCell(1, 7), withCell(2, 17), withCell(3, 2 ** RUM_WIDGETS.length),
      withCell(18, 60001), { ...RUM(), cells: Array.from({ length: 65 }, () => RUM().cells[0]) },
      withScript(0, '/charts/NVDA'), withScript(0, 'https://uctintelligence.com/assets/a.js'), withScript(0, '(nvda)'),
      withScript(1, 'buy NVDA'), withScript(2, -1), withScript(4, 2.5),
      (() => { const r = RUM(); r.loaf.scripts[0] = ['(3p)', 'track', 0, 1, 1, 1, 0]; return r })(),
      (() => { const r = RUM(); r.loaf.scripts[0] = ['(page)', '', 7, 1, 1, 1, 0]; return r })(),
      { ...RUM(), loaf: { s: 100, opt: 0, scripts: [] } }, { ...RUM(), loaf: { s: 1, opt: 2, scripts: [] } },
      { ...RUM(), loaf: { s: 1, opt: 0, scripts: Array.from({ length: 21 }, () => ['a', '', 0, 1, 1, 1, 0]) } },
    ]
    for (const raw of bad) expect(interactionsField(raw), JSON.stringify(raw)).toBeUndefined()
    const env = rumEnv(() => withScript(0, '/charts/NVDA'))
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    expect(env.beacons).toHaveLength(1)                        // the page-load report alone
    expect(env.rumTakes).toBe(0)
  })

  it('the double buffer decisions (`buf`) are REBUILT too: absent stays absent, anything but [type, outcome, count] rows and nothing is sent', async () => {
    const withBuf = (buf) => ({ ...RUM(), buf })
    expect('buf' in interactionsField(RUM())).toBe(false)                       // a page that decided nothing: the old field
    const good = [[0, 0, 7], [0, 1, 2], [3, 0, 4], [6, RUM_BUFFER.length - 1, 1]]
    const raw = withBuf(good.map((r) => r.slice()))
    const built = interactionsField(raw)
    expect(built).toEqual(withBuf(good))
    expect(built.buf).not.toBe(raw.buf)
    expect(built.buf[0]).not.toBe(raw.buf[0])                                   // rebuilt row by row, never passed through
    const alone = { ...RUM(), cells: [], counters: [0, 0, 0, 0, 0], loaf: null, buf: [[0, 0, 1]] }
    expect(interactionsField(alone)).toEqual(alone)                             // decisions alone are a report
    const full = Array.from({ length: RUM_TYPES.length * RUM_BUFFER.length }, (_, k) => [Math.floor(k / RUM_BUFFER.length), k % RUM_BUFFER.length, 1])
    expect(interactionsField(withBuf(full)).buf).toHaveLength(full.length)
    const bad = [
      null, [], 'x', { 0: [0, 0, 1] }, [[0, 0]], [[0, 0, 1, 1]], [[0, 0, 0]], [[RUM_TYPES.length, 0, 1]], [[0, RUM_BUFFER.length, 1]],
      [[-1, 0, 1]], [[0, 'stale', 1]], [[0, 1, 'NVDA']], [[0, 1, 1.5]], [[0, 1, 100001]], [[0, 1, 1], [0, 1, 2]],
      [[0, 1, 1], 'NVDA'], [...full, [0, 0, 1]],
    ]
    for (const b of bad) expect(interactionsField(withBuf(b)), JSON.stringify(b)).toBeUndefined()
    // ...and it is what the door carries: the captured body, not the call site
    const env = rumEnv(() => withBuf(good.map((r) => r.slice())))
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    const [, rum] = await env.bodies()
    expect(rum.interactions.buf).toEqual(good)
    const refused = rumEnv(() => withBuf([[0, 'NVDA', 1]]))
    startPerfBeacon({ ...refused, desktop: false })
    refused.hide()
    expect(refused.beacons).toHaveLength(1)                                     // the page-load report alone
  })

  it('the cohort mask has a bit for an automated browser (`rig`), and none past it', () => {
    expect(interactionsField({ ...RUM(), env: [4, 3, 3, 4, 16] }).env[4]).toBe(16)
    expect(interactionsField({ ...RUM(), env: [4, 3, 3, 4, 31] }).env[4]).toBe(31)
    expect(interactionsField({ ...RUM(), env: [4, 3, 3, 4, 32] })).toBeUndefined()
  })

  it('a report over the 8 KB cap sheds its smallest long-frame scripts, then the long frames, never the histograms', async () => {
    const big = () => {
      const r = RUM()
      r.cells = Array.from({ length: 64 }, (_, i) => [0, i % 7, Math.floor(i / 7), 3, 1, 2, 2, ...Array(11).fill(100000), 60000])
      r.loaf.scripts = Array.from({ length: 20 }, (_, i) => [`C${String(i).padStart(39, 'x')}`, `f${'y'.repeat(59)}`, 99999999, 99999, 9999999 - i, 60000, 99999])
      return r
    }
    const json = interactionsBody('/charts', 'browser', interactionsField(big()))
    expect(json.length).toBeLessThanOrEqual(MAX_BODY_BYTES)
    const body = JSON.parse(json)
    expect(body.interactions.cells).toHaveLength(64)
    const kept = body.interactions.loaf ? body.interactions.loaf.scripts.length : 0
    expect(kept).toBeLessThan(20)
    if (kept) expect(body.interactions.loaf.scripts.at(-1)[4]).toBeGreaterThan(9999999 - 20)
    const env = rumEnv(big)
    startPerfBeacon({ ...env, desktop: false })
    env.hide()
    expect(env.beacons).toHaveLength(2)
    expect((await env.beacons[1].blob.text()).length).toBeLessThanOrEqual(MAX_BODY_BYTES)
  })
})

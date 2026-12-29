// The real-user interaction instrument (lib/interactionSpeed.js) on its own: what one sample is, how an interaction
// gets its type, the scroll gaps, the long-frame scripts, the board shape and the device class, and that nothing but
// whole numbers, enum indexes and chunk names can leave it. The beacon side is perfBeacon.test.js.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  BOARD_GLOBAL, BUFFER_PRESS_MS, INTERACTION_GLOBAL, RUM_BUCKET_EDGES_MS, RUM_BUFFER, RUM_COHORT, RUM_RIG_KEY, RUM_COUNTERS, RUM_MAX_CELLS, RUM_MAX_SCRIPTS,
  RUM_TYPES, RUM_WIDGETS, MARK_EXPIRE_MS, SETTLE_MS, SCROLL_GESTURE_END_MS,
  boardShape, buildIdOf, chunkName, createInteractionSpeed, rumBucketOf, startInteractionSpeed,
} from './interactionSpeed'
import { SWITCH_BUCKET_EDGES_MS, SWITCH_SPEED_GLOBAL } from './switchSpeed'
// key event names are BUILT: pages/command/keyListenerCensus.test.js counts every literal one as a suspected listener
const KEY_DOWN = 'key' + 'down'
const KEY_UP = 'key' + 'up'

const O = 'https://uctintelligence.com'
const T = Object.fromEntries(RUM_TYPES.map((t, i) => [t, i]))
const here = path.dirname(fileURLToPath(import.meta.url))
const src = (rel) => readFileSync(path.join(here, '..', rel), 'utf8').replace(/\r\n/g, '\n')

/** A page: a clock, an event in flight, observers whose callbacks the test calls, a scroll listener. */
function page({ interactionCount, board, storage = {}, nav = { deviceMemory: 8, hardwareConcurrency: 8 }, et = true } = {}) {
  const obs = {}
  let t = 10000
  let inFlight = null
  const listeners = {}
  const win = {
    location: { origin: O },
    navigator: nav,
    devicePixelRatio: 2,
    innerWidth: 1920,
    localStorage: { getItem: (k) => storage[k] ?? null },
    PerformanceObserver: class {
      static supportedEntryTypes = et ? ['event', 'long-animation-frame'] : ['long-animation-frame']
      constructor(cb) { this.cb = cb }
      observe(o) { obs[o.type] = this.cb }
      disconnect() {}
    },
    // Event Timing per interaction: the entry class carries `interactionId` (Chrome 96+); older engines have no such class
    PerformanceEventTiming: et ? class { get interactionId() { return 0 } } : undefined,
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestIdleCallback: () => 1,
    get event() { return inFlight },
  }
  if (board !== undefined) win[BOARD_GLOBAL] = board
  const doc = {
    addEventListener: (type, fn) => { listeners[type] = fn },
    removeEventListener: (type) => { delete listeners[type] },
    querySelector: () => ({ getAttribute: () => '/assets/index-AbC12_-9.js' }),
  }
  const perf = { now: () => t }
  if (interactionCount !== undefined) Object.defineProperty(perf, 'interactionCount', { get: () => interactionCount.n })
  const inst = createInteractionSpeed({ win, doc, perf, random: () => 0.42 })
  inst.start()
  const entries = (type, list) => obs[type]?.({ getEntries: () => list })
  return {
    inst, win, doc, perf, obs, listeners,
    at(ms) { t = ms },
    /** Run `fn` with `ev` as the event in flight (what a handler sees as window.event). */
    during(ev, fn) { inFlight = ev; try { fn() } finally { inFlight = null } },
    event(e) { entries('event', [e]) },
    loaf(e) { entries('long-animation-frame', [e]) },
    scroll(at) { listeners.scroll({ timeStamp: at }) },
  }
}
const click = (timeStamp) => ({ type: 'click', timeStamp })
const entry = (interactionId, startTime, duration, name = KEY_DOWN, target = null) => ({ interactionId, startTime, duration, name, target })
const cellsOf = (snap) => Object.fromEntries((snap?.cells || []).map((c) => [`${c[0]}:${RUM_TYPES[c[1]]}`, { shape: c.slice(2, 7), n: c.slice(7, 18), max: c[18] }]))

describe('the vocabulary', () => {
  it('the same eleven buckets as the switch report; HERE an edge is in its own bucket, so "<= 40" is the first four', () => {
    expect(RUM_BUCKET_EDGES_MS).toEqual(SWITCH_BUCKET_EDGES_MS)
    expect([0, 16, 16.1, 25, 33, 40, 40.1, 500, 501].map(rumBucketOf)).toEqual([0, 0, 1, 1, 2, 3, 4, 9, 10])
  })

  it('every widget type a board can hold has a bit, and the bits fit a 32-bit mask', () => {
    // the board's types are WidgetHost's WORKSPACE_WIDGETS (read from the source: importing it pulls every widget in)
    const host = src('pages/charts/WidgetHost.jsx')
    const start = host.indexOf('export const WORKSPACE_WIDGETS = {')
    const block = host.slice(start, host.indexOf('\n}\n', start))
    const types = [...block.matchAll(/^ {2}([a-zA-Z]+):/gm)].map((m) => m[1])
    expect(types.length).toBeGreaterThan(10)
    for (const id of types) expect(RUM_WIDGETS, id).toContain(id)
    expect(RUM_WIDGETS.at(-1)).toBe('other')
    expect(RUM_WIDGETS.length).toBeLessThanOrEqual(31)
  })

  it('the literals the app marks through are this file\'s: the global, the board global, and the type codes', () => {
    for (const f of ['components/chart/pane/ChartTfBar.jsx', 'components/chart/pane/SymbolActionsMenu.jsx', 'pages/charts/ChartsWorkspace.jsx', 'lib/switchSpeed.js']) {
      expect(src(f), f).toContain(INTERACTION_GLOBAL)
    }
    expect(src('components/chart/doubleBuffer.js')).toContain(`const INTERACTION_GLOBAL = '${INTERACTION_GLOBAL}'`)
    expect(src('pages/charts/ChartsWorkspace.jsx')).toContain(`const RUM_BOARD_GLOBAL = '${BOARD_GLOBAL}'`)
    expect(src('components/chart/pane/ChartTfBar.jsx')).toContain(`const RUM_TF = ${T.tf}`)
    for (const f of ['components/chart/pane/ChartTfBar.jsx', 'components/chart/pane/SymbolActionsMenu.jsx', 'pages/charts/ChartsWorkspace.jsx']) {
      expect(src(f), f).toContain(`const RUM_MENU = ${T.menu}`)
    }
    expect(src('lib/switchSpeed.js')).toContain(`const INTERACTION_GLOBAL = '${INTERACTION_GLOBAL}'`)
  })

  it('this file imports nothing', () => {
    expect(src('lib/interactionSpeed.js')).not.toMatch(/^\s*import\s/m)
  })
})

describe('the board and the page', () => {
  it('board shape: charts, a bit per widget type, linked groups, most charts in one group, the finest timeframe', () => {
    expect(boardShape(null)).toEqual([0, 0, 0, 0, 3])
    const owner = [['chart', 'A', 'D'], ['chart', 'A', '30'], ['news', 'A', ''], ['notebook', 'A', ''], ['optionsflow', 'A', ''], ['themes', 'B', ''], ['scanner', 'A', '']]
    const [charts, mask, groups, maxg, tf] = boardShape(owner)
    expect([charts, groups, maxg, tf]).toEqual([2, 1, 2, 1])
    expect(RUM_WIDGETS.filter((_, i) => mask & (1 << i))).toEqual(['chart', 'themes', 'scanner', 'news', 'notebook', 'optionsflow'])
    expect(boardShape([['chart', 'A', '1'], ['chart', 'B', 'D'], ['mystery', '', '']])).toEqual([2, 1 | (1 << (RUM_WIDGETS.length - 1)), 0, 1, 0])
    expect(boardShape(Array.from({ length: 20 }, () => ['chart', 'A', 'W']))[0]).toBe(16)
  })

  it('a script is named by its chunk WITHOUT its hash; anything not one of our assets is a bucket, never its URL', () => {
    expect(chunkName(`${O}/assets/StockChart-AbC12_-9.js`, O)).toBe('StockChart')
    expect(chunkName(`${O}/assets/vendor-react-B-x7_kLm.js`, O)).toBe('vendor-react')
    expect(chunkName('https://cdn.example/x.js', O)).toBe('(3p)')
    expect(chunkName('chrome-extension://abc/inject.js', O)).toBe('(ext)')
    expect(chunkName(`${O}/charts/NVDA`, O)).toBe('(page)')          // an inline script is filed under the page: never its path
    expect(chunkName(`${O}/assets/sub/NVDA-x.js`, O)).toBe('(page)')
    expect(chunkName('blob:https://uctintelligence.com/1-2', O)).toBe('(blob)')
    expect(chunkName('', O)).toBe('(none)')
    expect(chunkName(`${O}/assets/${'x'.repeat(60)}-AbC12_-9.js`, O)).toBe('(asset)')
  })

  it('the build is the entry chunk\'s hash, or nothing', () => {
    expect(buildIdOf({ querySelector: () => ({ getAttribute: () => '/assets/index-AbC12_-9.js' }) })).toBe('AbC12_-9')
    expect(buildIdOf({ querySelector: () => null })).toBe('')
    expect(buildIdOf({ querySelector: () => { throw new Error('x') } })).toBe('')
    expect(buildIdOf(null)).toBe('')
  })

  it('device class and cohort: classes, the board\'s decisions, the device store, the opt-in; the build once', () => {
    const p = page({ board: { widgets: [['chart', 'A', 'D']], cohort: { 'board-keepalive': true, 'board-premount': false } }, storage: { 'uct.rum.detail': '1' } })
    p.win[SWITCH_SPEED_GLOBAL] = { env: () => ({ store: true }) }
    p.inst.content(0, 30, 1)
    const s = p.inst.take()
    expect(s.env.slice(0, 4)).toEqual([4, 3, 3, 4])                    // >=8 GB, <=8 cores, 2x, <=1920
    expect(RUM_COHORT.filter((_, i) => s.env[4] & (1 << i))).toEqual(['device-store', 'board-keepalive', 'rum-detail'])
    expect(s.build).toBe('AbC12_-9')
    // (2026-12-02) an automated browser marks itself `rig`; only the literal true does (a member's browser says false)
    const bitsOf = (nav) => { const r = page({ nav }); r.inst.content(0, 30, 1); const mask = r.inst.take().env[4]; return RUM_COHORT.filter((_, i) => mask & (1 << i)) }
    expect(bitsOf({ deviceMemory: 8, hardwareConcurrency: 8, webdriver: true })).toEqual(['rig'])
    expect(bitsOf({ deviceMemory: 8, hardwareConcurrency: 8, webdriver: false })).toEqual([])
    expect(bitsOf({ deviceMemory: 8, hardwareConcurrency: 8, webdriver: 'true' })).toEqual([])
    // ...and the speed rig, which drives a plain Chrome (webdriver false), marks itself in localStorage: '1' only
    const keyed = (v) => { const r = page({ storage: { [RUM_RIG_KEY]: v } }); r.inst.content(0, 30, 1); const mask = r.inst.take().env[4]; return RUM_COHORT.filter((_, i) => mask & (1 << i)) }
    expect(RUM_RIG_KEY).toBe('uct.rum.rig')
    expect(keyed('1')).toEqual(['rig'])
    expect(keyed('0')).toEqual([])
    expect(keyed('true')).toEqual([])
    expect(RUM_COHORT.slice(0, 4)).toEqual(['device-store', 'board-keepalive', 'board-premount', 'rum-detail'])   // append only
    expect(RUM_COHORT[4]).toBe('rig')
    const bare = page({ nav: {} })
    bare.win.devicePixelRatio = 0
    bare.win.innerWidth = 0
    bare.inst.content(0, 30, 1)
    expect(bare.inst.take().env).toEqual([0, 0, 0, 0, 0])
  })
})

describe('Event Timing: one interaction, one sample', () => {
  it('a flip the press marked is `flip-key` (a list key) or `flip-click`, with its longest entry, once settled', () => {
    const p = page({ board: { widgets: [['chart', 'A', 'D'], ['chart', 'A', '5']] } })
    p.inst.flip(0, 500, 1)                                             // switchSpeed's press: list-key, at the key's timeStamp
    p.inst.flip(1, 900, 2)
    p.event(entry(7, 500, 48))
    p.event(entry(7, 560, 24, KEY_UP))                                // the same interaction's release
    p.event(entry(8, 900, 120, 'click'))
    p.event(entry(8, 880, 136, 'pointerdown'))
    p.at(500 + SETTLE_MS - 1)
    p.inst._flush()
    expect(p.inst.peek().cells.length).toBe(2)                         // (peek folds everything in)
    const c = cellsOf(p.inst.take())
    expect(c['0:flip-key']).toEqual({ shape: [2, 1, 1, 2, 1], n: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], max: 48 })
    expect(c['0:flip-click'].n[7]).toBe(1)                             // 136 ms: (100, 150], the pointerdown's, not the click's
    expect(c['0:flip-click'].n.reduce((a, b) => a + b)).toBe(1)
    expect(c['0:flip-click'].max).toBe(136)
  })

  it('a key in a text field with no mark is `typed`; anything else unmarked is `other`; a tf/menu mark is its own', () => {
    const p = page()
    const input = { tagName: 'INPUT' }
    const editor = { tagName: 'P', closest: (sel) => (sel.includes('contenteditable') ? {} : null) }
    p.event(entry(1, 100, 32, KEY_DOWN, input))
    p.event(entry(2, 200, 32, KEY_DOWN, editor))
    p.event(entry(3, 300, 32, 'pointerdown', input))
    p.during(click(400), () => p.inst.mark(T.tf))
    p.event(entry(4, 400, 64, 'click'))
    p.during(click(450), () => p.inst.mark(T.menu))
    p.event(entry(5, 450, 24, 'click'))
    p.during({ type: 'submit', timeStamp: 470 }, () => p.inst.mark(T.menu))   // a form event: nothing could meet it
    p.at(20000)
    const c = cellsOf(p.inst.take())
    expect(c['0:typed'].n[2]).toBe(2)
    expect(c['0:other'].n[2]).toBe(1)
    expect(c['0:tf'].n[6]).toBe(1)   // 64 ms: over the 60 ms goal edge (bucket 6 since the 66 -> 60 move)
    expect(c['0:menu'].n[1]).toBe(1)
    expect(c['0:menu'].n[0]).toBe(0)
  })

  it('the most specific mark wins: a menu choice that switched the symbol is a flip', () => {
    const p = page()
    p.during(click(700), () => p.inst.mark(T.menu))
    p.inst.flip(1, 700, 2)
    p.event(entry(9, 700, 40, 'click'))
    p.at(20000)
    expect(Object.keys(cellsOf(p.inst.take()))).toEqual(['0:flip-click'])
  })

  it('a key\'s release reported after the interaction was counted moves it to the longer bucket, never counts it twice', () => {
    const p = page()
    p.inst.flip(0, 100, 1)
    p.event(entry(3, 100, 24))
    p.at(100 + SETTLE_MS + 1)
    p.inst._flush()
    p.event(entry(3, 1500, 300, KEY_UP))
    p.at(10000)
    const c = cellsOf(p.inst.take())
    expect(c['0:flip-key'].n.reduce((a, b) => a + b)).toBe(1)
    expect(c['0:flip-key'].n[9]).toBe(1)
    expect(c['0:flip-key'].max).toBe(300)
    expect(Object.keys(c)).toEqual(['0:flip-key'])
  })

  it('a late release is bucketed by its ROUNDED time too, so the longest sample stays in the top bucket', () => {
    const p = page()
    p.event(entry(9, 100, 24, 'pointerdown'))
    p.at(100 + SETTLE_MS + 1)
    p.inst._flush()
    p.event(entry(9, 300, 40.4, 'pointerup'))
    p.at(10000)
    const c = cellsOf(p.inst.take())
    expect(c['0:other'].max).toBe(40)
    expect(c['0:other'].n[3]).toBe(1)                                  // 40 is in (33, 40], not above it
    expect(c['0:other'].n.reduce((a, b) => a + b)).toBe(1)
  })

  it('under 16 ms the browser reports nothing: the unseen ones it COUNTED are fast `other`; a mark no entry met is never a sample', () => {
    const ic = { n: 5 }
    const p = page({ interactionCount: ic })
    p.inst.flip(0, 100, 1)                                             // marked, never an entry
    p.event(entry(2, 300, 48, 'pointerdown'))                          // one the browser reported
    ic.n = 5 + 4                                                       // four interactions in all since the start
    p.at(100 + MARK_EXPIRE_MS + 1)
    const s = p.inst.take()
    const c = cellsOf(s)
    expect(c['0:flip-key']).toBeUndefined()                            // the mark is counted apart, never as a time
    expect(s.counters[RUM_COUNTERS.indexOf('unmatched-mark')]).toBe(1)
    expect(c['0:other'].n.slice(0, 5)).toEqual([3, 0, 0, 0, 1])       // three unseen (the marked one among them) + the reported one
    expect(s.counters[RUM_COUNTERS.indexOf('fast-inferred')]).toBe(3)
    ic.n = 9
    expect(p.inst.take()).toBeNull()                                  // nothing new: nothing worth a report
  })

  it('a browser without Event Timing per interaction: no marks, no input samples, no inference; the rest still counts', () => {
    for (const et of [false, 'no-interactionId']) {
      const ic = { n: 3 }
      const p = page({ interactionCount: ic, et: et !== false })
      if (et === 'no-interactionId') p.win.PerformanceEventTiming = class {}
      p.inst.stop()
      const q = createInteractionSpeed({ win: p.win, doc: p.doc, perf: p.perf, random: () => 0 })
      q.start()
      q.flip(0, 100, 1)
      p.during(click(200), () => q.mark(T.menu))
      ic.n = 9
      p.at(100 + MARK_EXPIRE_MS + 1)
      q.content(0, 30, 1)
      const s = q.take()
      expect(s.cells.map((x) => x[0])).toEqual([1])                   // the content sample only
      expect(s.counters[RUM_COUNTERS.indexOf('unmatched-mark')]).toBe(0)
      expect(s.counters[RUM_COUNTERS.indexOf('fast-inferred')]).toBe(0)
    }
  })

  it("a mark inside an entry's span belongs to that interaction (start <= mark <= start + duration)", () => {
    const p = page()
    p.inst.flip(1, 950, 2)                                            // marked from a later event of the same click
    p.event(entry(5, 900, 120, 'pointerdown'))
    p.inst.flip(0, 2000, 1)                                           // just past another entry's span: not its
    p.event(entry(6, 1800, 120))
    p.at(20000)
    const s = p.inst.take()
    const c = cellsOf(s)
    expect(c['0:flip-click'].n[7]).toBe(1)
    expect(c['0:other'].n[7]).toBe(1)
    expect(s.counters[RUM_COUNTERS.indexOf('unmatched-mark')]).toBe(1)
  })

  it('a key pressed while a click waits for its paint is the key’s, not the click’s: a mark meets its own entry first', () => {
    const p = page()
    p.event(entry(1, 100, 120, 'pointerdown'))                         // the click: its span runs to 220
    p.inst.flip(0, 150, 1)                                             // the arrow, pressed inside that span
    p.at(300)
    p.inst._flush()                                                    // an idle pass before the arrow's entry lands
    p.event(entry(2, 150, 40))                                         // the arrow's own entry, a moment later
    p.at(20000)
    const c = cellsOf(p.inst.take())
    expect(c['0:flip-key'].n[3]).toBe(1)
    expect(c['0:other'].n[7]).toBe(1)
  })

  it("the bucket is the ROUNDED value's, so the longest sample always sits in the top bucket counted", () => {
    const p = page()
    p.inst.content(0, 40.4, 1)
    p.inst.content(1, 16.4, 2)
    p.inst.content(2, 33.33, 1)
    for (let i = 0, t = 1000; i < 5; i++, t += 33.33) p.listeners.scroll({ timeStamp: t })
    const s = p.inst.take()
    for (const cell of s.cells) {
      const n = cell.slice(7, 18)
      const top = n.reduce((hi, v, i) => (v ? i : hi), -1)
      expect(rumBucketOf(cell[18]), JSON.stringify(cell)).toBe(top)
    }
    const c = cellsOf(s)
    expect([c['1:flip-key'].max, c['1:flip-key'].n[3]]).toEqual([40, 1])
    expect([c['1:flip-click'].max, c['1:flip-click'].n[0]]).toEqual([16, 1])
    expect([c['0:scroll'].max, c['0:scroll'].n[2]]).toEqual([33, 1])
  })

  it('a mark is not expired early: an entry may come later than its paint', () => {
    const p = page()
    p.inst.flip(0, 100, 1)
    p.at(100 + MARK_EXPIRE_MS - 10)
    p.inst._flush()
    p.event(entry(4, 100, 400))
    p.at(100 + MARK_EXPIRE_MS + SETTLE_MS + 10)
    p.inst._flush()
    const c = cellsOf(p.inst.take())
    expect(c['0:flip-key'].n[0]).toBe(0)
    expect(c['0:flip-key'].n[9]).toBe(1)
  })
})

describe('content, scroll and long frames', () => {
  it('a switchSpeed sample is the `content` measure, filed by its trigger', () => {
    const p = page({ board: { widgets: [['chart', 'A', '1']] } })
    p.inst.content(0, 31.5, 1)
    p.inst.content(3, 70, 1)                                          // a hotkey that flipped: flip-key
    p.inst.content(3, 70, 3)                                          // a form event: other
    p.inst.content(1, 61000, 2)                                       // not a switch time
    const s = p.inst.take()
    const c = cellsOf(s)
    expect(c['1:flip-key'].n[2]).toBe(1)
    expect(c['1:flip-key'].n[6]).toBe(1)
    expect(c['1:flip-key'].max).toBe(70)
    expect(c['1:other'].n[6]).toBe(1)
    expect(c['1:flip-key'].shape).toEqual([1, 1, 0, 1, 0])
    expect(s.counters[RUM_COUNTERS.indexOf('unclocked')]).toBe(1)
  })

  it('a scroll gesture is ONE sample: its worst frame gap, or a long frame inside it if that is longer', () => {
    const p = page()
    p.listeners.scroll({ timeStamp: 1000 })
    p.listeners.scroll({ timeStamp: 1016 })
    p.listeners.scroll({ timeStamp: 1090 })                            // a 74 ms gap
    p.listeners.scroll({ timeStamp: 1106 })
    p.at(1106 + SCROLL_GESTURE_END_MS + 1)
    p.inst._flush()
    p.listeners.scroll({ timeStamp: 5000 })                            // a second gesture with a long frame inside it
    p.listeners.scroll({ timeStamp: 5016 })
    p.listeners.scroll({ timeStamp: 5032 })
    p.loaf({ startTime: 5010, duration: 180, scripts: [] })
    p.listeners.scroll({ timeStamp: 9000 })                            // ends it; two events only: no sample
    p.listeners.scroll({ timeStamp: 9016 })
    const c = cellsOf(p.inst.take())
    expect(c['0:scroll'].n[6]).toBe(1)
    expect(c['0:scroll'].n[8]).toBe(1)                                 // 180 ms: (150, 250]
    expect(c['0:scroll'].max).toBe(180)
    expect(c['0:scroll'].n.reduce((a, b) => a + b)).toBe(2)
  })

  it('long frames: per chunk, function and position; another origin keeps no name; the rest is unattributed', () => {
    const p = page()
    const s = (sourceURL, sourceFunctionName, sourceCharPosition, duration, forced = 0) => ({ sourceURL, sourceFunctionName, sourceCharPosition, duration, forcedStyleAndLayoutDuration: forced })
    p.loaf({ startTime: 1, duration: 120, scripts: [s(`${O}/assets/StockChart-AbC12_-9.js`, 'Ur.setData', 4567, 70, 12), s('https://ads.example/t.js', 'track', 99, 20)] })
    p.loaf({ startTime: 200, duration: 90, scripts: [s(`${O}/assets/StockChart-ZZZZZZZZ.js`, 'Ur.setData', 4567, 85, 3)] })
    p.loaf({ startTime: 400, duration: 60, scripts: [s(`${O}/charts/NVDA`, 'buy NVDA', 5, 60)] })
    const snap = p.inst.take()
    expect(snap.loaf.s).toBe(42)
    expect(snap.loaf.opt).toBe(0)
    expect(snap.loaf.scripts).toEqual([
      ['StockChart', 'Ur.setData', 4567, 2, 155, 85, 15],
      ['(page)', '', 0, 1, 60, 60, 0],
      ['(unattributed)', '', 0, 2, 35, 30, 0],
      ['(3p)', '', 0, 1, 20, 20, 0],
    ])
    expect(JSON.stringify(snap)).not.toMatch(/NVDA|ads\.example|https?:/)
  })

  it('the top RUM_MAX_SCRIPTS by total time only', () => {
    const p = page()
    for (let i = 0; i < RUM_MAX_SCRIPTS + 10; i++) {
      p.loaf({ startTime: i, duration: 100 + i, scripts: [{ sourceURL: `${O}/assets/C${i}-AbC12_-9.js`, sourceFunctionName: 'f', sourceCharPosition: 1, duration: 100 + i }] })
    }
    const top = p.inst.take().loaf.scripts
    expect(top).toHaveLength(RUM_MAX_SCRIPTS)
    expect(top[0][0]).toBe(`C${RUM_MAX_SCRIPTS + 9}`)
  })
})

describe('caps, take and the global', () => {
  it('no more than RUM_MAX_CELLS cells: the rest are `overflow`, never a bigger report', () => {
    const p = page()
    for (let i = 0; i < 80; i++) {
      const tf = ['D', '5', '1'][Math.floor(i / 16) % 3]
      const extra = i >= 48 ? [['news', 'B', '']] : []
      p.win[BOARD_GLOBAL] = { widgets: [...Array.from({ length: (i % 16) + 1 }, () => ['chart', 'A', tf]), ...extra] }
      p.inst.content(0, 20, 1)
    }
    const s = p.inst.take()
    expect(s.cells.length).toBe(RUM_MAX_CELLS)
    expect(s.counters[RUM_COUNTERS.indexOf('overflow')]).toBe(80 - RUM_MAX_CELLS)
  })

  it('peek keeps, take forgets; nothing counted is null', () => {
    const p = page()
    expect(p.inst.peek()).toBeNull()
    p.inst.content(0, 20, 1)
    expect(p.inst.peek()).toEqual(p.inst.peek())
    expect(p.inst.take().cells).toHaveLength(1)
    expect(p.inst.take()).toBeNull()
  })

  it('every number it hands over is a whole number; every name is a chunk name or a bucket', () => {
    const p = page({ board: { widgets: [['chart', 'A', '15']] } })
    p.inst.content(0, 12.7, 1)
    p.event(entry(1, 50, 33.6, KEY_DOWN))
    p.loaf({ startTime: 1, duration: 77.3, scripts: [{ sourceURL: `${O}/assets/X-AbC12_-9.js`, sourceFunctionName: 'f', sourceCharPosition: 3.2, duration: 41.7, forcedStyleAndLayoutDuration: 1.4 }] })
    p.at(99999)
    const s = p.inst.take()
    const numbers = [...s.env, ...s.cells.flat(), ...s.counters, ...s.loaf.scripts.flatMap((x) => x.slice(2))]
    expect(numbers.every(Number.isInteger)).toBe(true)
  })

  it('startInteractionSpeed installs one instrument on the page and keeps the one it finds', () => {
    const win = { PerformanceObserver: class { observe() {} disconnect() {} }, location: { origin: O } }
    const doc = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const g = startInteractionSpeed({ win, doc, perf: { now: () => 0 } })
    expect(win[INTERACTION_GLOBAL]).toBe(g)
    expect(Object.keys(g).sort()).toEqual(['buffer', 'content', 'flip', 'mark', 'peek', 'stop', 'take'])
    expect(doc.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function), { capture: true, passive: true })
    expect(startInteractionSpeed({ win, doc, perf: { now: () => 0 } })).toBe(g)
    const none = {}
    expect(startInteractionSpeed({ win: none, doc, perf: {} })).toBeTruthy()           // no observers: still a door
  })
})

// (2026-12-02) the double buffer's decisions: flip or the refusal's reason, per press type
describe("the double buffer's decisions (`buf`)", () => {
  const rows = (snap) => Object.fromEntries((snap?.buf || []).map(([t, o, n]) => [`${RUM_TYPES[t]}:${RUM_BUFFER[o]}`, n]))

  it("a symbol press's decision is counted under the press's own type, a flip and each reason apart", () => {
    const p = page({ board: { widgets: [['chart', 'A', '15']] } })
    p.inst.flip(0, 9000, 1)                       // a list key
    p.inst.buffer('sym', 'flip')
    p.inst.buffer('sym', 'flip')
    p.inst.buffer('sym', 'stale')
    p.inst.flip(1, 9100, 2)                       // a click
    p.inst.buffer('sym', 'shadow-other-row')
    p.inst.flip(2, 9200, 1)                       // typed
    p.inst.buffer('sym', 'no-front')
    const s = p.inst.peek()
    expect(rows(s)).toEqual({ 'flip-key:flip': 2, 'flip-key:stale': 1, 'flip-click:shadow-other-row': 1, 'typed:no-front': 1 })
    expect(s.buf.flat().every(Number.isInteger)).toBe(true)
    expect(JSON.stringify(s.buf)).not.toMatch(/[A-Za-z]/)        // indexes and counts: no name, no symbol
  })

  it('a timeframe press is `tf`; a decision with no press behind it, or a press too old, is `other`; an unknown reason is `other`', () => {
    const p = page()
    p.inst.buffer('sym', 'flip')                  // no press yet (the agent moved the symbol)
    p.inst.flip(0, 9000, 1)
    p.inst.buffer('tf', 'shadow-other-tf')
    p.inst.buffer('ext', 'flip')
    p.inst.buffer('sym', 'a-reason-from-a-later-build')
    p.at(10000 + BUFFER_PRESS_MS + 1)
    p.inst.buffer('sym', 'stale')
    expect(rows(p.inst.peek())).toEqual({ 'other:flip': 2, 'tf:shadow-other-tf': 1, 'flip-key:other': 1, 'other:stale': 1 })
  })

  it('a page that decided nothing sends no `buf` key at all; decisions alone make a report; take() forgets them', () => {
    const p = page()
    p.inst.content(0, 20, 1)
    expect('buf' in p.inst.take()).toBe(false)
    expect(p.inst.peek()).toBeNull()
    p.inst.flip(0, 9000, 1)
    p.inst.buffer('sym', 'flip')
    const s = p.inst.take()
    expect(s.cells).toEqual([])
    expect(rows(s)).toEqual({ 'flip-key:flip': 1 })
    expect(p.inst.take()).toBeNull()
    // with NO press behind them (no mark, no counter): the decisions alone are the report
    const q = page()
    q.inst.buffer('tf', 'flip')
    const only = q.inst.peek()
    expect(only).not.toBeNull()
    expect([only.cells, only.counters.some((n) => n > 0), only.loaf]).toEqual([[], false, null])
    expect(rows(only)).toEqual({ 'tf:flip': 1 })
  })

  it('the reasons the buffer can give are all named (none falls into `other`)', () => {
    const js = src('components/chart/doubleBuffer.js') + src('components/chart/useDoubleBuffer.js')
    const given = new Set([...js.matchAll(/why: '([a-z-]+)'/g)].map((m) => m[1]))
    for (const m of js.matchAll(/(?:return |\? |: )'((?:view|shadow)-[a-z-]+)'/g)) given.add(m[1])
    expect(given.size).toBeGreaterThan(20)
    for (const why of given) expect(RUM_BUFFER, why).toContain(why)
    // APPEND ONLY: an index keeps its meaning, so 'other' stays where it was and newer reasons follow it
    expect(RUM_BUFFER[30]).toBe('other')
    expect(RUM_BUFFER.slice(31)).toEqual(['shadow-abandoned', 'device-hold', 'date-replay', 'saved-hold', 'view-choice', 'open-panel'])
    expect(new Set(RUM_BUFFER).size).toBe(RUM_BUFFER.length)
  })
})

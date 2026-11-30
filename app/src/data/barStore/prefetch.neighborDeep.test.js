// The next rows arrive deep (2026-11-17). Production flip proof (60m/15m/5m, members' default):
// first candles ~30 ms with ~470 bars, but 2,000+ bars only at ~470 ms — the landed chart waited
// DEEP_ARM_MS and then asked two older windows in turn. While the member rests on a row, the
// neighbor hold now asks those same windows for the rows named in `deep`, so the flip paints them
// deep. These tests pin the bounds: only after a rest, one request at a time, `grid` rank, up to the
// chart's own target, abandoned by the next selection, intraday only, switchable off.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { STATUS } from './types'
import { PREFETCH_WINDOWS, HISTORY_PREFETCH_TARGET_BARS, HISTORY_WINDOW_BARS } from '../../utils/historyPrepend'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function stubStore({ windowAnswer = () => ({ ok: true, added: HISTORY_WINDOW_BARS }), hold = false } = {}) {
  const snaps = new Map()
  const scrolls = []          // [key, priority]
  const pending = []          // resolvers of held windows
  let live = 0
  let maxLive = 0
  const answered = (k, depth) => ({ key: k, restSeen: true, status: STATUS.CURRENT, bars: [{ t: 1 }], depth, gen: 0 })
  const store = {
    registry: { acquire: vi.fn(), release: vi.fn() },
    persist: { hydrate: () => Promise.resolve(), hydrateMem: () => {} },
    peek: (k) => snaps.get(k) || null,
    ensure: vi.fn(async (k) => { const s = answered(k, 470); snaps.set(k, s); return s }),
    scrollBack: vi.fn((k, opts) => {
      scrolls.push([k, opts?.priority])
      live++; maxLive = Math.max(maxLive, live)
      const finish = () => {
        live--
        const res = windowAnswer(k)
        const s = snaps.get(k)
        if (res?.ok && res.added > 0 && s) snaps.set(k, { ...s, depth: s.depth + res.added })
        return res
      }
      if (!hold) return Promise.resolve().then(finish)
      return new Promise((resolve) => pending.push(() => resolve(finish())))
    }),
  }
  return { store, snaps, scrolls, pending, answered, stats: () => ({ live, maxLive }) }
}

async function boot(opts = {}) {
  const { createPrefetch, NEIGHBOR_DEEP_MS } = await import('./prefetch')
  const st = stubStore(opts)
  const timers = new Map()
  let id = 0
  const pf = createPrefetch({
    store: st.store, tickerMeta: () => {}, packIngesting: () => false, extended: () => false,
    setTimer: (fn, ms) => { const h = ++id; timers.set(h, { fn, ms }); return h },
    clearTimer: (h) => { timers.delete(h) },
    deepNeighbors: opts.deepNeighbors,
  })
  const fire = async (ms = NEIGHBOR_DEEP_MS) => {
    for (const [h, t] of [...timers]) if (t.ms === ms) { timers.delete(h); t.fn() }
    await flush()
  }
  const k = (sym, tf = '5') => pf.keyFor(sym, tf)
  const seed = (sym, tf = '5', depth = 470) => st.snaps.set(k(sym, tf), st.answered(k(sym, tf), depth))
  return { ...st, pf, fire, k, seed, timers, NEIGHBOR_DEEP_MS }
}

beforeEach(async () => {
  try { localStorage.clear() } catch { /* no storage */ }
  ;(await import('../../components/chart/paintLog')).__resetPageViewForTests()
})

describe('the neighbor hold deepens the next rows once the member rests', () => {
  it('(2026-11-28) as deep as the widest view on the page: a zoomed-out front (8,799 bars) deepens the rows ahead past the chart own target', async () => {
    const { noteMemberView, viewNeed } = await import('../../components/chart/paintLog')
    const member = {}
    noteMemberView(member, 8799, { tf: '5', shown: () => true })
    const need = viewNeed(member)
    expect(need, 'NON-VACUITY: the view needs more than the chart own target').toBeGreaterThan(HISTORY_PREFETCH_TARGET_BARS)
    const t = await boot()
    t.seed('AAA'); t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA'] })
    await t.fire()
    const asked = t.scrolls.filter(([key]) => key === t.k('AAA')).length
    expect(asked).toBe(Math.ceil((need - 470) / HISTORY_WINDOW_BARS))
    expect(t.snaps.get(t.k('AAA')).depth).toBeGreaterThanOrEqual(need)
    expect(member).toBeTruthy()   // (held until here: the page's view is this member's)
  })
  it('(review of #3137) only a SHOWN member drawing the SAME timeframe counts: a zoomed-out D chart, or a hidden board, leaves the 5m rows at the chart target', async () => {
    const { noteMemberView } = await import('../../components/chart/paintLog')
    const daily = {}
    const hidden = {}
    noteMemberView(daily, 8799, { tf: 'D', shown: () => true })      // another timeframe, on screen
    noteMemberView(hidden, 8799, { tf: '5', shown: () => false })    // this timeframe, on a kept board nobody sees
    const t = await boot()
    t.seed('AAA'); t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls.filter(([key]) => key === t.k('AAA')).length).toBe(PREFETCH_WINDOWS)
    expect(t.snaps.get(t.k('AAA')).depth).toBe(470 + PREFETCH_WINDOWS * HISTORY_WINDOW_BARS)
    expect(daily && hidden).toBeTruthy()
  })
  it('(review of #3137, F2) both sides name the timeframe one way (normTf): a 60e view counts for the 60 rows, a d view for D', async () => {
    const { noteMemberView, pageViewNeed, viewNeed } = await import('../../components/chart/paintLog')
    const m60 = {}
    const mD = {}
    noteMemberView(m60, 8799, { tf: '60e', shown: () => true })
    noteMemberView(mD, 5000, { tf: 'd', shown: () => true })
    expect(pageViewNeed('60')).toBe(viewNeed(m60))
    expect(pageViewNeed('D')).toBe(viewNeed(mD))
  })
  it('asks the chart\'s own windows for each deep row, in order, at grid rank, up to its target', async () => {
    const t = await boot()
    t.seed('AAA'); t.seed('BBB'); t.seed('CCC')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB', 'CCC'], '5', { deep: ['AAA', 'BBB'] })
    expect(t.scrolls).toEqual([])                                    // nothing before the rest
    await t.fire()
    const want = []
    for (const sym of ['AAA', 'BBB']) for (let i = 0; i < PREFETCH_WINDOWS; i++) want.push([t.k(sym), 'grid'])
    expect(t.scrolls).toEqual(want)
    expect(t.snaps.get(t.k('AAA')).depth).toBe(470 + PREFETCH_WINDOWS * HISTORY_WINDOW_BARS)
    expect(t.scrolls.some(([key]) => key === t.k('CCC'))).toBe(false) // only the rows named in `deep`
  })

  it('where the lake carries the row, its target is the lake\'s: it goes on past the server target', async () => {
    const { LAKE_PREFETCH_TARGET_BARS } = await import('../../utils/historyPrepend')
    const t = await boot()
    t.store.lakeCarries = () => true
    t.seed('AAA', '5', HISTORY_PREFETCH_TARGET_BARS)                 // at the SERVER target already
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls.length).toBe(PREFETCH_WINDOWS)                   // still deepened toward the lake's
    t.snaps.set(t.k('AAA'), t.answered(t.k('AAA'), LAKE_PREFETCH_TARGET_BARS))
    t.scrolls.length = 0
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls).toEqual([])                                     // at the lake target: done
  })

  it('where the lake carries the row, ONE lake load brings its whole depth: no window is asked', async () => {
    const t = await boot()
    t.store.lakeCarries = () => true
    t.store.lakeSeed = vi.fn(async () => 'join')
    t.seed('AAA')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.store.lakeSeed).toHaveBeenCalledWith(t.k('AAA'))
    expect(t.scrolls).toEqual([])
    // a lake that adds nothing (it ends before the row's answer) hands over to the windows
    t.store.lakeSeed = vi.fn(async () => false)
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls.length).toBeGreaterThan(0)
  })

  it('never asks a row already at the chart\'s target', async () => {
    const t = await boot()
    t.seed('AAA', '5', HISTORY_PREFETCH_TARGET_BARS)
    t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA', 'BBB'] })
    await t.fire()
    expect(t.scrolls.filter(([key]) => key === t.k('AAA'))).toEqual([])
    expect(t.scrolls.filter(([key]) => key === t.k('BBB')).length).toBe(PREFETCH_WINDOWS)
  })

  it('one request at a time', async () => {
    const t = await boot({ hold: true })
    t.seed('AAA'); t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA', 'BBB'] })
    await t.fire()
    for (let i = 0; i < 2 * PREFETCH_WINDOWS && t.pending.length; i++) { t.pending.shift()(); await flush() }
    expect(t.scrolls.length).toBe(2 * PREFETCH_WINDOWS)
    expect(t.stats().maxLive).toBe(1)
  })

  it('a selection that moves before the rest starts nothing for the row it left', async () => {
    const t = await boot()
    t.seed('AAA'); t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    hold.set(['BBB'], '5', { deep: ['BBB'] })                        // a held key stepped on
    await t.fire()
    expect(t.scrolls.map(([key]) => key)).toEqual(Array(PREFETCH_WINDOWS).fill(t.k('BBB')))
  })

  it('a new selection abandons the deepening in progress', async () => {
    const t = await boot({ hold: true })
    t.seed('AAA'); t.seed('BBB'); t.seed('CCC')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA', 'BBB'] })
    await t.fire()
    expect(t.scrolls.length).toBe(1)                                  // AAA's first window in flight
    // The member moved on; AAA and BBB are still in the new window (still held), so only the
    // selection's own generation can stop their deepening.
    hold.set(['AAA', 'BBB', 'CCC'], '5', { deep: ['CCC'] })
    t.pending.shift()(); await flush()
    expect(t.scrolls.map(([key]) => key)).toEqual([t.k('AAA')])       // nothing more for AAA / BBB
    await t.fire()
    expect(t.scrolls.slice(1).map(([key]) => key)[0]).toBe(t.k('CCC'))
  })

  it('clear stops it (a list that unmounts asks nothing more)', async () => {
    const t = await boot()
    t.seed('AAA')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    expect(t.timers.size).toBe(1)
    hold.clear()
    expect(t.timers.size).toBe(0)                                    // no timer outlives the list
    await t.fire()
    expect(t.scrolls).toEqual([])
  })

  it('a row held only as a local copy gets its server answer first', async () => {
    const t = await boot()
    t.snaps.set(t.k('AAA'), { key: t.k('AAA'), restSeen: false, status: STATUS.PROVISIONAL, bars: [{ t: 1 }], depth: 300, gen: 0 })
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.store.ensure).toHaveBeenCalled()
    expect(t.scrolls.length).toBe(PREFETCH_WINDOWS)
  })

  it('a row that still holds only a local copy after the warm gets the lake depth (no window on a local copy)', async () => {
    const t = await boot()
    t.store.lakeCarries = () => true
    t.store.lakeSeed = vi.fn(async () => 'seed')
    const local = { key: t.k('AAA'), restSeen: false, status: STATUS.CONTEXT, bars: [{ t: 1 }], depth: 1034, gen: 0 }
    t.snaps.set(t.k('AAA'), local)
    t.store.ensure = vi.fn(async () => local)                         // the warm got no server answer
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.store.lakeSeed).toHaveBeenCalledWith(t.k('AAA'))
    expect(t.scrolls).toEqual([])                                    // a server window never prepends to a local copy
  })

  it('off the lake, a row that still holds only a local copy is left for the chart (nothing asked)', async () => {
    const t = await boot()
    t.store.lakeSeed = vi.fn(async () => 'seed')
    const local = { key: t.k('AAA'), restSeen: false, status: STATUS.CONTEXT, bars: [{ t: 1 }], depth: 1034, gen: 0 }
    t.snaps.set(t.k('AAA'), local)
    t.store.ensure = vi.fn(async () => local)
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.store.lakeSeed).not.toHaveBeenCalled()
    expect(t.scrolls).toEqual([])
  })

  it('a window with nothing older, refused, still filling or failed ends that row, not the next', async () => {
    for (const answer of [{ ok: true, added: 0 }, { ok: true, added: 0, refused: true }, { ok: true, added: 10, filling: true }, { error: true }, null]) {
      const t = await boot({ windowAnswer: (key) => (key.startsWith('AAA') ? answer : { ok: true, added: HISTORY_WINDOW_BARS }) })
      t.seed('AAA'); t.seed('BBB')
      const hold = t.pf.createNeighborHold()
      hold.set(['AAA', 'BBB'], '5', { deep: ['AAA', 'BBB'] })
      await t.fire()
      expect(t.scrolls.filter(([key]) => key === t.k('AAA')).length).toBe(1)
      expect(t.scrolls.filter(([key]) => key === t.k('BBB')).length).toBe(PREFETCH_WINDOWS)
    }
  })

  it('a window that THROWS ends that row as a named failure (TERM-033), and the next row is still deepened', async () => {
    // Without the named sentinel the rejection escapes `deepen` and the timer's catch swallows the
    // WHOLE run: BBB, the next row, would never be deepened.
    const t = await boot({ windowAnswer: (key) => { if (key.startsWith('AAA')) throw new Error('window read failed'); return { ok: true, added: HISTORY_WINDOW_BARS } } })
    t.seed('AAA'); t.seed('BBB')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA', 'BBB'], '5', { deep: ['AAA', 'BBB'] })
    await t.fire()
    expect(t.scrolls.filter(([key]) => key === t.k('AAA')).length).toBe(1)
    expect(t.scrolls.filter(([key]) => key === t.k('BBB')).length).toBe(PREFETCH_WINDOWS)
    expect(t.snaps.get(t.k('AAA')).depth).toBe(470)                  // a failed window adds nothing
  })

  it('scroll-back windows are intraday only (daily rows join their sealed history instead: prefetch.deepDaily.test.js), and only rows the hold holds', async () => {
    const t = await boot()
    t.seed('AAA', 'D'); t.seed('BBB'); t.seed('ZZZ')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], 'D', { deep: ['AAA'] })
    for (const ms of [...t.timers.values()].map((x) => x.ms)) await t.fire(ms)
    expect(t.scrolls).toEqual([])                                    // daily: never an intraday window
    hold.set(['BBB'], '5', { deep: ['ZZZ'] })                        // ZZZ is not in the window
    expect(t.timers.size).toBe(0)
    await t.fire()
    expect(t.scrolls).toEqual([])
  })

  it('switched off, nothing is asked', async () => {
    const t = await boot({ deepNeighbors: () => false })
    t.seed('AAA')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls).toEqual([])
  })

  it('the switch: on by default, off by either browser key', async () => {
    const { deepNeighborsEnabled } = await import('./prefetch')
    expect(deepNeighborsEnabled()).toBe(true)
    localStorage.setItem('uct.deepNeighbors', '0')
    expect(deepNeighborsEnabled()).toBe(false)
    localStorage.clear()
    localStorage.setItem('uct.intradayDeepBackfill.enabled', '0')
    expect(deepNeighborsEnabled()).toBe(false)
    localStorage.setItem('uct.intradayDeepBackfill.enabled', '1')
    expect(deepNeighborsEnabled()).toBe(true)
  })

  it('without `deep` the hold only holds (callers that pass nothing are unchanged)', async () => {
    const t = await boot()
    t.seed('AAA')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5')
    expect(t.timers.size).toBe(0)
    await t.fire()
    expect(t.scrolls).toEqual([])
  })
})

// ─── (after #3348) ONE KEY DEEPENED TO A NEED: the double buffer's hidden habitual-timeframe pane ─────────────────────
describe('deepenKeyTo: one key, to the rows the hidden pane\'s frame draws', () => {
  it('asks the chart\'s own windows at grid rank until the key holds `need` rows, one at a time, and no more', async () => {
    const t = await boot()
    t.seed('AAA', '15')
    const need = 4600
    const rows = await t.pf.deepenKeyTo('AAA', '15', { need })
    const asked = t.scrolls.filter(([key]) => key === t.k('AAA', '15'))
    expect(asked.length).toBe(Math.ceil((need - 470) / HISTORY_WINDOW_BARS))
    expect(asked.every(([, pr]) => pr === 'grid')).toBe(true)
    expect(t.stats().maxLive, 'one window at a time').toBe(1)
    expect(rows).toBeGreaterThanOrEqual(need)
    // cost (the measurement the lead asked for): windows of HISTORY_WINDOW_BARS rows each
    expect(rows - 470).toBe(asked.length * HISTORY_WINDOW_BARS)
  })
  it('a key already deep enough asks nothing; a second ask while one runs joins it', async () => {
    const t = await boot({ hold: true })
    t.seed('AAA', '15', 5000)
    expect(await t.pf.deepenKeyTo('AAA', '15', { need: 4600 })).toBe(5000)
    expect(t.scrolls).toEqual([])
    t.seed('BBB', '15')
    const a = t.pf.deepenKeyTo('BBB', '15', { need: 2400 })
    const b = t.pf.deepenKeyTo('BBB', '15', { need: 2000 })
    await flush()
    expect(t.scrolls.length, 'one deepening for the key').toBe(1)
    while (t.pending.length) { t.pending.shift()(); await flush() }
    expect(await a).toBe(await b)
  })
  it('never for a D/W/M key, a window key, no need, or with the switch off; a failed window stops it', async () => {
    const t = await boot()
    t.seed('AAA', 'D')
    expect(await t.pf.deepenKeyTo('AAA', 'D', { need: 9000 })).toBe(0)
    expect(await t.pf.deepenKeyTo('AAA', '15', { need: 0 })).toBe(0)
    expect(t.scrolls).toEqual([])
    const off = await boot({ deepNeighbors: () => false })
    off.seed('AAA', '15')
    expect(await off.pf.deepenKeyTo('AAA', '15', { need: 4600 })).toBe(0)
    expect(off.scrolls).toEqual([])
    const bad = await boot({ windowAnswer: () => ({ ok: false }) })
    bad.seed('AAA', '15')
    await bad.pf.deepenKeyTo('AAA', '15', { need: 8600 })
    expect(bad.scrolls.length, 'stopped at the failed window').toBe(1)
  })
  it('(review of #3375) a LARGER need while a run is going is CHAINED after it: one window at a time, to the larger need', async () => {
    const t = await boot({ hold: true })
    t.seed('AAA', '15')
    const a = t.pf.deepenKeyTo('AAA', '15', { need: 2400 })
    await flush()
    const b = t.pf.deepenKeyTo('AAA', '15', { need: 6400 })
    await flush()
    expect(t.scrolls.length, 'the larger need waits for the run in flight (no second window beside it)').toBe(1)
    for (let i = 0; i < 10 && t.pending.length; i++) { t.pending.shift()(); await flush() }
    await a; const rows = await b
    expect(t.stats().maxLive, 'never two windows of the key at once').toBe(1)
    expect(rows).toBeGreaterThanOrEqual(6400)
    expect(t.scrolls.length, 'the larger need, no window twice').toBe(Math.ceil((6400 - 470) / HISTORY_WINDOW_BARS))
  })
  it('(review of #3375) an aborted signal stops the run at its next window; a later ask is chained, not parallel', async () => {
    const t = await boot({ hold: true })
    t.seed('AAA', '15')
    const ctrl = new AbortController()
    const a = t.pf.deepenKeyTo('AAA', '15', { need: 8600, signal: ctrl.signal })
    await flush()
    expect(t.scrolls.length).toBe(1)
    ctrl.abort()
    t.pending.shift()(); await flush()
    await a
    expect(t.scrolls.length, 'no window after the abort').toBe(1)
    expect(await t.pf.deepenKeyTo('AAA', '15', { need: 100, signal: AbortSignal.abort() }), 'an aborted ask asks nothing').toBe(2470)
    expect(t.scrolls.length).toBe(1)
  })
  it('the hold\'s rows ahead are deepened exactly as before (the shared loop)', async () => {
    const t = await boot()
    t.seed('AAA')
    const hold = t.pf.createNeighborHold()
    hold.set(['AAA'], '5', { deep: ['AAA'] })
    await t.fire()
    expect(t.scrolls.filter(([key]) => key === t.k('AAA')).length).toBe(PREFETCH_WINDOWS)
  })
})

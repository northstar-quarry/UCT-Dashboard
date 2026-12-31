// network.js + historyFeed.js: scroll-back asks the history lake first for intraday keys, falls back
// to the server window when the lake has nothing / fails / disagrees at the join, keeps ≤1 request
// per key across both, and gives a subscribed chart one window of depth as soon as it is answered.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, OLDER_DONE_MS, OLDER_FILL_SOON_MS, OLDER_FILLING_TRIES } from './network'
import { keyOf } from './types'
import { LAKE_WINDOW_BARS } from '../../utils/historyPrepend'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000
const PREV = Date.UTC(2026, 10, 9, 20, 55) / 1000   // 15:55 ET the day before

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function answer(key) {
  const [sym, tfS] = key.split('_')
  const tf = Number(tfS)
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = OPEN; t <= now; t = bucketEndUnix(t, tf, {})) bars.push({ t: bucketStartUnix(t, tf, {}), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:${tfS}:eth-clock`, series_rev: Date.now(),
    history_rev: 1, verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified' }
}
const SERVER_OLD = { t: PREV - 300, o: 7, h: 8, l: 6, c: 7.5, v: 1 }

/** One shared in-flight counter over the server AND the lake: ≤1 per key means across both. */
function world({ lake = null, server = null } = {}) {
  const calls = []
  let live = 0, maxLive = 0
  const track = async (what, fn) => {
    calls.push(what); live++; maxLive = Math.max(maxLive, live)
    try { return await fn() } finally { live-- }
  }
  const request = vi.fn((url, opts) => track(url, async () => {
    await new Promise((r) => setTimeout(r, 5))
    if (server) return server(url, opts)
    if (/to=/.test(url)) return { bars: [SERVER_OLD], series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' }
    const sym = decodeURIComponent(url.split('/api/bars/')[1].split('?')[0])
    return answer(`${sym}_${/[?&]tf=([^&]+)/.exec(url)[1]}`)
  }))
  const history = lake && {
    olderBars: vi.fn((key, beforeT, opts) => track(`lake:${key}<${beforeT}`, async () => {
      await new Promise((r) => setTimeout(r, 5))
      return lake(key, beforeT, opts)
    })),
  }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, history, isHidden: () => false, onVisible: () => () => {} })
  return { registry, net, request, history, calls, max: () => maxLive }
}
const lakeRows = (beforeT, n = 3) => Array.from({ length: n }, (_, i) => ({ t: beforeT - 300 * (n - i), o: 100, h: 101, l: 99, c: 100.4, v: 5 }))
/** What the real feed returns when the lake COVERS the join: the rows before it plus the bar AT it
 *  (historyFeed.olderBars "plus the bar AT beforeT when the lake has it"). */
const lakeMeets = (beforeT, n = 3) => [...lakeRows(beforeT, n), { t: beforeT, o: 100, h: 101, l: 99, c: 100.5, v: 5 }]
const serverWindows = (w) => w.calls.filter((c) => /to=/.test(c))
const lakeAsks = (w) => w.calls.filter((c) => c.startsWith('lake:'))
/** scroll-back with the fake clock running (the fakes answer after 5 ms timers) */
const scroll = async (w, key) => { const p = w.net.scrollBack(key); await vi.advanceTimersByTimeAsync(200); return p }

describe('BarStore scroll-back from the history lake', () => {
  it('a lake answer is prepended and the server window is never asked', async () => {
    const w = world({ lake: (key, beforeT) => ({ bars: lakeMeets(beforeT, 3), exhausted: false }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)                          // answered without a subscriber: no automatic depth
    await vi.advanceTimersByTimeAsync(20)
    expect(lakeAsks(w)).toEqual([])
    const res = await scroll(w, key)
    expect(res).toMatchObject({ ok: true, added: 3, source: 'lake' })
    expect(lakeAsks(w)).toEqual([`lake:${key}<${OPEN}`])
    expect(serverWindows(w)).toEqual([])
    expect(w.registry.getSnapshot(key).bars[0].t).toBe(OPEN - 900)
    expect(w.history.olderBars.mock.calls[0][2].bars).toBe(LAKE_WINDOW_BARS)   // a lake window is a piece's size
  })

  it('(review of #4672) older bars nobody waits on (a row ahead, a chart at rest) are asked as such; a member scrolling waits, on the window before his too', async () => {
    const w = world({ lake: () => new Promise(() => {}) })
    w.history.raise = vi.fn()
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    const { wanted, rank } = w.history.olderBars.mock.calls[0][2]
    expect([wanted(), rank()]).toEqual([false, 2])
    expect(w.history.raise).not.toHaveBeenCalled()
    w.net.scrollBack(key)
    expect(wanted(), 'the member scrolls, behind it').toBe(true)
    expect(w.history.raise).toHaveBeenCalledTimes(1)
  })

  it('(review of #4672) a scroll that ends is no longer waited on', async () => {
    const w = world({ lake: (key, beforeT) => ({ bars: lakeMeets(beforeT, 3), exhausted: false }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    await scroll(w, key)
    const { wanted } = w.history.olderBars.mock.calls[0][2]
    expect(wanted()).toBe(false)
  })

  it('a lake with nothing older hands over to the server window, and is not asked again while the chart holds the key', async () => {
    const w = world({ lake: () => ({ bars: [], exhausted: true }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.start(key)                                   // the chart: its first answer asks the lake for depth
    await vi.advanceTimersByTimeAsync(200)
    expect(lakeAsks(w).length).toBe(1)
    expect(serverWindows(w).length).toBe(1)           // ... which had nothing, so the server window was asked
    expect(w.registry.getSnapshot(key).bars[0].t).toBe(SERVER_OLD.t)
    await scroll(w, key)
    expect(lakeAsks(w).length).toBe(1)                // lakeDone: straight to the server
    expect(serverWindows(w).length).toBe(2)
  })

  it('the server saying nothing is older than a bar is not asked again at that bar, until the note is old', async () => {
    const w = world({ server: (url) => (/to=/.test(url) ? { bars: [], series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' } : answer('SIM_5')) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(200)
    await scroll(w, key)
    const asked = serverWindows(w).length
    expect(asked).toBeGreaterThan(0)
    const again = await scroll(w, key)
    await scroll(w, key)
    expect(serverWindows(w).length).toBe(asked)        // the same oldest bar: answered from the note
    expect(again).toMatchObject({ ok: true, added: 0, refused: true })
    w.net.stop(key); w.net.start(key)                  // the key's record is dropped and made again: the note stays
    await vi.advanceTimersByTimeAsync(200)
    await scroll(w, key)
    expect(serverWindows(w).length).toBe(asked)
    await vi.advanceTimersByTimeAsync(OLDER_DONE_MS)
    await scroll(w, key)
    expect(serverWindows(w).length).toBe(asked + 1)    // an old note is asked again
  })
  it('a window still filling that adds nothing waits out its Retry-After, and after three such answers is taken as nothing older', async () => {
    const w = world({ server: (url) => (/to=/.test(url) ? { bars: [], filling: true, series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' } : answer('SIM_5')) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(200)
    const first = w.net.scrollBack(key)
    await vi.advanceTimersByTimeAsync(OLDER_FILL_SOON_MS + 200)   // (asked again once, early: OLDER_FILL_SOON_MS)
    await first
    const asked = serverWindows(w).length
    expect(asked).toBeGreaterThan(0)
    const held = await scroll(w, key)                  // inside the Retry-After: no request, still "filling"
    expect(serverWindows(w).length).toBe(asked)
    expect(held).toMatchObject({ ok: true, added: 0, filling: true })
    expect(held.refused).toBeUndefined()
    let n = asked
    for (let i = 0; i < OLDER_FILLING_TRIES + 2; i++) { await vi.advanceTimersByTimeAsync(3000); await scroll(w, key); n = serverWindows(w).length }
    expect(n).toBe(OLDER_FILLING_TRIES + 1)            // asked again after each wait (the first one early as well), then no more
    expect(await scroll(w, key)).toMatchObject({ ok: true, added: 0, refused: true })
  })

  // ⚡ (2026-12-30, the range board: VBIL 15m Origin 1,305 ms after the press) the window at a young ticker's first
  // days says `filling` once and is whole a moment later: the page waited the server's 3 s for it
  describe('the first `filling` answer is asked again soon, inside the same read', () => {
    const AT = { series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' }
    const FILLING = { ...AT, bars: [], filling: true }, WHOLE = { ...AT, bars: [], window_complete: true }
    const OLDER = { ...AT, bars: [{ t: PREV - 600, o: 7, h: 8, l: 6, c: 7.5, v: 1 }], window_complete: true }
    /** `answers`: the older window's, in order (the last one stays). The chart's own rows are held, nothing older was asked yet. */
    async function held(answers) {
      const at = []
      const w = world({ server: (url) => { if (!/to=/.test(url)) return answer('SIM_5'); at.push(Date.now()); return answers[Math.min(at.length, answers.length) - 1] } })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      w.net.fetchOnce(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(w.registry.getSnapshot(key).bars.length, 'NON-VACUITY: rows are held').toBeGreaterThan(0)
      expect(at.length, 'NON-VACUITY: no older window asked yet').toBe(0)
      return { w, key, at }
    }
    /** A read, and how long it took. */
    const timed = async (w, key, most = 10_000) => {
      const t0 = Date.now()
      let ms = null
      const p = w.net.scrollBack(key).then((res) => { ms = Date.now() - t0; return res })
      for (let i = 0; i < most / 10 && ms == null; i++) await vi.advanceTimersByTimeAsync(10)
      return { res: ms == null ? null : await p, ms }
    }

    it('S1 filling, then whole: one read says "nothing older" within half a second, and the bar is not asked again', async () => {
      const { w, key, at } = await held([FILLING, WHOLE])
      const { res, ms } = await timed(w, key)
      expect(res).toMatchObject({ ok: true, added: 0, refused: true })
      expect(res.filling).toBeUndefined()
      expect(ms).toBeLessThan(OLDER_FILL_SOON_MS + 100)
      expect(at.length).toBe(2)
      await timed(w, key)
      expect(at.length).toBe(2)
    })
    it('S2 filling, then older rows: they join in the same read', async () => {
      const { w, key, at } = await held([FILLING, OLDER])
      const { res } = await timed(w, key)
      expect(res.added).toBe(1)
      expect(w.registry.getSnapshot(key).bars[0].t).toBe(PREV - 600)
      expect(at.length).toBe(2)
    })
    it('S3 a press that comes between the two asks is told the short wait, not the 3 s', async () => {
      const { w, key, at } = await held([FILLING, WHOLE])
      w.net.start(key)                                 // (the chart holds the key: a key nobody holds is dropped with its last read)
      const first = w.net.scrollBack(key)
      await vi.advanceTimersByTimeAsync(100)
      expect(at.length, 'NON-VACUITY: the first ask is out').toBe(1)
      const { res } = await timed(w, key)
      expect(res).toMatchObject({ ok: true, added: 0, filling: true })
      expect(res.retryAfterMs).toBeLessThanOrEqual(OLDER_FILL_SOON_MS)
      expect(at.length, 'and asks nothing itself').toBe(1)
      await vi.advanceTimersByTimeAsync(OLDER_FILL_SOON_MS)
      expect(await first).toMatchObject({ refused: true })
    })
    it('S4 CONTROL still filling at the second ask: the read says so with the server\u0027s 3 s, and the tries span the time they did', async () => {
      const { w, key, at } = await held([FILLING])
      const { res } = await timed(w, key)
      expect(res).toMatchObject({ ok: true, added: 0, filling: true, retryAfterMs: 3000 })
      expect(at.length).toBe(2)
      for (let i = 0; i < 200 && !(await timed(w, key)).res.refused; i++) await vi.advanceTimersByTimeAsync(100)
      expect(at.length).toBe(OLDER_FILLING_TRIES + 1)
      expect(at.at(-1) - at[0], '"nothing older" is taken no sooner than before').toBeGreaterThanOrEqual((OLDER_FILLING_TRIES - 1) * 3000)
    })
    it('S5 the chart left meanwhile: nothing is asked for it', async () => {
      const { w, key, at } = await held([FILLING, WHOLE])
      w.net.start(key)
      const read = w.net.scrollBack(key)
      await vi.advanceTimersByTimeAsync(100)
      const n = at.length
      w.net.stop(key)
      await vi.advanceTimersByTimeAsync(5000)
      expect(await read).toMatchObject({ added: 0 })
      expect(at.length).toBe(n)
    })
    it('S6 CONTROL a filling answer that brought rows is not asked again by itself', async () => {
      const { w, key, at } = await held([{ ...OLDER, window_complete: false, filling: true }, WHOLE])
      const { res, ms } = await timed(w, key)
      expect(res).toMatchObject({ added: 1, filling: true, retryAfterMs: 3000 })
      expect(ms).toBeLessThan(100)
      await vi.advanceTimersByTimeAsync(2000)
      expect(at.length).toBe(1)
    })
    it('S8 the second ask fails: the read says what the first one said', async () => {
      const { w, key, at } = await held([FILLING, null])
      const { res } = await timed(w, key)
      expect(at.length).toBe(2)
      expect(res).toMatchObject({ ok: true, added: 0, filling: true })
      expect(res.error).toBeUndefined()
    })
    it.each(['visible', 'background'])('S7 a read ahead (%s) reports on the first answer and asks nothing more; the chart\u0027s press after it takes the early ask', async (priority) => {
      const { w, key, at } = await held([FILLING, FILLING, WHOLE])
      w.net.start(key)
      const ahead = w.net.scrollBack(key, { priority })
      await vi.advanceTimersByTimeAsync(3000)
      expect(await ahead).toMatchObject({ ok: true, added: 0, filling: true })
      expect(at.length, 'one ask for a read ahead').toBe(1)
      const { res, ms } = await timed(w, key)
      expect(at.length, 'the press asks at once').toBe(2)
      expect(res).toMatchObject({ filling: true, retryAfterMs: 3000 })
      expect(ms).toBeLessThan(100)
    })
    // (review of #6905: prefetch `deepen` reads a list's rows ahead at 'grid', the rank of a chart's own backfill)
    it.each([['no chart holds it', null, 1], ['only a hidden chart holds it', { hidden: true }, 1], ['CONTROL a chart on screen holds it', {}, 2]])('S9 a read at grid rank, %s', async (_, chart, asks) => {
      const { w, key, at } = await held([FILLING, WHOLE])
      if (chart) w.net.start(key, chart)
      let ms = null
      const t0 = Date.now()
      const read = w.net.scrollBack(key, { priority: 'grid' }).then((res) => { ms = Date.now() - t0; return res })
      await vi.advanceTimersByTimeAsync(2000)
      expect(at.length).toBe(asks)
      expect(await read).toMatchObject(asks === 1 ? { ok: true, added: 0, filling: true, retryAfterMs: 3000 } : { refused: true })
      if (asks === 1) expect(ms, 'the row after it waits on this answer').toBeLessThan(100)
    })
    it('S10 a chart that went off the screen between the two asks: its backfill asks nothing more', async () => {
      const { w, key, at } = await held([FILLING, WHOLE])
      const chart = w.net.start(key)
      const read = w.net.scrollBack(key, { priority: 'grid' })
      await vi.advanceTimersByTimeAsync(100)
      expect(at.length, 'NON-VACUITY: the first ask is out').toBe(1)
      chart.setHidden(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(at.length).toBe(1)
      expect(await read).toMatchObject({ ok: true, added: 0, filling: true })
    })
  })
  it('an empty lake answer that is NOT exhausted falls back once but asks the lake again next time', async () => {
    const w = world({ lake: () => ({ bars: [], exhausted: false }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    await scroll(w, key)
    await scroll(w, key)
    expect(lakeAsks(w).length).toBe(2)
    expect(serverWindows(w).length).toBe(2)
  })

  it('a lake window on another basis at the join (close >2% off) is refused and the server window used', async () => {
    const w = world({ lake: (key, beforeT) => ({ bars: [{ t: beforeT - 300, o: 50, h: 51, l: 49, c: 50, v: 1 }, { t: beforeT, o: 50, h: 51, l: 49, c: 50, v: 1 }] }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const res = await scroll(w, key)
    expect(res.source).toBeUndefined()
    expect(serverWindows(w).length).toBe(1)
    const bars = w.registry.getSnapshot(key).bars
    expect(bars[0].t).toBe(SERVER_OLD.t)
    expect(bars.some((b) => b.c === 50)).toBe(false)
  })

  it('control: the same window with an agreeing close at the join is taken', async () => {
    const w = world({ lake: (key, beforeT) => ({ bars: [{ t: beforeT - 300, o: 100, h: 101, l: 99, c: 100.2, v: 1 }, { t: beforeT, o: 100, h: 101, l: 99, c: 100.6, v: 1 }] }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const res = await scroll(w, key)
    expect(res).toMatchObject({ ok: true, added: 1, source: 'lake' })
    expect(serverWindows(w)).toEqual([])
    // the join bar keeps the server's values; only strictly older rows come from the lake
    expect(w.registry.getSnapshot(key).bars[1]).toMatchObject({ t: OPEN, c: 100.5 })
  })

  it('a failing lake (network, 401, corrupt piece) hands over to the server window', async () => {
    const w = world({ lake: () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }) } })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const res = await scroll(w, key)
    expect(res.added).toBe(1)
    expect(serverWindows(w).length).toBe(1)
    await scroll(w, key)
    expect(lakeAsks(w).length).toBe(2)               // an error is not "nothing older": asked again
  })

  it('≤1 request per key across the lake and the server, with kicks and scrolls racing', async () => {
    const w = world({ lake: () => ({ bars: [], exhausted: false }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.start(key)
    for (let i = 0; i < 4; i++) { w.net.scrollBack(key); w.net.kick(key); w.net.fetchOnce(key) }
    await vi.advanceTimersByTimeAsync(2000)
    expect(lakeAsks(w).length).toBeGreaterThan(1)
    expect(serverWindows(w).length).toBeGreaterThan(1)
    expect(w.max()).toBe(1)
  })

  it('⛔ a lake that ENDS BEFORE the chart is never joined across the hole: the server window answers, and once the chart reaches back into the lake the lake is used again', async () => {
    // production 2026-11-17: the lake ended Fri 19:59 ET, a 1m chart's bars started Mon ~12:30 ET;
    // joining the two left Monday morning in neither
    const LAKE_END = OPEN - 3 * 3600                 // the lake stops 3 h before the chart's first bar
    const lake = (key, beforeT) => {
      const top = Math.min(beforeT, LAKE_END)
      const rows = lakeRows(top + 300, 3).filter((b) => b.t <= LAKE_END && b.t < beforeT)
      if (beforeT <= LAKE_END) rows.push({ t: beforeT, o: 100, h: 101, l: 99, c: 100.5, v: 5 })
      return { bars: rows, exhausted: false }
    }
    const bridge = { t: LAKE_END, o: 100, h: 101, l: 99, c: 100.5, v: 1 }       // the server window reaches the lake
    const w = world({ lake, server: (url) => (/to=/.test(url) ? { bars: [bridge], series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' } : answer('SIM_5')) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const first = await scroll(w, key)
    expect(first.source).toBeUndefined()            // NOT the lake: it does not reach the chart's first bar
    expect(serverWindows(w).length).toBe(1)
    let bars = w.registry.getSnapshot(key).bars
    expect(bars[0].t).toBe(LAKE_END)                 // the server filled the hole down to the lake
    expect(bars.some((b) => b.t < LAKE_END)).toBe(false)
    const second = await scroll(w, key)              // now the chart's first bar IS in the lake
    expect(second).toMatchObject({ ok: true, source: 'lake' })
    bars = w.registry.getSnapshot(key).bars
    expect(bars[0].t).toBeLessThan(LAKE_END)
    for (let i = 1; i < bars.length; i++) expect(bars[i].t).toBeGreaterThan(bars[i - 1].t)
  })

  describe('lake first paint (lakeSeed): history before a slow first answer, never joined across a hole', () => {
    const SLOW = 1000
    const slowServer = (url) => new Promise((r) => setTimeout(() => r(/to=/.test(url)
      ? { bars: [SERVER_OLD], series_rev: 1, history_rev: 1, cache_key: 'b1:SIM:5:eth-clock' }
      : { ...answer('SIM_5'), adj_basis: 'b1' }), SLOW))
    const rows = (from, to) => { const out = []; for (let t = from; t <= to; t += 300) out.push({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 }); return out }
    const lakeUpTo = (end) => (key, beforeT) => ({ bars: rows(OPEN - 3 * 3600, end).filter((b) => b.t < beforeT) })

    it('paints the lake before the server answers; the answer keeps rows its overlap proves', async () => {
      const w = world({ lake: lakeUpTo(OPEN + 600), server: slowServer })          // the lake reaches into the answer
      const key = keyOf({ sym: 'SIM', tf: '5' })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      const seeded = w.net.lakeSeed(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(await seeded).toBe('seed')
      let s = w.registry.getSnapshot(key)
      expect(s.restSeen).toBe(false)                                   // painted, but not a server copy (never persisted)
      expect(s.bars[0].t).toBe(OPEN - 3 * 3600)
      expect(['provisional', 'context']).toContain(s.status)
      await vi.advanceTimersByTimeAsync(SLOW + 50)
      s = w.registry.getSnapshot(key)
      expect(s.restSeen).toBe(true)
      expect(s.bars[0].t).toBe(OPEN - 3 * 3600)                         // proven by the overlap: kept as deeper history
      for (let i = 1; i < s.bars.length; i++) expect(s.bars[i].t).toBeGreaterThan(s.bars[i - 1].t)
    })

    it('a lake that ENDS BEFORE the answer is painted first and never joined across the gap', async () => {
      const LAKE_END = OPEN - 2 * 3600
      const w = world({ lake: lakeUpTo(LAKE_END), server: slowServer })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      const seeded = w.net.lakeSeed(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(await seeded).toBe('seed')
      expect(w.registry.getSnapshot(key).bars.at(-1).t).toBe(LAKE_END)
      // (review of #3170) the unproven lake depth is not dropped at once: the answer is held while the server's OWN deeper
      // rows are fetched (network._stageDeep 'basis', bounded), and those join only where they MEET the answer (a bar at
      // its oldest one). This server window ([SERVER_OLD], the day before) does not: refused, the answer stands alone.
      await vi.advanceTimersByTimeAsync(2 * SLOW + 50)
      const s = w.registry.getSnapshot(key)
      expect(s.restSeen).toBe(true)
      expect(serverWindows(w).length, 'NON-VACUITY: the server window was asked').toBeGreaterThan(0)
      expect(s.bars[0].t).toBe(OPEN)                                    // only the answer: nothing across the gap
      expect(s.bars.some((b) => b.t <= LAKE_END)).toBe(false)           // no lake row, and no row across the hole
    })

    // ⭐ 2026-11-17: ONE LOAD, THE WHOLE DEPTH. A load that lands after the answer joins its deeper
    // rows (what the handoff waits for before it commits), only where the shared bars prove them.
    it('once the server answered, the lake JOINS its deeper rows where the overlap proves them', async () => {
      const loads = vi.fn(lakeUpTo(OPEN + 600))
      const w = world({ lake: loads })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      await vi.advanceTimersByTimeAsync(20)                             // the fast answer is in
      const before = w.registry.getSnapshot(key)
      expect(before.restSeen).toBe(true)
      const joined = w.net.lakeSeed(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(await joined).toBe('join')
      const s = w.registry.getSnapshot(key)
      expect(s.bars[0].t).toBe(OPEN - 3 * 3600)                         // the lake's deeper rows, joined
      expect(s.bars.length).toBeGreaterThan(before.bars.length)
      for (let i = 1; i < s.bars.length; i++) expect(s.bars[i].t).toBeGreaterThan(s.bars[i - 1].t)
      // and not loaded again once the key is joined (2026-11-26, review of #2866: an answered entry whose load settled at
      // what it holds is not loaded again at all; while a load is in flight its callers share it, as before)
      const n = loads.mock.calls.length
      const a = w.net.lakeSeed(key), b = w.net.lakeSeed(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(await a).toBe(false)
      expect(await b).toBe(false)
      expect(loads.mock.calls.length).toBe(n)
    })

    it('a lake that ENDS BEFORE the answer joins nothing to it (no bar in common: a possible hole)', async () => {
      const w = world({ lake: lakeUpTo(OPEN - 2 * 3600) })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      await vi.advanceTimersByTimeAsync(20)
      const before = w.registry.getSnapshot(key)
      const joined = w.net.lakeSeed(key)
      await vi.advanceTimersByTimeAsync(20)
      expect(await joined).toBe(false)
      expect(w.registry.getSnapshot(key).bars[0].t).toBe(before.bars[0].t)
    })

    it('does nothing for a daily key or with no lake', async () => {
      const w = world({ lake: lakeUpTo(OPEN + 600) })
      const key = keyOf({ sym: 'SIM', tf: '5' })
      const d = keyOf({ sym: 'SIM', tf: 'D' })
      w.registry.acquire(d)
      expect(await w.net.lakeSeed(d)).toBe(false)
      const none = world({})
      none.registry.acquire(key)
      expect(await none.net.lakeSeed(key)).toBe(false)
    })
  })

  it('a subscribed chart gets one window of depth from the lake as soon as it is answered', async () => {
    const w = world({ lake: (key, beforeT) => ({ bars: lakeMeets(beforeT, 4) }) })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(50)
    expect(lakeAsks(w)).toEqual([`lake:${key}<${OPEN}`])
    expect(w.registry.getSnapshot(key).bars[0].t).toBe(OPEN - 1200)
    expect(serverWindows(w)).toEqual([])
    await vi.advanceTimersByTimeAsync(120_000)        // later polls do not ask again
    expect(lakeAsks(w).length).toBe(1)
  })

  it('no lake (switch off), a daily key, or a dated window: never asked, the server window as before', async () => {
    const plain = world({})
    const k5 = keyOf({ sym: 'SIM', tf: '5' })
    plain.net.start(k5)
    await vi.advanceTimersByTimeAsync(50)
    expect(serverWindows(plain)).toEqual([])          // no automatic depth without the lake
    await scroll(plain, k5)
    expect(serverWindows(plain).length).toBe(1)

    const w = world({ lake: (key, beforeT) => ({ bars: lakeRows(beforeT) }) })
    const daily = keyOf({ sym: 'SIM', tf: 'D' })
    w.net.start(daily)
    await vi.advanceTimersByTimeAsync(50)
    await scroll(w, daily)
    const dated = `${k5}@to=${OPEN}`
    w.net.fetchOnce(dated)
    await vi.advanceTimersByTimeAsync(50)
    await scroll(w, dated)
    expect(lakeAsks(w)).toEqual([])
  })

  it('stopping the key aborts a lake request in flight and nothing lands', async () => {
    let seen = null
    const w = world({ lake: (key, beforeT, opts) => { seen = opts.signal; return new Promise(() => {}) } })
    const key = keyOf({ sym: 'SIM', tf: '5' })
    const stop = w.net.start(key)
    await vi.advanceTimersByTimeAsync(50)            // answered -> the depth request is in flight
    expect(lakeAsks(w).length).toBe(1)
    const before = w.registry.getSnapshot(key).bars
    stop()
    expect(seen?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.registry.getSnapshot(key).bars).toBe(before)
    expect(serverWindows(w)).toEqual([])
  })
})

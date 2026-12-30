// ⭐⭐ (2026-11-29, the typed Enter on a daily chart linked to intraday charts: 300-850 ms, profiled) THE LINKED KEYS' LAKE
// DEPTH IS JOINED WHILE THE MEMBER TYPES, held keys included. A held, current linked key was skipped by the typed warm's
// linked fetch, so its lake depth loaded only after Enter (pieces asked +70-120 ms, decoded, joined) and the switch's
// one-paint hold waited on it.
//   L1 typed on a DAILY chart: a linked 30m key already HELD (answered, current) with its depth due is joined before
//      Enter: lakePending false, the rows deeper, and no bar request for it
//   L2 a key not held: asked, then joined (as before)
//   L3 the next text aborts a load still running for the previous text's linked key (its signal), and that key stays due
//   L4 at most LINKED_LAKE_MAX linked lake loads a text (the byte budget)
//   L5 a load joined by another caller (already running) never carries the typed warm's signal into it
//   L6 (review of #3254) typed start -> an AWAITED caller joins -> the typed text moves on: the awaited caller still gets
//      the join (the typed signal no longer aborts a load someone waits on)
//   L7 typed start -> aborted -> a later awaited caller starts a NEW load at once and gets the join
//   L9 (2026-12-10) ...and only the pieces a first frame draws: never the whole depth, which Enter would wait for
//   L8 (review of #3254) no typed join a chart would redraw for lands within TYPED_JOIN_QUIET_MS of a keystroke (a text input; L8b: a first frame's of a name no chart holds does); an awaited caller
//      takes it at once
// Through the real store and facade, against the fake bars server and a fake lake.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session
const RTH_SHARE = 390 / 960                       // the regular session's share of a day's rows (04:00-20:00 ET)
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')
  localStorage.setItem('uct.barsHistory.enabled', '0')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version'); localStorage.removeItem('uct.barsHistory.enabled') })

// the lake: every intraday key's deep rows on the fake server's own grid and prices (so they join), after `ms`
function lakeOf({ ms = 0, deaf = false } = {}) {
  const calls = []
  const olderBars = vi.fn((key, beforeT, opts = {}) => {
    calls.push({ key, signal: opts.signal || null, bars: opts.bars })
    const step = /_30$/.test(key) ? 1800 : /_15$/.test(key) ? 900 : /_60$/.test(key) ? 3600 : 300
    const out = []
    for (let t = OPEN - step * 400; t <= OPEN + 600; t += step) if (t < beforeT) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
    return new Promise((resolve, reject) => {
      const done = () => resolve({ bars: out, complete: true })   // (a lake that holds nothing older: the key settles)
      if (!ms) return done()
      const id = setTimeout(done, ms)
      // (`deaf`: a request that does not stop at once on abort, as a fetch already on the wire can linger)
      if (!deaf) opts.signal?.addEventListener?.('abort', () => { clearTimeout(id); reject(new Error('aborted')) }, { once: true })
    })
  })
  return { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true), calls }
}

async function boot({ lake, extended }) {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const { createPrefetch, LINKED_LAKE_MAX } = await import('./prefetch')
  const { TYPED_JOIN_QUIET_MS } = await import('./network')
  const { keyOf } = await import('./types')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: lake,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, ...(extended ? { extended } : {}) })
  return { server, store, pf, LINKED_LAKE_MAX, TYPED_JOIN_QUIET_MS, k: (sym, tf) => keyOf({ sym, tf }) }
}
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
// hold `keys` answered and current, with their lake depth still due (as a list's warm leaves them)
async function holdAnswered(w, keys) {
  for (const key of keys) w.store.ensure(key, { priority: 'grid', warm: true })
  await w.server.drain()
  await tick(20)
}
const barAsks = (w, sym, tf) => w.server.calls.filter((c) => !c.q.history && c.q.sym === sym && String(c.q.tf) === String(tf)).length

describe('a typed ticker\'s linked intraday keys get their lake depth before Enter', () => {
  it('L1 typed on a DAILY chart: a linked 30m key already held and current is joined (no bar request, depth not due)', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const kD = w.k('REAL', 'D'), k30 = w.k('REAL', '30')
    await holdAnswered(w, [kD, k30])
    expect(w.store.lakePending(k30)).toBe(true)
    const first = w.store.peek(k30).bars[0].t
    const asked30 = barAsks(w, 'REAL', '30')
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['D', '30'] })
    await tick(50)
    expect(w.store.lakePending(k30)).toBe(false)                    // the press finds the depth held: no lake hold
    expect(w.store.peek(k30).bars[0].t).toBeLessThan(first)
    expect(barAsks(w, 'REAL', '30')).toBe(asked30)                  // and asked nothing of the origin for it
  })

  it('L2 a linked key not held: asked, then joined', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const kD = w.k('REAL', 'D'), k30 = w.k('REAL', '30')
    await holdAnswered(w, [kD])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(50)
    await w.server.drain()
    await tick(50)
    expect(barAsks(w, 'REAL', '30')).toBeGreaterThan(0)
    expect(w.store.lakePending(k30)).toBe(false)
  })

  it('L3 the next text aborts the previous text\'s linked lake load; that key stays due', async () => {
    const lake = lakeOf({ ms: 500 })
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30, w.k('OTHR', 'D')])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(20)
    const mine = lake.calls.find((c) => c.key === k30)
    expect(mine).toBeTruthy()
    expect(mine.signal.aborted).toBe(false)
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // the member typed on
    await tick(20)
    expect(mine.signal.aborted).toBe(true)
    await tick(600)
    expect(w.store.lakePending(k30)).toBe(true)                     // an aborted load settles nothing
  })

  it('L4 at most LINKED_LAKE_MAX linked lake loads a text', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const tfs = ['1', '5', '15', '30']
    await holdAnswered(w, [w.k('REAL', 'D'), ...tfs.map((t) => w.k('REAL', t))])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: tfs })
    await tick(50)
    const linked = new Set(lake.calls.map((c) => c.key))
    expect(linked.size).toBe(w.LINKED_LAKE_MAX)
  })

  it('L9 the pieces a first frame draws, not the depth: a held linked key, one not held, and the held one of an intraday chart', async () => {
    const { lakeTargetBars } = await import('../../utils/historyPrepend')
    const { COVER_ROWS } = await import('./coverRows')
    const asks = (lake, key) => lake.calls.filter((c) => c.key === key).map((c) => c.bars)
    const bounded = (n, tf) => n >= COVER_ROWS && n < lakeTargetBars(tf) / 4
    for (const [typed, held] of [['D', true], ['D', false], ['5', true]]) {
      const lake = lakeOf()
      const w = await boot({ lake })
      const k30 = w.k('REAL', '30')
      await holdAnswered(w, held ? [w.k('REAL', typed), k30] : [w.k('REAL', typed)])
      w.pf.warmTypedSymbol('REAL', typed, { alsoTfs: ['30'] })
      await tick(50)
      await w.server.drain()
      await tick(50)
      const got = asks(lake, k30)
      expect(got.length, `${typed} ${held}`).toBe(1)
      expect(bounded(got[0], '30'), `${typed} ${held}: ${got[0]}`).toBe(true)
    }
  })

  it('L10 an extended 1h chart typed into: only the pieces of its frame too, held or not; and a regular one', async () => {
    const { COVER_ROWS } = await import('./coverRows')
    for (const [showExtended, held] of [[true, false], [true, true], [false, false]]) {
      const lake = lakeOf()
      const w = await boot({ lake, extended: () => showExtended })
      const { keyOf } = await import('./types')
      const key = keyOf({ sym: 'REAL', tf: '60', session: showExtended ? 'eth' : 'rth' })
      await holdAnswered(w, held ? [w.k('REAL', 'D'), key] : [w.k('REAL', 'D')])
      w.pf.warmTypedSymbol('REAL', '60', { alsoTfs: [], showExtended })
      await tick(80)
      await w.server.drain()
      await tick(80)
      const asks = lake.calls.filter((c) => c.key === key).map((c) => c.bars)
      expect(asks.length, `${showExtended} ${held}`).toBe(1)
      // (2026-12-30) a regular-hours 1h chart draws the regular part of the key's whole days
      const share = showExtended ? 1 : RTH_SHARE
      expect(asks[0]).toBeGreaterThanOrEqual(COVER_ROWS / share)
      expect(asks[0]).toBeLessThan(700 / share)
    }
  })

  it('L11 a linked CUSTOM timeframe (4h, 10m) is sized in its base\'s rows, at the view it shows; two charts on one key: the larger', async () => {
    const asked = async (alsoTfs, span = 0, tf = null) => {
      const lake = lakeOf()
      const w = await boot({ lake })
      const { noteMemberView } = await import('../../components/chart/paintLog')
      const member = {}
      if (span) noteMemberView(member, span, { tf })
      await holdAnswered(w, [w.k('REAL', 'D')])
      w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs })
      await tick(50)
      await w.server.drain()
      await tick(50)
      const key = w.k('REAL', alsoTfs[0] === '10' ? '5' : '60')
      const primes = lake.prime.mock.calls.filter((c) => c[0] === key)
      expect(primes.map((c) => c[1]?.pieces), `${alsoTfs}: primed as bounded`).toEqual([1])
      const bars = lake.calls.filter((c) => c.key === key).map((c) => c.bars)
      expect(bars, `${alsoTfs}`).toEqual([primes[0][1].bars])
      return [bars[0], member]
    }
    // (2026-12-30) the regular session is a part of the 1h key's whole days too (RTH_SHARE)
    const [plain] = await asked(['60'])
    expect(plain).toBeGreaterThanOrEqual(600 / RTH_SHARE)
    expect(plain).toBeLessThan(700 / RTH_SHARE)
    expect((await asked(['240']))[0], 'four hours a bar').toBeGreaterThanOrEqual(2400 / RTH_SHARE)
    expect((await asked(['240', '60']))[0], 'the larger of the two').toBeGreaterThanOrEqual(2400 / RTH_SHARE)
    expect((await asked(['60', '240']))[0]).toBeGreaterThanOrEqual(2400 / RTH_SHARE)
    expect((await asked(['240'], 1000, '240'))[0], 'its own view: 1,000 bars across').toBeGreaterThanOrEqual(1400 * 4 / RTH_SHARE)
    expect((await asked(['240'], 1000, '60'))[0], 'another timeframe\'s view says nothing of it').toBeLessThan(3000 / RTH_SHARE)
    expect((await asked(['10']))[0], 'two 5m rows a bar, of which the regular session is a part').toBeGreaterThanOrEqual(2 * 600 / 0.41)
  })

  it('L12 an extended 4h chart typed into is sized the same way', async () => {
    const lake = lakeOf()
    const w = await boot({ lake, extended: () => true })
    const { keyOf } = await import('./types')
    const key = keyOf({ sym: 'REAL', tf: '60', session: 'eth' })
    await holdAnswered(w, [w.k('REAL', 'D')])
    w.pf.warmTypedCandidates(['REAL'], '240', { showExtended: true })
    w.pf.warmTypedSymbol('REAL', '240', { alsoTfs: [], showExtended: true })
    await tick(80)
    await w.server.drain()
    await tick(80)
    const bars = lake.calls.filter((c) => c.key === key).map((c) => c.bars)
    expect(bars.length).toBe(1)
    expect(bars[0]).toBeGreaterThanOrEqual(2400)
    expect(bars[0]).toBeLessThan(3000)
    expect(lake.prime.mock.calls.filter((c) => c[0] === key).every((c) => c[1]?.bars === bars[0] && c[1]?.pieces === 1)).toBe(true)
  })

  it('L5 a load already running for the key (another caller\'s) never carries the typed warm\'s signal', async () => {
    const lake = lakeOf({ ms: 500 })
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30])
    const theirs = w.store.lakeSeed(k30)                             // e.g. the chart's own subscribe
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(20)
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // aborts the typed warm's signal
    await tick(600)
    await expect(theirs).resolves.toBe('join')                      // the running load finished regardless
    expect(lake.calls.filter((c) => c.key === k30).length).toBe(1)
    expect(w.store.lakePending(k30)).toBe(false)
  })

  it('L6 typed start, an awaited caller joins, the text moves on: the awaited caller still gets the join', async () => {
    const lake = lakeOf({ ms: 300 })
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30, w.k('OTHR', 'D')])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })        // the typed load starts (with its signal)
    await tick(20)
    const awaited = w.store.lakeSeed(k30, { awaited: true, bars: 2000 })   // the press's handoff waits on it, for its frame
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // the typed signal aborts
    await tick(400)
    await expect(awaited).resolves.toBe('join')
    expect(w.store.lakePending(k30)).toBe(false)
    expect(lake.calls.filter((c) => c.key === k30).length).toBe(1) // the one shared load, not restarted
  })

  it('L7 a typed load already aborted is not joined: an awaited caller starts its own at once and gets the join', async () => {
    const lake = lakeOf({ ms: 300, deaf: true })                  // the aborted load is still in flight when the press joins
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30, w.k('OTHR', 'D')])
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(20)
    w.pf.warmTypedSymbol('OTHR', 'D', { alsoTfs: ['30'] })          // aborted before anyone joined
    await tick(5)
    const awaited = w.store.lakeSeed(k30, { awaited: true })
    await tick(400)
    await expect(awaited).resolves.toBe('join')
    expect(w.store.lakePending(k30)).toBe(false)
    expect(lake.calls.filter((c) => c.key === k30).length).toBe(2)  // its own load, not the aborted one
  })

  it('L8 no typed join a chart would redraw for lands within TYPED_JOIN_QUIET_MS of a keystroke; an awaited caller takes it at once', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30])
    const key = () => window.dispatchEvent(new Event('input'))
    w.store.network.start(k30, { hidden: true })                    // (a hidden layer draws it: a join redraws that chart)
    await w.server.drain(); await tick(20)
    key()                                                           // the member is typing
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(120); key()                                          // ...and types on
    await tick(w.TYPED_JOIN_QUIET_MS - 20)
    expect(w.store.lakePending(k30)).toBe(true)                     // loaded, decoded: not joined while typing
    await tick(60)
    expect(w.store.lakePending(k30)).toBe(false)                    // joined once the input was quiet
    w.store.network.stop(k30)
    // an awaited caller (the press) does not wait for quiet
    const k5 = w.k('REAL', '5')
    await holdAnswered(w, [k5])
    w.store.network.start(k5, { hidden: true }); await w.server.drain(); await tick(20)
    key()
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['5'] })
    await tick(5)
    const awaited = w.store.lakeSeed(k5, { awaited: true, bars: 2000 })
    await tick(20)
    await expect(awaited).resolves.toBe('join')
  })

  // (2026-12-30) the join L8 was written for was a whole depth's (21 - 29 ms); a first frame's takes about 1 ms (network.lakeSeed)
  it('L8b (red first) a name no chart holds: its first frame joins between two letters, for a typist who never pauses', async () => {
    const lake = lakeOf()
    const w = await boot({ lake })
    const k30 = w.k('REAL', '30')
    await holdAnswered(w, [w.k('REAL', 'D'), k30])
    const key = () => window.dispatchEvent(new Event('input'))
    key()
    w.pf.warmTypedSymbol('REAL', 'D', { alsoTfs: ['30'] })
    await tick(60)
    expect(w.store.lakePending(k30)).toBe(false)
    expect(lake.calls.filter((c) => c.key === k30).map((c) => c.bars > 600), 'NON-VACUITY: a first frame\'s').toEqual([true])
  })
})

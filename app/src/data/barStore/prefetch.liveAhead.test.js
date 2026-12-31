// ⭐⭐ (2026-12-29, a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
// price") THE CHART A MEMBER IS ABOUT TO OPEN IS ON THE LIVE STREAM BEFORE THE PRESS (prefetch.liveAhead; the store's
// watchEarly; liveFeed `early`). Real store and facade, a fake stream and a held fake server:
//   L1  (red first) a name goes on the stream on the key its switch reads, asked `early`, with no request and no store entry of its own
//   L2  (red first) a newer name lets the older one go; the row under the pointer is a second one, until the next text is told (L30)
//   L3  a name nobody opens goes EARLY_LIVE_MS after it was last told; told again, it stays
//   L4  CONTROL off hours, a D/W/M chart, no name: nothing; at most EARLY_LIVE_MAX_KEYS charts of a name
//   L5  (red first) whatever a lane asks the tail of is on the stream too, a copy that paints and a ticker never seen included
//   L6  (red first) the row the pointer rests on; never one it only crossed; a row pressed: at the press
//   L7  (red first) the chart that opens takes the same subscription over (`opened`), and only then the page's price sources
//   L8  the name let go after its chart opened: the chart's stream lives on
//   L9  a copy that left the store meanwhile: a candle alone never becomes a chart; the chart that opens starts like any other
//   L10 the push feed off, or its switch (liveSoonSwitch): nothing; L11 the store's end takes its subscriptions along
//   L20 (red first) the chart closes while its name is still told: nobody looks at it, and one that comes back starts like any other
//   L22 (red first) a chart on screen goes on in another session while its name is told: everything still lands at once
//   L23 (red first) its stream was open before the press, or opens before its first answer: it asks a second time ~1 s later all the same
//   L16 a copy the store holds stays held while its name is on the stream ahead, and no longer
// ...and a ticker typed through others (AA and AAP on the way to AAPL; the text's likeliest name has the lane 'guess'):
//   L12 (red first) the likeliest name stays on the stream from the letter that told it; the ones passed through never go on it
//   L13 the text rests on one of them: it goes on the stream too, EARLY_PASSING_MS after it was typed
//   L14 (red first) the likeliest name's tails are asked, and leave the ticker the text IS its slots
//   L15 a newer likeliest name lets the older one's request and stream go, and the text's own ticker stays
//   L17 a text that goes on to no ticker (MS, MSF): the one it passed through never goes on the stream
//   L18 (red first) the push feed off, or its switch: a likely name asks no bars either
//   L19 (red first) a cold row the pointer has left answers late: the row under the pointer keeps the stream
//   L21 (red first) the likeliest name's quote is asked with it, at every timeframe and hour; for no other lane, and not switched off
// ...(2026-12-30) and the other tickers the text may be (`typedBeside`: BA, which BAC extends) share the likeliest one's connection:
//   L24 (red first) they go on the stream with it, on the same charts; what the next text rules out leaves, the rest stays as it is
//   L25 (red first) the text's own ticker is one of them: on at once, on every chart it is told for, and kept as long as it is told
//   L26 told beside a name that is on already, or beside another one: nothing new is asked
//   L27 (red first) the press: the name chosen stays, the others leave at once; another symbol prepared meanwhile changes nothing
//   L28 (red first) chosen before the text held: its chart waits for rows, so it goes on the stream at the press; one that paints asks itself
//   L29 (red first) a name told beside an older one becomes the likeliest: it is on already, and is there before the older one goes
//   L30 (red first) a text is typed: the row the pointer rested on gives its room to it where it takes both connections, and stays where one
//   L31 (red first) a text that is no ticker (QQ) lets go the ticker the letter before was (Q); one the text still is stays, told or not
//   L38 (red first) the charts go to a ticker in the press's own task, which asks no rows (`switchedTo`): whatever was asked for others leaves,
//       but for the row under the pointer
// ...and THE ROWS NEAR THE MOUSE (`rowsNear`):
//   L32 (red first) the row it came to and at most ROWS_BESIDE_MAX beside it, on every linked intraday chart, in that task; no bars
//   L33 (red first) the next row among them asks nothing more; one further on is asked, and only the ones left behind leave
//   L34 (red first) ROWS_SETS_MAX times in ROWS_SETS_MS; from there on they leave, nothing is asked, and the rest's own ask has the room
//   L35 (red first) the press keeps its row and lets the others go; while its chart waits for its rows the mouse asks nothing and takes
//       nothing back; once it has them it does again
//   L36 (red first) a text is typed: a ticker told alone goes on at once, and the rows leave with it; so do they told a guess; the mouse asks
//       nothing and takes nothing back until a press chose, or the text's names have gone
//   L37 CONTROL off hours, a daily chart, the switch off: nothing
//   L40 (red first) the charts go to a row in the press's own task: the rows beside it leave, and the mouse is heard at once; so it is once a
//       typed text's ticker was chosen
//   L42 (red first) the row just clicked stays on while the mouse goes on over the list
//   L41 CONTROL a row that takes both connections (a 1h chart in the extended hours beside another one): nothing before the rest
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createBarStore } from './index'
import { createPrefetch, EARLY_LIVE_MS, EARLY_LIVE_MAX_KEYS, EARLY_PASSING_MS, TAIL_AHEAD_MAX, EARLY_BESIDE_MAX, ROWS_BESIDE_MAX, ROWS_SETS_MAX, ROWS_SETS_MS } from './prefetch'
import { idbPutMonotonic } from '../../utils/barsIDB'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000           // Tue 10:02:20 ET, mid-session
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000  // Tue 21:00 ET: no session runs
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test'); localStorage.setItem('uct.barsHistory.enabled', '0')
  localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests()
})
// (the request lanes are the module's own: a read a test left unanswered keeps its place in the next one)
const servers = []
afterEach(async () => { for (const s of servers.splice(0)) await s.drain(); vi.useRealTimers(); for (const k of ['barspack.version', 'uct.barsHistory.enabled', LIVE_SOON_KEY]) localStorage.removeItem(k); __resetLiveSoonForTests() })

let nth = 0
const name = () => `L${String.fromCharCode(65 + Math.floor(nth / 26) % 26)}${String.fromCharCode(65 + nth++ % 26)}X`
function boot(o = {}) {
  const server = installFakeBarsServer()
  servers.push(server)
  // the pool's subscribe hands back an unsubscribe that takes the chart's word (`opened`)
  const stream = fakeStream(), plain = stream.subscribe
  stream.opened = []
  stream.subscribe = (sym, tf, cbs) => { const off = plain(sym, tf, cbs); return Object.assign(() => off(), { opened: () => stream.opened.push(`${sym}:${tf}`) }) }
  const candle = fakeCandle(), prices = fakePrices()
  const store = createBarStore({ stream, candle, prices, pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), ...o })
  const quotes = []
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: (s) => quotes.push(s), extended: () => false, visible: () => true })
  const on = () => ['1', '5', '15', '30', '60'].flatMap((tf) => names.filter((s) => stream.subsOf(`${s}:${tf}`).length).map((s) => `${s}:${tf}`)).sort()
  const names = []
  const nm = () => { const s = name(); names.push(s); return s }
  const asked = () => server.calls.filter((c) => c.url.startsWith('/api/bars/')).map((c) => `${c.q.sym}:${c.q.tf}`)
  const run = async (ms) => { for (let i = 0; i < ms; i += 10) { await vi.advanceTimersByTimeAsync(10); await server.flush(10) } }
  const frame = (sym, tf, t, c, final = false) => stream.emit(sym, tf, { sym, tf, rev: Date.now(), final, t_s: t, bar: { t: t * 1000, o: 1, h: 9, l: 1, c, v: 5, ...(final ? { final: true } : {}) } })
  return { server, stream, candle, prices, store, pf, on, nm, asked, run, frame, quotes }
}
const typed = { showExtended: false, lane: 'typed' }
const guess = { showExtended: false, lane: 'guess' }
const CUR = Math.floor(NOW / 300_000) * 300                    // the running 5m bucket (10:00)

describe('the chart about to open is on the live stream', () => {
  it('L1 (red first) on the key its switch reads, asked early, with no request and no entry of its own', async () => {
    const w = boot(), A = w.nm()
    w.pf.liveAhead(A.toLowerCase(), '5', typed); w.pf.liveAhead(A, '60', { ...typed, showExtended: true })
    expect(w.on()).toEqual([`${A}:5`, `${A}:60`])
    expect(w.stream.subsOf(`${A}:5`)[0]).toMatchObject({ early: true, soon: true, session: 'rth' })
    expect(w.stream.subsOf(`${A}:60`)[0]).toMatchObject({ early: true, session: 'eth' })
    await w.run(400)
    expect(w.asked()).toEqual([])
    expect(w.store.registry.has(w.pf.keyFor(A, '5', typed))).toBe(false)
    expect([w.candle.count(), w.prices.count()], 'the page\'s price sources are a chart\'s').toEqual([0, 0])
  })

  it('L2 (red first) a newer name lets the older one go; the row under the pointer is a second one', () => {
    const w = boot(), [A, B, C] = [w.nm(), w.nm(), w.nm()]
    w.pf.liveAhead(A, '5', typed); w.pf.liveAhead(A, '60', typed)
    w.pf.liveAhead(B, '5', typed); w.pf.liveAhead(B, '60', typed)
    expect(w.on()).toEqual([`${B}:5`, `${B}:60`])
    w.pf.liveAhead(C, '5', { showExtended: false, lane: 'hover' })
    expect(w.on()).toEqual([`${B}:5`, `${B}:60`, `${C}:5`].sort())
  })

  it('L30 (red first) a text is typed: the row the pointer rested on leaves where it takes both connections; its own ticker is not asked again', () => {
    const tell = (w, s, tfs, lane, showExtended) => { for (const tf of tfs) w.pf.liveAhead(s, tf, { showExtended, lane }) }
    const both = (s) => [`${s}:5`, `${s}:60`]
    for (const lane of ['typed', 'guess']) {
      const w = boot(), [ROW, T] = [w.nm(), w.nm()], asked = [], plain = w.stream.subscribe
      w.stream.subscribe = (sym, tf, cbs) => { asked.push(sym); return plain(sym, tf, cbs) }
      tell(w, ROW, ['5', '60'], 'hover', true); tell(w, T, ['5', '60'], lane, true)
      expect(w.on(), lane).toEqual(both(T))
      tell(w, ROW, ['5', '60'], 'hover', true); asked.length = 0
      tell(w, ROW, ['5', '60'], lane, true)
      expect([w.on().filter((k) => k.startsWith(ROW)), asked], `${lane}: the very ticker of that row`).toEqual([both(ROW), []])
      // one connection is enough: the regular session, or no 1h chart beside another one
      for (const [tfs, ext] of [[['5', '60'], false], [['5', '15'], true], [['60'], true]]) {
        const v = boot(), [R, S] = [w.nm(), w.nm()], on = (s) => tfs.filter((tf) => v.stream.subsOf(`${s}:${tf}`).length)
        tell(v, R, tfs, 'hover', ext); tell(v, S, tfs, lane, ext)
        expect([on(R), on(S)], `${lane}: ${tfs} ${ext ? 'extended' : 'regular'}`).toEqual([tfs, tfs])
      }
    }
  })

  it('L3 a name nobody opens goes EARLY_LIVE_MS after it was last told; told again, it stays', async () => {
    const w = boot(), A = w.nm()
    w.pf.liveAhead(A, '5', typed); await w.run(EARLY_LIVE_MS - 100)
    w.pf.liveAhead(A, '5', typed); await w.run(EARLY_LIVE_MS - 100)
    expect(w.on()).toEqual([`${A}:5`])
    expect(w.stream.subsOf(`${A}:5`).length, 'told twice, asked once').toBe(1)
    await w.run(200)
    expect(w.on()).toEqual([])
  })

  it('L4 CONTROL off hours, a daily chart, a dated view, no name: nothing; and a bound on one name\'s charts', () => {
    const w = boot(), A = w.nm()
    w.pf.liveAhead(A, 'D', typed); w.pf.liveAhead('', '5', typed); w.pf.liveAhead(null, '5'); w.pf.liveAhead(A, null)
    w.pf.tailAhead(A, '5', { ...typed, viewWindow: { to: 1_790_000_000 } })
    expect(w.on()).toEqual([])
    for (const tf of ['1', '5', '15', '30', '60']) w.pf.liveAhead(A, tf, typed)
    expect(w.on().length).toBe(EARLY_LIVE_MAX_KEYS)
    vi.setSystemTime(NIGHT)
    const n = boot(), B = n.nm()
    n.pf.liveAhead(B, '5', { ...typed, showExtended: true })
    expect(n.on()).toEqual([])
  })

  it('L5 (red first) whatever a lane asks the tail of is on the stream too: a ticker never seen, a copy that needs no tail', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    w.pf.tailAhead(A, '5', typed)
    expect(w.on()).toEqual([`${A}:5`])
    await idbPutMonotonic(B, '1', intradayRows(1, Math.floor(NOW / 1000) - 60))
    await expect(w.pf.tailAhead(B, '1', typed)).resolves.toBe(false)
    expect(w.on()).toEqual([`${B}:1`])
    const c = w.nm()
    w.pf.tailAhead(c, '5', { showExtended: false })            // no lane: nobody is about to open it
    expect(w.on()).toEqual([`${B}:1`])
  })

  it('L6 (red first) the row the pointer rests on, never one it only crossed; a row pressed: at the press', async () => {
    const w = boot(), [A, B, C, P] = [w.nm(), w.nm(), w.nm(), w.nm()]
    for (const s of [A, B, C]) { for (const tf of ['5', '60']) w.pf.prefetchBarOnIntent(s, tf); await w.run(30) }
    const ever = new Set()
    for (let i = 0; i < 20; i++) { await w.run(10); w.on().forEach((k) => ever.add(k)) }
    expect([...ever].sort(), 'a row only crossed went on the stream').toEqual([`${C}:5`, `${C}:60`])
    w.pf.prefetchBarOnIntent(A, '5'); await w.run(20)          // crossed on the way, its wait still running
    w.pf.prefetchBarOnIntent(P, '5'); await w.run(40)
    w.pf.prefetchBarOnIntent(P, '5', { delay: 0 }); await w.run(10)
    expect(w.on()).toEqual([`${P}:5`])
    await w.run(200)
    expect(w.on()).toEqual([`${P}:5`])
  })
})

describe('the chart opens', () => {
  it('L7 (red first) it takes the same subscription over, and only then the page\'s price sources', async () => {
    const w = boot(), A = w.nm(), key = w.pf.keyFor(A, '5', typed)
    w.pf.liveAhead(A, '5', typed)
    w.frame(A, '5', CUR, 4)                                    // nothing holds the ticker yet: kept for its chart
    const off = w.store.subscribe(key, () => {}, { session: 'rth' })
    expect(w.stream.subsOf(`${A}:5`).length).toBe(1)
    expect(w.stream.opened).toEqual([`${A}:5`])
    expect([w.candle.count(), w.prices.count()]).toEqual([1, 1])
    await w.run(50); await w.server.drain(); await w.run(20)
    expect(w.store.peek(key).bars.length, 'NON-VACUITY: its answer is in').toBeGreaterThan(3)
    expect(w.store.peek(key).developing?.t, 'the running candle came with it').toBe(CUR)
    w.frame(A, '5', CUR, 5)
    expect(w.store.peek(key).developing).toMatchObject({ t: CUR, c: 5, src: 'push' })
    const off2 = w.store.subscribe(key, () => {}, { session: 'rth' })
    w.pf.liveAhead(A, '5', typed)
    expect([w.stream.opened.length, w.stream.subsOf(`${A}:5`).length, w.candle.count()], 'opened once').toEqual([1, 1, 1])
    off(); off2()
  })

  it('L8 the name is let go after its chart opened: the chart\'s stream lives on, and goes with the chart', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()], key = w.pf.keyFor(A, '5', typed)
    w.pf.liveAhead(A, '5', typed)
    const off = w.store.subscribe(key, () => {}, { session: 'rth' })
    w.pf.liveAhead(B, '5', typed)
    expect(w.on()).toEqual([`${A}:5`, `${B}:5`].sort())
    await w.run(EARLY_LIVE_MS + 100)
    expect(w.on()).toEqual([`${A}:5`])
    off(); await w.run(1000)
    expect(w.on()).toEqual([])
    expect([w.candle.count(), w.prices.count()]).toEqual([0, 0])
  })

  it('L9 its copy left the store meanwhile: a candle alone never becomes a chart, and the chart that opens starts like any other', async () => {
    const w = boot(), A = w.nm(), key = w.pf.keyFor(A, '5', typed)
    const before = w.store.subscribe(key, () => {}, { session: 'rth' }); await w.run(50); await w.server.drain(); await w.run(50); before()
    const real = w.store.registry.peek
    const rows = real(key)?.bars?.length
    expect(rows, 'NON-VACUITY: held').toBeGreaterThan(3)
    vi.setSystemTime(NOW + 300_000)                            // a bar later: the copy is behind, and its tail is asked
    w.pf.tailAhead(A, '5', typed); await w.run(50); await w.server.drain(); await w.run(50)
    w.frame(A, '5', CUR + 300, 6)
    expect(real(key).developing, 'NON-VACUITY: answered, its frames land').toMatchObject({ t: CUR + 300, c: 6 })
    let gone = true
    w.store.registry.peek = (k) => (gone && k === key ? undefined : real(k))
    await w.run(10)                                            // (a frame of its own: the store drops one no newer than the last)
    w.frame(A, '5', CUR + 300, 7)
    expect(real(key).developing.c).toBe(6)
    const off = w.store.subscribe(key, () => {}, { session: 'rth' })   // it opens while the copy is away
    gone = false
    vi.setSystemTime(NOW + 600_000)
    w.frame(A, '5', CUR + 600, 8)
    expect(real(key).developing?.t, 'a later candle waits for the answer').toBe(CUR + 300)
    await w.run(50); await w.server.drain(); await w.run(50)
    expect(real(key).developing?.t, 'and lands with it').toBe(CUR + 600)
    w.frame(A, '5', CUR + 600, 9)
    expect(real(key).developing).toMatchObject({ t: CUR + 600, c: 9, src: 'push' })
    off(); w.store.registry.peek = real
  })

  it('L10 the push feed off, or its switch: nothing', () => {
    const a = boot({ pushEnabled: () => false }), A = a.nm()
    a.pf.liveAhead(A, '5', typed)
    expect(a.on()).toEqual([])
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const b = boot(), B = b.nm()
    b.pf.liveAhead(B, '5', typed); b.pf.tailAhead(B, '5', typed)
    expect(b.on()).toEqual([])
  })

  it('L16 a copy the store holds stays held while its name is on the stream ahead, and no longer', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()], key = w.pf.keyFor(A, '5', typed)
    const before = w.store.subscribe(key, () => {}, { session: 'rth' }); await w.run(50); await w.server.drain(); await w.run(50); before(); await w.run(50)
    const held = () => w.store.registry.stats().held
    const free = held()
    w.pf.liveAhead(A, '5', typed)
    expect(held() - free, 'its rows are not the next to go').toBe(w.store.peek(key).depth)
    w.pf.liveAhead(B, '5', typed)
    expect(held()).toBe(free)
  })

  it('L20 (red first) the chart closes while its name is still told: a candle alone is no chart, and one that comes back waits for its answer', async () => {
    const w = boot(), A = w.nm(), key = w.pf.keyFor(A, '5', typed)
    w.pf.liveAhead(A, '5', typed)
    const open = () => w.store.subscribe(key, () => {}, { session: 'rth' })
    const off = open(); await w.run(50); await w.server.drain(); await w.run(50)
    w.frame(A, '5', CUR, 5)
    off()
    expect(w.on(), 'NON-VACUITY: its name is still told').toEqual([`${A}:5`])
    const real = w.store.registry.peek
    w.store.registry.peek = (k) => (k === key ? undefined : real(k))   // a page over its bar budget lets the copy go
    w.frame(A, '5', CUR, 6)
    w.store.registry.peek = real
    expect(real(key).developing.c).toBe(5)
    for (const s of w.stream.subsOf(`${A}:5`)) s.onReconnect?.(null)
    vi.setSystemTime(NOW + 300_000)
    w.frame(A, '5', CUR + 300, 8)
    expect(real(key).developing.t, 'not on screen: a candle that does not follow waits').toBe(CUR)
    const back = open()
    w.frame(A, '5', CUR + 300, 9)
    expect(real(key).developing.t, 'its own answer first').toBe(CUR)
    await w.run(50); await w.server.drain(); await w.run(50)
    expect(real(key).developing.t).toBe(CUR + 300)
    back()
  })

  it('L22 (red first) a chart on screen goes on in another session while its name is told: what lands on screen lands at once, as it always did', async () => {
    for (const how of ['the Extended hours press', 'the extended one of two charts closes', 'CONTROL its name is not told']) {
      const w = boot(), A = w.nm(), key = w.pf.keyFor(A, '5', typed)
      const off = w.store.subscribe(key, () => {}, { session: 'rth' })
      const other = how.includes('closes') ? w.store.subscribe(key, () => {}, { session: 'eth' }) : null
      await w.run(50); await w.server.drain(); await w.run(50)
      if (!how.startsWith('CONTROL')) w.pf.liveAhead(A, '5', typed)
      w.frame(A, '5', CUR, 5)
      expect(w.store.peek(key).developing.t, 'NON-VACUITY: on screen, its answer in').toBe(CUR)
      if (other) other(); else off.retune({ session: 'eth' })
      for (const s of w.stream.subsOf(`${A}:5`)) s.onReconnect?.(null)     // ...and its stream starts again, across a roll
      vi.setSystemTime(NOW + 300_000)
      w.frame(A, '5', CUR + 300, 8)
      expect(w.store.peek(key).developing.t, how).toBe(CUR + 300)
      off()
      vi.setSystemTime(NOW)
    }
  })

  it('L23 (red first) a chart asks a second time ~1 s after the first, whenever its stream opened: before the press, before its first answer, after it', async () => {
    /** When the chart asked (ms after it opened: the start of the 10 ms step), each answer `lat` ms later; `opens`: when its stream does
     *  (null: before the press). */
    const asked = async ({ told, opens = null, closes = Infinity, back = Infinity, lat = 0 }) => {
      const w = boot(), A = w.nm(), key = w.pf.keyFor(A, '5', typed), at = [], sent = new Map()
      const open = () => { for (const s of w.stream.subsOf(`${A}:5`)) s.onReconnect?.(null) }
      if (told) w.pf.liveAhead(A, '5', typed)
      if (opens == null) open()
      await w.run(50)
      expect(w.asked(), 'NON-VACUITY: nothing asked before the press').toEqual([])
      let off = w.store.subscribe(key, () => {}, { session: 'rth' }), n = 0
      for (let ms = 0; ms < 4000; ms += 10) {
        if (ms === opens) open()
        if (ms === closes) { off(); off = null }
        if (ms === back) off = w.store.subscribe(key, () => {}, { session: 'rth' })
        await w.run(10)
        for (const c of w.server.open()) { if (!sent.has(c)) sent.set(c, ms); if (ms - sent.get(c) >= lat) c.respond() }
        for (; n < w.asked().length; n++) at.push(ms)
      }
      off?.()
      return at
    }
    const today = await asked({ told: false, opens: 100 })
    expect([today.length, today[0] < 50, today[1] >= 990 && today[1] <= 1100], 'NON-VACUITY: a chart whose stream opens after the press').toEqual([2, true, true])
    const early = await asked({ told: true })
    expect([early.length, early[0] < 50, early[1] >= 990 && early[1] <= 1100], `its stream open before the press: ${early}`).toEqual([2, true, true])
    expect((await asked({ told: true, opens: 100 })).length, 'asked early, open only after the press: twice, not three times').toBe(2)
    expect((await asked({ told: true, closes: 500 })).length, 'closed again before its second ask').toBe(1)
    const slow = await asked({ told: false, opens: 100, lat: 200 })
    expect([slow.length, slow[1] >= 990 && slow[1] <= 1100], `(red first) its stream opens while its first answer is on its way: ${slow}`).toEqual([2, true])
    const back = await asked({ told: true, closes: 500, back: 1500 })
    expect(back.filter((ms) => ms >= 2490 && ms <= 2600).length, `one that comes back asks twice too: ${back}`).toBe(1)
  })

  it('L11 the store\'s end takes its subscriptions along', () => {
    const w = boot(), A = w.nm()
    w.pf.liveAhead(A, '5', typed)
    w.store.dispose()
    expect(w.on()).toEqual([])
  })
})

describe('the tickers a typed text may be', () => {
  const tell = (w, likely, others, tfs = ['5', '60']) => { w.pf.typedBeside?.(likely, others); for (const tf of tfs) w.pf.tailAhead(likely, tf, guess) }
  const is = (w, s, tfs = ['5', '60']) => { for (const tf of tfs) w.pf.tailAhead(s, tf, typed) }
  const both = (...names) => names.flatMap((s) => [`${s}:5`, `${s}:60`]).sort()
  /** every subscription the stream ever got, in order, with the time it came */
  const told = (w) => { const all = [], plain = w.stream.subscribe; w.stream.subscribe = (sym, tf, cbs) => { all.push(`${sym}:${tf}`); return plain(sym, tf, cbs) }; return all }

  it('L24 (red first) they go on the stream with the likeliest one; the next text rules some out, and the rest stays as it is', async () => {
    const w = boot(), [BAC, BA, BABA, BAX, BAM, MORE] = Array.from({ length: 6 }, () => w.nm())
    const all = told(w)
    tell(w, BAC, [BA.toLowerCase(), BABA, BA, BAC, BAX, BAM, MORE])   // (at most EARLY_BESIDE_MAX, each once, never itself)
    expect(w.on(), 'in the very task the likeliest one is told').toEqual(both(BAC, BA, BABA, BAX, BAM))
    expect(EARLY_BESIDE_MAX).toBe(4)
    expect(w.server.calls.filter((c) => c.url.startsWith('/api/bars/') && [BA, BABA].includes(c.q.sym)), 'the stream alone').toEqual([])
    await w.run(200)
    tell(w, BABA, [])                                           // the next letter: BABA, and nothing else
    expect(w.on()).toEqual(both(BABA))
    await w.run(EARLY_LIVE_MS - 100)
    expect(w.on(), 'told again, its time starts again').toEqual(both(BABA))
    await w.run(200)
    expect(w.on()).toEqual([])
    expect(all.sort(), 'asked once each').toEqual(both(BAC, BA, BABA, BAX, BAM))
  })

  it('L25 (red first) the text\'s own ticker is one of them: on at once, on every chart it is told for, and kept while it is told', async () => {
    const w = boot(), [BAC, BA, NEXT] = [w.nm(), w.nm(), w.nm()]
    const all = told(w)
    tell(w, BAC, [BA]); is(w, BA)
    expect(w.on()).toEqual(both(BAC, BA))
    is(w, BA, ['15'])                                           // a linked chart only the ticker itself was told for
    expect(w.on()).toEqual([...both(BAC, BA), `${BA}:15`].sort())
    await w.run(EARLY_LIVE_MS - 100); tell(w, BAC, [BA]); await w.run(200)   // the same text told again (the server's answer to the search)
    expect(w.on(), 'told again, their time starts again').toEqual([...both(BAC, BA), `${BA}:15`].sort())
    await w.run(EARLY_LIVE_MS - 300); is(w, BA, ['5']); await w.run(200)
    expect(w.on(), 'the likelier one was not told again').toEqual([...both(BA), `${BA}:15`].sort())
    expect(all.length, 'asked once each').toBe(5)
    tell(w, NEXT, [])
    expect(w.on(), 'the next text').toEqual(both(NEXT))
  })

  it('L26 told beside a name that is on already, or beside another one: nothing new is asked', async () => {
    const w = boot(), [META, MET, OTHER, LATE] = [w.nm(), w.nm(), w.nm(), w.nm()]
    tell(w, META, [])
    tell(w, META, [MET]); is(w, MET)                            // (its connection is open: MET would take one of its own)
    expect(w.on()).toEqual(both(META))
    await w.run(EARLY_PASSING_MS + 20)
    expect(w.on(), 'the text held: as any ticker typed through').toEqual(both(META, MET))
    w.pf.typedBeside?.(META, [LATE]); for (const tf of ['5', '60']) w.pf.tailAhead(OTHER, tf, guess)
    expect(w.on().filter((k) => !k.startsWith(MET)), 'names told for another one').toEqual(both(OTHER))
    w.pf.typedBeside?.(null)
    expect(() => w.pf.typedBeside?.(OTHER)).not.toThrow()
  })

  it('L27 (red first) the press: the name chosen stays and the others leave at once, however its chart opens', async () => {
    for (const how of ['at once', 'after its rows']) {
      const w = boot(), [BAC, BA, BABA, LEG] = [w.nm(), w.nm(), w.nm(), w.nm()]
      const press = (s) => { if (how === 'at once') w.pf.pinForSwitch(s, '5', { showExtended: false }); else w.pf.prepareForDisplay(s, '5', { showExtended: false }).catch(() => {}) }
      tell(w, BAC, [BA, BABA]); is(w, BA)
      await w.run(50)
      press(LEG)
      expect(w.on(), `${how}: a symbol the text is not`).toEqual(both(BAC, BA, BABA))
      press(BA)
      expect(w.on(), how).toEqual(both(BA))
    }
  })

  it('L28 (red first) chosen before the text held: at the press when its chart waits for rows; one that paints at once asks by itself', async () => {
    const w = boot(), [META, MET, AAPL, AAP] = [w.nm(), w.nm(), w.nm(), w.nm()]
    tell(w, META, []); is(w, MET)
    await w.run(40)
    expect(w.on(), 'NON-VACUITY: still waiting').toEqual(both(META))
    w.pf.prepareForDisplay(MET, '5', { showExtended: false }).catch(() => {})
    expect(w.on(), 'on every chart it was told for').toEqual(both(MET))
    tell(w, AAPL, []); is(w, AAP)
    await w.run(40)
    w.pf.pinForSwitch(AAP, '5', { showExtended: false })
    expect(w.on().filter((k) => k.startsWith(AAP)), 'in front of its own paint').toEqual([])
    expect(w.on().filter((k) => k.startsWith(AAPL))).toEqual([])
    await w.run(EARLY_PASSING_MS)
    expect(w.on().filter((k) => k.startsWith(AAP) && !k.startsWith(AAPL)), 'its text held').toEqual(both(AAP))
  })

  it('L31 (red first) the ticker an earlier text was leaves with the next text; the one the text still is stays', async () => {
    const w = boot(), [Q, QQQ, QQQM, DI, DIS, DIA, ONE] = [w.nm(), w.nm(), w.nm(), w.nm(), w.nm(), w.nm(), w.nm()]
    is(w, Q)                                                    // "Q", a ticker
    expect(w.on()).toEqual(both(Q))
    tell(w, QQQ, [QQQM])                                        // "QQ", none
    expect(w.on(), 'in the very task the next text is told').toEqual(both(QQQ, QQQM))
    const v = boot()
    const on = () => [DI, DIS, DIA, ONE].flatMap((s) => ['5', '60'].filter((tf) => v.stream.subsOf(`${s}:${tf}`).length).map((tf) => `${s}:${tf}`)).sort()
    is(v, DI); tell(v, DIS, [DI, DIA])                          // "DI", a ticker, told before its likelier one (another task of the same letter)
    expect(on()).toEqual(both(DI, DIS, DIA))
    v.pf.typedBeside?.(null); v.pf.liveAhead(ONE, '5', guess)   // a likeliest name told alone: nobody says what the text is
    expect(on(), 'the text\'s own ticker stays').toEqual([...both(DI), `${ONE}:5`].sort())
    vi.setSystemTime(NIGHT); tell(v, DIS, [DIA])
    expect(on(), 'no session runs: it leaves all the same').toEqual([])
    vi.setSystemTime(NOW)
    const u = boot(), pairs = () => ['5', '15', '60'].filter((tf) => u.stream.subsOf(`${DIA}:${tf}`).length)
    is(u, DIA, ['15']); tell(u, DIA, [DIS])                     // the likeliest one is the text itself: every chart it was told for keeps it
    expect(pairs()).toEqual(['5', '15', '60'])
  })

  it('L38 (red first) the charts go to a ticker in the press\'s own task: whatever was asked for another one leaves at once', async () => {
    const w = boot(), [BAC, BA, BABA, ROW, OLD, X] = [w.nm(), w.nm(), w.nm(), w.nm(), w.nm(), w.nm()]
    const row = (s) => { for (const tf of ['5', '60']) w.pf.liveAhead(s, tf, { showExtended: false, lane: 'hover' }) }
    tell(w, BAC, [BA, BABA]); row(ROW)
    w.pf.tfsAhead(OLD, ['5', '15'], { showExtended: false })    // (the timeframe buttons of the ticker on show)
    row(ROW)
    expect(w.on(), 'NON-VACUITY').toEqual(both(BAC, BA, BABA, ROW))
    w.pf.switchedTo(BA.toLowerCase())
    expect(w.on(), 'the row under the pointer stays').toEqual(both(BA, ROW))
    row(ROW); w.pf.switchedTo(ROW)
    expect(w.on(), 'a row').toEqual(both(ROW))
    tell(w, BAC, []); is(w, X); await w.run(40)                 // X, typed on the way to BAC, waits for its text to hold
    w.pf.switchedTo(OLD); await w.run(EARLY_PASSING_MS)
    expect(w.on(), 'neither was chosen: X never goes').toEqual(both(ROW))
    tell(w, BAC, []); is(w, X); await w.run(40)
    w.pf.switchedTo(X); await w.run(EARLY_PASSING_MS)
    expect(w.on(), 'it is the one chosen: it goes as soon as it would have').toEqual(both(ROW, X))
    expect(() => { w.pf.switchedTo(null); w.pf.switchedTo('') }).not.toThrow()
    expect(w.on(), 'no ticker: nothing changes').toEqual(both(ROW, X))
    is(w, OLD); expect(w.on(), 'a ticker told alone').toEqual(both(OLD, ROW))
    w.pf.switchedTo(BA)
    expect(w.on(), 'leaves too').toEqual(both(ROW))
    w.pf.tfsAhead(BA, ['5', '15'], { showExtended: false }); expect(w.on(), 'the timeframe buttons').toEqual([`${BA}:15`, `${BA}:5`])
    w.pf.switchedTo(X)
    expect(w.on(), 'and what was asked for them').toEqual([])
  })

  it('L29 (red first) a name told beside an older one becomes the likeliest: it stays on, and nothing is let go before what stays is told', async () => {
    const w = boot(), [VRT, VRTX, VRSK, NEXT] = [w.nm(), w.nm(), w.nm(), w.nm()]
    const order = [], plain = w.stream.subscribe
    w.stream.subscribe = (sym, tf, cbs) => { order.push(`+${sym}:${tf}`); const off = plain(sym, tf, cbs); return Object.assign(() => { order.push(`-${sym}:${tf}`); off() }, { opened: off.opened }) }
    tell(w, VRT, [VRTX, VRSK])                                  // "VR"
    tell(w, VRT, [VRTX]); is(w, VRT)                            // "VRT": the ticker itself, and VRTX may still come
    expect(w.on()).toEqual(both(VRT, VRTX))
    order.length = 0
    tell(w, VRTX, []); is(w, VRTX)                              // "VRTX"
    expect(w.on()).toEqual(both(VRTX))
    expect(order).toEqual([`-${VRT}:5`, `-${VRT}:60`])
    order.length = 0
    tell(w, NEXT, [])
    expect(order.slice(0, 3), 'the new one first').toEqual([`+${NEXT}:5`, `-${VRTX}:5`, `-${VRTX}:60`])
    vi.setSystemTime(NIGHT); tell(w, VRT, [])
    expect(w.on(), 'no session runs: the older one leaves all the same').toEqual([])
  })
})

describe('the rows near the mouse', () => {
  const near = (w, sym, names, tfs = ['5', '60']) => w.pf.rowsNear(sym, names, tfs, { showExtended: false })
  const pairs = (...syms) => syms.flatMap((s) => [`${s}:5`, `${s}:60`]).sort()

  it('L32 (red first) the row it came to and the ones beside it go on the stream in that task, on every linked chart; no bars', () => {
    const w = boot(), [A, B, C, D, E, F] = Array.from({ length: 6 }, () => w.nm())
    near(w, A.toLowerCase(), [B, C, A, B, D, E, F], ['5', '60', 'D'])
    expect(ROWS_BESIDE_MAX).toBe(4)
    expect(w.on()).toEqual(pairs(A, B, C, D, E))
    expect(w.asked(), 'no bars').toEqual([])
  })

  it('L33 (red first) the next row among them asks nothing more; one further on is asked, and the ones left behind leave', () => {
    const w = boot(), R = Array.from({ length: 9 }, () => w.nm()), order = [], plain = w.stream.subscribe
    w.stream.subscribe = (sym, tf, cbs) => { order.push(`+${sym}`); const off = plain(sym, tf, cbs); return () => { order.push(`-${sym}`); off() } }
    near(w, R[2], [R[3], R[1], R[4], R[0]]); order.length = 0
    near(w, R[3], [R[4], R[2], R[5], R[1]])
    expect(w.on(), 'the one that joined them waits for a connection of its own').toEqual(pairs(R[1], R[2], R[3], R[4]))
    expect(order.filter((x) => x.startsWith('+')), 'nothing asked').toEqual([])
    order.length = 0
    near(w, R[6], [R[7], R[5], R[8], R[4]])
    expect(w.on()).toEqual(pairs(R[4], R[5], R[6], R[7], R[8]))
    expect(order.filter((x) => x.startsWith('-')).sort(), 'one still beside it is never let go').toEqual([R[1], R[1], R[2], R[2], R[3], R[3]].map((x) => `-${x}`).sort())
    expect(order.indexOf(`+${R[8]}`), 'the row and those beside it are told first').toBeLessThan(order.findIndex((x) => x.startsWith('-')))
  })

  it('L34 (red first) a mouse drawn down a list: ROWS_SETS_MAX times, then nothing before its rest, whose ask has the room', async () => {
    const w = boot(), R = Array.from({ length: 12 }, () => w.nm())
    for (let i = 0; i < ROWS_SETS_MAX; i++) { near(w, R[i * 3], [R[i * 3 + 1]]); await w.run(50) }
    expect(w.on()).toEqual(pairs(R[3], R[4]))
    near(w, R[8], [R[9]])
    expect(w.on(), 'they leave, and nothing is asked').toEqual([])
    w.pf.liveAhead(R[8], '5', { showExtended: false, lane: 'hover' })
    expect(w.on(), 'the rest').toEqual([`${R[8]}:5`])
    await w.run(ROWS_SETS_MS)
    near(w, R[10], [R[11]])
    expect(w.on(), 'two seconds on').toEqual(pairs(R[10], R[11]))
  })

  it('L35 (red first) the press keeps its row and lets the others go; until its chart has its rows the mouse asks nothing and takes nothing back', async () => {
    const w = boot(), [A, B, C, D] = [w.nm(), w.nm(), w.nm(), w.nm()]
    near(w, A, [B])
    const ctl = new AbortController(), shown = w.pf.prepareForDisplay(A, '5', { showExtended: false, signal: ctl.signal }).catch(() => {})
    expect(w.on(), 'B leaves').toEqual(pairs(A))
    await w.run(400)
    near(w, C, [D])
    expect(w.on(), 'A waits for its rows').toEqual(pairs(A))
    ctl.abort(); await w.run(50); await shown
    near(w, C, [D])
    expect(w.on(), 'its switch is over').toEqual(pairs(C, D))
  })

  it('L40 (red first) the charts go to a row in the press\'s own task: the rows beside it leave; the mouse is heard again, as after a text\'s ticker was chosen', () => {
    const w = boot(), [A, B, C, D, E, F] = Array.from({ length: 6 }, () => w.nm())
    near(w, A, [B, C])
    w.pf.switchedTo(B)
    expect(w.on()).toEqual(pairs(B))
    for (const tf of ['5', '60']) w.pf.liveAhead(F, tf, typed)
    near(w, D, [E])
    expect(w.on(), 'a text is typed').toEqual(pairs(F))
    w.pf.switchedTo(F)
    expect(w.on()).toEqual(pairs(F))
    near(w, D, [E])
    expect(w.on(), 'its charts have it').toEqual(pairs(D, E))
  })

  it('L42 (red first) the row just clicked stays while the mouse goes on over the list, its chart may wait for its bars; one it only rested on leaves', () => {
    const w = boot(), [A, B, C, D, E] = Array.from({ length: 5 }, () => w.nm())
    const rest = (s) => { for (const tf of ['5', '60']) w.pf.liveAhead(s, tf, { showExtended: false, lane: 'hover' }) }
    near(w, A, [B]); rest(A)
    w.pf.switchedTo(A.toLowerCase())                            // clicked
    expect(w.on()).toEqual(pairs(A))
    near(w, C, [D])
    expect(w.on(), 'the mouse goes on').toEqual(pairs(A, C, D))
    rest(C)                                                     // ...and rests there: the pointer's one row is that one now
    expect(w.on()).toEqual(pairs(C, D))
    near(w, D, [E])
    expect(w.on(), 'rested on and left').toEqual(pairs(D))
  })
  it('L41 CONTROL a row that takes both connections asks nothing before the rest, and a text\'s names keep their place', () => {
    const w = boot(), [A, B, T] = [w.nm(), w.nm(), w.nm()]
    const go = (s, tfs, showExtended) => w.pf.rowsNear(s, [B], tfs, { showExtended })
    go(A, ['5', '60'], true); go(A, ['D', '1', '60'], true)
    expect(w.on()).toEqual([])
    for (const [tfs, ext, on] of [[['5', '15'], true, ['5', '15']], [['60', 'D'], true, ['60']], [['5', '60'], false, ['5', '60']]]) {
      const v = boot(), C = w.nm(), D = w.nm()
      v.pf.rowsNear(C, [D], tfs, { showExtended: ext })
      expect([C, D].map((s) => on.filter((tf) => v.stream.subsOf(`${s}:${tf}`).length)), `${tfs} ${ext ? 'extended' : 'regular'}: one connection`).toEqual([on, on])
    }
    for (const tf of ['5', '60']) w.pf.liveAhead(T, tf, { showExtended: true, lane: 'typed' })
    go(A, ['5', '60'], true)
    expect(w.on()).toEqual(pairs(T))
  })

  it('L36 (red first) a text is typed: the rows leave with it, a ticker told alone goes on at once, and the mouse leaves the text\'s names alone', async () => {
    const w = boot(), [A, B, F, FA, FAS] = Array.from({ length: 5 }, () => w.nm())
    const tell = (sym, others) => { w.pf.typedBeside(sym, others); for (const tf of ['5', '60']) w.pf.liveAhead(sym, tf, { showExtended: false, lane: 'guess' }) }
    near(w, A, [B])
    for (const tf of ['5', '60']) w.pf.liveAhead(F, tf, typed)
    expect(w.on(), 'one letter, a ticker, told alone').toEqual(pairs(F))
    near(w, A, [B])
    expect(w.on(), 'the mouse, over a letter').toEqual(pairs(F))
    tell(FA, [FAS]); near(w, A, [B])
    expect(w.on(), 'and over a guess').toEqual(pairs(FA, FAS))
    const ctl = new AbortController(), shown = w.pf.prepareForDisplay(FA, '5', { showExtended: false, signal: ctl.signal }).catch(() => {})
    ctl.abort(); await w.run(50); await shown
    near(w, A, [B])
    expect(w.on(), 'a press chose').toEqual(pairs(A, B))
    tell(FA, [FAS])
    expect(w.on(), 'told a guess').toEqual(pairs(FA, FAS))
    await w.run(EARLY_LIVE_MS + 50)
    near(w, B, [A])
    expect(w.on(), 'a text nobody finished').toEqual(pairs(A, B))
    near(w, F, [])
    expect(w.on(), '...and the mouse goes on').toEqual(pairs(F))
  })

  it('L37 CONTROL off hours, a daily chart, the switch off: nothing', () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    near(w, A, [B], ['D', 'W'])
    vi.setSystemTime(NIGHT); near(w, A, [B]); vi.setSystemTime(NOW)
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    near(w, B, [A])
    expect(w.on()).toEqual([])
  })
})

describe('a ticker typed through others', () => {
  /** a copy of `sym` on the device that ends `ago` seconds back, with a closed bucket missing since: its tail is asked */
  const behind = (sym, tf, ago = 1200) => idbPutMonotonic(sym, tf, intradayRows(Number(tf), Math.floor(Date.now() / 1000) - ago))

  it('L12 (red first) the likeliest name stays on the stream; the tickers passed through never go on it', async () => {
    const w = boot(), [AA, AAP, AAPL] = [w.nm(), w.nm(), w.nm()]
    const ever = new Map()                                     // pair -> how many subscriptions it ever had
    const plain = w.stream.subscribe
    w.stream.subscribe = (sym, tf, cbs) => { ever.set(`${sym}:${tf}`, (ever.get(`${sym}:${tf}`) || 0) + 1); return plain(sym, tf, cbs) }
    for (const s of [AA, AAP]) {
      for (const tf of ['5', '60']) w.pf.tailAhead(AAPL, tf, guess)      // the text's likeliest name, with the key...
      for (const tf of ['5', '60']) w.pf.tailAhead(s, tf, typed)         // ...and the ticker it spells
      await w.run(EARLY_PASSING_MS - 40)
      for (const tf of ['5', '60']) w.pf.tailAhead(s, tf, typed)         // (told again by the 40 ms lane)
      expect(w.on()).toEqual([`${AAPL}:5`, `${AAPL}:60`])
    }
    for (const tf of ['5', '60']) { w.pf.tailAhead(AAPL, tf, guess); w.pf.tailAhead(AAPL, tf, typed) }   // the text IS it now
    await w.run(400)
    expect(w.on()).toEqual([`${AAPL}:5`, `${AAPL}:60`])
    expect([...ever]).toEqual([[`${AAPL}:5`, 1], [`${AAPL}:60`, 1]])
  })

  it('L13 the text rests on one of them: it goes on the stream too, on every chart that was told', async () => {
    const w = boot(), [MS, MSFT, NV] = [w.nm(), w.nm(), w.nm()]
    for (const tf of ['5', '60']) w.pf.tailAhead(MSFT, tf, guess)
    for (const tf of ['5', '60']) w.pf.tailAhead(MS, tf, typed)
    await w.run(EARLY_PASSING_MS - 20)
    expect(w.on()).toEqual([`${MSFT}:5`, `${MSFT}:60`].sort())
    await w.run(40)
    expect(w.on()).toEqual([`${MS}:5`, `${MS}:60`, `${MSFT}:5`, `${MSFT}:60`].sort())
    w.pf.tailAhead(NV, '5', guess); w.pf.tailAhead(NV, '5', typed)
    expect(w.on(), 'a new name typed').toEqual([`${NV}:5`])
  })

  it('L17 a text that goes on to no ticker: the one it passed through never goes on the stream', async () => {
    const w = boot(), [MS, MSFT] = [w.nm(), w.nm()]
    w.pf.tailAhead(MSFT, '5', guess); w.pf.tailAhead(MS, '5', typed)
    await w.run(EARLY_PASSING_MS - 60)
    w.pf.tailAhead(MSFT, '5', guess)                           // "MSF": no ticker, so only its likeliest name is told
    const ever = new Set()
    for (let i = 0; i < 40; i++) { await w.run(10); w.on().forEach((k) => ever.add(k)) }
    expect([...ever]).toEqual([`${MSFT}:5`])
  })

  it('L14 (red first) the likeliest name\'s tails are asked, and leave the ticker the text is its slots', async () => {
    vi.setSystemTime((OPEN + 62 * 60 + 20) * 1000)             // 10:32:20: a copy that ends forty minutes back lacks a closed bucket on 30m too
    const w = boot(), [MS, MSFT, OTHER] = [w.nm(), w.nm(), w.nm()]
    const tfs = ['1', '5', '15', '30']
    expect(tfs.length).toBe(TAIL_AHEAD_MAX)
    for (const s of [MS, MSFT, OTHER]) for (const tf of tfs) await behind(s, tf, 2400)
    for (const tf of tfs) w.pf.tailAhead(MSFT, tf, guess)
    await w.run(30)
    expect(w.asked().sort()).toEqual(tfs.map((tf) => `${MSFT}:${tf}`).sort())
    for (const tf of tfs) w.pf.tailAhead(MS, tf, typed)
    await w.run(30)
    expect(w.asked().filter((k) => k.startsWith(`${MS}:`)).sort(), 'refused for the guess\'s sake').toEqual(tfs.map((tf) => `${MS}:${tf}`).sort())
    w.pf.tailAhead(OTHER, '5', { showExtended: false, lane: 'hover' })
    await w.run(30)
    expect(w.asked().filter((k) => k.startsWith(`${OTHER}:`)), 'CONTROL: beside a full set of the text\'s own, no more').toEqual([])
  })

  it('L18 (red first) the push feed off, or its switch: a likely name asks no bars, as before there were guesses', async () => {
    for (const off of ['push', 'switch']) {
      if (off === 'switch') { localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests() }
      const w = boot(off === 'push' ? { pushEnabled: () => false } : {}), [A, B] = [w.nm(), w.nm()]
      await behind(A, '5'); await behind(B, '5')
      w.pf.tailAhead(A, '5', guess); await w.run(30)
      expect(w.asked(), off).toEqual([])
      w.pf.tailAhead(B, '5', typed); await w.run(30)
      expect(w.asked(), 'CONTROL: the ticker the text is asks as it did').toEqual([`${B}:5`])
      expect(w.on()).toEqual([])
    }
  })

  it('L21 (red first) the likeliest name\'s quote is asked with it, at every timeframe and hour; for no other lane, and not switched off', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    w.pf.tailAhead(A.toLowerCase(), '5', guess)
    expect(w.quotes).toEqual([A])
    w.pf.tailAhead(B, '5', typed); w.pf.tailAhead(B, '5', { showExtended: false, lane: 'hover' }); w.pf.tailAhead(B, '5')
    expect(w.quotes, 'the ticker the text only is, a row, a next row').toEqual([A])
    vi.setSystemTime(NIGHT)
    for (const tf of ['5', 'D', 'W']) w.pf.tailAhead(B, tf, guess)
    expect(w.quotes.slice(1)).toEqual([B, B, B])               // (the store asks once: livePriceStore.ahead.test Q5)
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const off = boot()
    off.pf.tailAhead(off.nm(), '5', guess)
    expect(off.quotes).toEqual([])
  })

  it('L19 (red first) the pointer rests on a cold row, then on another: the first one\'s late answer takes nothing back', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    const subs = []
    const plain = w.stream.subscribe
    w.stream.subscribe = (sym, tf, cbs) => { subs.push(sym); return plain(sym, tf, cbs) }
    w.pf.prefetchBarOnIntent(A, '5'); await w.run(150)
    expect(w.on()).toEqual([`${A}:5`])
    w.pf.prefetchBarOnIntent(B, '5'); await w.run(150)
    const late = w.server.calls.filter((c) => c.q.sym === A && !c.done)
    expect([w.on(), late.length > 0], 'NON-VACUITY: the second row is on the stream, the first one\'s read on its way').toEqual([[`${B}:5`], true])
    for (const c of late) c.respond()
    await w.run(100)
    expect([w.on(), subs]).toEqual([[`${B}:5`], [A, B]])
  })

  it('L15 a newer likeliest name lets the older one\'s request go, and the text\'s own ticker keeps its own', async () => {
    const w = boot(), [AMZN, AMD, AM] = [w.nm(), w.nm(), w.nm()]
    for (const s of [AMZN, AMD, AM]) await behind(s, '5')
    const got = []
    w.pf.tailAhead(AMZN, '5', guess).then((ok) => got.push(['AMZN', ok]))
    w.pf.tailAhead(AM, '5', typed).then((ok) => got.push(['AM', ok]))
    await w.run(30)
    w.pf.tailAhead(AMD, '5', guess).then((ok) => got.push(['AMD', ok]))
    await w.run(30); await w.server.drain(); await w.run(30)
    expect(got.sort()).toEqual([['AM', true], ['AMD', true], ['AMZN', false]])
    expect(w.on().filter((k) => k.startsWith(AMZN))).toEqual([])
  })
})

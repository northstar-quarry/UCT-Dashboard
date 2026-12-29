// REVIEW SCRATCH (never merged)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createBarStore } from './zzfix_index'
import { createPrefetch, EARLY_LIVE_MS, EARLY_LIVE_MAX_KEYS, EARLY_PASSING_MS, TAIL_AHEAD_MAX } from './zzfix_prefetch'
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
afterEach(() => { vi.useRealTimers(); for (const k of ['barspack.version', 'uct.barsHistory.enabled', LIVE_SOON_KEY]) localStorage.removeItem(k); __resetLiveSoonForTests() })

let nth = 0
const name = () => `L${String.fromCharCode(65 + Math.floor(nth / 26) % 26)}${String.fromCharCode(65 + nth++ % 26)}X`
function boot(o = {}) {
  const server = installFakeBarsServer()
  // the pool's subscribe hands back an unsubscribe that takes the chart's word (`opened`)
  const stream = fakeStream(), plain = stream.subscribe
  stream.opened = []
  stream.subscribe = (sym, tf, cbs) => { const off = plain(sym, tf, cbs); return Object.assign(() => off(), { opened: () => stream.opened.push(`${sym}:${tf}`) }) }
  const candle = fakeCandle(), prices = fakePrices()
  const store = createBarStore({ stream, candle, prices, pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), ...o })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false, visible: () => true })
  const on = () => ['1', '5', '15', '30', '60'].flatMap((tf) => names.filter((s) => stream.subsOf(`${s}:${tf}`).length).map((s) => `${s}:${tf}`)).sort()
  const names = []
  const nm = () => { const s = name(); names.push(s); return s }
  const asked = () => server.calls.filter((c) => c.url.startsWith('/api/bars/')).map((c) => `${c.q.sym}:${c.q.tf}`)
  const run = async (ms) => { for (let i = 0; i < ms; i += 10) { await vi.advanceTimersByTimeAsync(10); await server.flush(10) } }
  const frame = (sym, tf, t, c, final = false) => stream.emit(sym, tf, { sym, tf, rev: Date.now(), final, t_s: t, bar: { t: t * 1000, o: 1, h: 9, l: 1, c, v: 5, ...(final ? { final: true } : {}) } })
  return { server, stream, candle, prices, store, pf, on, nm, asked, run, frame }
}
const typed = { showExtended: false, lane: 'typed' }
const guess = { showExtended: false, lane: 'guess' }
const CUR = Math.floor(NOW / 300_000) * 300                    // the running 5m bucket (10:00)


const behind = (sym, tf) => idbPutMonotonic(sym, tf, intradayRows(Number(tf), Math.floor(NOW / 1000) - 1200))
describe('review: the likeliest name', () => {
  it('G1 the switch off (uct.liveSoon = 0): the page is what it was, so a likely name asks no bars', async () => {
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    for (const tf of ['1', '5']) { await behind(A, tf); await behind(B, tf) }
    for (const tf of ['1', '5']) w.pf.tailAhead(A, tf, guess)
    await w.run(30)
    for (const tf of ['1', '5']) w.pf.tailAhead(B, tf, guess)
    await w.run(30)
    expect(w.on()).toEqual([])
    expect(w.asked()).toEqual([])
  })
  it('G1b the push feed off: the same', async () => {
    const w = boot({ pushEnabled: () => false }), A = w.nm()
    await behind(A, '5')
    w.pf.tailAhead(A, '5', guess); await w.run(30)
    expect(w.asked()).toEqual([])
  })
  it('G2 a ticker passed through, and the search closed 50 ms later: it never goes on the stream', async () => {
    const w = boot(), [AA, AAPL] = [w.nm(), w.nm()]
    w.pf.tailAhead(AAPL, '5', guess); w.pf.tailAhead(AA, '5', typed)
    await w.run(50)                                            // Escape, or a text no ticker starts with: nothing more is told
    const ever = new Set(); let last = 0
    for (let i = 0; i < 700; i++) { await w.run(10); if (w.on().includes(`${AA}:5`)) { ever.add(AA); last = i * 10 } }
    expect({ ever: [...ever], until: last }).toEqual({ ever: [], until: 0 })
  })
  it('G3 the guess had asked the very ticker the text is, and a newer guess lets it go: the text\'s own ticker is asked again', async () => {
    const w = boot(), [X, Y] = [w.nm(), w.nm()]
    await behind(X, '5'); await behind(Y, '5')
    w.pf.tailAhead(X, '5', guess); await w.run(20)
    w.pf.tailAhead(X, '5', typed); await w.run(20)
    expect(w.asked()).toEqual([`${X}:5`])
    w.pf.tailAhead(Y, '5', guess); await w.run(20)
    const x = w.server.calls.filter((c) => c.q.sym === X)
    expect({ n: x.length, aborted: x.map((c) => !!c.opts?.signal?.aborted) }).toEqual({ n: 1, aborted: [false] })
  })
  it('G4 Enter on the ticker a guess is asking: the prepare rides it, and a newer guess never takes it away', async () => {
    const w = boot(), [X, Y] = [w.nm(), w.nm()]
    await behind(X, '5'); await behind(Y, '5')
    w.pf.tailAhead(X, '5', guess); await w.run(20)
    let done = null
    w.pf.prepareForDisplay(X, '5', {}).then((r) => { done = r }, (e) => { done = e })
    await w.run(10)
    w.pf.tailAhead(Y, '5', guess); await w.run(20)
    const x = w.server.calls.filter((c) => c.q.sym === X)
    expect(x.map((c) => !!c.opts?.signal?.aborted)).toEqual([false])
    await w.server.drain(); await w.run(50)
    expect(done, 'the prepare settled').not.toBe(null)
  })

  it('G5 the pointer rests on A, then on B, and A\'s warm answers late: B, the row under the pointer, stays on the stream', async () => {
    const w = boot(), [A, B] = [w.nm(), w.nm()]
    const subs = []
    const plain = w.stream.subscribe
    w.stream.subscribe = (sym, tf, cbs) => { subs.push(sym); return plain(sym, tf, cbs) }
    const trail = []
    const look = () => { const x = w.on().join(' '); if (trail.at(-1) !== x) trail.push(x) }
    w.pf.prefetchBarOnIntent(A, '5'); for (let i = 0; i < 15; i++) { await w.run(10); look() }      // rested on A for 150 ms
    w.pf.prefetchBarOnIntent(B, '5'); for (let i = 0; i < 15; i++) { await w.run(10); look() }      // ...then on B
    for (const c of w.server.calls) if (c.q.sym === A && !c.done) c.respond()                       // A's cold read answers after 300 ms
    for (let i = 0; i < 10; i++) { await w.run(10); look() }
    expect({ under: w.on(), asked: subs.length }, trail.join(' -> ')).toEqual({ under: [`${B}:5`], asked: 2 })
  })
})

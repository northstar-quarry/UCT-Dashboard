// ⭐⭐ (2026-12-30, 141 typed presses, a 5m and a 60m chart) THE FIRST ROWS OF A NAME THIS BROWSER HAS NEVER OPENED LEAVE WITH THE
// LETTER THAT TELLS IT. The picture was late when a chart's first read landed after Enter: 1 of 36 within 60 ms (p50 190), 97 of
// 105 when it had landed before. The typed warm asks once the text has HELD, while the name the text is most likely on its way to
// is known one to three letters earlier (prefetch.tailAhead, lane 'guess'). Real store and facade, a held fake server:
//   G1 (red first) asked with the letter, one read a chart; the text's own lanes ask nothing more; at the press rows and candle are there
//   G2 (red first) still on its way when the text is the name, or at Enter: both join it, and no newer guess takes it away
//   G3 (red first) a newer likeliest name: the older one's reads are dropped, nothing of them lands, and its own turn starts afresh
//   G4 (red first) at night too, when no session runs and no stream opens; a copy the market has left behind as well
//   G5 what would paint asks nothing: rows the server answered, a local copy that covers the view; (red first) a short one is asked
//   G6 CONTROL no other lane, no daily chart, no dated view, not switched off, no text that is no ticker
//   G7 (red first) its frame's older history is read along with it and joins right behind it; not for a name left meanwhile
//   G8 (red first) a failed read is asked again with the next letter; a name the server has nothing of is not
//   G9 (red first) TAIL_AHEAD_MAX charts at most, and none of them takes a slot from the ticker the text is
//   G10 (red first) refused for asking too fast (429): silent for a minute; G10b the member's own read goes at once and has its
//       every round; G10c a refused tail is asked again for the typed ticker; G10d Enter waits on the refused read
//   G11 (red first) GUESS_READS_MAX reads a minute at most, tails and first rows together; the member's own go on
//   G12 (red first) a copy being read here already: asked the moment that read ends without rows, never 120 ms later
//   G13 a linked chart's older history joins at once, answered or not, and again behind its answer
//   G14 (red first) on a page that holds all it may, no other landing takes the rows of the name being typed (registry `expect`)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createBarStore } from './index'
import { createRegistry, EXPECT_MS } from './registry'
import { createPrefetch, TAIL_AHEAD_MAX, GUESS_READS_MAX, GUESS_QUIET_MS } from './prefetch'
import { __resetPressureForTests } from './serverPressure'
import { idbPutMonotonic } from '../../utils/barsIDB'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
// (the symbol list holds the names below and no other text)
vi.mock('../../lib/tickerUniverse', async (original) => ({ ...(await original()), isKnownTicker: (s) => /^G[A-Z]{2}X$/.test(s) }))

const NOW = (OPEN + 32 * 60 + 20) * 1000           // Tue 10:02:20 ET, mid-session
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000  // Tue 21:00 ET: no session runs
const CUR = Math.floor(NOW / 300_000) * 300        // the running 5m candle (10:00)
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test'); localStorage.setItem('uct.barsHistory.enabled', '0')
  localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests(); __resetPressureForTests()
})
const servers = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.drain()
  vi.useRealTimers()
  for (const k of ['barspack.version', 'uct.barsHistory.enabled', LIVE_SOON_KEY]) localStorage.removeItem(k)
  __resetLiveSoonForTests()
})

let nth = 0
const nm = () => `G${String.fromCharCode(65 + Math.floor(nth / 26) % 26)}${String.fromCharCode(65 + nth++ % 26)}X`
function boot(server = {}, { barBudget = null } = {}) {
  const srv = installFakeBarsServer(server)
  servers.push(srv)
  const stream = fakeStream()
  const full = barBudget ? { registry: createRegistry({ ctx: () => ({ nowMs: Date.now() }), barBudget }) } : null
  const store = createBarStore({ ...full, stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => false, visible: () => true })
  const run = async (ms) => { for (let i = 0; i < ms; i += 10) { await vi.advanceTimersByTimeAsync(10); await srv.flush(10) } }
  const serve = async (ms = 50) => { await run(20); await srv.drain(); await run(ms) }
  const reads = () => srv.calls.filter((c) => c.url.startsWith('/api/bars/'))
  const asked = () => reads().map((c) => `${c.q.sym}:${c.q.tf}`)
  const key = (sym, tf) => pf.keyFor(sym, tf, { showExtended: false })
  const frame = (sym, tf, t, c) => stream.emit(sym, tf, { sym, tf, rev: Date.now(), final: false, t_s: t, bar: { t: t * 1000, o: 10, h: 11, l: 9, c, v: 500 } })
  return { srv, stream, store, pf, run, serve, reads, asked, key, frame }
}
const lane = (l) => ({ showExtended: false, lane: l })
const guess = lane('guess'), typed = lane('typed')

describe('the first rows of a typed name this browser has never opened', () => {
  it('G1 (red first) leave with the letter that tells it, one read a chart: at the press the rows and the running candle are there', async () => {
    const w = boot(), A = nm()
    for (const tf of ['5', '60']) w.pf.tailAhead(A, tf, guess)
    await w.run(20)
    expect(w.asked().sort()).toEqual([`${A}:5`, `${A}:60`])
    w.frame(A, '5', CUR, 10.1)
    expect(w.store.peek(w.key(A, '5'))?.developing ?? null, 'its candle alone is no chart').toBe(null)
    await w.serve()
    for (const tf of ['5', '60']) expect(w.store.peek(w.key(A, tf)), tf).toMatchObject({ restSeen: true, error: null })
    w.frame(A, '5', CUR, 10.2)
    expect(w.store.peek(w.key(A, '5')).developing).toMatchObject({ t: CUR, c: 10.2 })
    for (const tf of ['5', '60']) { w.pf.tailAhead(A, tf, guess); w.pf.tailAhead(A, tf, typed) }     // the next letters, and the text that is it
    w.pf.warmTypedSymbol(A, '5', { alsoTfs: ['5', '60'] })
    await w.run(200); await w.serve()
    expect(w.asked().length, 'nothing is asked a second time').toBe(2)
    expect(w.pf.peekDisplayable(A, '5')).toBe(true)
  })

  it('G2 (red first) still on its way when the text is the name, or at Enter: both join it, and no newer guess takes it away', async () => {
    const w = boot(), [A, B, C] = [nm(), nm(), nm()]
    w.pf.tailAhead(A, '5', guess); await w.run(20)
    w.pf.warmTypedSymbol(A, '5'); await w.run(20)
    expect(w.asked()).toEqual([`${A}:5`])
    w.pf.tailAhead(B, '5', guess); await w.run(20)
    expect(!!w.reads()[0].aborted, 'the typed ticker\'s own').toBe(false)
    await w.serve()
    expect(w.store.peek(w.key(A, '5'))).toMatchObject({ restSeen: true, error: null })

    w.pf.tailAhead(C, '5', guess); await w.run(20)
    const enter = w.pf.prepareForDisplay(C, '5'); await w.run(20)
    w.pf.tailAhead(A, '5', guess); await w.run(20)             // (a new text while the chart opens)
    expect(w.reads().filter((c) => c.q.sym === C).map((c) => !!c.aborted)).toEqual([false])
    await w.serve(200)
    expect(await enter).toBeTruthy()
    expect(w.reads().filter((c) => c.q.sym === C).length, 'one request, the guess\'s').toBe(1)
    expect(w.store.peek(w.key(C, '5'))).toMatchObject({ restSeen: true, error: null })
  })

  it('G3 (red first) a newer likeliest name: the older one\'s reads are dropped, nothing of them lands, and its own turn starts afresh', async () => {
    const w = boot(), [A, B] = [nm(), nm()], got = []
    for (const tf of ['5', '60']) w.pf.tailAhead(A, tf, guess).then((ok) => got.push([`A${tf}`, ok]))
    await w.run(20)
    for (const tf of ['5', '60']) w.pf.tailAhead(B, tf, guess).then((ok) => got.push([`B${tf}`, ok]))
    await w.run(20)
    expect(w.reads().map((c) => [c.q.sym === A ? 'A' : 'B', !!c.aborted])).toEqual([['A', true], ['A', true], ['B', false], ['B', false]])
    await w.serve()
    expect(got.sort()).toEqual([['A5', false], ['A60', false], ['B5', true], ['B60', true]])
    const dropped = w.store.peek(w.key(A, '5'))
    expect([dropped?.restSeen ?? false, dropped?.bars?.length ?? 0, dropped?.error ?? null, w.store.peek(w.key(B, '5')).restSeen]).toEqual([false, 0, null, true])
    const n = w.asked().length
    for (const tf of ['5', '60']) w.pf.tailAhead(A, tf, guess)       // the text was on its way to it after all
    await w.run(20)
    expect(w.asked().slice(n)).toEqual([`${A}:5`, `${A}:60`])
    await w.serve()
    for (const tf of ['5', '60']) expect(w.store.peek(w.key(A, tf)), tf).toMatchObject({ restSeen: true, error: null })
    expect(w.pf.peekDisplayable(A, '5')).toBe(true)
  })

  it('G4 (red first) at night too, when no session runs and no stream opens; and for a copy the market has left behind', async () => {
    const w = boot(), [A, OLD] = [nm(), nm()]
    await idbPutMonotonic(OLD, '5', intradayRows(5, OPEN + 1800))            // saved at 10:00, and the day went on
    vi.setSystemTime(NIGHT)
    w.pf.tailAhead(A, '5', guess); await w.run(20)
    expect(w.asked()).toEqual([`${A}:5`])
    expect(w.stream.subsOf(`${A}:5`).length).toBe(0)
    await w.serve()
    expect(w.store.peek(w.key(A, '5')).restSeen).toBe(true)
    w.pf.tailAhead(OLD, '5', guess); await w.run(20)
    expect(w.reads().filter((c) => c.q.sym === OLD).length).toBe(1)
    w.pf.tailAhead(nm(), '5', typed); w.pf.tailAhead(nm(), '5', lane('hover')); await w.run(20)
    expect(w.asked().length, 'CONTROL: no other lane').toBe(2)
  })

  it('G5 what would paint asks nothing: rows the server answered, a local copy that covers the view; (red first) a short one is asked', async () => {
    vi.setSystemTime(NIGHT)
    const w = boot(), [A, LONG, SHORT] = [nm(), nm(), nm()], days = 14 * 86400
    const off = w.store.subscribe(w.key(A, '5'), () => {}, { session: 'rth' }); await w.serve(); off()
    await w.run(6000)                                          // (answered a while ago)
    await idbPutMonotonic(LONG, '5', intradayRows(5, NIGHT / 1000, { from: OPEN - days }))
    await idbPutMonotonic(SHORT, '5', intradayRows(5, NIGHT / 1000))
    const before = w.asked().length
    expect(before, 'NON-VACUITY: answered').toBeGreaterThan(0)
    w.pf.tailAhead(A, '5', guess); w.pf.tailAhead(LONG, '5', guess); await w.run(40)
    expect(w.store.peek(w.key(LONG, '5')).bars.length, 'NON-VACUITY: read from this device').toBeGreaterThan(600)
    expect(w.asked().slice(before)).toEqual([])
    w.pf.tailAhead(SHORT, '5', guess); await w.run(40)
    expect(w.asked().slice(before)).toEqual([`${SHORT}:5`])
  })

  it('G6 CONTROL no other lane, no daily chart, no dated view, no text that is no ticker, and nothing with the switch off', async () => {
    const w = boot(), A = nm()
    for (const l of ['typed', 'hover', null]) w.pf.tailAhead(A, '5', lane(l))
    w.pf.tailAhead(A, 'D', guess); w.pf.tailAhead(A, 'W', guess)
    w.pf.tailAhead(A, '5', { ...guess, viewWindow: { to: CUR - 86400 } })
    w.pf.tailAhead(`${A}/SPY`, '5', guess); w.pf.tailAhead('ZZTOP', '5', guess)   // (a ratio, a text the symbol list does not hold)
    await w.run(150)
    expect(w.asked()).toEqual([])
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const off = boot()
    off.pf.tailAhead(nm(), '5', guess); await off.run(50)
    expect(off.asked()).toEqual([])
  })

  it('G7 (red first) its frame\'s older history is read along with it and joins right behind it; not for a name left meanwhile', async () => {
    const w = boot(), [A, B] = [nm(), nm()], log = []
    w.store.lakePending = () => true; w.store.lakeCarries = () => true
    w.store.primeLake = (k, o) => log.push(['fetch', k, o.bars > 600, o.signal?.aborted])
    w.store.lakeSeed = (k, o) => { log.push(['join', k, o.bars > 600, !!w.store.peek(k)?.restSeen]); return Promise.resolve(true) }
    w.pf.tailAhead(A, '5', guess); await w.run(20)
    expect(log).toEqual([['fetch', w.key(A, '5'), true, false]])
    w.pf.tailAhead(B, '5', guess); await w.serve()
    expect(log.slice(1)).toEqual([['fetch', w.key(B, '5'), true, false], ['join', w.key(B, '5'), true, true]])
    w.store.lakePending = () => false                          // (its whole history is held)
    w.pf.tailAhead(nm(), '5', guess); await w.serve()
    expect(log.filter((x) => x[0] === 'join').length).toBe(1)
  })

  // (review of #6845: a closed market, a server that does not answer: the linked chart had nothing to show at Enter while its older
  // history waited for that answer)
  it('G13 a linked chart asked ahead and not answered yet gets its older history at once, and again behind its answer: only that proves a young name whole', async () => {
    const w = boot(), A = nm(), joins = []
    w.store.lakePending = () => true; w.store.lakeCarries = () => true; w.store.primeLake = () => {}
    w.store.lakeSeed = (k) => { joins.push([k, !!w.store.peek(k)?.restSeen]); return Promise.resolve(true) }
    for (const tf of ['5', '60']) w.pf.tailAhead(A, tf, guess)
    await w.run(20)
    w.pf.warmTypedSymbol(A, '5', { alsoTfs: ['5', '60'] }); await w.run(200)      // the text is the name, both reads still out
    expect([w.reads().length, !!w.store.peek(w.key(A, '60'))], 'NON-VACUITY').toEqual([2, true])
    expect(joins).toEqual([[w.key(A, '60'), false]])
    await w.serve()
    expect(joins.filter(([k, answered]) => k === w.key(A, '60') && answered).length).toBeGreaterThan(0)
    // CONTROL a linked chart that holds rows has its history joined while the text is typed, as before
    const B = nm()
    await idbPutMonotonic(B, '60', intradayRows(60, OPEN + 1800, { from: OPEN - 86400 }))      // (yesterday's, and the running one)
    w.pf.tailAhead(B, '60', typed); await w.serve(200)
    expect(w.store.peek(w.key(B, '60')).bars.length, 'NON-VACUITY').toBeGreaterThan(0)
    joins.length = 0
    w.pf.warmTypedSymbol(B, '5', { alsoTfs: ['5', '60'] }); await w.run(100)
    expect(joins.some(([k]) => k === w.key(B, '60'))).toBe(true)
  })

  it('G14 (red first) on a page that holds all it may, the rows of the name being typed stay whatever lands, and are never read twice', async () => {
    const w = boot({}, { barBudget: 1 }), [A, ON, C] = [nm(), nm(), nm()], tfs = ['5', '60']
    const held = (s) => tfs.map((tf) => !!w.store.peek(w.key(s, tf))?.restSeen)
    for (const tf of tfs) w.pf.tailAhead(A, tf, guess)
    await w.serve()
    expect(held(A), 'one chart\'s answer never takes the other\'s').toEqual([true, true])
    for (const tf of tfs) { w.pf.tailAhead(ON, tf, typed); w.pf.tailAhead(A, tf, guess) }       // a ticker on the way (AAP, to AAPL)
    w.pf.warmTypedSymbol(ON, '5', { alsoTfs: tfs }); await w.run(100); await w.serve()
    expect([held(ON), held(A)]).toEqual([[true, true], [true, true]])
    for (const tf of tfs) w.pf.tailAhead(A, tf, typed)
    w.pf.warmTypedSymbol(A, '5', { alsoTfs: tfs }); await w.run(200); await w.serve()
    expect(w.asked().filter((x) => x.startsWith(A)).sort()).toEqual([`${A}:5`, `${A}:60`])
    expect(held(ON), 'CONTROL a name no lane is on any more goes first, as before').toEqual([false, false])
    await w.run(EXPECT_MS)
    w.pf.warmTypedSymbol(C, '5'); await w.run(100); await w.serve()
    expect([w.asked().includes(`${C}:5`), held(A)], 'CONTROL and so does this one, once nobody typed it for a while').toEqual([true, [false, false]])
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const off = boot({}, { barBudget: 1 }), told = vi.spyOn(off.store.registry, 'expect')
    for (const l of [typed, guess, lane('hover')]) off.pf.tailAhead(nm(), '5', l)
    await off.run(50)
    expect(told, 'CONTROL switched off: as before').not.toHaveBeenCalled()
  })

  it('G8 (red first) a failed read is asked again with the next letter; a name the server has nothing of is not', async () => {
    const modes = {}
    const w = boot({ modeFor: (q) => modes[q.sym] ?? 'ok' }), [A, NONE] = [nm(), nm()]
    modes[A] = 'fail'; modes[NONE] = 'nodata'
    const letter = async (s) => { const p = w.pf.tailAhead(s, '5', guess); await w.serve(400); return p }
    expect(await letter(A)).toBe(false)
    const failed = w.asked().length
    expect(failed, 'NON-VACUITY').toBeGreaterThan(0)
    expect(w.store.peek(w.key(A, '5'))?.restSeen ?? false).toBe(false)
    modes[A] = 'ok'
    expect(await letter(A)).toBe(true)
    expect([w.asked().length > failed, w.store.peek(w.key(A, '5')).restSeen]).toEqual([true, true])
    const n = w.asked().length
    await letter(NONE); await letter(NONE); await letter(NONE)
    expect(w.asked().length - n).toBe(1)
  })

  it('G9 (red first) TAIL_AHEAD_MAX charts at most, and none of them takes a slot from the ticker the text is', async () => {
    vi.setSystemTime((OPEN + 62 * 60 + 20) * 1000)
    const w = boot(), [A, TEXT] = [nm(), nm()], tfs = ['1', '5', '15', '30', '60']
    expect(tfs.length).toBeGreaterThan(TAIL_AHEAD_MAX)
    for (const tf of tfs) await idbPutMonotonic(TEXT, tf, intradayRows(Number(tf), OPEN + 22 * 60))
    for (const tf of tfs) w.pf.tailAhead(A, tf, guess)
    await w.run(30)
    expect(w.asked()).toEqual(tfs.slice(0, TAIL_AHEAD_MAX).map((tf) => `${A}:${tf}`))
    for (const tf of tfs.slice(0, 4)) w.pf.tailAhead(TEXT, tf, typed)
    await w.run(30)
    expect(w.reads().filter((c) => c.q.sym === TEXT).map((c) => c.q.tf).sort()).toEqual(['1', '15', '30', '5'])
  })

  it('G10 (red first) refused for asking too fast: silent for a minute, no mark on the name, and the member\'s own read goes at once', async () => {
    let refuse = true
    const w = boot({ modeFor: () => (refuse ? 'limited' : 'ok') }), [A, B] = [nm(), nm()]
    w.pf.tailAhead(A, '5', guess); await w.serve(10)
    expect(w.asked(), 'NON-VACUITY: refused').toEqual([`${A}:5`])
    for (const s of [A, B]) w.pf.tailAhead(s, '5', guess)
    await w.serve(GUESS_QUIET_MS - 5000)                       // (its stream still holds the name: no repeat of its own either)
    w.pf.tailAhead(B, '5', guess); await w.run(20)
    expect(w.asked().length).toBe(1)
    expect(w.store.peek(w.key(A, '5'))?.error ?? null).toBe(null)
    refuse = false
    await w.run(5000)
    w.pf.tailAhead(B, '5', guess); await w.run(20)
    expect(w.asked().slice(1)).toEqual([`${B}:5`])
  })

  it('G10b (red first) ...and the member\'s own read goes at once and has its every round', async () => {
    const w = boot({ modeFor: () => 'limited' }), [A, B] = [nm(), nm()], err = (s) => w.store.peek(w.key(s, '5'))?.error ?? null
    for (const s of [A, B]) w.pf.tailAhead(s, '5', lane(s === A ? 'guess' : 'typed'))   // (CONTROL: B has no guess of its own)
    await w.serve(10)
    expect(w.asked(), 'NON-VACUITY: refused').toEqual([`${A}:5`])
    const off = [A, B].map((s) => w.store.subscribe(w.key(s, '5'), () => {}, { session: 'rth' }))   // their charts, the server refuses on
    await w.run(20)
    expect(w.asked().slice(1).sort()).toEqual([`${A}:5`, `${B}:5`])
    const refused = { [A]: [], [B]: [] }
    for (let i = 0; i < 400 && !(err(A) && err(B)); i++) {
      await w.run(20); await w.srv.drain(); await w.run(80)
      for (const s of [A, B]) { const n = w.reads().filter((c) => c.q.sym === s).length - (s === A ? 1 : 0); if (!err(s)) refused[s].push(n) }
    }
    expect([!!err(A), !!err(B)], 'NON-VACUITY: past its rounds a refusal is an error').toEqual([true, true])
    expect(Math.max(...refused[A]), 'as many rounds as one never guessed').toBe(Math.max(...refused[B]))
    off.forEach((f) => f())
  })

  it('G10c (red first) a refused tail: the ticker the text is asks its own at once', async () => {
    const w = boot({ modeFor: () => 'limited' }), A = nm()
    await idbPutMonotonic(A, '5', intradayRows(5, OPEN + 600))
    w.pf.tailAhead(A, '5', guess); await w.serve(10)
    expect([w.asked(), w.store.peek(w.key(A, '5')).bars.length > 0], 'NON-VACUITY: its copy, and its tail refused').toEqual([[`${A}:5`], true])
    w.pf.tailAhead(A, '5', typed); await w.run(20)
    expect(w.asked().length).toBe(2)
  })

  it('G10d Enter while the read is on its way, and it is refused: the chart that opens repeats it, no error, and it lands', async () => {
    let refuse = true
    const w = boot({ modeFor: () => (refuse ? 'limited' : 'ok') }), A = nm(), key = w.key(A, '5'), errors = new Set()
    w.pf.tailAhead(A, '5', guess); await w.run(20)
    let off = null
    const enter = w.pf.prepareForDisplay(A, '5').then(() => { off = w.store.subscribe(key, (s) => errors.add(s.error), { session: 'rth' }) })
    await w.run(20)
    expect(w.asked().length, 'NON-VACUITY: Enter rides it').toBe(1)
    await w.srv.drain(); await w.run(20)
    refuse = false
    for (let i = 0; i < 40 && !w.store.peek(key).restSeen; i++) await w.serve(100)
    await enter
    expect(w.store.peek(key)).toMatchObject({ restSeen: true, error: null })
    expect([...errors].filter(Boolean)).toEqual([])
    off()
  })

  it('G11 (red first) GUESS_READS_MAX reads a minute at most, tails and first rows together; the member\'s own go on', async () => {
    const w = boot(), OLD = nm(), TEXT = nm(), SEEN = nm()
    for (const s of [OLD, TEXT]) await idbPutMonotonic(s, '5', intradayRows(5, OPEN + 600))
    const off = w.store.subscribe(w.key(SEEN, '60'), () => {}, { session: 'rth' }); await w.serve(6000); off()
    for (let i = 0; i <= GUESS_READS_MAX; i++) { w.pf.tailAhead(SEEN, '60', guess); await w.run(10) }
    expect(w.asked(), 'one the server has answered asks nothing').toEqual([`${SEEN}:60`])
    w.srv.calls.length = 0                                     // ...and takes none of the minute's reads
    w.pf.tailAhead(OLD, '5', guess); await w.run(20)
    expect([w.asked(), w.store.peek(w.key(OLD, '5')).bars.length > 0], 'a tail: its copy is held').toEqual([[`${OLD}:5`], true])
    await w.serve(10)
    for (let i = 0; i < GUESS_READS_MAX + 5; i++) { w.pf.tailAhead(nm(), '5', guess); await w.serve(10) }
    expect(w.asked().length).toBe(GUESS_READS_MAX)
    w.pf.tailAhead(TEXT, '5', typed); await w.serve(10)
    expect(w.asked().length, 'CONTROL: the ticker the text is').toBe(GUESS_READS_MAX + 1)
    await w.run(GUESS_QUIET_MS)
    w.pf.tailAhead(nm(), '5', guess); await w.run(20)
    expect(w.asked().length).toBe(GUESS_READS_MAX + 2)
  })

  it('G12 (red first) a copy being read here already: asked the moment that read ends without rows, never 120 ms later', async () => {
    const w = boot(), [A, HELD] = [nm(), nm()], key = w.key(A, '5')
    await idbPutMonotonic(HELD, '5', intradayRows(5, OPEN + 1200))
    const plain = w.store.persist.hydrate, reads = []
    w.store.persist.hydrate = (k, o) => { reads.push(k); return plain(k, o) }
    w.store.persist.hydrate(key, { urgent: true }).catch(() => {})
    expect([w.store.peek(key)?.bars?.length ?? null, !!w.store.persist.reading(key)], 'NON-VACUITY: made, and being read').toEqual([0, true])
    w.pf.tailAhead(A, '5', guess); await w.run(30)
    expect([w.asked(), reads]).toEqual([[`${A}:5`], [key]])
    // a copy that is there: its tail, as ever
    w.store.persist.hydrate(w.key(HELD, '5'), { urgent: true }).catch(() => {})
    w.pf.tailAhead(HELD, '5', guess); await w.run(30)
    expect([w.asked().slice(1), w.store.peek(w.key(HELD, '5')).bars.length > 0]).toEqual([[`${HELD}:5`], true])
  })
})

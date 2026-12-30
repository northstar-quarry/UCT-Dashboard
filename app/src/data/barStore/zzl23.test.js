import fs from 'node:fs'
// ⭐⭐ (2026-12-29, a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
// price") THE CHART A MEMBER IS ABOUT TO OPEN IS ON THE LIVE STREAM BEFORE THE PRESS (prefetch.liveAhead; the store's
// watchEarly; liveFeed `early`). Real store and facade, a fake stream and a held fake server:
//   L1  (red first) a name goes on the stream on the key its switch reads, asked `early`, with no request and no store entry of its own
//   L2  (red first) a newer name lets the older one go; two lanes are two names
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
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createBarStore } from './index'
import { createPrefetch, EARLY_LIVE_MS, EARLY_LIVE_MAX_KEYS, EARLY_PASSING_MS, TAIL_AHEAD_MAX } from './prefetch'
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

describe('ZL23', () => {
  it('ZL23 a chart asks a second time ~1 s after the first, whenever its stream opened: before the press, before its first answer, after it', async () => {
    const out = {}
    /** When the chart asked (ms after it opened), each answer `lat` ms later; `opens`: when its stream does (null: before the press). */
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
    out.today = today
    const early = await asked({ told: true })
    out.early = early
    out.earlyThenOpen = await asked({ told: true, opens: 100 })
    out.closed = await asked({ told: true, closes: 500 })
    const slow = await asked({ told: false, opens: 100, lat: 200 })
    out.slow = slow
    const back = await asked({ told: true, closes: 500, back: 1500 })
    out.back = back
    fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/l23.json', JSON.stringify(out, null, 1))
  })

})

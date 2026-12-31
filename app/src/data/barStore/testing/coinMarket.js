// Test-only: a coin's server, and a page that reads it. The server's trades, rolled up on the clock's buckets, are answered as api/crypto_bars
// answers an intraday chart (`_serve_intraday`, `_contract_fields`): the running candle among `bars` and again as `developing`, when it read its
// source (`refreshed_at`), NO proof and no word on the tail, no candle where nothing traded, and a `since=` read is sent the last LIVE_RESEND_S
// again. Never imported by product code. (quietMarket.js / turnMarket.js: the same for a stock.)
import { expect, vi } from 'vitest'
import { createBarStore } from '../index'
import { createPrefetch } from '../prefetch'
import { fakeCandle, fakePrices } from './fakeFeeds'
import { et, rowsOf } from './quietMarket'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../../../lib/chartSpeed'
import { __setPressOffHoursForTests } from '../../../components/chart/pressSwitch'

const LIVE_RESEND_S = 300
export const COIN = 'BTCUSD', ANSWER_MS = 100
export const NOON = et('2026-11-18', 12, 2, 40)
/** Hours at which the stocks' extended session is over. */
export const NIGHTS = { 'Wed 21:02': et('2026-11-18', 21, 2, 40), 'Thu 00:03': et('2026-11-19', 0, 3, 40), 'Sat 12:02': et('2026-11-21', 12, 2, 40), 'Mon 03:02': et('2026-11-23', 3, 2, 40) }

/** A coin's trades up to `to` (unix s): one a minute for 52 hours, and one an hour for 30 days before (600 candles and more on every timeframe). */
export function coinTrades(to) {
  const end = Math.floor(to / 60) * 60, from = end - 52 * 3600, out = []
  for (let t = Math.floor(from / 3600) * 3600 - 30 * 86400; t < from; t += 3600) out.push([t, 100 + ((t / 3600) % 41) / 100])
  for (let t = from; t <= end; t += 60) out.push([t, 100 + ((t / 60) % 37) / 100])
  return out
}

/** The answer to `url` at `nowMs`. `readAt`: when the server read its source (unix s; now); `knows`: only the trades before it are there. */
export function coinAnswer(url, trades, nowMs, { readAt = null, knows = Infinity } = {}) {
  const [, sym, tf] = /^\/api\/bars\/(\w+)\?tf=(\w+)/.exec(String(url)) ?? []
  const since = Number(/[?&]since=(\d+)/.exec(String(url))?.[1] ?? NaN)
  const now = Math.floor(nowMs / 1000), step = Number(tf) * 60
  const all = rowsOf(trades, tf === '60' ? '60e' : tf, { upto: Math.min(knows, now + 1), rth: false }).slice(-1200)
  const last = all.at(-1)
  const forming = !!last && now < last.t + step
  return {
    ticker: sym, tf, bars: Number.isFinite(since) ? all.filter((b) => b.t >= Math.min(since, now - step - LIVE_RESEND_S)) : all,
    source: 'FMP', refreshed_at: readAt ?? now, refresh_state: readAt != null && now - readAt > 20 ? 'stale' : 'fresh', newest_bar_is_forming: forming,
    contract: 1, grid: 'eth-clock', session: null, cache_key: `c1:${sym}:${tf}`, series_rev: null, history_rev: null, verified_through: null,
    sealed_through: null, complete_through: null, adj_basis: null, developing: forming ? { ...last, rev: nowMs } : null, live_poll_ms: 1000,
    ...(Number.isFinite(since) ? { delta: true } : {}),
  }
}

export const secs = (tf) => Number(tf) * 60
/** Where the candle of `tf` that holds `at` starts. */
export const candle = (tf, at) => at - (at % secs(tf))
export const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
/** The server's chart-speed kill. */
export const kill = (on) => { document.cookie = `${CHART_SPEED_COOKIE}=${on ? '0' : ''}; path=/${on ? '' : '; max-age=0'}`; __resetChartSpeedForTests() }
/** Nothing traded in the last `n` finished candles before `at`, nor since. */
export const quietFor = (at, tf, n) => ({ answer: (url, ms) => coinAnswer(url, coinTrades(at), ms, { knows: candle(tf, at) - n * secs(tf) }) })

/** A coin's server with copies of its own, over the trades of `coinTrades`: one a coin and timeframe, `aged` s old at `at` (api/crypto_bars; routers/crypto
 *  `first_answer`). One older than 20 s is read again beside the answer, for `reads` ms (Infinity: its source is down). An answer from one older than 60 s, a
 *  candle over since, waits for that read, 0.9 s at most, and then gives what there is. */
export function coinServer(at, { aged = 7 * 3600, reads = 1400 } = {}) {
  const trades = coinTrades(at + 5 * 3600), held = new Map(), running = new Map(), sec = () => Date.now() / 1000
  const read = (k, from = Math.floor(sec())) => {
    if (!running.has(k)) running.set(k, new Promise((done) => { if (reads < Infinity) setTimeout(() => { held.set(k, from); running.delete(k); done() }, reads) }))
    return running.get(k)
  }
  return async (url) => {
    const [k, , tf] = /^\/api\/bars\/(\w+)\?tf=(\w+)/.exec(url), copy = () => held.get(k) ?? at - aged, over = () => candle(tf, copy()) < candle(tf, sec())
    const age = sec() - copy(), again = age > 20 ? read(k) : null
    if (again && age > 60 && over()) await Promise.race([again, new Promise((done) => { setTimeout(done, 900) })])
    return coinAnswer(url, trades, Date.now(), { readAt: copy(), knows: over() ? candle(tf, copy()) : copy() })
  }
}

export const NO_IO = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }
const open = []
export const closePages = () => { for (const s of open.splice(0)) s.dispose(); kill(false); __setPressOffHoursForTests(null) }

/** A page at `at` (unix s; fake timers), the real store and facade. `ext`: its board shows extended hours; `answer`: (url, nowMs, the request) => the
 *  server's JSON, or an Error (a coin's server); `takes`: how long it takes; `more`: of the store. */
export function coinPage(at, { on = true, ext = true, answer = null, takes = ANSWER_MS, more = {} } = {}) {
  __setPressOffHoursForTests(on)
  vi.setSystemTime(at * 1000)
  const trades = coinTrades(at + 5 * 3600), VIEW = { showExtended: ext, need: 600 }
  const w = { asks: [], out: 0, most: 0, say: answer ?? ((url, ms) => coinAnswer(url, trades, ms)), trades }
  const request = (url) => new Promise((resolve, reject) => {
    const [, sym, tf] = /^\/api\/bars\/([\w.]+)\?tf=(\w+)/.exec(String(url)) ?? []
    const a = { sym, tf, at: Date.now() / 1000, full: !/[?&]since=/.test(String(url)) }
    w.asks.push(a)
    w.most = Math.max(w.most, ++w.out)
    setTimeout(() => { w.out--; const j = w.say(String(url), Date.now(), a); if (j instanceof Error) reject(j); else resolve(j) }, takes)
  })
  w.store = createBarStore({ request, device: { peek: () => null, read: async () => null }, history: null, candle: fakeCandle(), prices: fakePrices(),
    pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO, ...more })
  open.push(w.store)
  w.pf = createPrefetch({ store: w.store, tickerMeta: () => {}, extended: () => ext, random: () => 0 })
  w.key = (tf, sym = COIN) => w.pf.keyFor(sym, tf, VIEW)
  /** May a switch show it at once (its own rule, useSymbolHandoff paintsWholeNow: current, and `need` candles the view draws)? */
  w.shows = (tf, sym = COIN, need = VIEW.need) => !!w.pf.peekDisplayable(sym, tf, VIEW) && w.pf.heldRows(sym, tf, { ...VIEW, upTo: need }) >= need
  w.warmed = (tf, sym = COIN) => w.pf.tailWarmed(sym, tf, VIEW)
  /** Where the newest finished candle of the held copy starts. */
  w.newest = (tf, sym = COIN) => { const s = w.store.peek(w.key(tf, sym)), now = Date.now() / 1000; return Math.max(...[...s.bars, s.developing].filter((b) => b && b.t + secs(tf) <= now).map((b) => b.t)) }
  /** The ms from a press until the switch may show it, or null when it stands to its 4 s guard. */
  w.press = async (tf, sym = COIN, need = VIEW.need) => {
    if (w.shows(tf, sym, need)) return 0
    w.pf.prepareForDisplay(sym, tf, { ...VIEW, need }).catch(() => {})
    for (let ms = 5; ms <= 4000; ms += 5) { await tick(5); if (w.shows(tf, sym, need)) return ms }
    return null
  }
  /** The pointer rests on its row: how many requests that sends. */
  w.rest = async (tf, sym = COIN) => { const n = w.asks.length; w.pf.prefetchBarOnIntent(sym, tf); await tick(120 + 2 * ANSWER_MS + 50); return w.asks.length - n }
  return w
}
/** ...on which the coin was on screen, whole, `away` candles before `at`, and was left. */
export async function coinLeft(at, tf, away, { sym = COIN, ...opts } = {}) {
  const w = coinPage(at - away * secs(tf), opts)
  expect(await w.press(tf, sym), 'NON-VACUITY: read and shown then').toBeLessThan(ANSWER_MS + 50)
  await tick(1000)
  await tick(at * 1000 - Date.now())
  w.asks.length = 0
  return w
}

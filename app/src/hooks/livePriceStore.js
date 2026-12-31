// Shared live-price store.
//
// PROBLEM it solves: every component that called useLivePrices(tickers) spun
// its own SWR key + its own 2s poll of /api/live-prices. On a dashboard with
// several live tiles (each passing a different ticker subset) that's N
// independent 2s pollers hammering the endpoint with overlapping tickers.
//
// FIX: one global, ref-counted ticker registry + a SINGLE 2s poll of the UNION
// of all subscribed tickers. Components subscribe via useLivePrices and read
// their own slice. N polls -> 1. Preserves the old behavior that mattered:
// mobile interval ×2, and pause polling while the tab is hidden.
//
// Deliberately plain module state (not React context) so any component can use
// useLivePrices with zero provider wiring, exactly as before.

import { flushSync } from 'react-dom'
import { sessionState, nextBoundary } from '../lib/marketClock/marketClock'
import { noteServerDate, monoNow, serverNow } from '../lib/serverClock'
import { getQuotePush, whenQuotePush } from '../lib/quotePushGate'
import { liveUiGate } from '../lib/liveUiGate'
import { expandRatioTickers } from '../lib/ratioSymbol'
// lib/quotePush.js PUSH_HEALTHY_POLL_MS, restated here because the module is lazy (one number, railed by
// lib/quotePush.lazy.test.js against the module's own export).
export const PUSH_HEALTHY_POLL_MS = 15000

// Must match api/routers/live_prices.py::_MAX_TICKERS — the backend hard-rejects
// (400) any request over this count rather than truncating it. The union here is
// browser-wide (every mounted widget's tickers combined), so it can exceed this on
// its own (e.g. a single large-holdings ETF panel) even when no individual caller
// asked for more than the cap.
const _MAX_TICKERS_PER_REQUEST = 250
// TERM-033: a chunk that failed (network, abort, non-OK). Its tickers keep last-good.
const CHUNK_FAILED = Object.freeze({ ok: false })
// ... and one the server refused (401, 400): web is up and has answered, so nobody else is asked.
const CHUNK_REFUSED = Object.freeze({ ok: false, refused: true })
const chunkFailed = () => CHUNK_FAILED

const _refcounts = new Map() // ticker -> number of live subscribers
let _prices = {} // latest { SYM: { price, change_pct, day_open, ... } }
const _listeners = new Set() // React re-render callbacks
let _timer = null
let _inflight = false
let _pollAgain = false // a poll was requested while one was in-flight (union grew)
let _answered = [] // the last poll's answered requests, as they came: { at, tickers, body } (`leftOutAt`)

// OI-17 note: /api/live-prices started requiring a session (Depends(get_current_user))
// on 2026-09-23. Before that, 401 was structurally impossible here. A session that
// expires mid-poll (30-day TTL, so rare but real) now gets a 401 on every chunk, and
// `.then((r) => r.ok ? r.json() : null)` below treats that identically to a network
// blip — the store silently freezes the last-good price forever with no visible
// signal, because nothing else re-polls auth state on its own (AuthContext's
// fetchUser runs once on mount). `_onUnauthorized` closes that gap: AuthContext
// registers itself here (see AuthContext.jsx) so a 401 forces a definitive
// /api/auth/me re-check, which flips `user` to null and lets AuthGuard redirect
// to /login — the same visible outcome a member gets from any other expired session.
let _onUnauthorized = null
let _unauthorizedFired = false // fire at most once per timer run — see _startTimer

/** Registered by AuthContext. Not required — a store used outside the app
 * (a test, a standalone tool) just keeps degrading silently as before. */
export function setUnauthorizedHandler(fn) {
  _onUnauthorized = typeof fn === 'function' ? fn : null
}

const _isMobile =
  typeof window !== 'undefined' &&
  ('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.innerWidth <= 640)
// While the market is fully CLOSED (overnight 20:00–04:00 ET, weekends, holidays) nothing
// trades, and the server holds each price for 15 s anyway, so a 2 s poll re-reads the same
// answer. Measured on production 2026-10-17 (a Saturday): one idle screener tab sent 31
// /api/live-prices requests a minute. Pre-market and after hours keep the fast cadence (ext
// prices move then). The cadence is re-read before every poll, so a tab left open overnight
// speeds back up at 04:00 without a reload.
export const CLOSED_INTERVAL_MS = 30000
function _marketClosed() {
  try {
    const s = sessionState(new Date(serverNow()))
    return !(s.isOpen || s.isPremarket || s.isExtended)
  } catch {
    return false // an unreadable clock never slows a live market
  }
}
// ⭐ (2026-11-25) While the pushed list prices are healthy (lib/quotePush.js, flag-gated) the poll is only the
// fallback and the source of prev close / day OHLC / session: it slows to PUSH_HEALTHY_POLL_MS. The push
// going unhealthy polls at once and the normal cadence returns (the onHealth handler below).
// Within BOUNDARY_WINDOW_MS of a session boundary (04:00, 09:30, 16:00, 20:00 ET, half days included) the
// poll keeps its normal cadence even while the push is healthy (review of #2751, C): the REST row is what
// says which session a pushed print belongs to (regular `price` vs extended `ext_price`).
export const BOUNDARY_WINDOW_MS = 60000
function _nearBoundary() {
  try {
    const now = new Date(serverNow())
    const t = now.getTime()
    const s = sessionState(now)
    if (s.boundaryAt && t - s.boundaryAt.getTime() <= BOUNDARY_WINDOW_MS) return true
    const n = nextBoundary(now)
    return !!(n && n.at.getTime() - t <= BOUNDARY_WINDOW_MS)
  } catch {
    return true // an unreadable clock keeps the normal cadence
  }
}
// ⭐ (2026-12-06, production) A LIST HOLDING A CURRENCY PAIR KEEPS A LIVE CADENCE. A pair trades every hour of every day
// and its row is its own quote (api/routers/live_prices.py `_pair_rows`), never on the quote push: with the stock market
// closed (evenings, all weekend) or the push healthy, BTCUSD's row moved every 30 s / 15 s. Shape only (letters and
// digits, then USD: lib/cryptoPairs PAIR_SHAPE), so the server decides what is a pair; a stock-only list is unchanged.
export const PAIR_LIST_POLL_MS = 5000
const _PAIR_SHAPE = /^[A-Z0-9]{1,20}USD$/
function _holdsPair() {
  for (const k of _refcounts.keys()) if (typeof k === 'string' && _PAIR_SHAPE.test(k)) return true
  return false
}
const _intervalMs = () => {
  const pairCap = _holdsPair() ? PAIR_LIST_POLL_MS : Infinity
  if (_marketClosed()) return Math.min(CLOSED_INTERVAL_MS, pairCap)
  const base = _isMobile ? 4000 : 2000 // mobile ×2, as useMobileSWR
  const qp = getQuotePush()
  return qp && qp.isHealthy() && !_nearBoundary() ? Math.min(Math.max(base, PUSH_HEALTHY_POLL_MS), Math.max(base, pairCap)) : base
}

function _union() {
  return [...new Set(_refcounts.keys())].filter(Boolean).sort()
}

// (2026-12-15) each reader's re-render goes to the live readouts' gate first (lib/liveUiGate: a measured slow device holds it for
// one input-quiet task per LIVE_UI_CADENCE_MS); no gate, or a fast device: at once, as before. `_prices` is current either way.
function _emit() {
  for (const l of _listeners) if (!(liveUiGate && liveUiGate(l))) l()
}

// (2026-11-25, review of #2749) /api/live-prices INSTRUMENT fields: times that move on every server
// refetch while the price does not. They never make an entry "changed" (else every poll after a
// refetch re-renders every subscriber with identical prices); an unchanged row keeps the entry,
// and so the fetch time, of the poll that first delivered its price.
const _INSTRUMENT_FIELDS = new Set(['fetched_at_ms', 'observed_ms', 'last_trade_ms'])
const _shownKeys = (o) => Object.keys(o).filter((k) => !_INSTRUMENT_FIELDS.has(k))

/** Same flat entry (every field but the instruments `Object.is`-equal). A nested value compares by
 *  reference, so it reads as changed -- the safe direction: an extra render, never a missed price. */
function _sameEntry(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  const ka = _shownKeys(a)
  if (ka.length !== _shownKeys(b).length) return false
  for (const k of ka) if (!Object.is(a[k], b[k])) return false
  return true
}

/** Rows just read (`{ SYM: row }`) into the store. */
function _applyRows(next) {
  // MERGE, don't wholesale-replace. A poll that momentarily omits a ticker
  // (Massive timeout / partial batch) or returns a degraded entry (no real
  // price) must NOT wipe the last-good value — that's what made every quote
  // flash to 0.00% and the after-hours "Post" price vanish every few minutes.
  // We keep the last-good entry for anything missing/degraded and only apply
  // entries that carry a real price (the WHOLE prior entry — incl. its ext /
  // after-hours price — is preserved when this poll's entry is degraded).
  const merged = { ..._prices }
  // Lane w9-10 (render storms): a poll whose entries did not move keeps the PREVIOUS entry
  // objects, and a poll that moved nothing at all emits nothing. Every subscriber re-rendered
  // on every 2 s poll even after hours (four terminal panels, four headlines, all static), and
  // a reused entry is what lets `useLivePrices` skip a caller whose own slice is unchanged.
  let changed = false
  const qp = getQuotePush()
  const pushOn = !!qp && qp.isHealthy()
  for (const sym in next) {
    const nv = next[sym]
    if (!nv || typeof nv !== 'object') continue
    const price = Number(nv.price)
    if (!Number.isFinite(price) || price <= 0) continue // degraded → keep last-good
    const prev = merged[sym]
    // Preserve the after-hours "Post" price if this poll momentarily dropped it
    // while nothing actually traded (identical price) — Massive intermittently
    // omits lastTrade on the weekend / after hours. A real new session MOVES the
    // price, so this never pins a stale ext once regular trading resumes.
    let entry = (prev && nv.ext_price == null && prev.ext_price != null && price === Number(prev.price))
      ? { ...nv, ext_price: prev.ext_price, ext_session: prev.ext_session }
      : nv
    // A healthy push is newer than this (server-cached) answer: keep its price on the row.
    if (pushOn) {
      const q = qp.getPushedQuote(sym)
      if (q) entry = qp.overlayPushed(entry, q)
    }
    if (_sameEntry(prev, entry)) continue          // keep `prev` (already in `merged`)
    merged[sym] = entry
    changed = true
  }
  if (!changed) return                              // nothing moved: no new snapshot, no renders
  _prices = merged
  _emit()
}

// ⭐ (2026-12-26) COINS KEEP THEIR PRICES WHILE WEB RESTARTS. This poll is web's alone, and a release takes web away for
// about 25 s. A coin's rows have a second door that the edge can have answered by another server (GET /api/crypto/rows,
// edge/bars-edge-router/coins.js), so a poll that fails, or has said nothing for PAIR_ROWS_AFTER_MS, asks for its coins
// there, and again every PAIR_LIST_POLL_MS while it still hangs. A list without a coin asks nothing more than it did, and
// a poll that answers in time never does.
export const PAIR_ROWS_URL = '/api/crypto/rows?tickers='
export const PAIR_ROWS_AFTER_MS = 1500
const PAIR_ROWS_TIMEOUT_MS = 8000

// ⭐ (2026-12-28, owner: "tick by tick") A LIST'S COINS MOVE EVERY 2 S. The server reads them that often now, and this poll
// asks for every stock beside them, so it stays at its own pace and the coins alone are asked at their own door. Not while
// the poll itself is that fast (the stock market open), never two at once, never while hidden.
export const COIN_ROWS_MS = 2000
let _coinTimer = null
let _coinAsking = false
let _coinLandedAt = -1 // when the coins' own rows last landed: a poll sent before that brings older ones
const _coinsOf = (tickers) => tickers.filter((s) => s.length > 4 && _PAIR_SHAPE.test(s)).slice(0, _MAX_TICKERS_PER_REQUEST)
function _scheduleCoins() {
  if (_coinTimer != null || _coinAsking || !_holdsPair()) return
  _coinTimer = setTimeout(async () => {
    _coinTimer = null
    const pairs = _coinsOf(_union())
    const shown = !(typeof document !== 'undefined' && document.hidden)
    if (pairs.length && shown && !_pollFailed && !_unauthorizedFired && !_inflight && _intervalMs() > COIN_ROWS_MS) {
      _coinAsking = true
      await _askPairRows(pairs)
      _coinAsking = false
    }
    _scheduleCoins()
  }, COIN_ROWS_MS)
}

let _pollFailed = false // the last poll failed: the next one asks for its coins at once
async function _askPairRows(pairs) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
  const t = ac ? setTimeout(() => { try { ac.abort() } catch { /* noop */ } }, PAIR_ROWS_TIMEOUT_MS) : null
  try {
    const r = await fetch(PAIR_ROWS_URL + pairs.join(','), ac ? { signal: ac.signal } : undefined)
    const body = r.ok ? await r.json() : null
    if (body && typeof body === 'object' && _refcounts.size > 0) { _coinLandedAt = monoNow(); _applyRows(body) }
  } catch { /* the next poll asks again */ } finally { if (t) clearTimeout(t) }
}
/** Watch one poll of `tickers` for its coins. Returns what to call when it settles (`failed`: no answer from web). */
function _pairRowsBeside(tickers) {
  const pairs = _coinsOf(tickers)
  if (!pairs.length) return () => {}
  let asked = false
  let timer = null
  const ask = () => { asked = true; _askPairRows(pairs); timer = setTimeout(ask, PAIR_LIST_POLL_MS) }
  timer = setTimeout(ask, _pollFailed ? 0 : PAIR_ROWS_AFTER_MS)
  return (failed) => {
    clearTimeout(timer)
    if (failed && !asked) _askPairRows(pairs)
    _pollFailed = failed
  }
}

async function _poll() {
  // If a poll is already running, mark that another is wanted (e.g. the union
  // just grew) and re-run once it finishes — so newly-added tickers populate
  // immediately instead of waiting a full interval.
  if (_inflight) {
    _pollAgain = true
    return
  }
  if (typeof document !== 'undefined' && document.hidden) return // paused when hidden
  const tickers = _union()
  if (tickers.length === 0) return
  _inflight = true
  const polledAt = monoNow()
  // Bound the request. WITHOUT this, a fetch that never settles — OS sleep/wake or a
  // Wi-Fi switch tears down the socket mid-flight, or the backend hangs — leaves the
  // `await` pending forever, so `_inflight` never clears and EVERY app-wide quote
  // freezes until a manual refresh. The AbortController guarantees the promise
  // settles (rejects) so `finally` always runs.
  const _ac = typeof AbortController !== 'undefined' ? new AbortController() : null
  const settled = _pairRowsBeside(tickers)
  let failed = true
  const _timeout = _ac ? setTimeout(() => { try { _ac.abort() } catch { /* noop */ } }, 10000) : null
  try {
    // Split into ≤250-ticker chunks — the backend hard-rejects (400) an oversized
    // request rather than truncating it, so a single fetch over the union would
    // fail for EVERY subscribed ticker, not just the ones past the cap. Chunks
    // fetch in parallel and merge; a failed/aborted chunk just leaves its tickers
    // absent from `next`, which the merge below already treats as "keep last-good".
    const chunks = []
    for (let i = 0; i < tickers.length; i += _MAX_TICKERS_PER_REQUEST) {
      chunks.push(tickers.slice(i, i + _MAX_TICKERS_PER_REQUEST))
    }
    const parts = await Promise.all(chunks.map((chunk) => {
      const sentAt = monoNow()
      return fetch(`/api/live-prices?tickers=${chunk.join(',')}`, _ac ? { signal: _ac.signal } : undefined)
        .then((r) => {
          // ⭐ (2026-11-25) the poll every member already makes, every few seconds: a sample of the server's clock for
          // every roll decision (lib/serverClock.js), refused there when the answer could have come from a cache
          try {
            const h = r.headers
            noteServerDate(h?.get?.('date'), { sentAt, receivedAt: monoNow(), age: h?.get?.('age') ?? null, cacheControl: h?.get?.('cache-control') ?? null })
          } catch { /* a sample only */ }
          // A 401 is the backend answering "no", never a transient blip — treat it
          // as the distinct signal it is (see the OI-17 note above), not silence.
          if (r.status === 401 && !_unauthorizedFired) {
            _unauthorizedFired = true
            _onUnauthorized?.()
          }
          if (!r.ok) return r.status < 500 ? CHUNK_REFUSED : CHUNK_FAILED
          return r.json().then((body) => ({ ok: true, body, tickers: chunk, at: serverNow() }))
        })
        .catch(chunkFailed)
    }))
    failed = parts.some((p) => !p.ok && !p.refused)
    // TERM-033: each chunk is a TAGGED outcome, never a null that looks like an empty
    // answer. Every chunk failed → keep last prices, retry next tick.
    if (parts.every((p) => !p.ok)) return
    const next = {}
    for (const part of parts) {
      if (part.ok && part.body && typeof part.body === 'object') Object.assign(next, part.body)
    }
    _answered = parts.filter((p) => p.ok && p.body && typeof p.body === 'object')
    if (_coinLandedAt > polledAt) for (const s of _coinsOf(Object.keys(next))) delete next[s]
    _applyRows(next)
  } catch {
    // transient (network blip / brief restart / timeout-abort) — keep last prices, retry next tick
  } finally {
    if (_timeout) clearTimeout(_timeout)
    settled(failed)
    _inflight = false
    if (_pollAgain) {
      _pollAgain = false
      _poll()
    }
  }
}

// A self-rescheduling timeout rather than a fixed setInterval, so each wait reads the
// session's cadence afresh (see CLOSED_INTERVAL_MS).
function _schedule() {
  _timer = setTimeout(() => {
    _timer = null
    _poll()
    if (_refcounts.size > 0) _schedule()
  }, _intervalMs())
}

function _startTimer() {
  if (_timer != null) return
  _unauthorizedFired = false // re-arm: a fresh subscriber set / tab refocus deserves its own check
  _schedule()
  _scheduleCoins()
}

function _stopTimer() {
  if (_timer != null) {
    clearTimeout(_timer)
    _timer = null
  }
  if (_coinTimer != null) { clearTimeout(_coinTimer); _coinTimer = null }
}

// Pause polling while the tab is hidden; resume (and fetch immediately) on return.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      _stopTimer()
    } else if (_refcounts.size > 0) {
      _poll()
      _startTimer()
    }
  })
}

/** Register interest in a list of tickers. Returns an unregister fn. */
export function registerTickers(list) {
  const tickers = expandRatioTickers(list)   // a ratio is priced from its legs (lib/ratioQuote)
  let grew = false
  for (const t of tickers) {
    if (!_refcounts.has(t)) grew = true
    _refcounts.set(t, (_refcounts.get(t) || 0) + 1)
  }
  if (_refcounts.size > 0) _startTimer()
  _scheduleCoins() // a coin joining a list already running
  _pushTickers()
  if (grew) _poll() // new ticker(s) — populate fast instead of waiting a full interval
  return function unregister() {
    for (const t of tickers) {
      const c = (_refcounts.get(t) || 0) - 1
      if (c <= 0) _refcounts.delete(t)
      else _refcounts.set(t, c)
    }
    _pushTickers()
    if (_refcounts.size === 0) {
      _stopTimer()
      _prices = {}
      _emit()
    }
  }
}

/**
 * ⭐ (2026-12-30) THE QUOTE OF THE TICKER A MEMBER IS TYPING, BEFORE ENTER (data/barStore/prefetch `tailAhead`, its 'guess' lane).
 * The chart header's day change asked for its ticker only once the switch had drawn, with every list of the page in one request
 * and behind a poll already on its way: on production it came 249 ms after Enter at p75, 415 at p90 (rig 52598632953). This row is
 * asked for alone and at once, so the header finds it here. It joins no list: the poll, its cadence and the pushed set are as
 * they were, and the header's own registration polls at once as before. Nothing for a ticker the poll already carries.
 * ⛔ A row that came meanwhile (the poll's, a push's) is newer than this answer and is kept.
 */
export const QUOTE_AHEAD_MS = 5000 // one ticker is asked again this long after at the earliest
let _aheadSym = null
let _aheadAt = -Infinity
export function quoteAhead(sym) {
  const legs = expandRatioTickers([sym]).filter((t) => t && !_refcounts.has(t))
  const id = legs.join(',')
  if (!id || !_refcounts.size || (id === _aheadSym && monoNow() - _aheadAt < QUOTE_AHEAD_MS)) return
  _aheadSym = id
  _aheadAt = monoNow()
  const held = legs.map((t) => _prices[t])
  fetch(`/api/live-prices?tickers=${id}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((body) => {
      if (!body || typeof body !== 'object' || !_refcounts.size) return
      const next = {}
      legs.forEach((t, i) => { if (_prices[t] === held[i]) next[t] = body[t] })
      _applyRows(next)
    })
    .catch(() => { /* the header's own poll asks */ })
}

// ── pushed list prices (lib/quotePush.js) ──────────────────────────────────
// A batch arrives on an animation frame (quotePush batches per frame): each row that already has its REST
// entry (prev close, session) takes the pushed price, and one emit repaints every changed row.
function _applyPushed(batch) {
  const qp = getQuotePush()
  if (!qp || !qp.isHealthy()) return
  let merged = null
  for (const sym in batch) {
    const cur = (merged || _prices)[sym]
    if (!cur) continue                                // no REST entry yet: the first poll brings it
    const next = qp.overlayPushed(cur, batch[sym])
    if (next === cur) continue
    if (!merged) merged = { ..._prices }
    merged[sym] = next
  }
  if (!merged) return
  _prices = merged
  // COMMIT IN THIS FRAME: a setState from a store listener is a default-priority render scheduled as a task,
  // which runs after the frame paints (one more frame, ~16 ms). flushSync renders the changed rows now.
  try { flushSync(_emit) } catch { _emit() }
}
function _onPushHealth(healthy) {
  if (healthy || _refcounts.size === 0) return
  _stopTimer()
  _poll()
  _startTimer()
}

// Wired when lib/quotePush has loaded (only with the client flag on): never at this module's load.
let _pushWired = false
function _wirePush(qp) {
  if (!_pushWired) {
    _pushWired = true
    qp.onQuotes(_applyPushed, 'livePriceStore')
    qp.onHealth(_onPushHealth, 'livePriceStore')
  }
  qp.setTickers('rest', _union)   // the function, not the list: read once, when the push rebuilds (quotePush.setTickers)
}
function _pushTickers() {
  const qp = getQuotePush()
  if (qp) _wirePush(qp)
  else whenQuotePush(_wirePush)
}

/** ⭐ (2026-11-29, 3C) THE BOOT'S FIRST QUOTES for the board's watchlists (lib/bootWatchQuotes.js): an `/api/live-prices`
 *  answer merged into the store as a poll's would be, but ONLY where the store has no entry yet (a poll's or a push's
 *  answer is never overwritten by this earlier one). Entries without a real price are skipped. Market data. */
export function seedPrices(body) {
  if (!body || typeof body !== 'object') return false
  let merged = null
  for (const sym in body) {
    const nv = body[sym]
    if (!nv || typeof nv !== 'object') continue
    const price = Number(nv.price)
    if (!Number.isFinite(price) || price <= 0) continue
    if (_prices[sym]) continue
    if (!merged) merged = { ..._prices }
    merged[sym] = nv
  }
  if (!merged) return false
  _prices = merged
  _emit()
  return true
}

export function subscribe(listener) {
  _listeners.add(listener)
  return () => _listeners.delete(listener)
}

export function getSnapshot() {
  return _prices
}

/** (2026-12-29) When the last poll's answer came WITHOUT a row for `sym`, though it was asked (epoch ms, the server's clock); null when
 *  it had one or was not asked. In session the route leaves out a ticker whose day at the vendor is still zero, and one it could not
 *  read: the row this store keeps says neither (data/barStore/quietDaily.js). A failed request says nothing. */
export function leftOutAt(sym) {
  for (const p of _answered) if (p.tickers.includes(sym)) return p.body[sym] ? null : p.at
  return null
}

export function pollNow() {
  _poll()
}

// Test-only reset hook.
export function __resetForTest() {
  _refcounts.clear()
  _prices = {}
  _listeners.clear()
  _stopTimer()
  _inflight = false
  _pollAgain = false
  _answered = []
  _aheadSym = null
  _aheadAt = -Infinity
  _coinAsking = false
  _coinLandedAt = -1
  _pollFailed = false
  _onUnauthorized = null
  _unauthorizedFired = false
}

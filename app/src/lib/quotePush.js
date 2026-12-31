// Pushed real-time list prices: the client of /api/stream/quotes (api/routers/quote_stream.py).
//
// ONE pooled EventSource carries the union of every list price the tab shows (livePriceStore's tickers and
// priceStreamManager's), split only past MAX_QUOTE_SYMBOLS. The server writes ONE message per wake,
// `[server write ms, [sym, price, day volume, trade ms], ...]`, every price change leaving on the ingest
// batch that brought it. Quotes are held here and handed to the stores ONCE, on the next animation frame,
// as one batch: latest per symbol wins inside the frame, and a list of 100 names repaints at most once a
// frame (never per message, never on a 1 s timer). The stores commit inside that frame (livePriceStore).
//
// A ticker-set change is MAKE BEFORE BREAK (review of #2751, D): the new connection opens while the old one
// keeps delivering, health and pushed quotes are kept, and the old one closes when the new one is open (or
// after RESUBSCRIBE_GRACE_MS, when a replacement that never opened stops counting as healthy).
//
// The REST poll (hooks/livePriceStore) stays the fallback: while this push is healthy it slows to
// PUSH_HEALTHY_POLL_MS (it still brings prev close, day OHLC and the session); the moment the push is not
// healthy (a `status {live:false}`, an error, silence past the watchdog) every listener is told and the
// poll returns to its normal cadence at once. Hidden-tab rules are the poll's own, unchanged; the push
// closes after HIDDEN_CLOSE_MS hidden and reopens on return (a snapshot arrives with the first frame).
//
// ON BY DEFAULT since 2026-12-08 (lib/quotePushGate.js quotePushFlagOn: the canary and the rules are there), AND only
// while the server's QUOTE_STREAM_ENABLED is set (off it answers 503 and this backs off and keeps polling).
// KILL SWITCH: `localStorage['uct.quotePush.disabled'] = '1'` beats both. Read on every union change,
// so no reload is needed.
//
// THE EDGE ENTITLEMENT (2026-12-08). stream-edge admits this stream by the `uct_chart_edge` cookie alone (a short
// life, api/chart_edge_token.py ttl_seconds; re-minted only by /api/auth/me); an expired one is refused and the Worker
// serves the stream from web instead, the leader this push exists to spare (edge/bars-edge-router/stream.js FALLBACK).
// So, exactly as lib/barsStreamManager does and through the same keeper (lib/edgeEntitlement.js, one timer for both):
// while any connection is wanted (a bucket exists) the keeper is held; a reopen after the hidden-tab close re-mints
// first (the keeper let go meanwhile); and a connection REFUSED before it opened (the browser gives up: readyState
// CLOSED) re-mints ONCE, then reconnects at once.
// Health, the fallback and the poll are unchanged by any of it.
//
// THE HOST'S 15 MINUTES (2026-12-31). The servers' host ends every connection at 15 minutes. The lists then fell back to the
// poll for the two seconds and more until the next one stood, four times an hour, on every page. So a connection is replaced
// BEFORE that, while it still delivers (`_renew`), as a chart's is (lib/barsStreamManager.js RENEW_MS): the new one takes its place
// when it has said hello and that its feed is live, health never changes and nobody polls. One that does not stand is let go, the old
// one goes on, and it is tried again. `uct.liveRenew` = '0' (and what switches the charts' off: data/barStore/liveSoonSwitch.js) goes
// back to the cut.
//
// Measuring it (what a live measurement reads): getPushStats() — trade->receive (browser clock vs the
// exchange's trade time: includes clock skew), serialise->receive (server wall clock at serialisation vs
// the browser: skew too), receive->apply (the frame wait, same clock). Also window.__uctQuotePush when on.

import { STREAM_WATCHDOG_MS, STREAM_WATCHDOG_TICK_MS } from '../utils/streamStatus'
import { _applyLiveChange, _applyLiveExtPrice } from './liveQuoteMerge'
import { quotePushFlagOn, __resetQuotePushFlagForTest } from './quotePushGate'
// The transport is constructed by a pool entry point (lib/panelContract.rail.test.js): this module is loaded
// lazily (lib/quotePushGate.js), so it opens its connection through the prices pool.
import { openQuotesEventSource } from './priceStreamManager'
import { isPageUnloading, notifySoon } from './pageUnloading'
import { holdEdgeFresh, remintEdge } from './edgeEntitlement'
import { isDeskHidden, onDeskHiddenChange } from './deskVisibility'
import { renewOn } from '../data/barStore/liveSoonSwitch'

export const QUOTE_PUSH_PATH = '/api/stream/quotes'
export const MAX_QUOTE_SYMBOLS = 250            // mirror of api/routers/quote_stream.py MAX_QUOTE_SYMBOLS
export const PUSH_HEALTHY_POLL_MS = 15000       // the REST poll's cadence while the push is healthy
export const SET_DEBOUNCE_MS = 250              // a page transition rebuilds once, not per component
export const HIDDEN_CLOSE_MS = 60000
export const RESUBSCRIBE_GRACE_MS = 5000
/** The age at which a connection is replaced, each in a minute of its own (the pages a release reconnected together stay apart), and
 *  how long the new one has to stand, and how long after a failed one the next is tried. */
export const RENEW_MS = 13 * 60_000
export const RENEW_SPREAD_MS = 60_000
export const RENEW_AGAIN_MS = 20_000
// The batched wire (api/routers/quote_stream.py WIRE_VERSION). Declared in the URL; a connection counts as healthy
// only after the server's hello repeats it, so a mismatch (an old bundle, an old server) polls REST instead.
export const WIRE_VERSION = 2
// THE SMOOTHNESS GUARD (review of #2751, round 2; the idea of #2758's long-task guard, measured by frame lateness
// so Safari has it too): a frame that runs LONG_FRAME_MS or more after it was asked for is a long frame. Each
// one doubles the minimum gap between two commits (from COMMIT_GAP_MIN_MS up to COMMIT_GAP_CAP_MS, ~4 Hz);
// each quiet LONG_FRAME_RECOVER_MS halves it back, to 0 (every frame). Quotes waiting meanwhile coalesce, latest
// wins. A frame later than LONG_FRAME_IGNORE_MS was a throttled or hidden tab, not a long frame.
export const LONG_FRAME_MS = 50
export const COMMIT_GAP_MIN_MS = 32
export const COMMIT_GAP_CAP_MS = 250
export const LONG_FRAME_RECOVER_MS = 2000
const LONG_FRAME_IGNORE_MS = 500
const INITIAL_RETRY_MS = 2000
const RETRY_CAP_MS = 60000
const STATS_CAP = 512

const _owners = new Map()        // owner -> Set(sym), or the function that names them (setTickers)
let _setTimer = null
let _buckets = []                // [{ key, tickers, es, connected, live, lastMsg, retryDelay, reconnectTimer, graceUntil, renewAt, next, of }]
let _retiring = []               // replaced buckets still delivering until their replacements open
let _graceTimer = null
const _quotes = new Map()        // sym -> { price, volume, trade_ts, sent_ms, recv }
let _pending = null              // sym -> quote, waiting for the next frame
let _raf = null
let _rafAskedAt = 0
let _retryTimer = null
let _gapMs = 0
let _lastLongAt = -Infinity
let _lastCommitAt = -Infinity
const _quoteSinks = new Set()
const _healthSinks = new Set()
const _sinkKeys = new Map()      // key -> the quote sink registered under it (a store's own key)
const _healthKeys = new Map()
let _healthy = false
let _watchdog = null
let _hiddenTimer = null
let _closedForHidden = false
let _reopening = false           // a hidden-close reopen waiting on its re-mint
const _stats = { tradeToRecv: [], sentToRecv: [], recvToApply: [], frames: 0, batches: 0 }

// ── the flag ────────────────────────────────────────────────────────────────

export function quotePushEnabled() {
  return quotePushFlagOn()
}

// ── subscriptions ───────────────────────────────────────────────────────────

/** Replace `owner`'s ticker set (livePriceStore: 'rest', priceStreamManager: 'stream'). Debounced.
 *  ⚡ (2026-12-29) `tickers` may be THE FUNCTION THAT NAMES THEM, read once, when the debounce ends. Both stores hand over
 *  theirs: they call here on every registration, and a press that swaps to a drawn chart makes two inside its handler (the
 *  chart leaving, the chart coming), each of which sorted and upper-cased the page's whole list for an answer nobody reads
 *  for SET_DEBOUNCE_MS (1.4-1.6 ms a press at 3x CPU, 95 traced presses). */
export function setTickers(owner, tickers) {
  if (typeof tickers === 'function') _owners.set(owner, tickers)
  else {
    const set = new Set()
    for (const t of tickers || []) if (t) set.add(String(t).toUpperCase())
    if (set.size) _owners.set(owner, set)
    else _owners.delete(owner)
  }
  if (_setTimer) clearTimeout(_setTimer)
  _setTimer = setTimeout(_rebuild, SET_DEBOUNCE_MS)
}

function _union() {
  const all = new Set()
  for (const s of _owners.values()) for (const t of (typeof s === 'function' ? s() : s)) if (t) all.add(String(t).toUpperCase())
  return [...all].sort()
}

function _rebuild() {
  _setTimer = null
  const wasHealthy = isHealthy()
  const union = quotePushEnabled() && !_closedForHidden ? _union() : []
  const chunks = []
  for (let i = 0; i < union.length; i += MAX_QUOTE_SYMBOLS) chunks.push(union.slice(i, i + MAX_QUOTE_SYMBOLS))
  const byKey = new Map(_buckets.map((b) => [b.key, b]))
  const next = []
  for (const chunk of chunks) {
    const key = chunk.join(',')
    const had = byKey.get(key)
    if (had) { byKey.delete(key); next.push(had); continue }
    const b = _bucket(chunk, key, wasHealthy ? Date.now() + RESUBSCRIBE_GRACE_MS : 0)
    next.push(b)
    _connect(b)
  }
  const keepOld = wasHealthy && next.some((b) => !_ready(b))
  for (const gone of byKey.values()) {
    _letGo(gone)
    if (keepOld) _retiring.push(gone)
    else _teardown(gone)
  }
  _buckets = next
  holdEdgeFresh('quotes', _buckets.length > 0)     // while any quote connection is wanted (lib/edgeEntitlement.js)
  if (_retiring.length && !keepOld) _retireAll()
  if (keepOld && !_graceTimer) _graceTimer = setTimeout(_endGrace, RESUBSCRIBE_GRACE_MS)
  if (_buckets.length && !_watchdog) _watchdog = setInterval(_sweep, STREAM_WATCHDOG_TICK_MS)
  if (!_buckets.length && _watchdog) { clearInterval(_watchdog); _watchdog = null }
  _updateHealth()
}

function _bucket(tickers, key, graceUntil = 0) {
  return { key, tickers, es: null, connected: false, live: null, wire: null, lastMsg: Date.now(),
    retryDelay: INITIAL_RETRY_MS, reconnectTimer: null, reminted: false, remint: null, graceUntil,
    renewAt: Infinity,           // when this connection is old enough to be replaced (set as it opens)
    next: null, nextAt: 0,       // the one that will take its place, since when it is on its way
    of: null }                   // ...and whose place this one will take: until then it is in no list
}

/** `b` is about to be ended by the host: a new connection of the same names opens beside it. */
function _renew(b) {
  const n = _bucket(b.tickers, b.key)
  n.of = b
  b.next = n
  b.nextAt = Date.now()
  _connect(n)
}

/** The one on its way to `b`'s place is not coming: `b` goes on, and is asked again in a while. */
function _letGo(b) {
  const n = b.next
  if (!n) return
  b.next = null
  b.renewAt = Date.now() + RENEW_AGAIN_MS
  n.of = null
  _teardown(n)
}

/** `n` takes the place of the one it was opened for, which closes: once it is ready, and says its feed is live where the old one did
 *  (the server says so right after its hello). A good one is never left for one without prices. */
function _takeOver(n) {
  const old = n.of
  if (!_ready(n) || (n.live !== true && old.live !== null)) return
  n.of = null
  old.next = null
  _buckets = _buckets.map((b) => (b === old ? n : b))
  _teardown(old)
}

function _retireAll() {
  for (const b of _retiring) _teardown(b)
  _retiring = []
  if (_graceTimer) { clearTimeout(_graceTimer); _graceTimer = null }
}

function _endGrace() {
  _graceTimer = null
  _retireAll()
  for (const b of _buckets) b.graceUntil = 0
  _updateHealth()
}

function _teardown(b) {
  _letGo(b)
  if (b.reconnectTimer) { clearTimeout(b.reconnectTimer); b.reconnectTimer = null }
  b.remint = null
  if (b.es) { try { b.es.close() } catch { /* closed */ } b.es = null }
  b.connected = false
}

function _connect(b) {
  const es = openQuotesEventSource(`${QUOTE_PUSH_PATH}?tickers=${b.key}&v=${WIRE_VERSION}`)
  if (!es) return
  b.es = es
  b.lastMsg = Date.now()
  let opened = false
  const touch = () => { b.lastMsg = Date.now() }
  es.onopen = () => {
    if (b.es !== es) return
    opened = true
    b.connected = true
    b.retryDelay = INITIAL_RETRY_MS
    b.reminted = false
    b.renewAt = Date.now() + RENEW_MS + Math.random() * RENEW_SPREAD_MS
    touch()
    _updateHealth()
  }
  es.onmessage = (e) => {
    if (b.es !== es) return
    touch()
    const m = parseMessage(e.data)
    if (m) for (const q of m.quotes) _onQuote(q, m.sentMs)
  }
  es.addEventListener('status', (e) => {
    if (b.es !== es) return
    touch()
    try { b.live = !!JSON.parse(e.data).live } catch { /* malformed */ }
    if (b.of) _takeOver(b)
    _updateHealth()
  })
  es.addEventListener('hello', (e) => {
    if (b.es !== es) return
    touch()
    try { b.wire = Number(JSON.parse(e.data).v) || null } catch { b.wire = null }
    if (_ready(b)) {
      if (b.of) _takeOver(b)
      b.graceUntil = 0
      if (_retiring.length && _buckets.every(_ready)) _retireAll()
    }
    _updateHealth()
  })
  es.addEventListener('heartbeat', () => { if (b.es === es) touch() })
  es.onerror = () => {
    // (2026-11-29) the document is being replaced (lib/pageUnloading.js): the detach's abort, not a network error
    if (isPageUnloading()) return
    if (b.es !== es) return
    if (b.of) { _letGo(b.of); return }
    // REFUSED: the answer was not a 200 event stream, so the browser gave up before it opened (readyState CLOSED;
    // EventSource hides the status). An expired edge entitlement is refused this way: re-mint ONCE per refusal streak
    // (a successful open ends the streak), then reconnect as soon as /me has answered. A further refusal backs off.
    const refused = !opened && es.readyState === 2
    try { es.close() } catch { /* closed */ }
    b.es = null
    b.connected = false
    b.live = null
    b.wire = null
    b.graceUntil = 0
    if (refused && !b.reminted) {
      b.reminted = true
      const ticket = {}
      b.remint = ticket
      remintEdge().then(() => {
        if (b.remint !== ticket) return              // torn down (or replaced) meanwhile
        b.remint = null
        if (_buckets.includes(b) && !b.es && quotePushEnabled()) _connect(b)
      })
      _updateHealth({ soon: true })
      return
    }
    const delay = b.retryDelay
    b.retryDelay = Math.min(delay * 2, RETRY_CAP_MS)
    b.reconnectTimer = setTimeout(() => {
      b.reconnectTimer = null
      if (_buckets.includes(b) && quotePushEnabled()) _connect(b)
    }, delay)
    _updateHealth({ soon: true })
  }
}

function _sweep() {
  const now = Date.now()
  for (const b of _buckets) {
    if (b.es && now - b.lastMsg > STREAM_WATCHDOG_MS) {
      _teardown(b)
      b.live = null
      b.retryDelay = INITIAL_RETRY_MS
      _connect(b)
    } else if (b.next) {
      if (now - b.nextAt >= RENEW_AGAIN_MS) _letGo(b)      // it opened and never said hello, or never opened
    } else if (_ready(b) && now >= b.renewAt && renewOn()) _renew(b)
  }
  _updateHealth()
}

// ── frames -> the next animation frame ──────────────────────────────────────

/** One write: `[write ms, ["AAPL",231.45,12345678,1732550000123], ...]` -> { sentMs, quotes }, or null. */
export function parseMessage(data) {
  let a
  try { a = JSON.parse(data) } catch { return null }
  if (!Array.isArray(a) || !a.length || typeof a[0] !== 'number' || !Number.isFinite(a[0])) return null
  const quotes = []
  for (let i = 1; i < a.length; i++) {
    const q = _quote(a[i])
    if (q) quotes.push(q)
  }
  return { sentMs: a[0], quotes }
}

/** `["AAPL",231.45,12345678,1732550000123]` (as JSON text) -> a quote, or null for anything else. */
export function parseFrame(data) {
  let a
  try { a = JSON.parse(data) } catch { return null }
  return _quote(a)
}

function _quote(a) {
  if (!Array.isArray(a) || a.length < 2 || typeof a[0] !== 'string' || !a[0]) return null
  const price = a[1]
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  return { sym: a[0].toUpperCase(), price, volume: num(a[2]), trade_ts: num(a[3]) }
}

function _sample(arr, v) {
  if (!Number.isFinite(v)) return
  arr.push(v)
  if (arr.length > STATS_CAP) arr.shift()
}

function _onQuote(q, sentMs) {
  // Never older over newer (review of #2751, round 2): two connections overlap during make-before-break (and two
  // quote-edge replicas would), each with its own write timing. A quote older than the one held is dropped.
  const held = (_pending && _pending.get(q.sym)) || _quotes.get(q.sym)
  if (held && q.trade_ts != null && held.trade_ts != null && q.trade_ts < held.trade_ts) return
  const recv = Date.now()
  const quote = { price: q.price, volume: q.volume, trade_ts: q.trade_ts, sent_ms: sentMs ?? null, recv }
  _stats.frames += 1
  if (q.trade_ts != null) _sample(_stats.tradeToRecv, recv - q.trade_ts)
  if (sentMs != null) _sample(_stats.sentToRecv, recv - sentMs)
  ;(_pending ||= new Map()).set(q.sym, quote)
  _askFrame()
}

function _askFrame() {
  if (_raf != null || _retryTimer != null) return
  _rafAskedAt = Date.now()
  _raf = _requestFrame(_applyFrame)
}

/** The commit gap in force now, recovering lazily: halved once per quiet LONG_FRAME_RECOVER_MS, then 0. */
function _gapNow(now) {
  while (_gapMs > 0 && now - _lastLongAt >= LONG_FRAME_RECOVER_MS) {
    _gapMs = _gapMs / 2 < COMMIT_GAP_MIN_MS ? 0 : _gapMs / 2
    _lastLongAt += LONG_FRAME_RECOVER_MS
  }
  return _gapMs
}

export function getCommitGapMs() {
  return _gapNow(Date.now())
}

function _requestFrame(cb) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(cb)
  return setTimeout(cb, 16)
}

function _applyFrame() {
  _raf = null
  const at = Date.now()
  const late = at - _rafAskedAt
  const hidden = typeof document !== 'undefined' && document.hidden
  if (late >= LONG_FRAME_MS && late <= LONG_FRAME_IGNORE_MS && !hidden) {
    _gapMs = _gapMs ? Math.min(COMMIT_GAP_CAP_MS, _gapMs * 2) : COMMIT_GAP_MIN_MS
    _lastLongAt = at
  }
  const gap = _gapNow(at)
  if (gap && at - _lastCommitAt < gap) {
    // back off: the quotes keep coalescing (latest wins) until the gap has passed, then the next frame
    _retryTimer = setTimeout(() => { _retryTimer = null; _askFrame() }, gap - (at - _lastCommitAt))
    return
  }
  _lastCommitAt = at
  const pend = _pending
  _pending = null
  if (!pend || !pend.size) return
  const now = Date.now()
  const batch = {}
  for (const [sym, q] of pend) {
    _quotes.set(sym, q)
    batch[sym] = q
    _sample(_stats.recvToApply, now - q.recv)
  }
  _stats.batches += 1
  for (const fn of _quoteSinks) {
    try { fn(batch) } catch { /* one bad sink never breaks the others */ }
  }
}

/** `key` (optional) names the subscriber: registering again under the same key REPLACES the earlier sink, so a
 *  store re-evaluated by a dev hot reload never ends up wired twice. A sink that subscribes while the push holds
 *  quotes gets them on the next animation frame (never inside this call, which may run in an effect): a store
 *  that wires late does not wait for the next trade on a quiet symbol (review of #2775). */
export function onQuotes(fn, key) {
  _keyed(_sinkKeys, _quoteSinks, fn, key)
  if (_quotes.size) {
    _requestFrame(() => {
      if (!_quoteSinks.has(fn) || !_quotes.size) return
      const batch = {}
      for (const [sym, q] of _quotes) batch[sym] = q
      try { fn(batch) } catch { /* a late sink's failure never breaks the push */ }
    })
  }
  return () => _unkeyed(_sinkKeys, _quoteSinks, fn, key)
}

function _keyed(keys, set, fn, key) {
  if (key != null) {
    const old = keys.get(key)
    if (old && old !== fn) set.delete(old)
    keys.set(key, fn)
  }
  set.add(fn)
}

function _unkeyed(keys, set, fn, key) {
  set.delete(fn)
  if (key != null && keys.get(key) === fn) keys.delete(key)
}

export function getPushedQuote(sym) {
  return sym ? _quotes.get(String(sym).toUpperCase()) || null : null
}

// ── health ──────────────────────────────────────────────────────────────────

/** Every connection open, its feed live, and heard from within the watchdog window. */
export function isHealthy() {
  if (!_buckets.length || !quotePushEnabled()) return false
  const now = Date.now()
  return _buckets.every((b) => (_ready(b) && b.live !== false && now - b.lastMsg <= STREAM_WATCHDOG_MS)
    || (b.graceUntil > now && !_ready(b)))       // a replacement still opening, its predecessor delivering
}

/** Open, and the server's hello said THIS wire version. */
function _ready(b) {
  return !!(b.es && b.connected && b.wire === WIRE_VERSION)
}

function _updateHealth({ soon = false } = {}) {
  const h = isHealthy()
  if (h === _healthy) return
  _healthy = h
  if (!h) _quotes.clear()          // a stale pushed quote must never outlive the push
  const tell = () => { for (const fn of _healthSinks) { try { fn(_healthy) } catch { /* ignore */ } } }
  // (2026-11-30) from a stream error: told in a task of their own (lib/pageUnloading.js notifySoon)
  if (soon) notifySoon('quotePushHealth', tell)
  else tell()
}

export function onHealth(fn, key) {
  _keyed(_healthKeys, _healthSinks, fn, key)
  return () => _unkeyed(_healthKeys, _healthSinks, fn, key)
}

// ── what a REST-shaped list row shows ───────────────────────────────────────

/**
 * `rest` (a /api/live-prices entry) with pushed quote `q` applied, by the same rules as the stream merge
 * (lib/liveQuoteMerge.js): in the regular session the pushed price and day volume, and the day % recomputed
 * from the official prev close; in an extended session `price` stays the frozen regular-session close and
 * the pushed print is `ext_price`. Returns `rest` itself when nothing a row shows changed (no render).
 */
export function overlayPushed(rest, q) {
  if (!rest || !q || !(q.price > 0)) return rest
  // Never older over newer (review of #2751, A): a REST row that saw a later trade keeps its own price.
  const restMs = _restMs(rest)
  if (q.trade_ts != null && restMs != null && restMs > q.trade_ts) return rest
  const vol = q.volume != null && q.volume > 0 ? q.volume : rest.volume
  if (rest.ext_session == null ? (q.price === rest.price && vol === rest.volume) : q.price === rest.ext_price) {
    return rest      // the row already shows this (a recompute of the same % would only differ in rounding)
  }
  const out = { ...rest }
  if (rest.ext_session == null) {
    out.price = q.price
    if (q.volume != null && q.volume > 0) out.volume = q.volume
    _applyLiveChange(out, rest)
  } else {
    _applyLiveExtPrice(out, rest, {
      price: q.price, updated_at: q.trade_ts != null ? Math.floor(q.trade_ts / 1000) : undefined,
    })
  }
  const same = ['price', 'volume', 'change_pct', 'change', 'ext_price', 'ext_fresh']
    .every((k) => Object.is(out[k], rest[k]))
  if (same) return rest
  out.push_ts = q.trade_ts
  return out
}

/** A REST row's freshness in ms: its last trade (`last_trade_ms`), else when it was observed. */
function _restMs(r) {
  const t = Number(r.last_trade_ms)
  if (Number.isFinite(t) && t > 0) return t
  const o = Number(r.observed_at)
  if (Number.isFinite(o) && o > 0) return o > 1e12 ? o : o * 1000
  return null
}

// ── measurement ─────────────────────────────────────────────────────────────

function _pct(arr, p) {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

/** p50/p90 (ms) of the last STATS_CAP samples. See the header for what each one includes. */
export function getPushStats() {
  const pp = (a) => ({ n: a.length, p50: _pct(a, 50), p90: _pct(a, 90) })
  return {
    enabled: quotePushEnabled(), healthy: isHealthy(), connections: _buckets.length,
    symbols: _buckets.reduce((n, b) => n + b.tickers.length, 0), frames: _stats.frames, batches: _stats.batches,
    tradeToRecv: pp(_stats.tradeToRecv), sentToRecv: pp(_stats.sentToRecv), recvToApply: pp(_stats.recvToApply),
    // the smoothness guard's gap in force (0 = every frame): the canary's smoothness rule reads it
    commitGapMs: getCommitGapMs(),
  }
}

if (typeof window !== 'undefined') {
  try { if (quotePushEnabled()) window.__uctQuotePush = getPushStats } catch { /* ignore */ }
}

// ── hidden tabs: close after a grace, reopen on return ─────────────────────
//
// HIDDEN = the tab is hidden OR the desktop app's whole desk is (lib/deskVisibility.js). The desktop shell turns off
// background throttling, so a minimised app still reports `document.hidden === false` (uct-desktop desk-visibility.ts);
// without the desk signal a minimised desktop held its quote stream (one of stream-edge's QUOTE_STREAM_MAX_SUBSCRIBERS
// places) and its /me re-mint for as long as it stayed minimised (desktop-parity audit, 2026-12-08).
function _appHidden() {
  if (isDeskHidden()) return true
  return typeof document !== 'undefined' && !!document.hidden
}

function _onHiddenChange() {
  if (_appHidden()) {
    if (_hiddenTimer == null && _buckets.length) {
      _hiddenTimer = setTimeout(() => {
        _hiddenTimer = null
        _closedForHidden = true
        _rebuild()
      }, HIDDEN_CLOSE_MS)
    }
  } else {
    if (_hiddenTimer != null) { clearTimeout(_hiddenTimer); _hiddenTimer = null }
    // The keeper let go while the push was closed (no bucket held it), so the cookie may have expired: re-mint first,
    // then reopen (the REST poll covers the wait).
    if (_closedForHidden && !_reopening) {
      _reopening = true
      remintEdge().then(() => {
        _reopening = false
        if (!_closedForHidden || _appHidden()) return
        _closedForHidden = false
        _rebuild()
      })
    }
  }
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', _onHiddenChange)
onDeskHiddenChange(_onHiddenChange)

// ── test hooks ──────────────────────────────────────────────────────────────

export function _resetForTests() {
  __resetQuotePushFlagForTest()
  if (_setTimer) { clearTimeout(_setTimer); _setTimer = null }
  for (const b of _buckets) _teardown(b)
  _buckets = []
  _retireAll()
  if (_watchdog) { clearInterval(_watchdog); _watchdog = null }
  if (_hiddenTimer) { clearTimeout(_hiddenTimer); _hiddenTimer = null }
  _closedForHidden = false
  _reopening = false
  holdEdgeFresh('quotes', false)
  _owners.clear()
  _quotes.clear()
  _pending = null
  _raf = null
  _healthy = false
  if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null }
  _gapMs = 0
  _lastLongAt = -Infinity
  _lastCommitAt = -Infinity
  _rafAskedAt = 0
  _stats.tradeToRecv = []; _stats.sentToRecv = []; _stats.recvToApply = []; _stats.frames = 0; _stats.batches = 0
}

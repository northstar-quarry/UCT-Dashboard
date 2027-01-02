// app/src/data/barStore/registry.js — key → entry map: refcount, LRU, bar budget, depth caps.
//
// Pure in-memory bookkeeping (no IDB, no network — persist.js / network.js own those and
// drive it through `dispatch`). Each entry holds the reducer's Snapshot and its subscribers.
//
//   • An entry with refs > 0 (a mounted chart / a pending ensure) is PINNED: never evicted.
//   • Unpinned entries are evicted least-recently-used first whenever the registry holds
//     more than `maxKeys` entries or more than `barBudget` bars in total (the page budget's
//     registry share, lib/barBudget.js); the entries of the `recentSymbols` most recently
//     SHOWN symbols go last, and those of a name about to be opened (`expect`) stay. Every
//     eviction is announced (`noteKeyEvicted`): the caches keyed by the same key let it go with it.
//   • Every dispatch passes the tf's depth cap to the reducer (it trims the OLDEST bars).
//   • `invalidate(key | predicate, reason)` resets matching entries (S2's only exception);
//     subscribers stay attached and are notified.
//   • A subscriber is called only when its key's snapshot identity changes, and only for
//     its own key (S7).
//   • ⭐ SPLIT NOTIFY (render cost). A change that moves ONLY the developing bar WITHIN its
//     bucket (devRev — reducer.isDevOnlyChange) is not a base change; opening a bucket is. Subscribers say what they need:
//       wake 'all'  (default) every change, synchronously (persist, the D/W/M fold);
//       wake 'base' only base changes — `getBaseSnapshot` is the snapshot as of the last one
//                   (the chart's setData / indicators / resample input, identity-stable
//                   across every tick);
//       wake 'dev'  only developing-bar changes, COALESCED to one call per task (a microtask; one frame on a hidden page)
//                   (the latest snapshot), for a series.update() paint.
//     Invalidation rule of the base view: it is replaced on EVERY non-dev change (baseRev,
//     status, meta, identity) and on invalidate; it is never older than the last such change.

import { reduce, initialState, invalidate as invalidateState, refreshStatus, isDevOnlyChange, seriesStartAnswered } from './reducer'
import { parseKey, isDateTf, isIntradayTf, ACTION } from './types'
import { createSeriesStarts, seriesStartTermOf } from './seriesStart'
import { BAR_BUDGET_DESKTOP, noteKeyEvicted } from '../../lib/barBudget'

// ⭐ (review of #2935, E1) EVERY ENTRY LIFE HAS ITS OWN GENERATIONS. An action carries the `gen` read when its work began
// (a request, a read) and the reducer refuses another (`staleReason` 'gen'). A new entry started at gen 0, and so had
// the entry an eviction dropped: an answer in flight across the eviction (a `since=` delta asked of the old life) was
// accepted by the new, EMPTY entry, which then held only the rows since `since`, "answered". An entry RE-CREATED after its
// key was evicted now starts at a page-unique base (LIFE_STRIDE apart: a life's own invalidations count up from it, never
// into the next life's). A key's FIRST life keeps gen 0 (nothing earlier can be in flight for it; callers and fixtures
// that dispatch `gen: 0` to a fresh key are its own life). The registry remembers the keys it evicted (EVICTED_KEYS_KEPT,
// oldest forgotten first: a forgotten key's request in flight was aborted at its eviction and its landing is dropped,
// network.js, so the generation is the third of three guards).
const LIFE_STRIDE = 2 ** 20
const EVICTED_KEYS_KEPT = 20_000
let _lives = 0
const _lifeGen = () => (++_lives) * LIFE_STRIDE
/** The first generation of an entry made now (tests). */
export function _nextLifeGenForTests() { return (_lives + 1) * LIFE_STRIDE }

/** ⭐ (review of #2935, D-1) THE SWITCH TARGET STAYS HELD UNTIL ITS CHART SUBSCRIBES. The handoff's prepare pins its key
 *  (ensure) and lets go when it reports; the chart subscribes only at the commit. In between, a never-shown target is an
 *  ordinary idle intraday entry, and another key's landing over the budget could drop it (an exact reload, but the press
 *  the member made would wait for it). `holdUntilShown` pins it until a subscriber arrives, at most HANDOFF_HOLD_MS.
 *  ⭐ (review of #2935, D2-a) BOUNDED BY PRESSES, NOT KEYS. A press hands off one key per linked chart (the group's
 *  timeframes, all on the press's symbol): five linked intraday charts are five keys, and a cap of 4 KEYS dropped the
 *  current press's own holds. The holds kept are those of the HANDOFF_HOLD_SYMBOLS most recent symbols handed off (the
 *  press and the one before it), every key of each; HANDOFF_HOLDS_MAX keys is only the backstop against a pathological
 *  caller (more charts than any board holds), the oldest holds first. */
export const HANDOFF_HOLD_MS = 1500
export const HANDOFF_HOLD_SYMBOLS = 2
export const HANDOFF_HOLDS_MAX = 32

/** One idle moment (requestIdleCallback; a 50 ms timer where there is none). */
export function defaultIdle(fn) {
  if (typeof requestIdleCallback === 'function') return requestIdleCallback(() => fn(), { timeout: 1000 })
  return setTimeout(fn, 50)
}

/** One frame (requestAnimationFrame; a 16 ms timer where there is none). */
export function defaultFrame(fn) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => fn())
  return setTimeout(fn, 16)
}

/**
 * ⚡ (2026-11-30, live tick -> paint p50 ~32 ms on production, goal ~15) The dev channel's default tick: a MICROTASK on a
 * shown page, one frame only on a hidden one (no paint is due there). Coalesced to the next animation frame, the paint's
 * series.update() ran INSIDE a rAF callback, so lightweight-charts' own draw (requestAnimationFrame, asked from inside a
 * frame callback) landed a whole frame later: every tick waited for the next frame (~8 ms on average) and then a whole
 * frame more (16.7 ms). A microtask still coalesces every change of one task into one call (the latest snapshot), and the
 * draw it asks for lands in the coming frame. The stream already sends at most one developing frame per pair per frame
 * (lib/barsStreamManager LIVE_CANDLE_MIN_GAP_MS).
 */
export function defaultDevTick(fn, sub = null) {
  let hidden = false
  try { hidden = typeof document !== 'undefined' && document.hidden === true } catch { hidden = false }
  // ⛔ (review of #3452, N1) AT MOST ONE MICROTASK PAINT PER SUBSCRIBER PER FRAME. In the push-down fallback (liveFeed
  // TICK_FALLBACK from candle.subscribe / prices.subscribe) every trade is a task of its own, so a microtask per change
  // was one series.update per trade per chart (hundreds a second on a busy name, exactly during an outage). A subscriber
  // that flushed less than DEV_MICROTASK_MIN_MS ago waits for the next animation frame instead (the latest snapshot).
  if (!hidden && typeof queueMicrotask === 'function' && !(sub && _clockMs() - sub.lastFlushAt < DEV_MICROTASK_MIN_MS)) {
    queueMicrotask(() => fn())
    return null
  }
  return defaultFrame(fn)
}

/** (review of #3452, N1) A dev subscriber flushed this recently waits for the next frame, never a second microtask. */
export const DEV_MICROTASK_MIN_MS = 8
const _clockMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())

/** Default per-tf depth caps (bars held per entry). */
export const DEFAULT_DEPTH_CAPS = Object.freeze({
  // 30/60 hold the lake's deep load (utils/historyPrepend LAKE_TARGET_BARS_BY_TF)
  '1': 20000, '5': 32000, '15': 32000, '30': 40000, '60': 50000, D: 12000, W: 4000, M: 1200,
})
export const DEFAULT_MAX_KEYS = 200
/** How long the name a member is about to open keeps its rows after a lane last told it (`expect`). */
export const EXPECT_MS = 5000
/** ⛔ (2026-11-27, the heap check) was 2,500,000: it never bound on a 1m + 15m board, so every symbol pressed stayed decoded
 *  (133.7 MB of rows after 50 presses on production's build). Now the page budget's registry share (lib/barBudget.js: its
 *  arithmetic); the app's store passes the tier's (the touch tier keeps less). */
export const DEFAULT_BAR_BUDGET = BAR_BUDGET_DESKTOP.registry
/** The symbols most recently shown whose entries the budget evicts last (lib/barBudget.js). */
export const DEFAULT_RECENT_SYMBOLS = BAR_BUDGET_DESKTOP.recentSymbols

/**
 * @param {object} [opts]
 * @param {number} [opts.maxKeys]
 * @param {number} [opts.barBudget]
 * @param {number} [opts.recentSymbols]  the most recently shown symbols whose idle entries go last
 * @param {Record<string, number>} [opts.depthCaps]
 * @param {() => object} [opts.ctx]  the reducer ctx at call time (clock, streamLive…)
 * @param {(fn: Function) => any} [opts.frame]  the dev-channel coalescing tick (default: defaultDevTick)
 * @param {(fn: Function) => any} [opts.idle]   where the eviction a LAST UNSUBSCRIBE asks for runs (default: idle time;
 *                                              never in the press's task that unmounted the old row's chart)
 * @param {(fn: Function, ms: number) => any} [opts.setTimer] [opts.clearTimer]  the handoff hold's bound (holdUntilShown)
 * @param {ReturnType<typeof createSeriesStarts>} [opts.seriesStarts]  where each symbol's intraday series starts, as the
 *                                              server stated it (seriesStart.js; default: the page's, kept in localStorage)
 */
export function createRegistry({
  maxKeys = DEFAULT_MAX_KEYS, barBudget = DEFAULT_BAR_BUDGET, recentSymbols = DEFAULT_RECENT_SYMBOLS,
  depthCaps = DEFAULT_DEPTH_CAPS, ctx = () => ({}), frame = defaultDevTick, idle = defaultIdle,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
  seriesStarts = createSeriesStarts(),
} = {}) {
  /** @type {Map<string, {state:object, base:object, refs:number, subs:Set<{cb:Function, wake:string, pending?:boolean}>, used:number}>} */
  const entries = new Map()
  /** onAcquire's listeners (a display pin taken on a key). */
  const acquireFns = new Set()
  // (2026-12-02) `onSubscribe`: told of every subscriber as it arrives (persist's quiet gate: something now waits on the key)
  const subscribeFns = new Set()
  const _notifySubscribe = (key) => { for (const fn of [...subscribeFns]) { try { fn(key) } catch { /* a listener never breaks a subscribe */ } } }
  const _notifyDisplay = (key) => { for (const fn of [...acquireFns]) { try { fn(key) } catch { /* a listener never breaks a pin */ } } }
  let clock = 0
  let totalBars = 0
  // ⚡ (2026-12-18, the flip's proof asked once a press: chart/useDoubleBuffer `rev`) THE REGISTRY'S REVISION: moves on every
  // change of what it holds (an entry made, a snapshot set, an entry evicted). Equal revisions = the same bars for every key.
  let rev = 0
  /** The keys this registry evicted (a re-created entry's life gets a page-unique generation), oldest first. */
  const evictedKeys = new Set()
  /** This registry's own eviction listeners (its network aborts the dropped key's request in flight). */
  const evictSubs = new Set()
  let idleEvict = false
  /** The handoff holds (holdUntilShown), oldest first: { key, end } */
  const handoffs = []
  function _evictSoon() {
    if (idleEvict) return
    idleEvict = true
    idle(() => { idleEvict = false; _evict() })
  }
  /** The symbols most recently shown (a subscriber came or went), the newest first, at most `recentSymbols`. */
  const recent = []
  function _noteShown(key) {
    const sym = parseKey(key)?.sym
    if (!sym || recentSymbols <= 0) return
    const i = recent.indexOf(sym)
    if (i === 0) return
    if (i > 0) recent.splice(i, 1)
    recent.unshift(sym)
    if (recent.length > recentSymbols) recent.length = recentSymbols
  }

  /**
   * ⭐⭐ (2026-12-30, 48 typed presses, a 5m and a 60m chart beside a list) THE NAME A MEMBER IS ABOUT TO OPEN KEEPS ITS ROWS:
   * lane ('guess', 'typed', 'hover': prefetch `liveAhead`) -> { sym, until }. 4 of 96 answers that had LANDED before Enter were
   * gone at Enter and read again in full, the picture ~100 ms late: no chart shows such an entry and nothing pins it, so on a
   * page at its bar budget (a list and three or four tickers fill it) the next landing dropped it before all others (AAP's
   * answer took AAPL's out, a letter before Enter). No eviction takes an idle entry of a name a lane is on. One name a lane,
   * EXPECT_MS after it was last told at most; then its entries are idle ones like any other.
   * (2027-01-01) Lane 'date' (components/chart/dateWarm `draft`) names one KEY instead, the window of the date typed: no other entry
   * of that ticker is kept for it, the window of a date typed before it neither.
   */
  const expected = new Map()
  function _expectedSyms() {
    let syms = null
    for (const [lane, e] of [...expected]) { if (_clockMs() < e.until) (syms ??= new Set()).add(e.sym); else expected.delete(lane) }
    return syms
  }

  // ⛔⛔ (2026-11-29, speed rig 46342483609 and the arrow-flip sweep: a 1m chart dropped 70 of its oldest rows while gaining
  // 80, a 15m chart lost its 730 oldest rows at +2.77 s with no request in flight) THE DEPTH CAP NEVER REACHES A SHOWN
  // SERIES. The reducer trims the oldest rows past the per-timeframe cap on EVERY change (finalize), so a chart on screen
  // lost history as live bars closed (a rolling cap) and whenever a landing took it past the cap: history vanishing under
  // the member. While a chart subscribes to the key the cap is not applied; the first change after the last subscriber
  // leaves trims it, off screen. Memory stays bounded by the budget, which evicts idle entries only (`_evict`).
  // Rail: registry.shownNeverTrims.test.js.
  const ctxFor = (key, extra) => {
    const p = parseKey(key)
    const shown = (entries.get(key)?.subs.size ?? 0) > 0
    // (2026-12-22) `seriesStart`: where the symbol's intraday series starts, when the server has stated it on any key of
    // the symbol (seriesStart.js). An empty table (every server whose rule is dry) adds nothing to the ctx.
    const start = p && seriesStarts.size() && isIntradayTf(p.tf) ? seriesStarts.get(p.sym) : null
    // (review of #5884, M1) `seriesStartTerm`: the highest term the page has seen; a word from a lower one is no word
    const term = p && isIntradayTf(p.tf) ? (seriesStarts.term?.() ?? 0) : 0
    return { ...ctx(), ...(extra || {}), depthCap: shown ? undefined : (depthCaps[p?.tf] ?? undefined), ...(start ? { seriesStart: start } : null), ...(term ? { seriesStartTerm: term } : null) }
  }
  /**
   * ⭐ (2026-12-22) A SERIES START IS THE SYMBOL'S, NOT THE KEY'S. A server answer just changed what entry `key` holds as its
   * symbol's statement (reducer `reduce`: the answer stated one, another one, or the server's explicit negative): the page's
   * table takes it, and every OTHER intraday entry of the symbol held here (its other timeframes, its windows at a date,
   * the rows a hidden layer holds) is told in this same task, so none of them goes on holding the earlier company's rows
   * until its own next answer. Only a server answer speaks (REST_FULL / REST_DELTA); an entry that merely took the
   * table's statement (a copy, a frame) changes nothing here.
   */
  function _noteStart(key, action, before) {
    // (review of #5884, item 1) the answer's word as the entry TOOK it (reducer `seriesStartAnswered`), judged against the
    // TABLE, not against the entry: a fresh entry that never carried the table's statement still clears it on the
    // server's explicit negative, and tells the symbol's other entries, in this same dispatch
    // (review of #5884, M1) noted with the answer's own term: the table ignores a word of an earlier term than the page has
    // seen (a cached answer from before a rollback or a new table version never writes its statement back). The entry's
    // own half is the reducer's (`ctx.seriesStartTerm`).
    const start = seriesStartAnswered(before, action)
    if (start === undefined) return
    const p = parseKey(key)
    if (!p || !isIntradayTf(p.tf)) return
    if (!seriesStarts.note(p.sym, start, seriesStartTermOf(action.payload))) return
    for (const [k, e] of [...entries]) {
      if (k === key) continue
      const q = parseKey(k)
      if (!q || q.sym !== p.sym || !isIntradayTf(q.tf)) continue
      _set(k, e, reduce(e.state, { type: ACTION.SERIES_START, key: k, start }, ctxFor(k)))
    }
  }

  function _entry(key) {
    let e = entries.get(key)
    if (!e) {
      const fresh = initialState(key, ctxFor(key))
      const state = evictedKeys.has(key) ? Object.freeze({ ...fresh, gen: _lifeGen() }) : fresh
      e = { state, base: state, refs: 0, subs: new Set(), used: ++clock }
      entries.set(key, e)
      rev++
    }
    return e
  }

  function _flushDev(e, sub) {
    sub.pending = false
    sub.lastFlushAt = _clockMs()
    if (!e.subs.has(sub)) return   // unsubscribed meanwhile
    try { sub.cb(e.state) } catch { /* never blocks the others */ }
  }

  function _set(key, e, next) {
    if (next === e.state) return false
    rev++
    const devOnly = isDevOnlyChange(e.state, next)
    totalBars += next.depth - e.state.depth
    e.state = next
    if (!devOnly) e.base = next
    for (const sub of [...e.subs]) {
      if (sub.wake === 'dev') {
        if (!devOnly || sub.pending) continue
        sub.pending = true
        frame(() => _flushDev(e, sub), sub)
        continue
      }
      if (sub.wake === 'base' && devOnly) continue
      try { sub.cb(next) } catch { /* a subscriber's failure never blocks the others */ }
    }
    return true
  }

  // ⭐ THE DWELL'S ENTRIES OF A SYMBOL NO CHART SHOWS GO FIRST (2026-11-24). The dwell's all-timeframes warm (the chart's
  // background warm, the watchlist's dwell) makes the other timeframes of the row the member rests on, for one use: a
  // timeframe switch on that row. Once no chart shows the symbol they are the least useful entries held; by recency
  // alone they outlived the rows ahead of a list (warmed earlier), and those were evicted first (minute-feed replay:
  // 5m / 30m / 60m, 82 each in 80 presses, one per row pressed). `setDwell` marks an entry a dwell warm made; an idle
  // one whose symbol no subscriber shows is evicted before every other idle entry (oldest first), and while a chart
  // shows the symbol it is ordinary (a timeframe switch there is exactly as today). A pin (`acquire`: a list's hold,
  // a read) or a subscriber makes it ordinary for good.
  // ⭐ (2026-11-27, the heap check) ...AND THE RECENTLY SHOWN GO LAST. An entry a chart showed (`e.shown`: it had a
  // subscriber) of one of the `recentSymbols` symbols shown most recently is evicted only once every other idle entry is
  // gone: with the budget now sized to the board (lib/barBudget.js), arrowing back to the rows just left is still a held
  // key. A pinned or subscribed entry is never evicted, nor the entry the call that evicts just wrote (`keep`: an answer
  // that lands is never dropped by its own landing, however far over the budget the page is). Each eviction is announced
  // (`noteKeyEvicted`), so no cache keyed by the key keeps its rows alive.
  // ⭐⭐ TWO PRESSURES, TWO ORDERS (oldest first within a rank):
  //   • over `maxKeys` (a COUNT: every entry costs one, whatever it holds) — 0 the dwell's of a symbol no chart shows,
  //     1 every other idle entry, 2 a recent symbol's shown entry (recency decides; the rows ahead a list warmed keep
  //     their place, prefetch.dwellFirstOut W1);
  //   • over `barBudget` (BYTES: a bar costs the same in every timeframe, lib/barBudget.js) — the intraday arrays go
  //     before the daily bases: 0 the dwell's of a symbol no chart shows (a warm nobody looked at, any timeframe), 1 an
  //     idle intraday entry, 2 an idle daily base (D/W/M: a whole history since listing is a few thousand bars), 3 a
  //     recent symbol's intraday entry, 4 a recent symbol's daily base.
  function _evict(keep = null) {
    if (entries.size <= maxKeys && totalBars <= barBudget) return
    const idle = []
    const coming = _expectedSyms()
    let shown = null
    for (const [key, e] of entries) {
      const p = parseKey(key)
      if (e.subs.size) (shown ??= new Set()).add(p?.sym)
      if (e.refs === 0 && e.subs.size === 0 && !coming?.has(p?.sym) && !coming?.has(key)) idle.push({ key, e, sym: p?.sym, daily: isDateTf(p?.tf), rank: 1 })
    }
    // (each entry ranked once per pass, never inside the sort's comparator: a full registry evicts on every landing now)
    const gone = new Set()
    const pass = (over, rankOf) => {
      if (!over()) return
      for (const it of idle) it.rank = rankOf(it)
      idle.sort((a, b) => a.rank - b.rank || a.e.used - b.e.used)
      for (const it of idle) {
        if (!over()) break
        if (it.key === keep || gone.has(it.key)) continue
        gone.add(it.key)
        totalBars -= it.e.state.depth
        entries.delete(it.key)
        rev++
        evictedKeys.delete(it.key); evictedKeys.add(it.key)
        if (evictedKeys.size > EVICTED_KEYS_KEPT) evictedKeys.delete(evictedKeys.values().next().value)
        for (const cb of [...evictSubs]) { try { cb(it.key) } catch { /* a listener's failure never blocks the rest */ } }
        noteKeyEvicted(it.key)
      }
    }
    const dwellUnshown = (it) => it.e.dwell && !shown?.has(it.sym)
    const recentShown = (it) => it.e.shown && recent.includes(it.sym)
    pass(() => entries.size > maxKeys, (it) => (dwellUnshown(it) ? 0 : (recentShown(it) ? 2 : 1)))
    pass(() => totalBars > barBudget, (it) => {
      if (dwellUnshown(it)) return 0
      const isRecent = recent.includes(it.sym)
      if (it.daily) return isRecent ? 4 : 2
      return it.e.shown && isRecent ? 3 : 1
    })
  }

  return {
    /** Current snapshot (creates an empty entry; touches LRU). */
    getSnapshot(key) { const e = _entry(key); e.used = ++clock; return e.state },
    /** The snapshot as of the last BASE change (split notify; see header). */
    getBaseSnapshot(key) { const e = _entry(key); e.used = ++clock; return e.base },
    /** Snapshot if held, else null — never creates, never touches LRU. */
    peek(key) { return entries.get(key)?.state ?? null },
    /** The registry's revision (see `rev` above): read-only, a number that moves on every change of what it holds. */
    rev() { return rev },
    has(key) { return entries.has(key) },
    /** Pin an entry (refcount +1). */
    acquire(key, { display = false } = {}) {
      const e = _entry(key); e.refs++; e.used = ++clock; e.dwell = false
      // (2026-11-28, #3034) a DISPLAY pin (a prepare for the chart the member asked for; never a kept-ahead or a hydrate
      // pin, review of #3034: up to 60 kept rows a page) is what the network's cover fallback listens for (onAcquire)
      if (display) _notifyDisplay(key)
      return e.state
    },
    /** Called with `key` whenever a DISPLAY pin is taken (acquire's `display`, holdUntilShown). Returns the unsubscribe. */
    onAcquire(fn) { acquireFns.add(fn); return () => { acquireFns.delete(fn) } },
    /** Called with `key` whenever a subscriber is added to it (any `wake`). Returns the unsubscribe. */
    onSubscribe(fn) { subscribeFns.add(fn); return () => { subscribeFns.delete(fn) } },
    /** `soon`: what this allows to go, goes at idle (a subscriber that leaves: see `subscribe`). */
    release(key, { soon = false } = {}) {
      const e = entries.get(key)
      if (e && e.refs > 0) e.refs--
      if (soon) _evictSoon(); else _evict()
    },
    /**
     * ⛔⛔ (2026-12-10, production, after hours: NVDA, ORCL, CSCO 1h shown as ONE candle for 0.1 - 0.3 s, then filled) PIN a held
     * key a switch is about to show, until the switch ends (the release; `ms` the backstop). Unlike `holdUntilShown`, a
     * chart on the key already (the hidden layer, which may leave it in the very commit that shows it) changes nothing.
     */
    pinFor(key, ms) {
      const e = entries.get(key)
      if (!e) return () => {}
      e.refs++
      e.used = ++clock
      let done = false
      const end = () => {
        if (done) return
        done = true
        try { clearTimer(t) } catch { /* gone */ }
        if (e.refs > 0) e.refs--
        _evictSoon()      // (at idle: the chart that shows it subscribes in the task that ends the switch)
      }
      const t = setTimer(end, ms)
      return end
    },
    refs(key) { return entries.get(key)?.refs ?? 0 },
    /** `sym` is the name (or the one key) `lane` is about to open: its rows stay for EXPECT_MS (`expected`). */
    expect(lane, sym) { expected.set(lane, { sym, until: _clockMs() + EXPECT_MS }) },
    /** Where `sym`'s intraday series starts, as the server stated it (`{ own, from }`, seriesStart.js), or null. */
    seriesStart(sym) { return seriesStarts.size() ? seriesStarts.get(sym) : null },
    /** Subscribe to one key's snapshot changes (`wake`: 'all' | 'base' | 'dev', see header).
     *  Returns the unsubscribe function. */
    subscribe(key, cb, { wake = 'all' } = {}) {
      const e = _entry(key)
      const sub = { cb, wake, pending: false, lastFlushAt: -Infinity }
      e.subs.add(sub)
      e.used = ++clock
      e.dwell = false
      e.shown = true
      _noteShown(key)
      // the switch target's chart is here: its handoff hold has done its job (the subscriber pins it now)
      for (const h of handoffs.filter((x) => x.key === key)) h.end()
      if (subscribeFns.size) _notifySubscribe(key)
      return () => {
        if (!e.subs.delete(sub)) return
        // the last subscriber gone: the symbol is one just shown, its entry as recent as the moment it left the screen
        if (!e.subs.size) { e.used = ++clock; _noteShown(key) }
        // (review of #2935, L1) a press unmounts the old row's chart in its own task: the eviction it allows waits for
        // idle (every dispatch, release and feed still evicts at once, and holds the budget)
        _evictSoon()
      }
    },
    /** Apply one reducer action to `key`; returns the (possibly unchanged) snapshot. */
    dispatch(key, action, extraCtx) {
      const e = _entry(key)
      e.used = ++clock
      const before = e.state
      _set(key, e, reduce(e.state, action, ctxFor(key, extraCtx)))
      _noteStart(key, action, before)
      _evict(key)
      return entries.get(key)?.state ?? e.state
    },
    /**
     * Apply one reducer action to a key that is ALREADY HELD, for the minute feed (minuteFeed.js): it appends the
     * minute that just closed to every held 1m key, once a minute. Unlike `dispatch` it never CREATES an entry (a
     * key nobody holds stays unheld) and never marks the entry USED (a feed that touched every 1m key each minute
     * would re-rank them all ahead of the keys the member last looked at, and the LRU would evict those first).
     * Subscribers are notified as for any change. Returns the snapshot, or null when the key is not held.
     */
    feed(key, action, extraCtx) {
      const e = entries.get(key)
      if (!e) return null
      const before = e.state
      _set(key, e, reduce(e.state, action, ctxFor(key, extraCtx)))
      _noteStart(key, action, before)
      _evict(key)
      return entries.get(key)?.state ?? null
    },
    /**
     * Keep only the newest `rows` bars of intraday `key` (reducer TRIM_VIEW): a pinned row no chart shows, its deep history
     * dropped (the neighbour hold, prefetch createNeighborHold). Never an entry a subscriber (a chart, a hidden layer) reads;
     * the entry is not marked used. Returns whether it changed.
     */
    trimView(key, rows) {
      const e = entries.get(key)
      if (!e || e.subs.size || !(rows > 0) || e.state.depth <= rows) return false
      return _set(key, e, reduce(e.state, { type: ACTION.TRIM_VIEW, key, rows }, ctxFor(key)))
    },
    /** Re-derive time-dependent status for every held entry (one clock tick). */
    tick(extraCtx) {
      for (const [key, e] of entries) _set(key, e, refreshStatus(e.state, ctxFor(key, extraCtx)))
    },
    /** Reset entries matching `keyOrPred` (string or (key, snapshot) => bool). */
    invalidate(keyOrPred, reason = 'invalidate') {
      const match = typeof keyOrPred === 'function' ? keyOrPred : (k) => k === keyOrPred
      let n = 0
      for (const [key, e] of entries) {
        if (match(key, e.state)) { if (_set(key, e, invalidateState(e.state, reason, ctxFor(key)))) n++ }
      }
      return n
    },
    keys() { return [...entries.keys()] },
    /** Pin `key` (a switch target its prepare just reported) until a subscriber arrives, at most `ms`; at most
     *  the HANDOFF_HOLD_SYMBOLS most recent symbols' holds (every key of each; HANDOFF_HOLDS_MAX keys the backstop), the
     *  oldest released first. A key not held, or already shown, is not pinned.
     *  Returns the release (idempotent). */
    holdUntilShown(key, { ms = HANDOFF_HOLD_MS } = {}) {
      const e = entries.get(key)
      if (!e || e.subs.size) return () => {}
      e.refs++
      e.used = ++clock
      _notifyDisplay(key)   // (#3034) the handoff's hold is a display pin
      const h = { key, sym: parseKey(key)?.sym ?? key, timer: null, done: false }
      h.end = () => {
        if (h.done) return
        h.done = true
        if (h.timer != null) { try { clearTimer(h.timer) } catch { /* gone */ } }
        const i = handoffs.indexOf(h)
        if (i >= 0) handoffs.splice(i, 1)
        if (e.refs > 0) e.refs--
        _evictSoon()
      }
      h.timer = setTimer(h.end, ms)
      // a symbol handed off again is the newest press: its holds move to the end
      for (let i = handoffs.length - 1; i >= 0; i--) if (handoffs[i].sym === h.sym) handoffs.push(handoffs.splice(i, 1)[0])
      handoffs.push(h)
      const syms = () => new Set(handoffs.map((x) => x.sym)).size
      while (syms() > HANDOFF_HOLD_SYMBOLS) { const old = handoffs[0].sym; for (const x of handoffs.filter((y) => y.sym === old)) x.end() }
      while (handoffs.length > HANDOFF_HOLDS_MAX) handoffs[0].end()
      return h.end
    },
    /** `cb(key)` whenever THIS registry drops an entry. Returns the unsubscribe. */
    onEvict(cb) { evictSubs.add(cb); return () => { evictSubs.delete(cb) } },
    /** Mark (`on`) an entry a dwell warm made, or make it ordinary; a pinned or subscribed entry is never marked (see
     *  _evict). Returns whether the entry is marked now. */
    setDwell(key, on = true) {
      const e = entries.get(key)
      if (!e) return false
      e.dwell = !!on && e.refs === 0 && e.subs.size === 0
      return e.dwell
    },
    isDwell(key) { return !!entries.get(key)?.dwell },
    /** The symbols most recently shown, the newest first (their entries are evicted last). */
    recentSymbols() { return recent.slice() },
    /** The bounds this registry evicts by (lib/barBudget.js's ledger reads them). */
    limits() { return { barBudget, maxKeys, recentSymbols } },
    /**
     * ⭐ (2026-12-11, the heap measurement: ~480 MB live after a GC on a 4-chart board, the store's rows 214 MB against a
     * registry share of 800,000 bars, ~96 MB) WHAT THE BARS ARE HELD FOR, each entry counted ONCE, in the first class it is
     * in: `shown` a chart the member SEES subscribes (`seen(key)`, index.js: not only a hidden layer's), `hidden` only a hidden
     * layer's (the double buffer's shadow), `handoff` a switch target's hold until its chart subscribes (holdUntilShown),
     * the caller's own named holds (`holds(key)`, index.js: 'keep' the habit keep, 'live' the neighbor's live watch),
     * `pinned` every other pin (a prepare's display pin, the neighbor hold's rows and kept rows, an ensure, a read), then the
     * idle entries no budget protects less: `recent` a recently shown symbol's, `dwell` the dwell's of a symbol no chart
     * shows, `idle` the rest. Bars, never bytes (lib/barBudget BYTES_PER_BAR prices them). Numbers only.
     */
    ledger({ seen = null, holds = null } = {}) {
      const out = { shown: 0, hidden: 0, handoff: 0, keep: 0, live: 0, pinned: 0, recent: 0, dwell: 0, idle: 0 }
      const held = new Set()
      for (const h of handoffs) if (!h.done) held.add(h.key)
      for (const [key, e] of entries) {
        let c
        if (e.subs.size) c = seen && seen(key) === false ? 'hidden' : 'shown'
        else if (e.refs > 0) {
          let own = null
          if (!held.has(key) && holds) { try { own = holds(key) } catch { own = null } }
          c = held.has(key) ? 'handoff' : (own && own in out ? own : 'pinned')
        } else if (e.dwell) c = 'dwell'
        else if (e.shown && recent.includes(parseKey(key)?.sym)) c = 'recent'
        else c = 'idle'
        out[c] += e.state.depth
      }
      return out
    },
    stats() {
      let dwell = 0, held = 0
      for (const e of entries.values()) { if (e.dwell) dwell++; if (e.refs > 0 || e.subs.size) held += e.state.depth }
      // `held`: bars of the entries no budget may drop (a pin or a chart on them); the rest are idle
      return { keys: entries.size, bars: totalBars, dwell, held }
    },
  }
}

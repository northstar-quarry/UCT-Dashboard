// app/src/data/barStore/index.js — the BarStore's public API (P2b; docs/architecture/barstore.md).
//
//   subscribe(key, cb, {session, priority, depth}) → unsubscribe
//       The first subscriber of a key starts its whole life cycle: hydrate (mem, then IDB),
//       persist (writes on baseRev), the live feed (push, tick fallback) and the network
//       loop. The last one stops all of it (0 requests after unsubscribe, S9).
//   getSnapshot(key) / peek(key)            frozen, identity-stable snapshots (S10)
//   ensure(key, {depth, until, signal, priority, session}) → Promise<snapshot>
//       hydrate + one request, resolved once the status is in `until` (default context |
//       current | unavailable) or the request settled. An answer is persisted even with no
//       subscriber (persist.writeOnce).
//   prefetch(keys, {priority, depth})       ensure for many keys at a lower priority
//   invalidate(key | (key, snap) => bool, reason)   reset + refetch (abort in flight)
//   scrollBack(key, {bars})                 prepend one older window
//   applyLive(key, frame)                   feed one push frame (reducer-gated)
//
// Built OFF TO THE SIDE: no runtime module imports it yet (P3 wires StockChart onto it).
// `createBarStore` takes every collaborator as an option so tests drive it with fakes; the
// module-level functions use one lazily created default store (no side effect on import).

import { createRegistry } from './registry'
import { noteChartSession } from '../deviceStore/extHours'
import { ewShadowHook } from '../deviceStore/ewShadowFlag'
import { createPersist } from './persist'
import { createNetwork } from './network'
import { createHistoryFeed, historyLakeEnabled, appHistoryFeed } from './historyFeed'
import { withSeriesFloor } from './seriesStart'
import { createLiveFeed } from './liveFeed'
import { appMinuteFeed } from './minuteFeedSwitch'
import { STATUS } from './types'
import { onDeskHiddenChange } from '../../lib/deskVisibility'
import { serverNow, serverSkewMs, serverStampNow, steadyNow } from '../../lib/serverClock'
import { barBudget, registerBarHolder } from '../../lib/barBudget'
import { keptTickerIpo } from '../../hooks/tickerIpoKept'

export { keyOf, parseKey } from './types'

/** How often time-dependent status (provisional → behind, current → updating) is re-derived. */
export const STATUS_TICK_MS = 15_000
/** ⭐ THE ROWS AHEAD ON THE LIVE STREAM (2026-11-25): at most this many keys per page ride the bars stream as a neighbour
 *  (`watchLive`; the watchlist's next 1-2 rows on each of the board's intraday timeframes). One more is refused (its row
 *  keeps the switch's own rule: it asks after a roll). The mux's own backstop is barsStreamManager.AHEAD_MAX_PAIRS. */
export const NEIGHBOR_LIVE_MAX_KEYS = 4
/** (P2) The keys a page's charts KEEP for their habitual next timeframes (store.keepKey): pinned, no stream. */
export const HABIT_KEEP_MAX_KEYS = 4
const DEFAULT_UNTIL = Object.freeze([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UNAVAILABLE])

/**
 * @param {object} [o]
 * @param {object} [o.registry]  createRegistry() instance
 * @param {Function} [o.request] network request (default: prefetchBars.barsLaneRequest)
 * @param {object} [o.io]        persist cache functions (default: barsMemCache / barsIDB)
 * @param {object} [o.stream] [o.candle] [o.prices]  live feeds (default: the lib managers)
 * @param {object} [o.timers]    { setTimer, clearTimer, setIntervalFn, clearIntervalFn, now }
 * @param {Function} [o.minuteFeed]  (store) => { stop() } | null: starts the minute feed into the registry
 *                               (minuteFeedSwitch.appMinuteFeed; only the app's store passes it). Called ONCE, when
 *                               the store gets its first subscriber (a chart on the page), never before.
 */
export function createBarStore(o = {}) {
  // ⭐ (2026-11-25) the server's clock (lib/serverClock.js): the registry's `nowMs` decides every status and bucket roll
  const now = o.timers?.now ?? serverNow
  // (review of #4330) a write's stamp (`startedAt`, compared with the saved `savedAt`, barsMemCache): the server's RAW
  // estimate, never serverNow's never-backwards hold, which runs up to the member clock's error ahead in a page's first seconds
  const stamp = o.timers?.now ?? serverStampNow
  // ...and an age or a wait is the steady clock's (2026-12-10): `now` stands still while a fast PC is being corrected
  const steady = o.timers?.now ?? steadyNow
  const setTimer = o.timers?.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.timers?.clearTimer ?? ((h) => clearTimeout(h))
  // (the page budget's registry share and recent-symbol tier, lib/barBudget.js: the touch tier keeps less)
  const registry = o.registry ?? createRegistry({
    ctx: () => ({ nowMs: now() }), barBudget: barBudget().registry, recentSymbols: barBudget().recentSymbols,
    ...(o.frame ? { frame: o.frame } : {}),
  })
  /** key → { n, shown, stops: Function[] } for keys with at least one subscriber (`shown`: of them, the ones not a hidden layer's;
   *  declared first: persist's `onScreen` and `shown` read it) */
  const active = new Map()
  /** key → { n, stop } for the rows ahead riding the push stream (`watchLive`), at most NEIGHBOR_LIVE_MAX_KEYS */
  const watched = new Map()
  const kept = new Map()      // (P2) key -> { n, stop }: the habitual next timeframes' keeps (keepKey)
  const early = new Set()     // the releases of the charts about to open (`watchEarly`)
  // the history lake (per-browser switch until its edge route is live; historyFeed.js)
  // (2026-12-22) ...behind the series-start floor: no lake row keyed before a reused ticker's stated start leaves the feed
  // (seriesStart.js `withSeriesFloor`; a symbol with no statement reads the feed's own answer, untouched)
  const history = withSeriesFloor(o.history !== undefined ? o.history : (historyLakeEnabled() ? createHistoryFeed() : null),
    (sym) => registry.seriesStart?.(sym) ?? null)
  // `beforeAnswer` names `persist`, created below: it is called only when an answer lands, long after both exist.
  const network = o.network ?? createNetwork({
    beforeAnswer: (key, answer) => {
      persist?.flushJoins?.(key, answer)
      // the edge-window shadow week (deviceStore/ewShadow.js): OFF unless switched on; reads a COPY, never paints
      try { ewShadowHook(key, answer) } catch { /* the shadow owes the chart nothing */ }
    },
    // a device copy that is the symbol's WHOLE series needs no deep history join (zero-network PR 3.2)
    wholeHistory: (key) => persist?.deviceWhole?.(key) === true,
    // ...nor does an answer that starts where the device's whole copy starts (2026-12-30, network `_askCopyStart`)
    copyStart: (key, opts) => persist?.wholeStart?.(key, opts) ?? null,
    // (2026-12-26) a date window that starts on the symbol's first trade day is whole however short (network `_listingWhole`)
    listingOf: o.listingOf !== undefined ? o.listingOf : keptTickerIpo,
    history,
    registry, request: o.request, setTimer, clearTimer, now, steady,
    ...(o.isHidden ? { isHidden: o.isHidden } : {}), ...(o.onVisible ? { onVisible: o.onVisible } : {}),
  })
  // `o.device`: the on-device bar store (deviceStore/source); omitted = the app's, off unless switched on
  const persist = o.persist ?? createPersist({ registry, io: o.io, setTimer, clearTimer, now, stamp, steady, ...(o.idle ? { idle: o.idle } : {}),
    // a kill seen on this page re-asks the keys holding device rows now (network.kick: only a key a chart is on)
    onDeviceKill: (keys) => { for (const k of keys) network.kick(k) },
    // a device copy joining the lake's rows of a key a chart shows, its answer on the way, waits for idle (persist _joinWaits)
    onScreen: (key) => active.has(key),
    // ...and SEEN: a subscriber that is not a hidden layer's (persist `_seen`: a saved copy only a hidden layer holds lets the
    // device's be read beside it)
    shown: (key) => (active.get(key)?.shown ?? 0) > 0,
    answerPending: (key) => (network.inflight?.(key) ?? 0) > 0,
    lakeFrom: (key) => history?.lakeFrom?.(key) ?? null,   // (persist heldFromListing)
    ...(o.device !== undefined ? { device: o.device } : {}) })
  const live = o.liveFeed ?? createLiveFeed({
    // (`lost`: the connection was lost, not rebuilt for a press: it asks at its own moment, network RECONNECT_SPREAD_MS)
    // a final's `since` (reducer applyPush REPLAY_LAG_SEC) is a stamp: the raw estimate, never the hold (review of #4834)
    registry, now, stampNow: stamp, clockSure: () => !!o.timers?.now || serverSkewMs() != null, onReconnect: (key, _lastBarT, lost) => network.kick(key, { again: true, spread: lost === true }), onReanchor: (key) => network.kick(key), onScreen: (key) => network.onScreen?.(key) !== false,
    ...(o.stream ? { stream: o.stream } : {}), ...(o.candle !== undefined ? { candle: o.candle } : {}),
    ...(o.prices !== undefined ? { prices: o.prices } : {}),
    ...(o.pushEnabled ? { pushEnabled: o.pushEnabled } : {}),
    ...(network.subscribeAnswered ? { onAnswered: (key, cb) => network.subscribeAnswered(key, cb) } : {}), setTimer, clearTimer,
  })

  let statusTimer = null
  // The minute feed (minuteFeedSwitch.js): asked for once, by the first chart. null = off (or not asked yet).
  let minuteFeed = null
  let minuteFeedAsked = false
  function _minuteFeedOnce() {
    if (minuteFeedAsked || typeof o.minuteFeed !== 'function') return
    minuteFeedAsked = true
    try { minuteFeed = o.minuteFeed(api) ?? null } catch { minuteFeed = null }
  }

  function _statusLoop() {
    if (statusTimer != null || !active.size) return
    statusTimer = setTimer(function tick() {
      statusTimer = null
      registry.tick({ nowMs: now() })
      if (active.size) statusTimer = setTimer(tick, STATUS_TICK_MS)
    }, STATUS_TICK_MS)
  }

  // `unseen` (2026-12-11): this subscriber's chart is one no member sees, a hidden double-buffer LAYER (useBarSnapshot
  // boardVisibility.layerOwnHidden: the layer's OWN state). Default `hidden`. Not the same: `hidden` is the EFFECTIVE state (a
  // front chart on a hidden kept board is hidden for the network, and seen: its saved copy is never replaced under it)
  // `drawn` (2026-12-26): a dated window's view, the drawn rows it needs (network `_trimWindow`)
  function _start(key, { session = 'rth', priority = 'visible', depth = 0, hidden = false, unseen = hidden, drawn = 0 } = {}) {
    noteChartSession(key, session === 'eth')   // (the device copy this chart's read asks for: deviceStore/extHours.js)
    let a = active.get(key)
    const fresh = !a
    if (fresh) { a = { n: 0, shown: 0, stops: [], sessions: new Map() }; active.set(key, a) }
    // counted BEFORE the first subscriber's hydrate below: it asks persist whether the key is seen
    let uns = !!unseen
    if (!uns) a.shown++
    if (fresh) {
      registry.acquire(key)
      // Saved copy first; with none (and no server answer yet) the lake's newest bars paint at once
      // (network.lakeSeed: never persisted, kept only where the server's answer proves them).
      // (urgent: a subscriber is a chart on screen, so its device read goes ahead of every warm's)
      // ⭐ (review of #2786) A key with no bars (no saved copy, no answer yet; a lone developing bar is not a chart)
      // paints the lake's newest bars FIRST: that paint waits on the load, so its pieces never yield (network.lakeSeed
      // `awaited`). A key that already painted a saved copy only deepens: its pieces decode one per task, leaving room for frames.
      persist.hydrate(key, { urgent: true }).catch(() => {}).then(() => {
        const s = registry.peek(key)
        const awaited = !s?.bars?.length
        // (2026-12-01) a key only hidden panes show owes the lake's depth (network.lakeSeedOnSubscribe)
        try { (network.lakeSeedOnSubscribe ?? network.lakeSeed)?.(key, { awaited }) } catch { /* paint only */ }
      })
      a.stops.push(persist.attach(key))
      // the live feed streams in the session its subscribers need (`_fitLive`: extended when any of them shows the
      // extended hours, whose stream carries the regular session too); re-fitted when one subscribes, retunes or leaves.
      // `answerDue`: `network.start` below asks the key now, and its later candles wait for that answer (liveFeed `_answerFirst`)
      a.live = { off: live.attach(key, { session, answerDue: true }), session }
      a.stops.push(() => { try { a.live?.off?.() } catch { /* ignore */ } a.live = null })
      // P3-S2b: a live gap (reducer.liveGapStart) asks the server NOW — once per gap; the answer
      // clears it. (The network keeps ≤ 1 request per key; a kick joins one in flight.)
      let gapSeen = null
      a.stops.push(registry.subscribe(key, (s) => {
        const g = s?.liveGapFrom ?? null
        if (g != null && g !== gapSeen) { gapSeen = g; try { network.kick(key) } catch { /* not started */ } }
        else if (g == null) gapSeen = null
      }))
      _statusLoop()
      _minuteFeedOnce()
    }
    // this subscriber's network ref (refcounted inside), its own: a `retune` swaps it, the unsubscribe stops it
    // (2026-12-01) `hidden`: this subscriber is a hidden layer's chart (its key's depth waits: network `_owe`)
    let hid = !!hidden
    let net = network.start(key, { session, priority, depth, hidden: hid, ...(drawn > 0 ? { drawn } : {}) })
    let cur = session
    a.n++
    _countSession(a, cur, +1)
    _fitLive(key, a)
    // (2026-12-29) a chart on screen asks for its live candle now, whatever the hidden charts are doing (liveFeed `want`)
    const wantLive = () => { if (!hid) live.want?.(key, a.live?.session) }
    wantLive()
    let done = false
    const stop = () => {
      if (done) return
      done = true
      try { net?.() } catch { /* ignore */ }
      net = null
      _countSession(a, cur, -1)
      if (!uns) a.shown--
      if (--a.n > 0) { _fitLive(key, a); return }
      for (const f of a.stops.splice(0).reverse()) { try { f?.() } catch { /* ignore */ } }
      active.delete(key)
      // ⛔ (2026-12-10) at idle, never in this task: a chart that moves between layers leaves and comes back in one commit, and a
      // page over its bar budget dropped the key in between (it came back holding one live candle)
      registry.release(key, { soon: true })
      if (!active.size && statusTimer != null) { clearTimer(statusTimer); statusTimer = null }
    }
    /**
     * ⭐ (2026-11-28, chart-speed interactions lane, the Extended / Regular hours press: 69-106 ms) THE SAME KEY IN
     * ANOTHER SESSION IS NOT A NEW KEY. Most intraday timeframes hold both sessions under ONE key (types.keyOf: only 60m
     * on the clock grid differs), so a session press used to unsubscribe and resubscribe the same key: the last
     * subscriber's stop tore its life cycle down (registry release, persist, live feed, network) and the new subscribe
     * started it again in the press (hydrate: the mem record decoded and reduced again, ~30% of the press, plus an
     * IndexedDB read and a new request). `retune` changes only what the session changes: this subscriber's network
     * ref (the key's NEXT request asks the new session; nothing is asked now: the rows the key holds are both sessions'
     * (the server's answer carries the extended hours either way; the view filters them, adapter.toSeries), so the
     * press paints from them), and the live feed (`_fitLive`).
     * ⛔ (review of #3187, F1) THE ROWS ARE SHARED, THEIR FRESHNESS IS NOT: a key held in the regular session after the
     * close was polled against the REGULAR frontier and streamed regular ticks, so at 17:30 its rows can end near 16:00.
     * The view decides (chart/useBarSnapshotBars.js, the session-switch hold): a held tail that reaches the new
     * session's frontier paints at once; one behind it keeps the frame on screen and asks the key once
     * (network.kick), and the new session paints when its answer lands (`network.answeredIn`).
     */
    /** This subscriber's layer was shown (false) or hidden (true); `unseenNext`: its chart is one no member sees (`unseen`). */
    stop.setHidden = (next, unseenNext = next) => {
      if (done) return
      if (!!unseenNext !== uns) { uns = !!unseenNext; a.shown += uns ? -1 : 1 }
      if (!!next === hid) return
      hid = !!next
      try { net?.setHidden?.(hid) } catch { /* ignore */ }
      wantLive()
    }
    stop.retune = ({ session: next = cur } = {}) => {
      if (done || next === cur) return
      const n = network.start(key, { session: next, priority, depth, hidden: hid, ...(drawn > 0 ? { drawn } : {}) })
      try { net?.() } catch { /* ignore */ }
      net = n
      _countSession(a, cur, -1)
      cur = next
      _countSession(a, cur, +1)
      _fitLive(key, a)
    }
    return stop
  }

  function _countSession(a, session, d) {
    const n = (a.sessions.get(session) || 0) + d
    if (n > 0) a.sessions.set(session, n); else a.sessions.delete(session)
  }
  /** The key's live feed in the session its subscribers need: extended when any shows the extended hours. */
  function _fitLive(key, a) {
    if (!a.live || !a.sessions.size) return
    const want = a.sessions.has('eth') ? 'eth' : 'rth'
    if (a.live.session === want) return
    try { a.live.off?.() } catch { /* ignore */ }
    const due = network.answered?.(key) === false   // (its first answer is still on its way: liveFeed `_answerFirst`)
    a.live = { off: live.attach(key, { session: want, ...(due ? { answerDue: true } : {}) }), session: want }
    if (due && a.shown > 0) live.want?.(key, want)
  }

  const api = {
    /** The registry's bars by what holds them (registry.ledger): a chart SEEN or only a hidden layer's (`a.shown`, the
     *  seen subscribers), the habit keep ('keep'), the neighbor's live watch ('live'). Numbers only (the page budget's ledger). */
    ledger() {
      return registry.ledger({
        seen: (key) => (active.get(key)?.shown ?? 1) > 0,
        holds: (key) => (kept.has(key) ? 'keep' : watched.has(key) ? 'live' : null),
      })
    },
    registry, network, persist, live,
    // `opts.wake` ('all' | 'base'): the registry's split notify — a 'base' subscriber is not
    // woken by a developing-bar-only change (read it with getBaseSnapshot).
    subscribe(key, cb, opts) {
      const off = registry.subscribe(key, cb, { wake: opts?.wake === 'base' ? 'base' : 'all' })
      const stop = _start(key, opts)
      let done = false
      const unsub = () => { if (done) return; done = true; off(); stop() }
      /** The same subscription in another session (`{ session }`): see `_start`'s retune. */
      unsub.retune = (o) => { if (!done) stop.retune(o) }
      /** (2026-12-01) The subscriber's layer was shown (false) or hidden (true): `_start`'s setHidden. */
      unsub.setHidden = (h, u = h) => { if (!done) stop.setHidden(h, u) }
      return unsub
    },
    getSnapshot: (key) => registry.getSnapshot(key),
    /** Does a chart hold `key` right now (a subscriber with a life cycle: its own stream and its own requests)? */
    isActive: (key) => active.has(key),
    /** The minute feed's handle once the first chart asked for it and the switch is on, else null (tests, diagnostics). */
    minuteFeed: () => minuteFeed,
    getBaseSnapshot: (key) => registry.getBaseSnapshot(key),
    /** Developing-bar changes of `key`, coalesced to one call per frame (no life cycle: the
     *  key's `subscribe` owns that). */
    subscribeDeveloping: (key, cb) => registry.subscribe(key, cb, { wake: 'dev' }),
    peek: (key) => registry.peek(key),
    /** (2026-12-26) The depth a dated window's held rows stand for (network `windowStands`: its answer trimmed to its views'
     *  drawn rows), 0 for any other key. */
    windowStands: (key, drawn = 0) => network.windowStands?.(key, drawn) ?? 0,
    /** (R2-1) network `windowShort` / `widenWindow`: a trimmed window short of a view's drawn rows, and landing it whole. */
    windowShort: (key, drawn = 0) => !!network.windowShort?.(key, drawn),
    widenWindow: (key, drawn = 0) => !!network.widenWindow?.(key, drawn),
    // `hydrated`: the caller already hydrated the key (prefetch.js) — never read the caches twice.
    // `warm` / `front`: the request's shed-ability (`&warm=1`) and its place in its lane rank. `full`: no `since=` delta.
    // ⭐ An answer is PERSISTED whether or not anyone subscribes: with no subscriber (no
    // watcher) the answer that changed the base is written once through persist.writeOnce —
    // the same monotonic writers, the same server-backed-only rule — so a warm reaches mem +
    // IDB and survives the registry's LRU.
    async ensure(key, {
      depth = 0, until = DEFAULT_UNTIL, signal = null, priority = 'urgent', session = 'rth',
      hydrated = false, warm = false, front = false, full = false, cover = 0, beside = false, race = false, wanted = false, drawn = 0, need = 0,
    } = {}) {
      registry.acquire(key)
      try {
        // (2026-12-26) a dated window landed as its views' drawn rows stands for the read it trimmed (network `windowStands`),
        // for an ask of no more drawn rows than it kept (review of #6571, F7)
        // (R2-1) a view needing more drawn rows than a trimmed landing kept: its kept whole answer lands first (network
        // `widenWindow`), and then stands for the read
        if (drawn > 0) { try { network.widenWindow?.(key, drawn) } catch { /* a read is asked below */ } }
        const ok = (s) => until.includes(s.status) && (!depth || s.depth >= depth || s.status === STATUS.UNAVAILABLE || (session !== 'eth' && (network.windowStands?.(key, drawn) ?? 0) >= depth))
        if (!active.has(key) && !hydrated) await persist.hydrate(key)
        let s = registry.getSnapshot(key)
        if (ok(s) && s.restSeen) return s
        if (signal?.aborted) return s
        const rev0 = s.baseRev
        const startedAt = stamp()
        // `beside` (2026-12-14): a `since=` ask that may go out beside a full read in flight (network `_besideDelta`)
        // `race` (2026-12-19): a warm of a dated window races the lake against the server's `to=` read (network fetchOnce)
        // `wanted` (2026-12-22): a warm the member is about to go to asks its lake pieces as a waiting chart's (network fetchOnce)
        const req = network.fetchOnce(key, { priority, depth, session, signal, warm, front, full, cover, beside, ...(race ? { race: true } : {}), ...(wanted ? { wanted: true } : {}), ...(drawn > 0 ? { drawn } : {}), ...(need > 0 ? { need } : {}) })
        req.then(() => {
          const cur = registry.peek(key)
          // (after the debounce and at idle, never in the task that handled the answer: persist.writeSoon)
          if (cur && cur.baseRev !== rev0 && !active.has(key)) persist.writeSoon?.(key, { startedAt })
        })
        await Promise.race([
          req,
          new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true })),
        ])
        return registry.getSnapshot(key)
      } finally {
        registry.release(key)
      }
    },
    prefetch(keys, { priority = 'background', depth = 0 } = {}) {
      // ensure never rejects (network.js turns every failure into a REST_ERROR action)
      return Promise.all((keys || []).map((k) => api.ensure(k, { priority, depth })))
    },
    invalidate(keyOrPred, reason = 'invalidate') {
      const match = typeof keyOrPred === 'function' ? keyOrPred : (k) => k === keyOrPred
      const hit = registry.keys().filter((k) => match(k, registry.peek(k)))
      const n = registry.invalidate(keyOrPred, reason)
      for (const k of hit) network.kick(k, { abort: true })
      return n
    },
    scrollBack: (key, opts) => network.scrollBack(key, opts),
    /** A member waits on `key`'s older window already on its way (network.raiseOlder). Returns the release. */
    raiseOlder: (key) => network.raiseOlder?.(key) ?? (() => {}),
    /** Prime the history lake for `key` ahead of its open (network.primeLake). */
    primeLake: (key, opts) => (opts ? network.primeLake?.(key, opts) : network.primeLake?.(key)),
    /** Warm the edge's copy of `key`'s whole lake depth, no download (network.lakeEdgeWarm). */
    lakeEdgeWarm: (key, opts) => network.lakeEdgeWarm?.(key, opts) ?? Promise.resolve(0),
    /** Warm the edge's copy of the pieces several windows of one series read, no download (network.lakeEdgeWarmWindows). */
    lakeEdgeWarmWindows: (keys, opts) => network.lakeEdgeWarmWindows?.(keys, opts) ?? Promise.resolve(0),
    /** Paint `key` from the lake's newest bars now, if it holds nothing and no answer landed (network.lakeSeed).
     *  `{ awaited: true }`: the caller waits on it to paint (its pieces then decode without yielding). */
    lakeSeed: (key, opts) => network.lakeSeed?.(key, opts) ?? Promise.resolve(false),
    /** Does `key` hold rows the lake's joined, and no answer since (network.lakeSeeded)? */
    lakeSeeded: (key) => !!network.lakeSeeded?.(key),
    /** Is the lake's whole depth still due for `key` (network.lakePending)? */
    lakePending: (key) => !!network.lakePending?.(key),
    /** The lake's depth failed to load for `key` and none is out again (network.lakeUnavailable): not settled. */
    lakeUnavailable: (key) => !!network.lakeUnavailable?.(key),
    /** The lake load of `key` in flight, or null (network.lakeLoading). Starts nothing. */
    lakeLoading: (key) => network.lakeLoading?.(key) ?? null,
    /** Is `key`'s whole history here, proved (network.historyComplete)? */
    historyComplete: (key) => !!network.historyComplete?.(key),
    /** D/W/M: is the deep sealed history still due for `key` (network.deepPending)? */
    deepPending: (key) => !!network.deepPending?.(key),
    /** Intraday: neither the server nor the lake has an older row for `key` (network.nothingOlder). */
    nothingOlder: (key) => !!network.nothingOlder?.(key),
    /** D/W/M: the deep history failed, was shed, or answered partial for now (network.deepUnavailable): not settled. */
    deepUnavailable: (key) => !!network.deepUnavailable?.(key),
    /** The hang guard's last look: a cut D/W/M tail whose cover never went out asks it now (network.coverNow). */
    coverNow: (key) => !!network.coverNow?.(key),
    /** A cut D/W/M tail still short of its cover (network.cutShort): never painted as the chart. */
    cutShort: (key) => !!network.cutShort?.(key),
    /** D/W/M: fetch `key`'s deep history now, ahead of its join (network.deepPrime). */
    deepPrime: (key, opts) => network.deepPrime?.(key, opts) ?? Promise.resolve(false),
    /** D/W/M: resolves when `key`'s deep history join settles, or false after `ms` (network.deepJoined). */
    deepJoined: (key, ms) => network.deepJoined?.(key, ms) ?? Promise.resolve(true),
    /** Is `sym` in the history lake (network.lakeHas)? */
    lakeHas: (sym) => network.lakeHas?.(sym) ?? Promise.resolve(false),
    /** Does the history lake carry `key`'s scroll-back (network.lakeCarries)? */
    lakeCarries: (key) => !!network.lakeCarries?.(key),
    /** Does a read of window `key` (a chart at a past date) ask the history lake first (network.lakeCarriesWindow)? */
    lakeCarriesWindow: (key) => !!network.lakeCarriesWindow?.(key),
    applyLive: (key, frame) => live.applyFrame(key, frame),
    /** (2026-12-31) `key`'s chart is shown in this very task: `getSnapshot` holds the newest candle its stream has brought. */
    takeLiveNow: (key) => { live.takeNow?.(key) },
    NEIGHBOR_LIVE_MAX_KEYS,
    /**
     * ⭐ A ROW AHEAD OF THE MEMBER ON THE PUSH STREAM (2026-11-25, prefetch.createNeighborHold `live`). The key is held in
     * the registry (never evicted while watched) and its push frames land on its copy (liveFeed `pushOnly`: no tick
     * fallback, no polling, no requests). Refcounted; at most NEIGHBOR_LIVE_MAX_KEYS keys per page, the rest refused (a
     * no-op release). Returns the release.
     */
    /**
     * ⭐ (P2, 2026-11-28) A CHART'S HABITUAL NEXT TIMEFRAMES ARE KEPT (ChartWidget's dwell): the key is held in the registry
     * (never evicted while kept) so its lake depth, joined during the dwell (lakeSeed), is there at the press. NO stream,
     * no request: its status stays the clock's (deriveStatus), so a kept copy whose tail has aged reads behind and the
     * press holds for its own answer (useBarSnapshotBars `_edgeProvisional`; the key's request record is collected when
     * no chart holds it, so `answered` starts false again). Refcounted; at most HABIT_KEEP_MAX_KEYS keys a page, the rest
     * refused (a no-op release that says so). Returns the release.
     */
    keepKey(key) {
      let kp = kept.get(key)
      if (!kp) {
        if (!key || kept.size >= HABIT_KEEP_MAX_KEYS) { const no = () => {}; no.refused = true; return no }
        registry.acquire(key)
        kp = { n: 0, stop: () => registry.release(key) }
        kept.set(key, kp)
      }
      kp.n++
      let done = false
      return () => {
        if (done) return
        done = true
        if (--kp.n > 0) return
        if (kept.get(key) === kp) kept.delete(key)
        kp.stop()
      }
    },
    watchLive(key, { session = 'rth' } = {}) {
      let wl = watched.get(key)
      if (!wl) {
        // refused: a no-op release that says so (the hold asks again once, later: review of #2721, LOW)
        if (!key || watched.size >= NEIGHBOR_LIVE_MAX_KEYS) { const no = () => {}; no.refused = true; return no }
        registry.acquire(key)
        const off = live.attach(key, { session, pushOnly: true })
        wl = { n: 0, stop: () => { try { off() } catch { /* ignore */ } registry.release(key) } }
        watched.set(key, wl)
      }
      wl.n++
      let done = false
      return () => {
        if (done) return
        done = true
        if (--wl.n > 0) return
        if (watched.get(key) === wl) watched.delete(key)
        wl.stop()
      }
    },
    /**
     * ⭐ (2026-12-29) THE CHART A MEMBER IS ABOUT TO OPEN (prefetch `liveAhead`: its name still being typed, its row under the
     * pointer) is on the live stream already, so the press finds its current candle (liveFeed `early`: its push frames only;
     * no request, no polling, nothing painted). A copy the store holds stays held meanwhile; none is made. Returns the release.
     * With the push feed or its switch off (liveFeed `earlyOn`): nothing, a no-op release.
     */
    watchEarly(key, { session = 'rth' } = {}) {
      if (!key || !live.earlyOn?.()) return () => {}
      const held = registry.has(key)
      if (held) registry.acquire(key)
      const off = live.attach(key, { session, early: true })
      const stop = () => {
        if (!early.delete(stop)) return
        try { off() } catch { /* ignore */ }
        if (held) registry.release(key, { soon: true })
      }
      early.add(stop)
      return stop
    },
    flush: () => persist.flush(),
    dispose() {
      for (const stop of [...early]) stop()
      for (const wl of [...watched.values()]) wl.stop()
      watched.clear()
      for (const kp of [...kept.values()]) kp.stop()
      kept.clear()
      for (const k of [...active.keys()]) {
        const a = active.get(k)
        for (const f of a.stops.splice(0).reverse()) { try { f?.() } catch { /* ignore */ } }
        registry.release(k)
      }
      active.clear()
      if (statusTimer != null) { clearTimer(statusTimer); statusTimer = null }
      try { minuteFeed?.stop?.() } catch { /* ignore */ }
      minuteFeed = null
      network.dispose()
      try { persist.dispose?.() } catch { /* ignore */ }
    },
  }
  return api
}

let _default = null
let _unwireFlush = null
/**
 * ⭐ NO WRITE IS LOST ON A TAB CLOSE (2026-11-23). A watched key's write waits PERSIST_DEBOUNCE_MS and then idle, and a warm
 * answer's too (persist.writeSoon): a tab closed or hidden in between used to drop them. The app's store writes everything
 * pending at once on `pagehide`, when the document becomes hidden, and when the desktop desk is hidden
 * (lib/deskVisibility). Wired once, for the app's store only.
 */
function _wireFlush() {
  if (_unwireFlush || typeof window === 'undefined') return
  const flush = () => { try { Promise.resolve(_default?.flush()).catch(() => {}) } catch { /* best-effort */ } }
  const onVisibility = () => { try { if (document.visibilityState === 'hidden') flush() } catch { /* no document */ } }
  window.addEventListener('pagehide', flush)
  try { document.addEventListener('visibilitychange', onVisibility) } catch { /* no document */ }
  let offDesk = null
  try { offDesk = onDeskHiddenChange((hidden) => { if (hidden) flush() }) } catch { offDesk = null }
  _unwireFlush = () => {
    window.removeEventListener('pagehide', flush)
    try { document.removeEventListener('visibilitychange', onVisibility) } catch { /* no document */ }
    try { offDesk?.() } catch { /* gone */ }
    _unwireFlush = null
  }
}
/** The app's one store (created on first use). */
export function getBarStore() {
  // The history lake is ON for the app's store unless this browser says '0' (historyFeed.js).
  // The minute feed into the registry is the app store's alone, and off unless its switch says on (minuteFeedSwitch.js).
  if (!_default) {
    _default = createBarStore({ history: appHistoryFeed(), minuteFeed: appMinuteFeed })
    _wireFlush()
    // the keys this page holds, for the quiet reload to warm the same copies again after it (lib/quietReload.js
    // HELD_KEYS_GLOBAL, pinned equal): a global, so that chunk never imports this one
    try { globalThis.__uctBarStoreKeys = () => _default?.registry.keys() ?? [] } catch { /* none */ }
    // (what the app's registry holds, next to the other caches' shares: `window.__uctBarBudget()`, lib/barBudget.js)
    registerBarHolder('registry', () => {
      const r = _default?.registry
      if (!r) return null
      const st = r.stats()
      // (review of #4773, LOW) the ledger in its own try: a key it cannot read never drops the registry's whole row
      let ledger = null
      try { ledger = _default?.ledger?.() ?? null } catch { ledger = null }
      // `held`: the bars no budget may drop (a chart or a pin on them); `ledger`: every bar by what holds it (registry.ledger)
      return { bars: st.bars, entries: st.keys, budget: r.limits().barBudget, recent: r.recentSymbols(), held: st.held,
        ledger }
    })
  }
  return _default
}
/** Test hook. */
export function _resetBarStoreForTests() { _unwireFlush?.(); _default?.dispose(); _default = null }

export const subscribe = (key, cb, opts) => getBarStore().subscribe(key, cb, opts)
export const getSnapshot = (key) => getBarStore().getSnapshot(key)
export const peek = (key) => getBarStore().peek(key)
export const ensure = (key, opts) => getBarStore().ensure(key, opts)
export const prefetch = (keys, opts) => getBarStore().prefetch(keys, opts)
export const invalidate = (keyOrPred, reason) => getBarStore().invalidate(keyOrPred, reason)

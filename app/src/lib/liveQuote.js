// app/src/lib/liveQuote.js
//
// ⭐ ONE SYMBOL'S LIVE QUOTE, READ WHEN IT IS NEEDED, NOT RENDERED ON EVERY TICK (2026-11-20).
//
// `useRealtimePrices` hands its host a fresh `prices` object whenever the shared price stream publishes (about
// once a second, for ANY symbol any component in the tab streams: a watchlist's tick re-rendered every chart) and
// whenever the 2 s REST poll lands. On a chart that meant a full StockChart render per publish, measured on the
// owner's layout (state probe, 2026-11-20): 19 renders per typed switch after it settled, 6-10 more in its first
// 1.5 s, plus ~4 from the poll.
//
// The same two stores (`priceStreamManager`, `hooks/livePriceStore`) are synchronous singletons, so a reader can
// ask for one symbol's merged quote at the moment it needs it (`readLiveQuote`), keep that symbol in the stream
// and the poll (`watchLiveQuote`), and decide for itself which changes are worth a render. The merge is the
// hook's own (`mergeLiveQuote`), so a quote read here is the object the hook would have handed out.

import * as priceStreamManager from './priceStreamManager'
import { registerTickers, subscribe as subscribeRest, getSnapshot as getRestSnapshot } from '../hooks/livePriceStore'
import { mergeLiveQuote } from './liveQuoteMerge'
import { ratioQuote } from './ratioQuote'
import { afterPaint } from '../utils/afterPaint'

const _memo = new Map()   // sym → { rest, streamed, quote }: the same entries give the same quote object
const MEMO_CAP = 64

/** `sym`'s merged quote now (null when the feed has nothing for it). Identity-stable while its entries are. */
export function readLiveQuote(sym) {
  if (!sym) return null
  const ratio = ratioQuote(sym, readLiveQuote)
  if (ratio !== undefined) return ratio
  const rest = getRestSnapshot()[sym]
  const streamed = priceStreamManager.getSnapshot().prices[sym]
  const m = _memo.get(sym)
  if (m && m.rest === rest && m.streamed === streamed) return m.quote
  const quote = mergeLiveQuote(rest, streamed)
  if (_memo.size >= MEMO_CAP && !m) _memo.delete(_memo.keys().next().value)
  _memo.set(sym, { rest, streamed, quote })
  return quote
}

const _setMemo = new Map()   // 'A,B' → { quotes, prices }: the same quotes give the same prices object
/** `{ [ticker]: quote }` for a sorted, comma-joined ticker list (tickers with no quote left out), identity-stable
 *  while every quote is. */
export function readLiveQuotes(sorted) {
  if (!sorted) return EMPTY_QUOTES
  const list = sorted.split(',')
  const quotes = list.map((t) => readLiveQuote(t))
  const m = _setMemo.get(sorted)
  if (m && m.quotes.every((x, i) => x === quotes[i])) return m.prices
  const prices = {}
  quotes.forEach((x, i) => { if (x) prices[list[i]] = x })
  if (_setMemo.size >= MEMO_CAP && !m) _setMemo.delete(_setMemo.keys().next().value)
  _setMemo.set(sorted, { quotes, prices })
  return prices
}
const EMPTY_QUOTES = Object.freeze({})

/** The feed's connectivity for `sym`: the stream connected, and whether `sym` has gone stale on it. */
export function readLiveFeed(sym) {
  const s = priceStreamManager.getSnapshot()
  return {
    isStreaming: !!s.connected,
    isStale: !!(sym && s.staleSymbols && s.staleSymbols.has(String(sym).toUpperCase())),
  }
}

/** Keep `tickers` in the stream and the REST poll while watched; `onChange` runs when either store publishes (for
 *  any symbol: the reader compares what it cares about). Returns the unwatch. */
export function watchLiveQuotes(tickers, onChange) {
  const list = [...new Set((tickers || []).filter(Boolean))]
  if (!list.length) return () => {}
  const unregister = registerTickers(list)
  const offRest = subscribeRest(onChange)
  const offStream = priceStreamManager.subscribe(list, onChange)
  return () => { offStream(); offRest(); unregister() }
}

/**
 * ⚡ (2026-12-28, press design B) ONE READER'S WATCH, MOVED TO ITS NEW TICKERS AFTER THE PAINT. A press changes the ticker a
 * chart (and its header) reads, and the move ran in the press's own passive effects, before the browser painted: each
 * (un)registration rebuilds and sorts the page's whole union of tickers in both stores, four times a chart, and a ticker new to
 * the page sends the quote poll too (press-profile 2026-12-28: 0.4 ms of a clicked switch at normal speed, 1 to 1.7 ms at 3x).
 * None of it draws: the render reads the quote from the stores itself (`readLiveQuote`), and an answer cannot land before the
 * frame. So the move waits for the frame (utils/afterPaint: at once on a hidden page), and:
 *   - the reader's FIRST watch is taken at once, as before (nothing is watched yet: its quote must be asked for now);
 *   - the new tickers are registered BEFORE the old ones go: the page's union never empties in between (the poll store forgets
 *     every price when it does);
 *   - while the move waits, a publish still reaches the reader's newest callback (the watch it holds hears every publish,
 *     whatever the symbol), and one that landed in a store meanwhile is told once at the move.
 * `subscribe(sorted, onChange)` -> the unsubscribe, as `watchLiveQuotes`; `stop()` at the reader's unmount: everything ends now.
 */
export function createQuoteWatch() {
  let cb = null          // the reader's newest callback; null: it reads nothing now
  let want = ''          // the tickers it reads now, comma-joined
  let held = ''          // the tickers registered for it
  let off = null         // ...and their release
  let seen = null        // both stores as they were when the reader took `want`
  let cancel = null      // the waiting move
  const tell = () => { if (cb) cb() }
  const stores = () => [getRestSnapshot(), priceStreamManager.getSnapshot()]
  const move = () => {
    cancel = null
    if (want !== held) {
      const was = off
      held = want
      // ⛔ (review of #6669, finding 1) A LISTENER OF ITS OWN PER REGISTRATION. The poll store keeps its listeners in a Set
      // (hooks/livePriceStore `_listeners`): the same function added again is nothing, and the old registration's release then
      // took it out for both. After one symbol change the header and the chart heard no poll, no pushed price, no boot seed
      off = held ? watchLiveQuotes(held.split(','), () => tell()) : null
      if (was) was()
    }
    const s = seen
    seen = null
    if (s && cb) { const now = stores(); if (now[0] !== s[0] || now[1] !== s[1]) tell() }
  }
  const later = () => {
    if (cancel) return
    // (a hidden page runs it inside this call: nothing is left waiting)
    let ran = false
    const c = afterPaint(() => { ran = true; move() })
    if (!ran) cancel = c
  }
  return {
    subscribe(sorted, onChange) {
      cb = onChange
      want = sorted
      if (!held) { if (cancel) { cancel(); cancel = null } seen = null; move() }
      else { seen = stores(); later() }
      return () => { if (cb !== onChange) return; cb = null; want = ''; later() }
    },
    stop() {
      if (cancel) { cancel(); cancel = null }
      cb = null; want = ''; seen = null
      move()
    },
  }
}

/** Test seam: forget the memo. */
export function __resetLiveQuoteForTests() { _memo.clear(); _setMemo.clear() }

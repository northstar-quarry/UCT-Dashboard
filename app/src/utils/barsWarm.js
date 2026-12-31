// ── THE WARMERS, FROM THE SAME SOURCE THE CHART READS (2026-11-17) ──────────────────────────
// Every list, grid and screener that warms bars ahead of a symbol switch imports its warmers from
// here. Under BARSTORE (chart/barStoreSwitch.js) they are the store's facade
// (data/barStore/prefetch.js); otherwise the legacy module (utils/prefetchBars.js). Same names,
// same arities (the facade's own contract, prefetch.facade.test.js).
//
// ⛔ WHY (measured on production 2026-11-16, flip proof, 60m, 10 flips through a watchlist):
// with BARSTORE on, the watchlist still warmed through the LEGACY module, which fills the legacy
// caches under the legacy freshness rules and never puts a server answer in the store. The flip
// handoff (hooks/useSymbolHandoff.js) prepares through the STORE, which paints a held server
// answer at once and judges a local copy by the view's paint rule. So rows the list had "warmed"
// were refused at the flip and waited on their own request: first candles 118-229 ms on 3 of 10
// flips (UVXY, FNGD, SSG) against <= 45 ms on every daily flip, whose source and warmer agree.
//
// ⛔ NO IMPORT OF THE FACADE FROM HERE. The facade REGISTERS its warmers (STORE_WARMERS_KEY on
// globalThis) when it loads under BARSTORE — it loads with every chart (useSymbolHandoff). An
// import edge from the page chunks that warm (Watchlists, screener, drill lists…) made the
// bundler split the facade out of the chart chunk into a shared one, and every chunk that loads
// the chart — the app's entry chunk among them — grew a preload entry: Notebook first open +454 B
// over a budget already at its line (tools/notebook_perf_budgets.py). With the registry there is
// no new edge: zero bytes on first open. Before a chart has loaded (no registry yet) a warm goes
// to the legacy module, exactly as before this change; a warm is never load-bearing.
import * as legacy from './prefetchBars'
import { expandRatioTickers, parseRatio } from '../lib/ratioSymbol'

/** Where the facade registers itself (data/barStore/prefetch.js, under BARSTORE only). */
export const STORE_WARMERS_KEY = '__uctStoreWarmers'

export const WARMER_NAMES = Object.freeze([
  'prefetchBars', 'prefetchBar', 'prefetchBarsToIDB', 'prefetchAllTimeframes',
  'prefetchListAllTimeframes', 'prefetchGridWarm', 'warmMemFromIDB', 'prewarmVisibleList',
  'prefetchListDeep', 'prefetchReplayTimeframes', 'prefetchBarOnIntent',
])

/** The warmer module in force right now: the store's, once registered; else the legacy one. */
export function warmers() {
  const g = typeof globalThis !== 'undefined' ? globalThis[STORE_WARMERS_KEY] : null
  return g || legacy
}

/** The per-browser list-warm kill switch (localStorage `uct.listprewarm.off`), read where the legacy module reads it.
 *  Both warmers' `prewarmVisibleList` return without warming while it is on. */
export function listPrewarmDisabled() {
  try { return legacy.listPrewarmDisabled() === true } catch { return false }   // a strict mock throws on a missing name
}
// ⭐ A RATIO IN A LIST IS WARMED AS ITS LEGS (`QQQ/SPY`: QQQ and SPY). Its candles are combined from theirs in the chart
// (data/ratio), so a row whose legs are held opens as instantly as a symbol's. Here, at the one door of every list: no
// warmer below ever sees a ratio's text.
const perLeg = (name, sym, rest) => {
  const r = parseRatio(sym)
  return r ? r.legs.map((leg) => warmers()[name](leg, ...rest)) : warmers()[name](sym, ...rest)
}
export function prefetchBars(tickers, ...a) { return warmers().prefetchBars(expandRatioTickers(tickers), ...a) }
/** (store only) abort one key family's in-flight urgent next rows; the legacy warm has none (0) */
export function abortUrgentFamily(...a) {
  let f
  try { f = warmers().abortUrgentFamily } catch { f = undefined }   // a strict mock throws on a missing name
  return typeof f === 'function' ? f(...a) : 0
}
/** (store only, 2026-12-14) keep the shown symbol's other intraday timeframes' tails current (data/barStore/prefetch
 *  `keepTails`); returns its release. The legacy warm keeps nothing (a release that does nothing). */
export function keepTails(...a) {
  let f
  try { f = warmers().keepTails } catch { f = undefined }   // a strict mock throws on a missing name
  if (typeof f !== 'function') return () => {}
  try {
    const r = parseRatio(a[0])
    if (r) { const offs = r.legs.map((leg) => f(leg, ...a.slice(1))); return () => { for (const off of offs) off?.() } }
    return f(...a) || (() => {})
  } catch { return () => {} }   // a warm never breaks its caller
}
/** (store only, 2026-12-31) the mouse has come to a list row: the live prices of it and of the rows beside it (data/barStore/prefetch
 *  `rowsNear`). A ratio is no ticker of the stream's: its row asks at its rest, as before. */
export function rowsNear(sym, beside, tfs) {
  if (parseRatio(sym)) return
  try { warmers().rowsNear?.(sym, beside.filter((s) => !parseRatio(s)), tfs) } catch { /* a warm never breaks its caller */ }
}
export function prefetchBar(sym, ...a) { return perLeg('prefetchBar', sym, a) }
export function prefetchBarsToIDB(tickers, ...a) { return warmers().prefetchBarsToIDB(expandRatioTickers(tickers), ...a) }
export function prefetchAllTimeframes(sym, ...a) { return perLeg('prefetchAllTimeframes', sym, a) }
export function prefetchListAllTimeframes(tickers, ...a) { return warmers().prefetchListAllTimeframes(expandRatioTickers(tickers), ...a) }
export function prefetchGridWarm(tickers, ...a) { return warmers().prefetchGridWarm(expandRatioTickers(tickers), ...a) }
export function warmMemFromIDB(tickers, ...a) { return warmers().warmMemFromIDB(expandRatioTickers(tickers), ...a) }
export function prewarmVisibleList(tickers, ...a) { return warmers().prewarmVisibleList(expandRatioTickers(tickers), ...a) }
export function prefetchListDeep(tickers, ...a) { return warmers().prefetchListDeep(expandRatioTickers(tickers), ...a) }
export function prefetchReplayTimeframes(sym, ...a) { return perLeg('prefetchReplayTimeframes', sym, a) }
export function prefetchBarOnIntent(sym, ...a) {
  // (the warmer holds ONE hovered name: a ratio's legs are asked together instead)
  const r = parseRatio(sym)
  return r ? warmers().prefetchBars(r.legs, a[0] ?? 'D') : warmers().prefetchBarOnIntent(sym, ...a)
}

/** A hold's row lists (`deep`, `keep`, `live`...), ratios as their legs; the SAME options when no list holds one. */
function holdOpts(opts) {
  let out = opts
  for (const k in opts) {
    const v = expandRatioTickers(opts[k])
    if (v !== opts[k]) { if (out === opts) out = { ...opts }; out[k] = v }
  }
  return out
}

/**
 * A list's hold on the rows around its selection (store only: `createNeighborHold` in the
 * facade pins them against the registry's LRU so the flip finds them in memory). The store's
 * hold is created on the first `set` after the facade has registered; until then, and on the
 * legacy path (whose caches have no LRU to pin against), it does nothing.
 */
export function createNeighborHold() {
  let inner = null
  return {
    set(syms, tf, opts) {
      if (!inner) {
        let make
        try { make = warmers().createNeighborHold } catch { make = undefined }   // a strict mock throws on a missing name
        if (typeof make !== 'function') return
        inner = make()
      }
      inner.set(expandRatioTickers(syms), tf, holdOpts(opts))
    },
    clear() { inner?.clear() },
  }
}

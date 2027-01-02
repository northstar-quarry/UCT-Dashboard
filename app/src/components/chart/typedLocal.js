// app/src/components/chart/typedLocal.js
//
// ⭐ THE TYPED TEXT'S COMPLETIONS FROM THE DEVICE, WITH NO PAUSE (2026-12-02, zero-network item 1).
// The candidate pool (SymbolSearch onTypedCandidates -> ChartPane handleTypedCandidates) waits 70 ms and tells two,
// because each of its warms may ask the edge or the origin: the budget is two symbols in flight. A read of the DEVICE
// store asks no network at all (one worker round trip over a file this browser already holds), so it needs neither the
// pause nor the cap of two. This module is that second, free lane:
//
//   SymbolSearch  --(text changed, 0 ms)-->  onTypedLocal([top, second, third])        (useTypedLocalReport below)
//                 --(search closed / unmounted)-->  onTypedLocal(null)
//   ChartPane     -->  createTypedLocal().report(list, ctx)
//       at once            the TOP name: the store's urgent device read of the pane's key (prefetch.deviceWarm)
//       text held SETTLE   the second and third: the store's BACKGROUND device read, and only now, so a text the member
//                          typed through never sends them (latest only)
//       read landed AND    the top one is named the chart's typed next symbol (neighborFrames.publishTypedNext) when its
//       text held SETTLE   device copy PAINTS by the device's own rule (prefetch.devicePaints) and COVERS the view
//
// ⛔ WHY THE NAME WAITS FOR THE TEXT TO HOLD (review of #3723, F2). Naming is a publish, and a publish is the hidden
// layer's URGENT re-target: a chart draw a few ms after the keystroke. Named at once, "NV", "NVD", "NVDA" each started a
// hidden draw able to land in front of the next key. So the READS start with the keystroke (they are what Enter needs:
// the rows in the store), and the NAME is told only when no newer text came for TYPED_LOCAL_SETTLE_MS. A fast typist's
// intermediate tops are read and never drawn; a pasted or typed-then-paused text is named SETTLE after its last key.
//
// ⭐ (2026-12-11, the typed-ticker render probe: 31 of 198 typed Enters on four linked charts found the hidden layers on
// another row, 22 of them a ticker whose chart held a copy SAVED this session) ...OR WHOSE HELD COPY PAINTS: a saved copy
// or a server answer the switch paints at once (prefetch.heldPaints, `heldPaints` below) names the top one exactly as a
// device copy does. And WHAT IS TYPED NOW, NOTHING ELSE: a new text whose top is another name takes this lane's name
// back at once (a deleted or changed ticker holds no hidden layer), and so does a text with no completions (the
// search tells `[]`: emptied, or no longer ticker-shaped).
//
// What it never does: ask a network, name a symbol whose device copy does not paint or does not cover the view, or name
// anything once a newer text, a closed search or another typed intent has moved on. Whether a named symbol's pane may be
// SHOWN is the flip's own proofs (doubleBuffer flipDecision), untouched.
import { useEffect, useRef } from 'react'
import { canonicalTicker } from './symbolSearchModel'
import { isIndexName, isKnownTicker, rankedCompletions, hasLongerCompletion, tickerRank } from '../../lib/tickerUniverse'
import { typedCompletion, typedCompletions } from './typedCompletion'
import { historyScore } from '../../lib/typedHistory'
import { typedGateMs } from './typedPace'
import { batchDeviceReads, noteTypedNames } from '../../data/deviceStore/readSchedule'
import { pressNameAheadOn } from './pressSwitch'

/** How many completions are read from the device per text. */
export const TYPED_LOCAL_K = 3
/** The pause before the list is told: none (since 2026-12-17 in the keystroke's own task: useTypedLocalReport). */
export const TYPED_LOCAL_DELAY_MS = 0
/** How long the text must hold before its top name is published and its other names are read. */
export const TYPED_LOCAL_SETTLE_MS = 80
/** (2026-12-17) How long, once its own read landed, a decided name waits for its linked charts' reads (createTypedLocal
 *  `linkedRead`) before it is told without them. */
export const TYPED_LINKED_WAIT_MS = 100
const _TICKER_RE = /^[A-Z0-9][A-Z0-9.^-]{0,11}$/i

/** The completions told for `query` (same rules as the candidate pool: nothing for a one-letter prefix unless the
 *  letter IS a ticker; the chart's own symbol never among them). */
export function typedLocalList(query, { sym = null, breadthAll = null, k = TYPED_LOCAL_K } = {}) {
  const q = String(query || '').trim()
  const clean = q ? canonicalTicker(q, breadthAll) : ''
  if (!clean || !_TICKER_RE.test(clean)) return []
  const up = clean.toUpperCase()
  if (up.length === 1) return isKnownTicker(up) === true && up !== String(sym || '').toUpperCase() ? [up] : []
  // (2026-12-23, typed T2) a unit / warrant / right / preferred typed exactly is listed too (lib/tickerUniverse rankedCompletions)
  return typedCompletions(clean, k, { score: historyScore, exclude: sym })
}

/** How many completions of an undecided text are read a letter early (typedMore). */
export const TYPED_MORE_K = 8
/** (2026-12-31) ...and how many are told for the live stream alone (`typedOthers`): no read is made for them, and they share one connection.
 *  ⛔ With the TYPED_LOCAL_K that are read, one in four of the 900 busiest tickers was asked for at its LAST letter; from far away its current
 *  candle came ~150 ms after Enter. */
export const TYPED_LIVE_K = 5

/**
 * ⭐ (2026-12-30) THE NAMES THE NEXT LETTER MAY PICK: the first TYPED_MORE_K completions of an undecided text, for the page's memory
 * only (prefetch `typedAhead`: device copies, no server, nothing named). One letter before the end, the ticker
 * being typed is the first completion for about 4 in 10 tickers and among the first eight for about 9 in 10. Null: the switch is off
 * (./pressSwitch), the member saves data, or there is no name beyond the ones the text's own reads carry (`list[0]`, `ahead`).
 */
export function typedMore(query, list, { sym = null, breadthAll = null, ahead = null } = {}) {
  if (!Array.isArray(list) || list.length < 2 || !pressNameAheadOn()) return null
  try { if (globalThis.navigator?.connection?.saveData === true) return null } catch { /* not said */ }
  const own = new Set([_up(list[0]), _up(ahead)])
  const names = typedLocalList(query, { sym, breadthAll, k: TYPED_MORE_K }).filter((s) => !own.has(_up(s)))
  return names.length ? names : null
}

/** (typedDominant) how many times busier than every longer ticker an exact ticker must be to be decided. */
export const TYPED_DOMINANT_RATIO = 4
/**
 * ⭐ (2026-12-17, the slow-PC typed sweeps: a third of the typed switches were a ticker longer ones extend, GLD, KO, MS, PFE,
 * IBM, TER, HUM, named only once the text held 1.3 typist's gaps, which at ~4x was after Enter: never a flip) DOES THE TICKER
 * TYPED DOMINATE THE LONGER ONES IT STARTS? It is a ticker; the market trades it at least TYPED_DOMINANT_RATIO times as busily
 * (popularity rank, 1 = busiest) as the busiest longer ticker that starts with it; and this member opens none of those more
 * than it (lib/typedHistory). GLD on the way to GLDM is then most likely GLD, Enter is the press left, and the text is
 * decided. A member who does type on pays one hidden draw of the shorter name. GOOG / GOOGL, MS / MSFT: not decided.
 * False whenever it cannot say (no list held, a ticker with no rank).
 * (2027-01-02) AN INDEX TYPED WHOLE IS DECIDED: it has no rank (no stock trades under it), and the longer names it starts (SPXL,
 * VIXY) are funds on the same index. This member's own history speaks against it as for any other ticker.
 */
export function typedDominant(text) {
  const t = String(text || '').trim().toUpperCase()
  if (t.length < 2) return false
  try {
    if (isKnownTicker(t) !== true || hasLongerCompletion(t) !== true) return false
    const mine = tickerRank(t), index = isIndexName(t)
    if (mine == null && !index) return false
    const next = rankedCompletions(t, 2, { score: historyScore }).find((s) => s !== t)
    if (!next) return false
    if (historyScore(next) > historyScore(t)) return false
    if (index) return true
    const theirs = tickerRank(next)
    return theirs == null || theirs >= TYPED_DOMINANT_RATIO * mine
  } catch { return false }
}

/**
 * ⭐⭐ (2026-12-17, the slow-PC typed sweeps: 1-9 of ~66 typed charts flipped) IS THE TEXT'S TOP NAME DECIDED? Then it is
 * named NOW, not once the text held (TYPED_LOCAL_SETTLE_MS, or on a busy page ../typedPace's 1.3 typist's gaps): at ~4x
 * Enter came 1.1-1.5 gaps after the last key, so a name that waited for the hold reached the hidden layers after Enter,
 * and the typed switch was the normal switch (~400 ms) instead of a flip. Decided, when nothing the member can still type
 * makes another ticker of it:
 *   - the text IS the ticker and no longer ticker starts with it (AAPL; never GLD on the way to GLDM), or
 *   - the text is no ticker and exactly ONE ticker starts with it (NVD -> NVDA), or
 *   - the top name is the one the text before this one had on top (stable across the last key).
 * Nothing is decided while the universe is not held (lib/tickerUniverse answers null), nor for a one-letter text.
 */
export function typedDecided(query, top, prevTop = null, breadthAll = null) {
  const q = String(query || '').trim()
  const clean = q ? String(canonicalTicker(q, breadthAll) || '').toUpperCase() : ''
  const t = String(top || '').toUpperCase()
  if (!clean || !t || clean.length < 2 || !_TICKER_RE.test(clean)) return false
  if (prevTop != null && String(prevTop).toUpperCase() === t) return true
  try {
    if (t === clean) return isKnownTicker(clean) === true && (hasLongerCompletion(clean) === false || typedDominant(clean))
    return typedCompletion(clean) === t
  } catch { return false }
}

/**
 * ⛔ (2026-12-17, the slow-PC typed sweeps, production too: P, T, C, G named on busy pages) MAY A TYPED TEXT'S NAME RE-TARGET THE
 * HIDDEN LAYERS? Never an undecided one-letter name: the first key of nearly every ticker typed is itself a ticker (P, T, C,
 * G), and on a busy page the next key comes later than any hold, so the letter was named, its layers drew it (a chart draw per
 * linked chart) in front of the next key, and the name the member was typing waited behind that draw. The letter's reads
 * still go (they are free); only the name waits for a second letter. A one-letter text is never decided (typedDecided).
 */
export function typedNameable(name, decided = false) {
  const n = String(name || '').trim()
  return n.length > 1 || (decided === true && n.length === 1)
}

/**
 * ⭐ (2026-12-17, the slow-PC typed sweeps: the device read of the final text started at its LAST key and landed 80-500 ms
 * later, so about half the typed names reached the hidden layers after Enter) THE NAME THE MEMBER IS MOST LIKELY STILL
 * TYPING, when it is not already read: the text IS a ticker (its top, read now) that longer tickers extend (AAP on the way to
 * AAPL, GOOG on the way to GOOGL), and the guess is the best of those (`list[1]`: ranked by this member's history, then
 * popularity). Any other text's top is already a completion, read at this key. Null for a decided text (nothing more to
 * type), a one-letter text, or when nothing longer is listed. The host reads the guess into the device client's cache only
 * (createTypedLocal `deviceAhead`): no registry entry, no name, no linked reads.
 */
export function typedPredicted(query, list, breadthAll = null) {
  const q = String(query || '').trim()
  const clean = q ? String(canonicalTicker(q, breadthAll) || '').toUpperCase() : ''
  if (!clean || clean.length < 2 || !_TICKER_RE.test(clean) || !Array.isArray(list) || list.length < 2) return null
  if (String(list[0] || '').toUpperCase() !== clean) return null
  const next = String(list[1] || '').toUpperCase()
  return next && next !== clean && next.startsWith(clean) ? next : null
}

/**
 * ⭐ (2026-12-29) THE TICKER A TOLD TEXT IS MOST LIKELY ON ITS WAY TO, whose live price is asked before Enter (prefetch `tailAhead`, lane
 * 'guess'): the predicted one (`typedPredicted`), else the text's best completion. Null for one letter, which is no guess (the first key of
 * nearly every ticker is a ticker itself), and for the chart's own ticker. Pure: it needs no device store.
 */
export function typedLikely(list, opts = null, sym = null) {
  const cur = _up(sym)
  const top = (Array.isArray(list) ? list : []).map(_up).find((s) => s && s !== cur) || ''
  const ahead = opts?.decided !== true && typeof opts?.ahead === 'string' ? _up(opts.ahead) : ''
  return ahead || (top.length > 1 ? top : null)
}

/**
 * ⭐ (2026-12-30) THE OTHER TICKERS A TOLD TEXT MAY BE, `likely` (typedLikely) aside: the text itself when it is a ticker a longer one
 * extends (BA, the guess BAC), then the next completions, best first; for a decided text too (VRT, on the way to VRTX). For the live
 * stream only (prefetch `typedBeside`: they share the connection the likeliest one takes). Pure. `list`: the longer one, where the text has more
 * completions than are read (`opts.live`, useTypedLocalReport).
 */
export function typedOthers(list, likely, sym = null) {
  if (!likely) return []
  const not = new Set([_up(likely), _up(sym)])
  return [...new Set((Array.isArray(list) ? list : []).map(_up))].filter((s) => s.length > 1 && !not.has(s))
}

/**
 * SymbolSearch's half: tell `onTypedLocal(list)` on every change of the typed text, once per distinct list per open
 * search, and `onTypedLocal(null)` ONCE when the search closes or unmounts after it told something (the host then
 * drops what is pending and withdraws its name: a read still in flight must not name a symbol for a closed search).
 * `openRef`: the search's own "still open" ref (nothing is told after Enter or a close).
 */
export function useTypedLocalReport({ open, query, chip, sym, breadthAll, onTypedLocal, openRef, selectedRef = null }) {
  const lastRef = useRef('')
  const topRef = useRef(null)      // (typedDecided) the top name of the list told last
  const toldRef = useRef(null)     // the handler that was told a list and has not been told null since
  useEffect(() => {
    if (!open || !onTypedLocal || chip === 'economic' || chip === 'breadth') return undefined
    const names = typedLocalList(query, { sym, breadthAll, k: TYPED_LIVE_K })
    const list = names.slice(0, TYPED_LOCAL_K)
    const sig = list.join(',')
    // (2026-12-11) a text with no completions after one that had some (Backspace to nothing, a text no ticker starts
    // with): told `[]` once, so the host takes back the name of the text the member deleted
    if (!list.length && !(lastRef.current && toldRef.current)) return undefined
    if (sig === lastRef.current) return undefined
    const decided = typedDecided(query, list[0], topRef.current, breadthAll)
    // (typedPredicted) the name the member is most likely still typing, read a key early into the device's cache by the host
    const ahead = decided ? null : typedPredicted(query, list, breadthAll)
    // ⚡ (2026-12-17, the slow-PC typed sweeps: the device read of the text a name came from left ~100 ms after its key, the 0 ms
    // timer this was told from waiting behind the page's queued work) TOLD IN THE KEYSTROKE'S OWN TASK, from this effect (a
    // typed key's render flushes its effects at its end): the read leaves with the key. What it costs here is one worker
    // message per text, or a copy the device's cache already holds (a guess read a key early: typedPredicted).
    if (openRef && !openRef.current) return undefined
    lastRef.current = sig
    topRef.current = list[0] ?? null
    if (list.length) toldRef.current = onTypedLocal
    const more = decided ? null : typedMore(query, list, { sym, breadthAll, ahead })
    const live = names.length > list.length ? { live: names } : null   // (`typedOthers`: every name of it for the live stream alone)
    try { if (decided) onTypedLocal(list, { decided: true, ...live }); else if (ahead || more || live) onTypedLocal(list, { ...(ahead ? { ahead } : null), ...(more ? { more } : null), ...live }); else onTypedLocal(list) } catch { /* a warm never breaks search */ }
    return undefined
  }, [query, open, chip, onTypedLocal, breadthAll, sym, openRef])
  const end = () => {
    const told = toldRef.current
    toldRef.current = null
    lastRef.current = ''
    topRef.current = null
    // (#3719 x #3723) a close that CHOSE a symbol says so (`selectedRef`, the search's own flag): the host keeps the name
    if (told) { try { if (selectedRef?.current) told(null, { selected: true }); else told(null) } catch { /* a warm never breaks search */ } }
  }
  useEffect(() => { if (!open) end() }, [open])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => end, [])                        // eslint-disable-line react-hooks/exhaustive-deps
}

/** How long a typed text that IS a ticker must hold before the linked charts' device reads start for it. */
export const TYPED_EXACT_HOLD_MS = 40

/**
 * ⭐ (2026-12-10, linked charts) WHAT ENTER WOULD OPEN NOW, told once it has held TYPED_EXACT_HOLD_MS: `onTypedExact(sym)`.
 * Enter opens the typed text, so only a text that IS a ticker is told: a completion of a half-typed one is a guess, and
 * every chart of the linked group reads its own timeframe for the name told. A text typed through in under the hold is
 * never told, nor the chart's own symbol, nor anything while the universe is not held (isKnownTicker null: the fetch
 * lane tells the host after its own pause, as before).
 */
export function useTypedExactReport({ open, query, chip, sym, breadthAll, onTypedExact, openRef }) {
  const toldRef = useRef('')
  useEffect(() => { if (!open) toldRef.current = '' }, [open])
  useEffect(() => {
    if (!open || !onTypedExact || chip === 'economic' || chip === 'breadth') return undefined
    const q = query.trim()
    const s = q ? String(canonicalTicker(q, breadthAll) || '').toUpperCase() : ''
    if (s !== toldRef.current) toldRef.current = ''   // (Q, QQ, and back to Q: told again, the text between them let its reads and live price go)
    if (!s || s === toldRef.current || s === String(sym || '').toUpperCase() || isKnownTicker(s) !== true) return undefined
    // ⭐ (2026-12-17, typedDecided) a ticker no longer ticker starts with is all the member can still open from here: its
    // linked charts' reads start NOW, with no hold and no typist's gap (they are what the flip at Enter needs drawn)
    let decided = false
    try { decided = s.length > 1 && (hasLongerCompletion(s) === false || typedDominant(s)) } catch { decided = false }
    const t = setTimeout(() => {
      if (openRef && !openRef.current) return
      toldRef.current = s
      try { onTypedExact(s) } catch { /* a warm never breaks search */ }
    }, decided ? 0 : typedGateMs(TYPED_EXACT_HOLD_MS))   // (./typedPace: a slow typist's prefix on a busy page reads nothing)
    return () => clearTimeout(t)
  }, [query, open, chip, onTypedExact, breadthAll, sym, openRef])
}

const _up = (s) => String(s || '').toUpperCase()
const _perfNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
/** (the rig) the clocks of the name about to be published, stamped on the re-targets it issues (doubleBuffer noteTypedRead) */
function _clock(sym, lane, readAt = null, landAt = null) {
  try { if (typeof window !== 'undefined') window.__uctDoubleBuffer?.noteTypedRead?.({ sym, lane, readAt, landAt }) } catch { /* a measurement only */ }
}

/**
 * ChartPane's half.
 * @param {object} o
 * @param {(sym, tf, opts) => Promise<boolean>} o.deviceWarm     prefetch.deviceWarm: the URGENT device read (no network)
 * @param {(sym, tf, opts) => any} [o.deviceWarmBackground]      the same read on the device client's BACKGROUND lane
 * @param {(sym, tf, opts) => boolean} o.devicePaints            prefetch.devicePaints (the device rule's verdict)
 * @param {(sym, tf, opts) => boolean} [o.heldPaints]           prefetch.heldPaints (a saved copy or an answer the switch paints)
 * @param {(center, sym|null) => void} o.publish                 names (or, null, withdraws) the typed next symbol
 * @param {number} [o.settleMs]   the hold before the name (default: TYPED_LOCAL_SETTLE_MS, or on a busy page with a slow
 *                                 typist longer than the typist's gap, ./typedPace typedGateMs, read at each report)
 * @param {{set: Function, clear: Function}} [o.timers]
 */
export function createTypedLocal({ deviceWarm, deviceWarmBackground = null, devicePaints, heldPaints = null, publish, k = TYPED_LOCAL_K,
  settleMs = null, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) }, deviceAhead = null, letterFirst = null } = {}) {
  // ⭐ (2026-12-14, ./typedPace) THE HOLD IS THE TYPIST'S OWN ON A BUSY PAGE: at ~4x the keys came 97-105 ms apart, past the
  // 80 ms hold, so every prefix (G, GL on the way to GLD) was named (a hidden draw per linked chart in front of the next key)
  // and had its second and third completions read. A caller's fixed `settleMs` stays fixed.
  const settle = () => (Number.isFinite(settleMs) ? settleMs : typedGateMs(TYPED_LOCAL_SETTLE_MS))
  let cur = null          // the newest report: { syms, timer }
  let named = null        // { center, sym }: what this lane published last and has not withdrawn
  // ⭐ (2026-12-23, data/deviceStore/readSchedule) THIS LANE TELLS THE DEVICE CLIENT WHAT IS TYPED NOW (one owner per chart): the
  // answers of names typed through and of the completions the member is not on are handed over at an idle moment, so they
  // never land in front of the next key or Enter (their copies are cached the moment they land: a peek still finds them)
  const owner = {}
  const tellTyped = (t) => { try { noteTypedNames(t, owner) } catch { /* a hint only */ } }
  const drop = () => { if (cur?.timer != null) { try { timers.clear(cur.timer) } catch { /* gone */ } } cur = null }
  // ⭐ (2026-12-17, typedPredicted) THE PREDICTED NAME'S READ: ONE AT A TIME. A guess asked while one is still in the worker waits
  // in this one slot, and the next text's guess (or none) replaces it there: a fast typist's prefixes never queue reads.
  let aheadBusy = false
  let aheadNext = null    // { s, tfs, opts }: the newest guess not yet read
  const aheadRun = () => {
    const n = aheadNext
    aheadNext = null
    if (!n || typeof deviceAhead !== 'function') { aheadBusy = false; return }
    aheadBusy = true
    const reads = n.tfs.map((t) => { try { return Promise.resolve(deviceAhead(n.s, t, n.opts)) } catch { return Promise.resolve(false) } })
    Promise.allSettled(reads).then(aheadRun)
  }
  const ahead = (s, tfs, opts) => {
    aheadNext = s && tfs.length ? { s, tfs, opts } : null
    if (!aheadBusy) aheadRun()
  }
  return {
    /**
     * @param {string[]|null} list the ranked completions (null: the search closed, see end())
     * @param {object} ctx
     * @param {string} ctx.center            the symbol the chart shows
     * @param {string} ctx.tf                the pane's timeframe
     * @param {boolean} [ctx.showExtended]
     * @param {(sym) => boolean} ctx.covers  do the store's rows for `sym` cover the pane's view now?
     * @param {(top) => boolean} [ctx.live]  false once the chart or a newer typed intent has moved on
     * @param {(center) => string|null} [ctx.standing]  the typed next symbol standing for `center` now (neighborFrames.typedNextFor)
     * @param {boolean} [ctx.decided]   the text's top name is decided (typedDecided): no hold, named once its read landed
     * @param {string} [ctx.ahead]      the name the member is most likely still typing (typedPredicted): read into the device's
     *                                   cache only, one read at a time, at `tf` and every `alsoTfs`
     * @param {string[]} [ctx.alsoTfs]  the linked charts' timeframes (their reads at Enter find the guess there too; an
     *                                   undecided top is read there too, into the device's cache only)
     * @param {Promise} [ctx.linkedRead] a decided top's linked charts' reads (the host's): its name waits for them,
     *                                   TYPED_LINKED_WAIT_MS at most once its own read landed
     * @returns {string[]} the names of this text (the top one is read now)
     */
    report(list, ctx) {
      const { center, tf, showExtended, covers, live = () => true, standing = null, decided = false, ahead: guess = null, alsoTfs = null, linkedRead = null } = ctx || {}
      const c = _up(center)
      const syms = [...new Set((Array.isArray(list) ? list : []).map(_up).filter((s) => s && s !== c))].slice(0, k)
      drop()                                         // a newer text: the older one's name and later reads are given up
      // (2026-12-11) WHAT IS TYPED NOW: this lane's name of an older text whose top is not this one's is taken back (a deleted
      // or changed ticker holds no hidden layer; this text names its own top when it qualifies). ⛔ (review of #4769) Once the
      // text HELD, like a name: taken back at every keystroke, a typist's prefixes sent the layers back to the list between keys.
      const withdrawOld = (top) => {
        if (!named || named.sym === top) return
        const n = named
        named = null
        let still = true
        if (typeof standing === 'function') { try { still = standing(n.center) === n.sym } catch { still = false } }
        if (still) { try { publish(n.center, null) } catch { /* the name is a hint */ } }
      }
      if (!syms.length || !c || !tf) {
        tellTyped(c && tf ? { top: null } : null)
        aheadNext = null
        if (named) {
          const gone = { syms: [], timer: null }
          cur = gone
          gone.timer = timers.set(() => { gone.timer = null; if (cur === gone) withdrawOld(null) }, settle())
        }
        return []
      }
      const mine = { syms, timer: null }
      cur = mine
      const opts = { showExtended }
      const top = syms[0]
      tellTyped({ top, others: syms.slice(1), ahead: decided ? null : _up(guess) || null })
      let landed = false
      let held = false
      // the device rule paints its copy, or (2026-12-11) the switch paints the copy the store holds (`heldPaints`)
      const paints = () => devicePaints(top, tf, opts) === true || (typeof heldPaints === 'function' && heldPaints(top, tf, opts) === true)
      const ready = () => { try { return paints() && covers(top) === true } catch { return false } }
      // ⭐ (2026-12-30) THE LETTER IS DRAWN BEFORE THE CHARTS IT DECIDES (`letterFirst`: the host's "after the next paint"). A decided name
      // whose copy the page already holds was told in the letter's own task, and every hidden chart drew it there: on a slow PC the
      // letter then appeared after 224 ms (25 typed presses at 3x) instead of 64 (170 whose copy came later). Reading the completions
      // a letter early (typedMore) makes that the usual case. The reads leave with the key as before; only the name waits.
      let drawn = true
      const maybeName = () => {
        if (cur !== mine || !landed || !held || !drawn) return
        let on = false
        try { on = live(top) !== false } catch { on = false }
        if (!on || !ready() || !typedNameable(top, decided)) return
        // ⛔ `named` ONLY WHEN THIS LANE PUBLISHED (review of #3723, B). A publish skipped because the name already stands
        // (publishTypedLocal answers false) is the OTHER lane's name: end() must not take it back.
        // (a decided name says so: the hidden layers it aims draw it on a busy page too, useDoubleBuffer typedNow)
        _clock(top, decided ? 'device-decided' : 'device', readAt, landAt)
        try { if ((decided ? publish(c, top, { decided: true }) : publish(c, top)) !== false) named = { center: c, sym: top } } catch { /* the name is a hint */ }
      }
      if (decided && typeof letterFirst === 'function') { drawn = false; letterFirst(() => { drawn = true; maybeName() }) }
      const tfsAll = [...new Set([tf, ...(Array.isArray(alsoTfs) ? alsoTfs : [])].filter(Boolean).map(String))]
      const readAt = _perfNow()
      let landAt = null
      // (2026-12-17) the device-cache reads of this lane go on the device's URGENT lane: they are the member's typing, and the
      // background lane holds two reads at a time behind a list's warms
      const aheadOpts = { ...opts, urgent: true }
      // ⚡ (2026-12-17, typedNameable) A ONE-LETTER TOP IS NEVER NAMED, so it is read like a guess: into the device's cache only (a
      // store entry built from a device copy cost ~15-20 ms of rows at ~4x, in front of the next key). Enter on the letter finds
      // the copy there. Anything else: the top one, read now on the urgent lane (one read per text).
      // (its hold below still runs: what an older text named is taken back once this one held)
      // ⭐ (2026-12-23, readSchedule batchDeviceReads) this text's reads, every timeframe's, leave in ONE worker message
      batchDeviceReads(() => {
      if (!typedNameable(top, decided) && typeof deviceAhead === 'function') ahead(top, tfsAll, aheadOpts)
      else {
        // ⭐ (2026-12-17, the slow-PC typed sweeps: the linked 60m chart's copy of the decided name joined the store 250-450 ms
        // after the name, its read having left only at the key that decided it) AN UNDECIDED TOP IS READ AT THE LINKED CHARTS'
        // TIMEFRAMES TOO, into the device's cache only, BEFORE its own read (one worker message each, answered in the order
        // sent): the key that decides the name then finds every linked copy held, and the host's reads of it (ChartPane
        // tellHost) land in that key's own task. A decided top's linked reads are the host's own (`linkedRead`).
        if (!decided && typeof deviceAhead === 'function') {
          for (const t of tfsAll) {
            if (t === String(tf)) continue
            try { Promise.resolve(deviceAhead(top, t, aheadOpts)).catch(() => {}) } catch { /* a warm only */ }
          }
        }
        let read
        try { read = Promise.resolve(deviceWarm(top, tf, opts)) } catch { read = Promise.resolve(false) }
        // ⭐ (2026-12-17) A DECIDED NAME WAITS FOR ITS LINKED CHARTS' READS (`linkedRead`, the host's: every chart's copy of it),
        // TYPED_LINKED_WAIT_MS at most once its own landed: told before them, it re-targeted every layer in the task of its own
        // read, and a linked layer whose copy came a task later drew it only after Enter (the group then took the normal switch:
        // one layer that has not reported is a switch that does not flip). Told after them, every layer draws it in one task.
        const waitLinked = decided && linkedRead != null && typeof linkedRead.then === 'function'
        read.then(() => {}, () => {}).then(() => {
          landAt = _perfNow()
          if (!waitLinked) { landed = true; maybeName(); return }
          let gone = false
          const go = () => { if (gone) return; gone = true; landed = true; maybeName() }
          linkedRead.then(go, go)
          timers.set(go, TYPED_LINKED_WAIT_MS)
        })
        // (typedPredicted) ...and the guess after it, into the device's cache only (or the slot emptied)
        const g = _up(guess)
        ahead(g && g !== c && g !== top ? g : null, tfsAll, aheadOpts)
      }
      })
      // ⭐ (2026-12-17, typedDecided) A DECIDED TOP IS HELD AT ONCE: named the moment its read lands, and its other names are not
      // read (the member is not typing them)
      if (decided) {
        held = true
        withdrawOld(top)
        maybeName()
        return syms
      }
      // the text held: the others are read (background lane), and the top one may be named
      mine.timer = timers.set(() => {
        mine.timer = null
        if (cur !== mine) return
        held = true
        withdrawOld(top)
        const bg = typeof deviceWarmBackground === 'function' ? deviceWarmBackground : null
        if (bg) for (const s of syms.slice(1)) { try { Promise.resolve(bg(s, tf, opts)).catch(() => {}) } catch { /* a warm only */ } }
        maybeName()
      }, settle())
      return syms
    },
    /** The search closed (or the chart changed symbol / timeframe, or unmounted): nothing pending names anything, and
     *  with `withdraw` the name this lane published is taken back if `standing(center)` still answers it. */
    end({ withdraw = false, standing = null } = {}) {
      drop()
      aheadNext = null
      tellTyped(null)
      const n = named
      named = null
      if (!withdraw || !n) return false
      let still = true
      if (typeof standing === 'function') { try { still = standing(n.center) === n.sym } catch { still = false } }
      if (!still) return false
      try { publish(n.center, null) } catch { /* the name is a hint */ }
      return true
    },
    reset() { drop(); named = null; aheadNext = null },
  }
}

/**
 * The device lane's publish: one name (or null), and never a name that is ALREADY the chart's typed next symbol. Such a
 * call would add nothing, and publishTypedNext with one name clears a second name the candidate pool put beside it (the
 * typed top-2: the pool lane names the pair, this lane only ever brings the top one forward). Holds for either order
 * of merge with that work: it reads only `typedNextFor`, which names the top one before and after it.
 * ⭐ (2026-12-17) ...EXCEPT TO SAY IT IS DECIDED: a name standing undecided (named once a prefix's text held) that a decided
 * text names again is published again as decided (`decidedOf`: neighborFrames.typedNextDecided), so its layers take the
 * decided name's rules (useDoubleBuffer `typedAimUntil`: they draw a store change at once on a busy page). The layer already
 * holds the name: nothing is drawn again. Still the other lane's name (answers false: end() never takes it back).
 * @param {{publish: Function, topOf?: Function, decidedOf?: Function}} o neighborFrames' publishTypedNext / typedNextFor /
 *   typedNextDecided
 */
export function publishTypedLocal(center, typed, { publish, topOf = null, decided = false, decidedOf = null } = {}) {
  if (typed != null && typeof topOf === 'function') {
    let same = false
    try { same = topOf(center) === typed } catch { same = false }
    if (same) {
      let upgrade = false
      if (decided && typeof decidedOf === 'function') { try { upgrade = decidedOf(center) !== true } catch { upgrade = false } }
      if (upgrade) publish(center, typed, { decided: true })
      return false
    }
  }
  if (decided && typed != null) publish(center, typed, { decided: true })
  else publish(center, typed)
  return true
}

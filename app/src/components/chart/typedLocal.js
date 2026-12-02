// app/src/components/chart/typedLocal.js
//
// ⭐ THE TYPED TEXT'S COMPLETIONS FROM THE DEVICE, WITH NO PAUSE (2026-12-02, zero-network item 1).
// The candidate pool (SymbolSearch onTypedCandidates -> ChartPane handleTypedCandidates) waits 70 ms and tells two,
// because each of its warms may ask the edge or the origin: the budget is two symbols in flight. A read of the DEVICE
// store asks no network at all (one worker round trip over a file this browser already holds), so it needs neither the
// pause nor the cap of two. This module is that second, free lane:
//
//   SymbolSearch  --(text changed, 0 ms)-->  onTypedLocal([top, second, third])        (useTypedLocalReport below)
//   ChartPane     -->  createTypedLocal().report(list, ctx)
//                        every name: the store's device read of the pane's key (prefetch.deviceWarm: no network)
//                        the top one (and the second, when it is ready too): once its copy PAINTS by the device's own rule
//                        (prefetch.devicePaints) and COVERS the view, it is named the chart's typed next symbol
//                        (neighborFrames.publishTypedNext), so its hidden pane starts a keystroke earlier.
//
// What it never does: ask a network, name a symbol whose device copy does not paint or does not cover the view, or name
// anything once a newer report or the settled-text path has moved on. Whether a named symbol's pane may be SHOWN is the
// flip's own proofs (doubleBuffer flipDecision), untouched. A paste is one text change: its reads start in the task
// after the paste, before Enter.
import { useEffect, useRef } from 'react'
import { canonicalTicker } from './symbolSearchModel'
import { isKnownTicker, rankedCompletions } from '../../lib/tickerUniverse'
import { historyScore } from '../../lib/typedHistory'

/** How many completions are read from the device per text change. */
export const TYPED_LOCAL_K = 3
/** The pause before they are told: none (a 0 ms timer, so the keystroke's own task is not lengthened). */
export const TYPED_LOCAL_DELAY_MS = 0
const _TICKER_RE = /^[A-Z0-9][A-Z0-9.^-]{0,11}$/i

/** The completions told for `query` (same rules as the candidate pool: nothing for a one-letter prefix unless the
 *  letter IS a ticker; the chart's own symbol never among them). */
export function typedLocalList(query, { sym = null, breadthAll = null, k = TYPED_LOCAL_K } = {}) {
  const q = String(query || '').trim()
  const clean = q ? canonicalTicker(q, breadthAll) : ''
  if (!clean || !_TICKER_RE.test(clean)) return []
  const up = clean.toUpperCase()
  if (up.length === 1) return isKnownTicker(up) === true && up !== String(sym || '').toUpperCase() ? [up] : []
  return rankedCompletions(clean, k, { score: historyScore, exclude: sym })
}

/**
 * SymbolSearch's half: tell `onTypedLocal(list)` on every change of the typed text, once per distinct list per open
 * search. `openRef`: the search's own "still open" ref (nothing is told after Enter or a close).
 */
export function useTypedLocalReport({ open, query, chip, sym, breadthAll, onTypedLocal, openRef }) {
  const lastRef = useRef('')
  useEffect(() => {
    if (!open || !onTypedLocal || chip === 'economic' || chip === 'breadth') return undefined
    const list = typedLocalList(query, { sym, breadthAll })
    const sig = list.join(',')
    if (!list.length || sig === lastRef.current) return undefined
    const t = setTimeout(() => {
      if (openRef && !openRef.current) return
      lastRef.current = sig
      try { onTypedLocal(list) } catch { /* a warm never breaks search */ }
    }, TYPED_LOCAL_DELAY_MS)
    return () => clearTimeout(t)
  }, [query, open, chip, onTypedLocal, breadthAll, sym, openRef])
  useEffect(() => { if (!open) lastRef.current = '' }, [open])
}

const _up = (s) => String(s || '').toUpperCase()

/**
 * ChartPane's half.
 * @param {object} o
 * @param {(sym, tf, opts) => Promise<boolean>} o.deviceWarm    prefetch.deviceWarm (a device read into the store; no network)
 * @param {(sym, tf, opts) => boolean} o.devicePaints           prefetch.devicePaints (the device rule's verdict)
 * @param {(center, typed) => void} o.publish                   neighborFrames.publishTypedNext
 * @param {boolean} [o.pair]   publish accepts `[top, second]` (the flip builder's array form); false: the top one only
 */
export function createTypedLocal({ deviceWarm, devicePaints, publish, pair = false, k = TYPED_LOCAL_K } = {}) {
  let cur = null
  return {
    /**
     * @param {string[]} list the ranked completions
     * @param {object} ctx
     * @param {string} ctx.center            the symbol the chart shows
     * @param {string} ctx.tf                the pane's timeframe
     * @param {boolean} [ctx.showExtended]
     * @param {(sym) => boolean} ctx.covers  do the store's rows for `sym` cover the pane's view now?
     * @param {(top) => boolean} [ctx.live]  false once the chart or a newer typed intent has moved on
     * @returns {string[]} the names read
     */
    report(list, ctx) {
      const { center, tf, showExtended, covers, live = () => true } = ctx || {}
      const c = _up(center)
      const syms = [...new Set((Array.isArray(list) ? list : []).map(_up).filter((s) => s && s !== c))].slice(0, k)
      const mine = { syms }
      cur = mine
      if (!syms.length || !c || !tf) return []
      const opts = { showExtended }
      const reads = syms.map((s) => {
        try { return Promise.resolve(deviceWarm(s, tf, opts)).then(() => true, () => false) } catch { return Promise.resolve(false) }
      })
      const ready = (s) => { try { return devicePaints(s, tf, opts) === true && covers(s) === true } catch { return false } }
      const top = syms[0]
      // the top one's read decides; the second is named beside it only when its own read has landed by then too
      Promise.all(pair && syms[1] ? [reads[0], reads[1]] : [reads[0]]).then(() => {
        if (cur !== mine) return                     // a newer text
        let on = false
        try { on = live(top) !== false } catch { on = false }
        if (!on || !ready(top)) return
        const second = pair && syms[1] && ready(syms[1]) ? syms[1] : null
        try { publish(c, second ? [top, second] : top) } catch { /* the names are a hint */ }
      })
      return syms
    },
    /** Forget the pending report (the chart changed symbol or timeframe). */
    reset() { cur = null },
  }
}

/**
 * The device lane's publish: never one that would DROP a second name the candidate pool already put beside the same
 * top one (publishTypedNext with one name clears the second; the last call wins).
 * @param {{publish: Function, topOf?: Function, secondOf?: Function}} o neighborFrames' publishTypedNext / typedNextFor / typedSecondFor
 */
export function publishTypedLocal(center, typed, { publish, topOf = null, secondOf = null } = {}) {
  if (typeof typed === 'string' && typeof secondOf === 'function' && typeof topOf === 'function') {
    let keep = false
    try { keep = !!secondOf(center) && topOf(center) === typed } catch { keep = false }
    if (keep) return false
  }
  publish(center, typed)
  return true
}

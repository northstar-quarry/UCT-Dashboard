// app/src/components/chart/useSoloSwitch.js: the /charts symbol switch, for a chart that is in no linked colour group
// (a Multi-Chart grid cell, a Terminal price chart).
//
// ⭐ ONE SWITCH PATH (2026-12-09, the device sweep: grid cells 0-33% of typed switches inside 60 ms against 92% of the
// board's arrows). Those hosts handed the requested symbol straight to StockChart, which therefore tore the old
// candles down, then asked: no prepare ahead, no device read before Enter, no rule that the first paint covers the
// view. So a typed ticker drew black, then whatever answered first (the server's ~600 rows, 150-550 ms), then the rest.
// This hook is the board's own path for them, nothing new:
//   * `sym`      what to draw: hooks/useSymbolHandoff (the old chart stays whole until the new one can paint whole)
//   * `member`   the identity the chart paints under: give it to PaintMemberContext, so the switch counts the rows THIS
//                chart's view draws (paintLog viewNeed) instead of the default
//   * `search`   the typed ticker's warms for SymbolSearch, as ChartPane passes its own: the device read of the top
//                completion on each key (no network), and the store's typed warms (data/barStore/prefetch: one text live,
//                two names at most, each aborted by the next text), so Enter finds the copy in
//   * `primeSym` the device's read of a name about to be picked; a coin's is asked of the server too (no pack holds coins)
//   * `primeTf`  the device's background read (no network) of the symbol shown on a timeframe about to be pressed
//   * `showNow`  the press: the hidden chart that holds `sym` drawn is shown in this very task (true), and the host writes the symbol then
//   * `nearTfs`  the mouse is on the timeframe buttons: the symbol shown goes on the live stream at each of them (prefetch tfsAhead)
// No group: nothing here takes part in a linked group's decision or round (hooks/handoffGroups).
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import useSymbolHandoff, { swapInPress } from '../../hooks/useSymbolHandoff'
import { gridOwnFrameOn } from './pressSwitch'
import { flipSwapCan } from './flipReady'
import { latestOnly } from '../../hooks/handoffGroups'
import { BARSTORE } from './barStoreSwitch'
import { viewNeed } from './paintLog'
import { typedLikely, typedOthers } from './typedLocal'
import { deviceStoreEnabled } from '../../data/deviceStore/switch'
import { deviceWarm, tailAhead, typedBeside, warmTypedSymbol, warmTypedCandidates, prepareTypedDaily } from '../../data/barStore/prefetch'
import { tfsAhead } from '../../data/barStore/prefetch'
import { isPairShaped } from '../../lib/cryptoPairs'
import { parseRatio } from '../../lib/ratioSymbol'

const NO_SEARCH = Object.freeze({ onTypedIntent: null, onTypedCandidates: null, onTypedLocal: null })
const _up = (s) => String(s || '').toUpperCase()
/** How long the pointer rests on a coin before its chart is asked for: a pointer swept down the board asks for none. */
export const COIN_REST_MS = 60
/** A warm never costs the caller anything: a throw or a rejection is dropped. */
const _quiet = (fn) => { try { Promise.resolve(fn()).catch(() => {}) } catch { /* a warm only */ } }

const _extOf = (ref) => (typeof ref?.current === 'boolean' ? ref.current : undefined)
/** The session `s` is drawn on: a coin has none, so every hour (StockChart does the same by the symbol); else the chart's. */
const _extFor = (s, ref) => (isPairShaped(_up(s)) ? true : _extOf(ref))

/**
 * @param {string|null} requested   the symbol the host was asked for (its own state: the one authority)
 * @param {string} tf               the chart's timeframe
 * @param {{current: boolean}} extRef  the chart's extended-hours setting, read when a switch or a warm starts (the 1h
 *                                  key depends on it); a ref, as ChartWidget passes it: hosts resolve it after this hook
 *                                  (no boolean in it: the store's view-wide setting, as a handoff with none reads)
 * @returns {{ sym: string|null, member: object, search: object, primeTf: (code: string) => void, nearTfs: (codes: string[]) => void, primeSym: (sym: string) => void, showNow: (sym: string) => boolean }}
 */
export default function useSoloSwitch(requested, tf, extRef) {
  const [member] = useState(() => ({}))
  const askedRef = useRef(requested)
  askedRef.current = requested
  const [sess] = useState(() => ({ get current() { return _extFor(askedRef.current, extRef) } }))   // read when the switch starts
  const swapped = useRef(null)   // the symbol `showNow` put on screen, until the host's write of it has been rendered
  const handed = useSymbolHandoff(requested, tf, { showExtended: sess, member, swapped })
  useLayoutEffect(() => { swapped.current = null }, [requested])
  // A chart with nothing on it has nothing to keep: the first symbol is drawn at once, a cleared one is cleared at once.
  const sym = requested ? (handed || requested) : null

  const live = useRef(null)
  live.current = { sym, tf }
  const topRef = useRef(null)
  // A security about to be picked, asked for whole (its newest rows and the history its view waits for): one at a time on the
  // page, the next one aborts it (prefetch.warmTypedSymbol)
  const onTypedIntent = useMemo(() => (text) => {
    const s = _up(text)
    const { tf: t } = live.current
    if (!s) return
    let cover = 0
    try { cover = viewNeed(member, t) } catch { cover = 0 }
    _quiet(() => warmTypedSymbol(s, t, { cover, showExtended: _extFor(s, extRef) }))
    if (t === 'D' || t === 'W' || t === 'M') _quiet(() => prepareTypedDaily(s, t, { cover }))
  }, [member, extRef])
  const search = useMemo(() => {
    if (!BARSTORE) return NO_SEARCH
    const onTypedCandidates = (list) => {
      const syms = Array.isArray(list) ? list.filter(Boolean) : []
      const top = syms.length ? _up(syms[0]) : null
      if (!syms.length) { topRef.current = null; return }
      _quiet(() => warmTypedCandidates(syms, live.current.tf, { showExtended: _extFor(top, extRef) }))
      const id = `${top}|${live.current.tf}`
      if (id !== topRef.current) { topRef.current = id; onTypedIntent(top) }
    }
    // the keystroke's own lane: the device's copy of the top name (one worker read, no network; none without the device store)
    const onTypedLocal = (list, opts) => {
      const { sym: cur, tf: t } = live.current
      const top = (Array.isArray(list) ? list : []).map(_up).find((s) => s && s !== _up(cur))
      if (top && deviceStoreEnabled()) _quiet(() => deviceWarm(top, t, { showExtended: _extFor(top, extRef) }))
      // (2026-12-29) ...and the likeliest name's newest candles and live stream, before Enter (prefetch tailAhead), in every browser
      const likely = typedLikely(list, opts, cur)
      if (likely) _quiet(() => { typedBeside(likely, typedOthers(opts?.live || list, likely, cur)); return tailAhead(likely, t, { showExtended: _extFor(likely, extRef), lane: 'guess' }) })
    }
    return { onTypedIntent, onTypedCandidates, onTypedLocal }
  }, [onTypedIntent, extRef])

  // A pointer crossing the timeframe bar names each button in turn: one read at a time, the newest wins, the ones passed
  // are dropped (latestOnly), on the device client's background lane, so a real pick's urgent read is never behind them.
  const primeTf = useMemo(() => {
    const read = latestOnly(({ cur, code }) => deviceWarm(cur, code, { showExtended: _extFor(cur, extRef), background: true }))
    return (code) => {
      const { sym: cur, tf: t } = live.current
      if (!BARSTORE || !cur || String(code) === String(t) || !deviceStoreEnabled()) return
      read({ cur, code: String(code) })
    }
  }, [extRef])

  const nearTfs = useMemo(() => (codes) => {
    const { sym: cur } = live.current
    if (BARSTORE && cur && !parseRatio(cur)) _quiet(() => tfsAhead(cur, codes, { showExtended: _extFor(cur, extRef) }))
  }, [extRef])

  // the device read (no network) of a symbol a member is about to pick, on this chart's own timeframe
  // ⛔ (review of #4515) A pointer swept down a list names every row it crosses: one read at a time, the newest row kept, the
  // ones passed dropped (latestOnly), on the background lane. The pick itself reads urgently (the handoff's prepare), so
  // it is never behind rows the member only passed.
  const primeSym = useMemo(() => {
    const read = latestOnly((s) => deviceWarm(s, live.current.tf, { showExtended: _extFor(s, extRef), background: true }))
    let rest = 0
    return (s) => {
      const { sym: cur } = live.current
      clearTimeout(rest)
      if (!BARSTORE || !s || _up(s) === _up(cur)) return
      // ⭐ (2026-12-23) A COIN IS ASKED FOR, NOT ONLY READ. The daily pack that puts every stock on the device holds no coins,
      // so the device read found nothing and the click waited out the whole trip. The row the pointer rests on is asked for as a
      // typed security is: the newest rows alone left the click waiting for the history (118 ms on the real page, 45 held whole).
      if (isPairShaped(_up(s))) rest = setTimeout(() => onTypedIntent(s), COIN_REST_MS)
      if (deviceStoreEnabled()) read(_up(s))
    }
  }, [onTypedIntent, extRef])

  // ⛔ only from the event that writes `s` right after it: a symbol the host then refuses would stay on screen
  const showNow = useCallback((s) => {
    if (!s || !gridOwnFrameOn() || !flipSwapCan(member, s) || !swapInPress(member, s, live.current.tf, _extFor(s, extRef))) return false
    swapped.current = s
    return true
  }, [member, extRef])

  return { sym, member, search, primeTf, nearTfs, primeSym, showNow }
}

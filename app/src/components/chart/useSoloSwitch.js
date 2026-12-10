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
//   * `primeTf`  the device's background read (no network) of the symbol shown on a timeframe about to be pressed
// No group: nothing here takes part in a linked group's decision or round (hooks/handoffGroups).
import { useMemo, useRef, useState } from 'react'
import useSymbolHandoff from '../../hooks/useSymbolHandoff'
import { latestOnly } from '../../hooks/handoffGroups'
import { BARSTORE } from './barStoreSwitch'
import { viewNeed } from './paintLog'
import { deviceStoreEnabled } from '../../data/deviceStore/switch'
import { deviceWarm, warmTypedSymbol, warmTypedCandidates, prepareTypedDaily } from '../../data/barStore/prefetch'

const NO_SEARCH = Object.freeze({ onTypedIntent: null, onTypedCandidates: null, onTypedLocal: null })
const _up = (s) => String(s || '').toUpperCase()
/** A warm never costs the caller anything: a throw or a rejection is dropped. */
const _quiet = (fn) => { try { Promise.resolve(fn()).catch(() => {}) } catch { /* a warm only */ } }

const _extOf = (ref) => (typeof ref?.current === 'boolean' ? ref.current : undefined)

/**
 * @param {string|null} requested   the symbol the host was asked for (its own state: the one authority)
 * @param {string} tf               the chart's timeframe
 * @param {{current: boolean}} extRef  the chart's extended-hours setting, read when a switch or a warm starts (the 1h
 *                                  key depends on it); a ref, as ChartWidget passes it: hosts resolve it after this hook
 *                                  (no boolean in it: the store's view-wide setting, as a handoff with none reads)
 * @returns {{ sym: string|null, member: object, search: object, primeTf: (code: string) => void, primeSym: (sym: string) => void }}
 */
export default function useSoloSwitch(requested, tf, extRef) {
  const [member] = useState(() => ({}))
  const handed = useSymbolHandoff(requested, tf, { showExtended: extRef, member })
  // A chart with nothing on it has nothing to keep: the first symbol is drawn at once, a cleared one is cleared at once.
  const sym = requested ? (handed || requested) : null

  const live = useRef(null)
  live.current = { sym, tf }
  const topRef = useRef(null)
  const search = useMemo(() => {
    if (!BARSTORE) return NO_SEARCH
    const ext = () => _extOf(extRef)
    const onTypedIntent = (text) => {
      const s = _up(text)
      const { tf: t } = live.current
      if (!s) return
      let cover = 0
      try { cover = viewNeed(member, t) } catch { cover = 0 }
      _quiet(() => warmTypedSymbol(s, t, { cover, showExtended: ext() }))
      if (t === 'D' || t === 'W' || t === 'M') _quiet(() => prepareTypedDaily(s, t, { cover }))
    }
    const onTypedCandidates = (list) => {
      const syms = Array.isArray(list) ? list.filter(Boolean) : []
      const top = syms.length ? _up(syms[0]) : null
      if (!syms.length) { topRef.current = null; return }
      _quiet(() => warmTypedCandidates(syms, live.current.tf, { showExtended: ext() }))
      const id = `${top}|${live.current.tf}`
      if (id !== topRef.current) { topRef.current = id; onTypedIntent(top) }
    }
    // the keystroke's own lane: the device's copy of the top name (one worker read, no network)
    const onTypedLocal = !deviceStoreEnabled() ? null : (list) => {
      const { sym: cur, tf: t } = live.current
      const top = (Array.isArray(list) ? list : []).map(_up).find((s) => s && s !== _up(cur))
      if (top) _quiet(() => deviceWarm(top, t, { showExtended: ext() }))
    }
    return { onTypedIntent, onTypedCandidates, onTypedLocal }
  }, [member, extRef])

  // A pointer crossing the timeframe bar names each button in turn: one read at a time, the newest wins, the ones passed
  // are dropped (latestOnly), on the device client's background lane, so a real pick's urgent read is never behind them.
  const primeTf = useMemo(() => {
    const read = latestOnly(({ cur, code }) => deviceWarm(cur, code, { showExtended: _extOf(extRef), background: true }))
    return (code) => {
      const { sym: cur, tf: t } = live.current
      if (!BARSTORE || !cur || String(code) === String(t) || !deviceStoreEnabled()) return
      read({ cur, code: String(code) })
    }
  }, [extRef])

  // the device read (no network) of a symbol a member is about to pick, on this chart's own timeframe
  // ⛔ (review of #4515) A pointer swept down a list names every row it crosses: one read at a time, the newest row kept, the
  // ones passed dropped (latestOnly), on the background lane. The pick itself reads urgently (the handoff's prepare), so
  // it is never behind rows the member only passed.
  const primeSym = useMemo(() => {
    const read = latestOnly((s) => deviceWarm(s, live.current.tf, { showExtended: _extOf(extRef), background: true }))
    return (s) => {
      const { sym: cur } = live.current
      if (!BARSTORE || !s || _up(s) === _up(cur) || !deviceStoreEnabled()) return
      read(_up(s))
    }
  }, [extRef])

  return { sym, member, search, primeTf, primeSym }
}

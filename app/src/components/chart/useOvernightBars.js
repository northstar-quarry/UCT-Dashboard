// The chart's overnight series (the 24-hour view): `GET /api/overnight-bars/{sym}`, bucketed to the chart's timeframe.
//
// ⭐ IDLE COSTS NOTHING. With `on` false the hook returns one shared empty array and sets no state, so a chart that is
// not in the 24-hour view renders exactly as it did before this hook existed (the switch-render rails).
// ⭐ NOT A CHART WRITER. It returns rows; the chart lays them into the bars it draws and its one data path paints them.
// ⭐ A POLL THAT RESPECTS VISIBILITY. While the session is live the tail is re-read every `poll_s` seconds, only while
// the app is visible (`deskVisibility.isAppVisible`) and the caller is not paused; hidden, it waits and asks nothing.
import { useEffect, useMemo, useRef, useState } from 'react'
import { isAppVisible } from '../../lib/deskVisibility'
import { resampleOvernight } from '../../data/overnight/overnightSession'

const NONE = Object.freeze([])
const SESSIONS = { 1: 3, 5: 20 }             // sessions asked for, by source timeframe (the server's defaults)
const IDLE_RECHECK_MS = 60_000               // session not live: look again for its open
const HIDDEN_RECHECK_MS = 15_000
const MIN_POLL_MS = 8_000
const KEEP = 24                              // symbols kept, newest use last

// Raw rows by symbol and source timeframe, kept across symbol switches so a return to a symbol draws at once.
const _kept = new Map()
function _slot(sym, src) {
  let bySrc = _kept.get(sym)
  if (!bySrc) {
    if (_kept.size >= KEEP) _kept.delete(_kept.keys().next().value)
    bySrc = new Map()
  } else _kept.delete(sym)
  _kept.set(sym, bySrc)                      // most recently used last
  let slot = bySrc.get(src)
  if (!slot) { slot = { rows: NONE }; bySrc.set(src, slot) }
  return slot
}

function _peek(sym, src) {
  return _kept.get(sym)?.get(src)?.rows || NONE
}

const markOvernight = (b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, on: 1 })

/** `rows` with `tail` (rows from `tail[0].t` on) replacing its end. The SAME array when nothing changed. */
export function spliceTail(rows, tail) {
  if (!Array.isArray(tail) || tail.length === 0) return rows
  let cut = rows.length
  while (cut > 0 && rows[cut - 1].t >= tail[0].t) cut--
  if (rows.length - cut === tail.length) {
    let same = true
    for (let i = 0; i < tail.length && same; i++) {
      const a = rows[cut + i], b = tail[i]
      same = a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v
    }
    if (same) return rows
  }
  return rows.slice(0, cut).concat(tail)
}

async function _read(sym, src, since) {
  const q = `tf=${src}&sessions=${SESSIONS[src]}${since ? `&since=${since}` : ''}`
  const res = await fetch(`/api/overnight-bars/${encodeURIComponent(sym)}?${q}`, { credentials: 'include' })
  if (!res.ok) throw new Error(`overnight bars ${res.status}`)
  return res.json()
}

/**
 * @param {{sym: string, minutes: number|null, on: boolean, paused?: () => boolean}} p
 *   minutes: the chart's intraday bucket in minutes (null on D/W/M: nothing is read)
 * @returns {{rows: Array, live: boolean}} rows at the chart's timeframe, unix-second `t`, time order
 */
export function useOvernightBars({ sym, minutes, on, paused }) {
  const active = !!(on && sym && Number.isFinite(minutes) && minutes >= 1)
  const src = active && minutes % 5 !== 0 ? 1 : 5
  const [state, setState] = useState(null)   // { sym, src, raw, live } of the last answer
  const pausedRef = useRef(paused)
  useEffect(() => { pausedRef.current = paused })

  useEffect(() => {
    if (!active) return undefined
    let gone = false, timer = null
    const slot = _slot(sym, src)
    const again = (ms) => { if (!gone) timer = setTimeout(tick, ms) }
    async function tick() {
      if (gone) return
      if (!isAppVisible() || pausedRef.current?.()) { again(HIDDEN_RECHECK_MS); return }
      try {
        const have = slot.rows
        const body = await _read(sym, src, have.length ? have[have.length - 1].t : 0)
        if (gone) return
        const rows = have.length ? spliceTail(have, body.bars || []) : (body.bars || NONE)
        slot.rows = rows
        setState((prev) => (prev && prev.sym === sym && prev.src === src && prev.raw === rows && prev.live === !!body.live
          ? prev : { sym, src, raw: rows, live: !!body.live }))
        again(body.live ? Math.max(MIN_POLL_MS, (Number(body.poll_s) || 0) * 1000) : IDLE_RECHECK_MS)
      } catch {
        again(IDLE_RECHECK_MS)               // the chart keeps what it has; the next read tries again
      }
    }
    tick()
    return () => { gone = true; if (timer) clearTimeout(timer) }
  }, [active, sym, src])

  // Before this mount's first answer: the rows kept from the symbol's last visit, so a return draws at once.
  const raw = !active ? NONE : (state && state.sym === sym && state.src === src ? state.raw : _peek(sym, src))
  // Bucketed once per (rows, timeframe): the chart's memo chain keys on this array's identity.
  // Each row carries `on: 1`: the mark day-anchored readers (VWAP) use to put an overnight bar in the trading day
  // its session ends in. New objects, so the kept raw rows stay as the server sent them.
  const rows = useMemo(() => (raw.length ? resampleOvernight(raw, minutes, src).map(markOvernight) : NONE), [raw, minutes, src])
  const live = !!(active && state && state.sym === sym && state.src === src && state.live)
  return useMemo(() => ({ rows, live }), [rows, live])
}

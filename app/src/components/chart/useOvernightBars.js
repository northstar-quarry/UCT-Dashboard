// The chart's overnight series (the 24-hour view): `GET /api/overnight-bars/{sym}`, bucketed to the chart's timeframe.
//
// ⭐ IDLE COSTS NOTHING. With `on` false the hook returns one shared empty array and sets no state, so a chart that is
// not in the 24-hour view renders exactly as it did before this hook existed (the switch-render rails).
// ⭐ NOT A CHART WRITER. It returns rows; the chart lays them into the bars it draws and its one data path paints them.
// ⭐ LIVE FROM THE SAME STREAM AS EVERY OTHER SESSION. The bars push stream carries overnight minutes
// (bar_broadcaster `_session_minute_ok`, 21:00 to 04:00 ET), so the forming candle is built from the stream's own
// frames (open, high, low, close and volume of the bucket, trade by trade), exactly as the store builds a
// regular-session candle. The store itself refuses those frames (`reducer._offSession`): this hook is where they land.
// ⭐ A POLL THAT RESPECTS VISIBILITY. The REST read supplies history and settles closed bars: every `poll_s` seconds
// while the session is live, more slowly while the stream is delivering, only while the app is visible
// (`deskVisibility.isAppVisible`) and the caller is not paused; hidden, it waits and asks nothing.
import { useEffect, useMemo, useRef, useState } from 'react'
import { isAppVisible } from '../../lib/deskVisibility'
import * as barsStream from '../../lib/barsStreamManager'
import { resampleOvernight, inOvernightSession } from '../../data/overnight/overnightSession'

const NONE = Object.freeze([])
const SESSIONS = { 1: 3, 5: 20 }             // sessions asked for, by source timeframe (the server's defaults)
const IDLE_RECHECK_MS = 60_000               // session not live: look again for its open
const HIDDEN_RECHECK_MS = 15_000
const MIN_POLL_MS = 8_000
const KEEP = 24                              // symbols kept, newest use last
const STREAM_FRESH_MS = 15_000               // a frame this recent: the stream owns the forming bucket
const STREAM_POLL_MS = 20_000                // the settle read's pace while the stream delivers
const PAINT_GAP_MS = 250                     // frames coalesce to at most four chart updates a second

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

/** A push frame's bar as an overnight row, or null (not a bar, or not inside an overnight session). */
export function frameRow(data) {
  const bar = data && typeof data === 'object' ? (data.bar && typeof data.bar === 'object' ? data.bar : data) : null
  if (!bar) return null
  let t = Number(data.t_s ?? bar.t ?? bar.time)
  if (t > 1e11) t = Math.floor(t / 1000)
  const o = Number(bar.o), h = Number(bar.h), l = Number(bar.l), c = Number(bar.c), v = Number(bar.v)
  if (![t, o, h, l, c].every(Number.isFinite) || !inOvernightSession(t)) return null
  return { t, o, h, l, c, v: Number.isFinite(v) ? v : 0 }
}

/** `rows` with the REST read's rows BEFORE bucket `formingT` taken as the truth, and everything the stream built from
 *  `formingT` on (and any bucket newer than the read's last settled one) kept. The SAME array when nothing changed. */
export function settleBefore(rows, read, formingT) {
  const settled = (read || []).filter((r) => r.t < formingT)
  if (!settled.length) return rows
  const first = settled[0].t, last = settled[settled.length - 1].t
  const out = []
  for (const r of rows) { if (r.t < first) out.push(r); else break }
  for (const r of settled) out.push(r)
  for (const r of rows) if (r.t > last) out.push(r)
  if (out.length === rows.length) {
    let same = true
    for (let i = 0; i < out.length && same; i++) {
      const x = out[i], y = rows[i]
      same = x === y || (x.t === y.t && x.o === y.o && x.h === y.h && x.l === y.l && x.c === y.c && x.v === y.v)
      if (same && x !== y) out[i] = y        // keep the held object when the values agree
    }
    if (same) return rows
  }
  return out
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

async function _fetchRead(sym, src, since) {
  const q = `tf=${src}&sessions=${SESSIONS[src]}${since ? `&since=${since}` : ''}`
  const res = await fetch(`/api/overnight-bars/${encodeURIComponent(sym)}?${q}`, { credentials: 'include' })
  if (!res.ok) throw new Error(`overnight bars ${res.status}`)
  return res.json()
}
// ⭐ ONE READ PER SYMBOL, HOWEVER MANY CHARTS SHOW IT. Every chart (and each of a chart's layers) on one symbol holds
// the same kept rows, so they ask the same question: the same request, in flight or answered within the server's own
// cache age (MIN_POLL_MS), is answered once and shared. A failed read is forgotten at once.
const _reads = new Map()                     // `${sym}|${src}|${since}` -> { at, p }
export function _resetReads() { _reads.clear() }
function _read(sym, src, since) {
  const key = `${sym}|${src}|${since || 0}`, now = Date.now()
  const hit = _reads.get(key)
  if (hit && now - hit.at < MIN_POLL_MS) return hit.p
  for (const [k, v] of _reads) if (now - v.at >= MIN_POLL_MS) _reads.delete(k)
  const p = _fetchRead(sym, src, since)
  _reads.set(key, { at: now, p })
  p.catch(() => { if (_reads.get(key)?.p === p) _reads.delete(key) })
  return p
}

const WARM_SYM = /^[A-Z][A-Z0-9.-]{0,11}$/

/**
 * ⭐ (2026-12-13, live Sunday night) THE 24-HOUR VIEW'S OVERNIGHT ROWS, READ BEFORE ENTER. A typed ticker's day candles
 * are warmed while the member types (ChartPane's typed warm), but its overnight rows were asked only when the chart
 * mounted on the new symbol: 2 of 12 live switches drew the day candles and then the night candles 200-300 ms later
 * (INTC: no read before Enter; NVDA: a read begun 190 ms before Enter, answered 510 ms later). This starts the SAME
 * shared read the chart's own first read makes (`_read`, same key), and keeps its answer as the symbol's held rows, so
 * the chart's first render on that symbol draws them (`_peek`) and its first read joins this one if it is still in flight.
 * Only an EMPTY slot is filled: a symbol already held (a chart showing it, a recent visit) keeps its own reads, which
 * alone know whether the stream owns the forming candle. Intraday codes only; never throws.
 * @param {string} sym
 * @param {string|number} tf  the chart's timeframe code ('1', '5', '65', ...); D/W/M and the rest: nothing is read
 */
export function warmOvernight(sym, tf) {
  try {
    const s = String(sym || '').trim().toUpperCase()
    const m = Number(tf)
    if (!WARM_SYM.test(s) || !/^\d+$/.test(String(tf)) || !(m >= 1)) return   // an intraday code, as parseTf reads it
    const src = m % 5 !== 0 ? 1 : 5
    if (_peek(s, src).length) return
    _read(s, src, 0).then((body) => {
      const bars = body && Array.isArray(body.bars) ? body.bars : NONE
      if (!bars.length) return
      const slot = _slot(s, src)
      if (!slot.rows.length) slot.rows = bars
    }, () => { /* a warm never breaks the chart; its own read asks again */ })
  } catch { /* a warm never breaks search */ }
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
    let gone = false, timer = null, paintTimer = null
    let frameAt = 0, frameT = 0            // when the last overnight frame came, and its bucket
    let liveSeen = false
    const slot = _slot(sym, src)
    const shown = () => isAppVisible() && !pausedRef.current?.()
    const publish = (live) => {
      const rows = slot.rows
      setState((prev) => (prev && prev.sym === sym && prev.src === src && prev.raw === rows && prev.live === live
        ? prev : { sym, src, raw: rows, live }))
    }
    const again = (ms) => { if (!gone) timer = setTimeout(tick, ms) }
    const streaming = () => Date.now() - frameAt < STREAM_FRESH_MS
    async function tick() {
      if (gone) return
      if (!shown()) { again(HIDDEN_RECHECK_MS); return }
      try {
        const have = slot.rows
        const body = await _read(sym, src, have.length ? have[have.length - 1].t : 0)
        if (gone) return
        liveSeen = !!body.live
        const tail = body.bars || NONE
        const now = slot.rows                // frames may have landed while the read was in flight
        // While the stream delivers, the forming bucket is the stream's: a REST aggregate a few seconds behind it
        // must not pull the candle back. The read still settles every bucket before it.
        slot.rows = !now.length ? tail : streaming() ? settleBefore(now, tail, frameT) : spliceTail(now, tail)
        publish(liveSeen || streaming())
        again(streaming() ? STREAM_POLL_MS : body.live ? Math.max(MIN_POLL_MS, (Number(body.poll_s) || 0) * 1000) : IDLE_RECHECK_MS)
      } catch {
        // the chart keeps what it has; the next read tries again. A chart with NOTHING yet asks again soon: one failed
        // read left HOOD's 65m chart with no overnight candles for a minute (200 names live, 2026-12-10).
        again(slot.rows.length ? IDLE_RECHECK_MS : MIN_POLL_MS)
      }
    }
    const paint = () => { paintTimer = null; if (!gone && shown()) publish(true) }
    const unsubscribe = barsStream.subscribe(sym, String(src), {
      session: 'eth',
      onBar: (data) => {
        const row = frameRow(data)
        if (!row || gone) return
        const have = slot.rows
        if (have.length && row.t < have[have.length - 1].t) return     // a late frame of a closed bucket: the read settles it
        frameAt = Date.now(); frameT = row.t
        slot.rows = spliceTail(have, [row])
        if (slot.rows !== have && !paintTimer) paintTimer = setTimeout(paint, PAINT_GAP_MS)
      },
    })
    tick()
    return () => { gone = true; if (timer) clearTimeout(timer); if (paintTimer) clearTimeout(paintTimer); try { unsubscribe() } catch { /* stream gone */ } }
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

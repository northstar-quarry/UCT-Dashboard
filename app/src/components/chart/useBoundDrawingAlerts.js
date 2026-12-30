/* "Follow this line" — keeps an object-bound alert glued to its drawing.
 *
 * ⭐ WHAT BINDING ACTUALLY COSTS, and why it is this small. The server already
 * knows how to evaluate a sloped line: `_alert_level_now` interpolates between
 * two anchors at check time. So a bound alert needs NO new evaluation semantics
 * — it needs its anchors to stay TRUE. Binding is therefore a sync problem, not
 * a maths problem, and this hook is the whole of it.
 *
 * ⛔ THE DELETE RULE IS DELIBERATELY TIMID, because the failure is destructive.
 * A chart only knows the drawings for ITS symbol, `useChartDrawings` hydrates
 * from localStorage asynchronously, and a bound alert may have been created in
 * another browser whose drawings have not synced here yet. "The drawing isn't in
 * my list" is therefore NOT evidence it was deleted — on a cold mount it is the
 * normal state, and acting on it would delete the user's alerts on page load.
 * So a bound alert is removed ONLY on a seen→absent TRANSITION: this session
 * must have positively observed the drawing before it may conclude it is gone.
 * A drawing this browser has never seen is left strictly alone.
 *
 * ⭐ A LINE OF THE DRAWING BOARDS IS GONE WHEN THE MEMBER TOOK IT OFF BY HAND, ON THIS PAGE, AND IT IS ON NONE OF THEIR BOARDS
 * (2026-12-29, `linesLeft`): deleted, "Clear all", undo, redo, its board deleted; on any ticker. Nothing goes while the
 * boards are not known (still being read, signed out). ⚰️ The chart asked its own list. Another board shown: the alerts of
 * the lines on the first one were deleted for good. The only line of a ticker deleted, or "Clear all": without a line the
 * chart had no list of alerts, and the alert stayed armed.
 * ⛔ NEVER FOR BOARDS READ IN from another device or window. The account's boards are one document and the newest wins: a phone
 * with this morning's boards takes every line drawn since away, and nobody deleted one. The device a line is deleted on
 * takes its alert. An alert too many the member sees; one too few they notice when it does not come.
 * The seen→absent rule above is for a caller with a list of its own (the Notebook's plan levels are on no board).
 *
 * ⛔ AND A PAGE LOAD MUST NOT WRITE. The alert row carries the same field names
 * the geometry does, so the server's own anchors go through `geometrySignature`
 * unchanged: if they already agree with the drawing, the baseline is adopted
 * silently and nothing is sent. Only a real MOVE reaches the network.
 *
 * ⛔ A LINE THAT ENDS PAST THE LAST CANDLE IS WRITTEN ONLY WHEN SOMEBODY MOVED IT (2026-12-29). That end is "a candle
 * plus N bars", so its time differs with the chart: N five-minute bars or N days.
 * Every chart of the ticker, a hidden layer too, wrote its own answer, and the read after a write started the
 * others again: 73 writes in 3 seconds, the alert's price jumping between two lines. The server's row stands until the
 * line itself changes. ⛔ And a chart nobody sees (a hidden layer) sends nothing. It does note what it sees: beside a
 * list it holds the NEXT ticker, and nothing makes it look again when it is shown.
 * ⭐ ONE EXCEPTION, once per alert and page (`futureTimesStand`): a row whose time no chart would give (it was counted from
 * the newest candle, as the line was drawn until then), or whose candle has come at another time than N bars later.
 */
import { useEffect, useMemo } from 'react'
import { mutate as globalMutate } from 'swr'
// ⭐ `useMobileSWR` (2026-09-25): this poll rides every chart, phones included —
// halves there, stops while hidden (`hooks/pollingSites.rail.test.js`).
import useMobileSWR from '../../hooks/useMobileSWR'
import * as drawingsStore from './drawingsStore'
import { prefsUser } from '../../lib/prefsSession'
import { storageIsAnothers } from '../../lib/persistence/memberOwner'
import { anchorsForDrawing, alertKindFor, futureTimesStand, geometrySignature, parseBoundId } from './drawingAlertAnchors'
import { boardHiddenNow, useLayerBoard } from './boardVisibility'
import { isPairShaped } from '../../lib/pairShape'

// ⛔ MODULE-LEVEL ON PURPOSE. N charts on one symbol mount N copies of this hook
// and see the SAME store snapshot, so per-instance state would send N identical
// PATCHes for one drag. This is the same fan-out these surfaces already guard
// against in `drawingsStore` (`_addGuard`, `_gestureGuard`).
const _lastPushed = new Map()   // drawing_id -> the geometry signature the server holds
const _seen = new Set()         // drawing_ids this session has positively observed
const _taken = new Set()        // ids of lines taken off the boards by hand, their alerts not yet looked up
let _list = null                // the member's alerts as a chart last read them
const _owed = new Map()         // drawing_id -> what to do after the write in the air: its line went meanwhile
const _failed = new Map()       // drawing_id -> the refused write that is sent again
const _tries = new Map()        // drawing_id -> how often its delete was sent again
const _inflight = new Map()     // drawing_id -> the line the write in the air carries; null: a delete is in the air
const _marked = new Set()       // drawing_ids whose place on its chart this page has told the server (`name` below)
const _next = new Map()         // drawing_id -> the write that waits for that answer (`write` below)
const _line = new Map()         // alert id -> the line (its own points) the server's row was counted for; null: another line
const _recounted = new Set()    // alert ids whose time was put right on a line nobody moved: once

export function _resetBoundAlertSync() {
  _lastPushed.clear(); _seen.clear(); _inflight.clear(); _next.clear(); _marked.clear(); _line.clear(); _recounted.clear()
  _taken.clear(); _list = null; _owed.clear(); _failed.clear(); _tries.clear()
}

/** The line's own points, the same on every chart: what changes when somebody moves it. */
const lineOf = (d) => JSON.stringify((d.points || []).map((p) => [p?.time ?? null, p?.price ?? null, p?.futureBars || 0, p?.futureTf || 0]))
/** The anchor times that depend on the chart: a trend line's ends past the last candle. None: every chart gives one answer. */
const chartTimes = (d, geom) => (geom.alert_type !== 'trendline' ? []
  : ['anchor_t1', 'anchor_t2'].filter((_, i) => d.points?.[i]?.futureBars > 0))
/** Are the server's row and this chart's answer one line, but for those times? */
const oneLine = (a, geom, times) => {
  const but = Object.fromEntries(times.map((k) => [k, null]))
  return geometrySignature({ ...a, ...but }) === geometrySignature({ ...geom, ...but })
}

// ⛔ EACH CALLER RECONCILES ONLY ITS OWN IDS. A bound id is either a bare chart
// drawing id, or carries a namespace prefix (`nb:<embedId>:<id>` for a Notebook
// chart's plan levels). Two callers on one symbol do NOT see the same drawings,
// so "not in my list" from the wrong caller is not a deletion — it deleted the
// other caller's alerts (finish-program finding C1). A caller that passes no
// `namespace` owns the bare ids and leaves every prefixed id alone; a caller
// that passes one owns exactly the ids starting with it. An id nobody here
// owns is never patched, never deleted and never marked seen.
const _NAMESPACED = /^[a-z][a-z0-9]*:/
export const ownsBoundId = (did, namespace = '') =>
  (namespace ? String(did).startsWith(namespace) : !_NAMESPACED.test(String(did)))

const fetcher = (url) => fetch(url).then((r) => (r.ok ? r.json() : []))
const revalidateAlerts = () =>
  globalMutate((k) => typeof k === 'string' && k.startsWith('/api/watchlist-alerts'))

/** Refused, or no answer: sent again after 5 seconds and once more after 30, whatever is on screen by then. */
const AGAIN_MS = [5000, 30000]

/** Take the alert of a line that is gone. `keepalive`: the page may be closing. */
function remove(did, again) {
  _inflight.set(did, null); _failed.delete(did)
  fetch(`/api/watchlist-alerts/bound/${encodeURIComponent(did)}`, { method: 'DELETE', keepalive: true })
    .then((r) => {
      if (!r?.ok) throw new Error('refused')
      _seen.delete(did); _lastPushed.delete(did); _tries.delete(did); revalidateAlerts()
    })
    .catch(() => again?.())
    .finally(() => { _inflight.delete(did) })
}

/** The member took lines off by hand: the alerts of those that are on no board any more go (see the header). */
async function linesLeft(taken = []) {
  for (const id of taken) _taken.add(id)
  if (!stillGone(_taken) || !_taken.size) return
  const ids = new Set(_taken)
  _taken.clear()
  try {
    let list = _list
    if (!list) {                                                           // (no chart has read it yet: one request)
      list = await fetch('/api/watchlist-alerts').then((r) => { if (!r?.ok) throw new Error('refused'); return r.json() })
      if (!stillGone(ids)) throw new Error('not known now')
    }
    for (const a of Array.isArray(list) ? list : []) {
      const did = a?.is_active && a.drawing_id
      if (!did || !ids.has(parseBoundId(did).drawingId)) continue
      const again = () => linesLeft([parseBoundId(did).drawingId])
      if (_inflight.has(did)) { if (_inflight.get(did) !== null) _owed.set(did, again); continue }
      remove(did, () => {
        const n = _tries.get(did) || 0
        if (n < AGAIN_MS.length) { _tries.set(did, n + 1); setTimeout(again, AGAIN_MS[n]) }
      })
    }
  } catch { ids.forEach((id) => _taken.add(id)) }                          // (asked again when more lines go)
}

/** Drops from `ids` the lines that are on a board (taken back, or moved to another). False: the boards are not known now. */
function stillGone(ids) {
  const me = prefsUser()                                                   // (null: signed out)
  const left = me === null || storageIsAnothers(me) ? null : drawingsStore.idsOnBoards()
  if (left) for (const id of [...ids]) if (left.has(id)) ids.delete(id)
  return !!left
}

/**
 * One write at a time for a line. Moved again before the answer: the last place goes out when the answer is in, whatever
 * is on screen by then. ⚰️ (2026-12-29) It waited for the chart to look again, and a member who let go of the line and
 * pressed the next ticker had left it: the line ended at 118 and its alert at 111 until they came back to that ticker.
 */
function write(did, w, tried = 0) {
  _inflight.set(did, w.line); _failed.delete(did)
  fetch(`/api/watchlist-alerts/bound/${encodeURIComponent(did)}`, {
    method: 'PATCH',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(w.geom),
  })
    .then((r) => {
      if (!r?.ok) throw new Error('refused')
      _lastPushed.set(did, w.sig)
      for (const id of w.ids) {                                   // (one write moves every alert on the line)
        _line.set(id, w.line)
        if (w.still) _recounted.add(id)
      }
      revalidateAlerts()
    })
    .catch(() => {                                                // (a chart that looks again sends it at once, as ever)
      if (tried >= AGAIN_MS.length) return
      _failed.set(did, w)
      setTimeout(() => { if (_failed.get(did) === w) write(did, w, tried + 1) }, AGAIN_MS[tried])
    })
    .finally(() => {
      _inflight.delete(did)
      const next = _next.get(did), owed = _owed.get(did)
      _next.delete(did); _owed.delete(did)
      owed?.()
      if (next && !_inflight.has(did)) write(did, next)
    })
}

/**
 * An alert from before the server counted candles does not say where its line stands on a chart. A chart on screen that
 * shows the line says so, once; nobody moved anything, and this door writes nothing else (never the price).
 */
function name(did, geom) {
  _marked.add(did)
  fetch(`/api/watchlist-alerts/bound/${encodeURIComponent(did)}/mark`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ candle_mark: geom.candle_mark }),
  }).catch(() => { /* the next page load says it */ })
}

/** Futures and the night view draw candles the server has no hours for. A chart of several days, weeks or months a candle does
 *  not say it either: the line can be a daily one, and between weeks clock time and candles are the same but for a day or two. */
const nameable = (mark, sym) => /^(\d+|D):/.test(mark || '') && (isPairShaped(sym) || !/:all /.test(mark))

export default function useBoundDrawingAlerts({ sym, drawings, getBars, tf, etOffset = 0, namespace = '' }) {
  const symU = String(sym || '').toUpperCase()

  // ⭐ THE PRECONDITION KEEPS THIS DORMANT ALMOST EVERYWHERE. Without a line-ish
  // drawing on the chart there is nothing a bound alert could be attached to, so
  // no list is fetched at all — a logged-out visitor, a journal thumbnail and a
  // grid of 16 plain candlestick cells make zero extra requests.
  const hasLineDrawing = useMemo(
    () => (drawings || []).some((d) => alertKindFor(d?.type)),
    [drawings],
  )

  const { data } = useMobileSWR(symU && hasLineDrawing ? '/api/watchlist-alerts' : null, fetcher, {
    refreshInterval: 60000,
    dedupingInterval: 30000,
  })
  const alerts = Array.isArray(data) ? data : []
  const board = useLayerBoard()   // (a handle: asked at the write itself, a layer may be hidden after this render)

  useEffect(() => { if (!namespace) drawingsStore.onLinesLeft(linesLeft) }, [namespace])

  useEffect(() => {
    if (!symU || !alerts.length) return
    _list = alerts
    const byId = new Map((drawings || []).map((d) => [d.id, d]))
    const bars = (typeof getBars === 'function' && getBars()) || []
    const ofBoards = !namespace && drawingsStore.isBoardList(drawings)

    for (const a of alerts) {
      const did = a && a.drawing_id
      if (!did || !a.is_active) continue
      if (String(a.sym || '').toUpperCase() !== symU) continue
      if (!ownsBoundId(did, namespace)) continue

      // ⭐ A FIB LEVEL ALERT'S BOUND ID IS `<drawingId>#<level>`. Splitting it
      // here is the whole of the Fib integration on this side: the drawing is
      // found the same way, the geometry is recomputed for THAT level, and the
      // existing signature/PATCH/DELETE machinery is untouched.
      const { drawingId, level } = parseBoundId(did)
      const d = byId.get(drawingId)

      if (!d) {
        // Only a seen→absent transition counts as a delete, and never on a list of the boards (see the header).
        if (ofBoards || _inflight.has(did) || !_seen.has(did) || boardHiddenNow(board)) continue
        remove(did)
        continue
      }

      _seen.add(did)
      const geom = anchorsForDrawing(d, { bars, tf, etOffset, level })
      if (!geom) continue
      const sig = geometrySignature(geom), line = lineOf(d), times = chartTimes(d, geom)
      if (_failed.has(did) && _failed.get(did).line !== line) _failed.delete(did)      // (moved since)
      const uncounted = times.length > 0 && !bars.length && !namespace
      const put = (still) => ({ geom, sig, line, still, ids: alerts.filter((b) => b?.drawing_id === did).map((b) => b.id) })
      if (_inflight.has(did)) {
        const air = _inflight.get(did)
        if (air === null || uncounted || boardHiddenNow(board)) continue
        if (air === line) _next.delete(did)                                       // (moved back)
        else if (_next.get(did)?.line !== line) _next.set(did, put(false))        // (the first chart to see it, as below)
        continue
      }
      if (!_line.has(a.id)) _line.set(a.id, oneLine(a, geom, times) ? line : null)
      const held = geometrySignature(a) === sig
      const still = times.length > 0 && _line.get(a.id) === line
      const stands = still && (_recounted.has(a.id) || futureTimesStand(a, d, { bars, tf, etOffset }))
      if (a.candle_mark === null && (held || stands) && !_marked.has(did) && !boardHiddenNow(board)
        && nameable(geom.candle_mark, symU)) name(did, geom)
      if (_lastPushed.get(did) === sig) continue
      // The server's row speaks the same shape — if it already agrees, adopt the
      // baseline instead of writing. This is what makes a page load silent.
      if (held) { _lastPushed.set(did, sig); _line.set(a.id, line); continue }
      // Counted differently, moved by nobody (see the header); or no candle here yet to count from (the Notebook's panel,
      // the one caller with a `namespace`, never has any).
      if (uncounted || stands) continue
      if (boardHiddenNow(board)) continue
      write(did, put(still))
    }
  }, [symU, drawings, alerts, getBars, tf, etOffset, namespace, board])

  return alerts
}

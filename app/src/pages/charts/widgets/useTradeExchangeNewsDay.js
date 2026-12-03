// News (Trade Exchange) — one widget's view of ONE America/New_York calendar day.
//
// Each News widget browses on its own (state here, per mounted widget); the day is
// filtered by the SERVER over the whole day and served in cursor steps (fetchDay ->
// archive.py), newest first by (received_at_ms, seq). The reader scrolls; this hook
// fetches the next step as the end comes near -- never a whole day up front.
//
//   Today       the live edge: the live pool's headlines of today are merged in as
//               they arrive (mergeDay), unless a time jump left newer rows unloaded.
//   past date   the retained day as it is; the live connection stays open, but
//               today's headlines never enter it and the date never changes by itself.
//   Jump to time   starts at the newest match received at or before HH:MM ET; the
//               rows above it load as the reader scrolls up.
//   All history    Linked to chart: EVERY archived day, newest first (POST /day with
//               `history: true` -> archive.history_slice), the live pool merged on top.
//               Its own selection: picking a day narrows to that day, "All history"
//               (the calendar) returns, and leaving Linked restores the feed's own date.
//
// A filter change returns to the top of the SAME date; a new epoch (database
// recreated) reloads it. Keyset steps mean arrivals can never duplicate or skip a row.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { forwardWhileShown, useLayerBoard } from '../../../components/chart/boardVisibility'
import { fetchDay, fetchDays } from '../../../lib/tradeExchangeNewsStreamManager'
import { addDays, DAY_LIMIT, etDateKey, mergeDay } from './tradeExchangeNewsModel'
import { getFirstSlice, putFirstSlice, sliceKey, viewOf } from './tradeExchangeNewsFirstSlice'

const DAYS_REFRESH_MS = 5 * 60_000
// A step that failed is not asked again at once: the list re-asks after every render while an end is in reach, so
// without a wait a step that keeps failing (archive down, offline) was fetched again the moment the last one failed.
const STEP_BACKOFF_MS = 1000
const STEP_BACKOFF_MAX_MS = 30_000
/** The wait after the n-th failure in a row of one end's step: 1 s, 2 s, 4 s ... at most 30 s. */
export const stepBackoffMs = (n) => Math.min(STEP_BACKOFF_MAX_MS, STEP_BACKOFF_MS * 2 ** Math.max(0, n - 1))
const OTHER_END = { older: 'newer', newer: 'older' }
const cursorId = (c) => JSON.stringify(c)
const EMPTY = Object.freeze({ rows: [], total: null, dayTotal: null, hidden: null, top: 0, hasOlder: false,
  hasNewer: false, olderCursor: null, newerCursor: null, atMatch: null, key: null })

/**
 * @param feed     the shared pool's state (useSyncExternalStore(NEED...))
 * @param matches  the pool's rows passing this widget's filters, seq-newest first
 * @param request  dayRequest(...) for the same filters (memoised by the caller)
 * @param enabled  false while the feed is unavailable (no requests)
 */
export default function useTradeExchangeNewsDay({ feed, matches, request, enabled = true, history = false }) {
  const reqKey = useMemo(() => JSON.stringify(request), [request])
  // Two selections: the feed's own, and Linked to chart's. Linked starts on All history
  // each time it is switched on; leaving it leaves the feed's selection exactly as it was.
  const [selFeed, setSelFeed] = useState({ date: null, at: null })     // date null = Today (follows midnight)
  const [selLinked, setSelLinked] = useState({ date: 'all', at: null })
  const sel = history ? selLinked : selFeed
  const setSel = history ? setSelLinked : setSelFeed
  const wasHistory = useRef(history)
  useEffect(() => {
    if (history && !wasHistory.current) setSelLinked({ date: 'all', at: null })
    wasHistory.current = history
  }, [history])
  const [meta, setMeta] = useState(null)                           // GET /days
  const [view, setView] = useState(EMPTY)
  const [busy, setBusy] = useState(null)                           // 'init' | 'older' | 'newer' | null
  const [error, setError] = useState(null)
  const [nonce, setNonce] = useState(0)
  const [clock, setClock] = useState(() => Date.now())
  const epoch = feed.epoch
  const layerBoard = useLayerBoard()

  // ── which date: Today follows the ET calendar (the server's word when known) ──
  // (review of #2901, H3) on a hidden layer keep-alive board this does nothing; the show runs it once, in its own task
  useEffect(() => {
    const f = forwardWhileShown(layerBoard, () => setClock(Date.now()))
    const t = setInterval(f.cb, 60_000)
    return () => { clearInterval(t); f.stop() }
  }, [layerBoard])
  const localToday = etDateKey(clock)
  const todayKey = meta?.today && meta.today > localToday ? meta.today : localToday
  const allHistory = history && sel.date === 'all'
  const dateKey = allHistory ? null : (sel.date || todayKey)
  const isToday = !allHistory && dateKey === todayKey

  // ── availability (the calendar): only what the server says it retains ──
  useEffect(() => {
    if (!enabled) return undefined
    let dead = false
    const load = () => fetchDays().then((m) => { if (!dead) setMeta(m) }).catch(() => {})
    const f = forwardWhileShown(layerBoard, load)
    f.cb()
    const t = setInterval(f.cb, DAYS_REFRESH_MS)
    return () => { dead = true; clearInterval(t); f.stop() }
  }, [enabled, epoch, todayKey, layerBoard])

  // A filter change returns to the top of the selected date (the date stays).
  const firstReq = useRef(true)
  useEffect(() => {
    if (firstReq.current) { firstReq.current = false; return }
    setSel((s) => (s.at ? { ...s, at: null } : s))
  }, [reqKey, setSel])

  // ── the first slice of the selected date (or of its time jump) ──
  const key = `${reqKey}|${allHistory ? 'all' : dateKey}|${sel.at || ''}|${epoch ?? ''}|${nonce}`
  const keyRef = useRef(key)
  keyRef.current = key
  // ⭐ (2026-12-02, zero-network item 6) THIS VIEW'S FIRST SLICE FROM MEMORY, when it was read before on this page
  // (tradeExchangeNewsFirstSlice). Held under the view's OWN key (the request names the symbol): this symbol's
  // headlines or nothing.
  // ⛔ READ DURING RENDER, NOT IN THE EFFECT (review of #3726, F3). The linked symbol arrives deferred (useLinkedSym),
  // so the effect below can run after a paint: a kept slice set from there let one loading frame paint first. Read
  // here it is in the very render that takes the new key.
  const keptKey = sliceKey(request, { allHistory, dateKey, at: sel.at, epoch })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const memView = useMemo(() => { const m = enabled ? getFirstSlice(keptKey) : null; return m ? { ...m, key } : null }, [key, enabled])
  useEffect(() => {
    if (!enabled) return undefined
    let dead = false
    setBusy('init')
    setError(null)
    const kept = keptKey
    fetchDay(allHistory ? { ...request, history: true, limit: DAY_LIMIT }
      : { ...request, date: dateKey, at: sel.at || undefined, limit: DAY_LIMIT })
      .then((r) => {
        const v = viewOf(r)
        putFirstSlice(kept, v)                       // (kept even when this view has moved on: it is that view's)
        if (dead) return
        setView({ ...v, key })
      })
      .catch((e) => { if (!dead) setError(e) })
      .finally(() => { if (!dead) setBusy(null) })
    return () => { dead = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])

  // ── further steps, as the reader nears an end (one at a time per end) ──
  // ⛔ (review of #3766) THE GUARD IS PER END AND SYNCHRONOUS. `busy` is state, so two asks in one tick (both edges of
  // a short, time-jumped list answering in one observer callback) both read it empty and both fetched; and the first
  // to land cleared it while the second was out, so the next ask fetched the SAME cursor again. Now each end holds the
  // cursor it is fetching (a ref, set before the request goes), and the cursor it last fetched for this view: a stale
  // ask (a closure from before the step landed) names that cursor and fetches nothing.
  const ends = useRef({ older: { out: null, done: null, fails: 0, until: 0 }, newer: { out: null, done: null, fails: 0, until: 0 } })
  const endsKey = useRef(null)
  // a failed step's wait ending re-renders the hook, so the list asks again (its check is a function of `step`)
  const [retryTick, setRetryTick] = useState(0)
  // one timer PER END (review of #3768): a shared one let the other end's failure cancel this end's wake-up
  const retryTimers = useRef({ older: null, newer: null })
  useEffect(() => () => { clearTimeout(retryTimers.current.older); clearTimeout(retryTimers.current.newer) }, [])
  const step = useCallback((direction) => {
    const v = view
    if (busy === 'init' || v.key !== keyRef.current) return
    if (endsKey.current !== v.key) {                               // a new view: its ends start afresh
      endsKey.current = v.key
      ends.current = { older: { out: null, done: null, fails: 0, until: 0 }, newer: { out: null, done: null, fails: 0, until: 0 } }
    }
    const end = ends.current[direction]
    const cursor = direction === 'older' ? v.olderCursor : v.newerCursor
    if (!cursor || !(direction === 'older' ? v.hasOlder : v.hasNewer)) return
    const id = cursorId(cursor)
    if (end.out != null || end.done === id) return                 // this end is fetching, or fetched this cursor
    if (Date.now() < end.until) return                            // it failed lately: the wait is not over
    const k = v.key
    end.out = id
    setBusy(direction)
    fetchDay(allHistory ? { ...request, history: true, cursor, limit: DAY_LIMIT }
      : { ...request, date: dateKey, cursor, direction, limit: DAY_LIMIT })
      .then((r) => {
        if (keyRef.current !== k) return
        end.done = id
        end.fails = 0
        end.until = 0
        setError(null)                       // a step that answers after one that failed: the archive is back
        setView((cur) => {
          if (cur.key !== k) return cur
          const have = new Set(cur.rows.map((it) => it.seq))
          const fresh = (r.items || []).filter((it) => !have.has(it.seq))
          return direction === 'older'
            ? { ...cur, rows: [...cur.rows, ...fresh], hasOlder: !!r.has_older, olderCursor: r.older_cursor || cur.olderCursor,
              total: r.total, dayTotal: r.day_total, top: Math.max(cur.top, r.top || 0), searchedTo: r.searched_to || cur.searchedTo }
            : { ...cur, rows: [...fresh, ...cur.rows], hasNewer: !!r.has_newer, newerCursor: r.newer_cursor || cur.newerCursor,
              total: r.total, dayTotal: r.day_total, top: Math.max(cur.top, r.top || 0) }
        })
      })
      .catch((e) => {
        if (keyRef.current !== k) return
        setError(e)
        end.fails++
        const wait = stepBackoffMs(end.fails)
        end.until = Date.now() + wait
        clearTimeout(retryTimers.current[direction])
        retryTimers.current[direction] = setTimeout(() => setRetryTick((n) => n + 1), wait)
      })
      .finally(() => {
        end.out = null
        const other = OTHER_END[direction]
        setBusy((b) => (b === 'init' ? b : ends.current[other]?.out != null ? other : null))
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, busy, request, dateKey, allHistory, retryTick])
  const loadOlder = useCallback(() => step('older'), [step])
  const loadNewer = useCallback(() => step('newer'), [step])

  // ── what is shown: the server's rows plus the live pool's rows of this date ──
  // Only this view's own answer is shown: a previous date, time or filter's rows are
  // never kept on screen while the next loads (a long-scrolled day would re-render
  // in full for nothing).
  // ...or, until this view's own read answers, its kept first slice (`fromMemory`: marked on screen, and the mark
  // STAYS when that read fails, review of #3726 F4: the rows are then old and nothing replaced them)
  const fromMemory = view.key !== key && !!memView
  const current = view.key === key ? view : memView
  const shownView = current
  const rows = useMemo(() => mergeDay(shownView?.rows || [], matches,
    { dateKey, hasNewer: !!shownView?.hasNewer, hasOlder: !!shownView?.hasOlder }),
  [shownView, matches, dateKey])
  // Counts: the day's matches the server counted, plus what arrived live since.
  let arrived = 0
  let arrivedAll = 0
  let arrivedHidden = 0
  if (shownView) {
    for (const it of feed.items || []) {
      if (it.seq > shownView.top && (allHistory || etDateKey(it.received_at_ms) === dateKey)) {
        arrivedAll++
        if (request.hide_placeholders && it.placeholder === 'graphic') arrivedHidden++
      }
    }
    for (const it of matches || []) {
      if (it.seq <= shownView.top) break
      if (allHistory || etDateKey(it.received_at_ms) === dateKey) arrived++
    }
  }

  const select = useCallback((date) => {
    const d = !date || date >= todayKey ? null : date
    setSel({ date: d, at: null })
  }, [todayKey, setSel])
  const prevDay = useCallback(() => { if (dateKey) select(addDays(dateKey, -1)) }, [select, dateKey])
  const nextDay = useCallback(() => { if (dateKey) select(addDays(dateKey, 1)) }, [select, dateKey])
  const jumpTo = useCallback((at) => { if (!allHistory) setSel((s) => ({ ...s, at: at || null })) }, [allHistory, setSel])
  // Latest: the newest headlines -- Linked's newest is All history, the feed's is Today.
  const toLatest = useCallback(() => setSel({ date: history ? 'all' : null, at: null }), [history, setSel])
  const showAll = useCallback(() => setSelLinked({ date: 'all', at: null }), [])
  const retry = useCallback(() => { setError(null); setNonce((n) => n + 1) }, [])

  return {
    dateKey, todayKey, isToday, at: sel.at, atMatch: shownView?.atMatch || null, meta,
    history, allHistory, showAll, searchedTo: shownView?.searchedTo || null,
    // changes with every older step, so a step that found nothing still asks for the next
    cursorKey: shownView?.olderCursor ? shownView.olderCursor.join(':') : '',
    rows, total: shownView && shownView.total != null ? shownView.total + arrived : null,
    dayTotal: shownView && shownView.dayTotal != null ? shownView.dayTotal + arrivedAll : null,
    hidden: shownView && shownView.hidden != null ? shownView.hidden + arrivedHidden : null,
    hasOlder: !!shownView?.hasOlder, hasNewer: !!shownView?.hasNewer,
    // (with rows from memory on screen the view is not loading: it is `refreshing`)
    loading: !current && (busy === 'init' || (enabled && !error)), loadingMore: busy === 'older' || busy === 'newer',
    fromMemory, refreshing: fromMemory && busy === 'init',
    error, retry, loadOlder, loadNewer, select, prevDay, nextDay, jumpTo, toLatest,
    live: (allHistory || isToday) && !sel.at && !shownView?.hasNewer,
  }
}

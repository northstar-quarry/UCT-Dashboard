import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SHARED_SCREEN_PARAM, sharedScreenReadUrl } from '../screenShareLink'
import useDoorParam from '../../../hooks/useDoorParam'
import { SAVED_SCREEN_PARAM, SPEC_PARAM, DEFAULT_SORT, DEFAULT_VIEW, encodeSpec, decodeSpec } from './specUrl'

export const PAGE_SIZE = 100
export const REQUIRED_COLS = ['ticker', 'company', 'price', 'chg_pct_1d']

const specToFilters = spec =>
  Object.fromEntries((spec?.filters || []).map(({ key, ...rest }) => [key, rest]))

/** An API spec ({ filters: [...], sort, view, columns, rank, logic }) as the working state's shape. */
export const stateOfSpec = spec => (spec && typeof spec === 'object' ? {
  filters: specToFilters(spec), sort: spec.sort?.key ? { ...spec.sort } : { ...DEFAULT_SORT }, view: spec.view || DEFAULT_VIEW,
  columns: Array.isArray(spec.columns) && spec.columns.length ? [...spec.columns] : null, rank: spec.rank || null, logic: spec.logic || null,
} : null)

// A sort chosen on a ranked list says nothing about the next list, or once its ranking orders it again.
const ownOrder = sort => (sort.in_rank ? { ...DEFAULT_SORT } : sort)

// One working screen: its state and every edit to it, and nothing about where it is kept. The page
// keeps it in the address bar (useScreenSpec, below); a Results widget keeps it in its own options.
export function useSpecState(initial, { viewColumnsFor } = {}) {
  const [filters, setFilters] = useState(initial?.filters ?? {})
  const [sort, setSortState] = useState(initial?.sort ?? { ...DEFAULT_SORT })
  const [view, setViewState] = useState(initial?.view ?? DEFAULT_VIEW)
  const [columns, setColumnsState] = useState(initial?.columns ?? null)
  // A ranked scan (weighted composite + optional top_n cap, e.g. UCT 50). It says which
  // stocks are on the list, and their order until the member sorts it (see setSort).
  const [rank, setRankState] = useState(initial?.rank ?? null)
  // FT-026: an optional all-of / any-of / none-of tree, ANDed server-side with
  // `filters`. Set from the server's own parser (CriteriaBox), a saved spec, or
  // the URL -- which carries it (`lg`), so refresh/back/forward and a copied
  // link keep the grouped criteria instead of silently widening the screen.
  const [logic, setLogicState] = useState(initial?.logic ?? null)
  const [page, setPage] = useState(1)

  // The whole screen at once, replacing what is there (`null`: the default screen).
  const restore = useCallback(dec => {
    setFilters(dec?.filters ?? {})
    setSortState(dec?.sort ?? { ...DEFAULT_SORT })
    setViewState(dec?.view ?? DEFAULT_VIEW)
    setColumnsState(dec?.columns ?? null)
    setRankState(dec?.rank ?? null)
    setLogicState(dec?.logic ?? null)
    setPage(1)
  }, [])

  const resetPage = () => setPage(1)
  const setFilter = useCallback((key, v) => {
    setFilters(prev => {
      const n = { ...prev }
      if (v) n[key] = v
      else delete n[key]
      return n
    })
    setPage(1)
  }, [])
  const clearFilters = useCallback(() => { setFilters({}); setRankState(null); setPage(1) }, [])
  // A sort on a ranked list puts the SAME stocks in another order, and says so (`in_rank`): without
  // it the server leaves the order to the rank, whatever sort the page still held (query.py). It used
  // to drop the rank, and one press on "% Chg" made the 50 of UCT 50 every stock that passed its
  // floors. `null` gives the order back to the rank; a function is given the sort in use (VirtualResults).
  const setSort = useCallback(v => {
    setSortState(prev => {
      const next = typeof v === 'function' ? v(prev) : v
      return !next ? ownOrder(prev) : rank ? { ...next, in_rank: true } : next
    })
    setPage(1)
  }, [rank])
  const setRank = useCallback(r => { setRankState(r || null); setPage(1) }, [])
  const setView = useCallback(k => { setViewState(k); setColumnsState(null); setPage(1) }, [])
  const setColumns = useCallback(c => { setColumnsState(c?.length ? c : null); setPage(1) }, [])
  const applySpec = useCallback(s => {
    setFilters(prev => {
      const next = specToFilters(s)
      // ⭐ THE CHOSEN POOL SURVIVES A SCAN. A preset / saved scan carries its
      // conditions (RS, price, structure…) but is pool-agnostic — the member has
      // already picked Global Universe / UCT Universe / Watchlist / Combo, so that
      // selection is kept UNLESS the incoming spec names its own pool. This is
      // what lets a scan run WITHIN a watchlist or a combo instead of resetting
      // the pool to the whole market.
      //
      // ⛔ THE POOL IS ATOMIC. `universe` and `list` are the two reserved pool
      // keys and they are MUTUALLY EXCLUSIVE (UniverseBar clears one when it sets
      // the other). So if the incoming spec names EITHER, it owns the pool whole
      // and the current one is dropped; only when it names NEITHER do we carry
      // the member's selection forward.
      const POOL_KEYS = ['universe', 'list']
      if (!POOL_KEYS.some(k => next[k])) {
        for (const k of POOL_KEYS) if (prev[k]) next[k] = prev[k]
      }
      return next
    })
    if (s?.view) setViewState(s.view)
    // Copy, never alias: the spec belongs to the caller (a saved row in the SWR
    // cache, a fetched shared screen) — aliasing `sort`/`columns` into state
    // would let a later in-place edit reach back into the cached spec.
    if (s?.sort) setSortState({ ...s.sort })
    else setSortState(ownOrder)
    setColumnsState(Array.isArray(s?.columns) && s.columns.length ? [...s.columns] : null)
    setRankState(s?.rank ? { ...s.rank } : null)
    setLogicState(s?.logic && typeof s.logic === 'object' ? s.logic : null)
    setPage(1)
  }, [])
  const setLogic = useCallback(l => { setLogicState(l || null); setPage(1) }, [])
  const loadMore = useCallback(() => setPage(p => p + 1), [])

  const visibleColumns = useMemo(
    () => columns ?? (viewColumnsFor ? viewColumnsFor(view) : null) ?? null,
    [columns, view, viewColumnsFor])
  const requestColumns = useMemo(
    () => (visibleColumns ? [...new Set([...REQUIRED_COLS, ...visibleColumns])] : null),
    [visibleColumns])

  const baseSpec = useMemo(() => ({
    filters: Object.entries(filters).filter(([, v]) => v).map(([key, v]) => ({ key, ...v })),
    sort, view, ...(columns?.length ? { columns } : {}), ...(rank ? { rank } : {}),
    ...(logic ? { logic } : {}),
  }), [filters, sort, view, columns, rank, logic])

  const scanSpec = useMemo(() => ({
    ...baseSpec,
    ...(requestColumns ? { columns: requestColumns } : {}),
    page, page_size: PAGE_SIZE,
  }), [baseSpec, requestColumns, page])

  return { filters, sort, view, columns, rank, logic, visibleColumns, page,
    setFilter, clearFilters, setSort, setRank, setView, setColumns, applySpec, setLogic,
    loadMore, resetPage, baseSpec, scanSpec, restore }
}

export default function useScreenSpec({ viewColumnsFor } = {}) {
  const fromUrl = useMemo(
    () => decodeSpec(new URLSearchParams(window.location.search).get(SPEC_PARAM)),
    [], // once, on mount — popstate handles the rest
  )
  const spec = useSpecState(fromUrl, { viewColumnsFor })
  const { filters, sort, view, columns, rank, logic, applySpec, restore } = spec

  // ── shared-screen arrival: only when no working spec is in the URL ───────
  useEffect(() => {
    if (fromUrl) return undefined
    const token = new URLSearchParams(window.location.search).get(SHARED_SCREEN_PARAM)
    if (!token) return undefined
    let alive = true
    fetch(sharedScreenReadUrl(token))
      .then(r => (r.ok ? r.json() : null))
      .then(rec => { if (alive && rec?.spec) applySpec(rec.spec) })
      .catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── saved-screen door (build D, 2026-09-30): the door the command
  // palette's `S:<id>` address resolves to. Loads the member's OWN saved screen
  // by id and applies it. A missing or unreadable screen leaves the page as it
  // is and says so in the console -- never a silent swallow.
  // TERM-038 in-page: through useDoorParam, so a pick made while the screener is
  // ALREADY open applies too (it used to run once, at mount). A working spec in
  // the URL AT MOUNT still wins over a door that arrived with it, as before.
  const specBeatsMountDoorRef = useRef(
    !!fromUrl && new URLSearchParams(window.location.search).has(SAVED_SCREEN_PARAM),
  )
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  useDoorParam(SAVED_SCREEN_PARAM, (want) => {
    if (specBeatsMountDoorRef.current) { specBeatsMountDoorRef.current = false; return }
    ;(async () => {
      try {
        const r = await fetch('/api/screener/saved-screens', { credentials: 'include' })
        if (!r.ok) throw new Error(`saved screens ${r.status}`)
        const body = await r.json()
        const rec = (body?.saved || []).find(x => String(x.id) === String(want))
        if (!rec) throw new Error(`saved screen ${want} not found`)
        if (aliveRef.current && rec.spec) applySpec(rec.spec)
      } catch (err) {
        console.warn('[screener] savedScreen door:', err?.message || err)
      }
    })()
  })

  // ── URL write: debounced replaceState; local edits strip `screen=` ───────
  const writeTimer = useRef()
  const pendingWrite = useRef(null) // the debounced write not yet run, for flush()
  const skipNextWrite = useRef(false)
  useEffect(() => {
    if (skipNextWrite.current) { skipNextWrite.current = false; pendingWrite.current = null; return undefined }
    clearTimeout(writeTimer.current)
    const write = () => {
      pendingWrite.current = null
      const url = new URL(window.location.href)
      const enc = encodeSpec({ filters, sort, view, columns, rank, logic })
      if (enc) url.searchParams.set(SPEC_PARAM, enc)
      else url.searchParams.delete(SPEC_PARAM)
      url.searchParams.delete(SHARED_SCREEN_PARAM)
      url.searchParams.delete(SAVED_SCREEN_PARAM)
      window.history.replaceState(null, '', url)
    }
    pendingWrite.current = write
    writeTimer.current = setTimeout(write, 400)
    return () => clearTimeout(writeTimer.current)
  }, [filters, sort, view, columns, rank, logic])
  // Run a pending debounced URL write now (e.g. before this screen unmounts), so a
  // change made in the last 400 ms is not lost. No-op when nothing is pending.
  const flush = useCallback(() => {
    clearTimeout(writeTimer.current)
    pendingWrite.current?.()
  }, [])

  // ── back/forward restores the encoded screen ─────────────────────────────
  useEffect(() => {
    const onPop = () => {
      const dec = decodeSpec(new URLSearchParams(window.location.search).get(SPEC_PARAM))
      skipNextWrite.current = true
      restore(dec)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [restore])

  return { ...spec, flush }
}

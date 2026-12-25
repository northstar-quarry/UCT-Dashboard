// app/src/pages/charts/grid/usePager.js
//
// Multi Chart paging (owner 2026-12-23). Reads `mc.state.page` ({src, at, sort, pins}) and keeps the grid on that page:
// resolves the source to its symbols (pageSources.resolveSource), orders them by the sort (one whole-list read), cuts the
// list into pages of the unpinned cells, and fills the grid in ONE write per turn (mc.fillPage).
// (Decks / routines were taken out 2026-12-23, owner: "get rid of the routines for now"; their saved shape stays in
// gridLayouts so a later return reads old saves.)
//
// Returns what the bar and the cells draw: the pages, where we are, each cell's place in the list ("#10 of 54"), its sort
// value, whether it is new since the member last opened this list, and the actions (next / prev / go to).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseLayoutId } from './gridLayouts'
import { boardHiddenNow } from '../../../components/chart/boardVisibility'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { prefetchBarsToIDB } from '../../../utils/barsWarm'
import { sortable, buildPages, fetchMetric, metricLabel, resolveSource, sortSyms, srcKey, takeNewSince } from './pageSources'

// One resolved list per source, for a minute: flipping back to a list is instant.
const LIST_TTL_MS = 60_000
const listCache = new Map()   // key -> {at, sections, fresh}

async function loadList(src, force) {
  const key = srcKey(src)
  const hit = listCache.get(key)
  if (!force && hit && Date.now() - hit.at < LIST_TTL_MS) return hit
  const { sections } = await resolveSource(src)
  const all = sections.flatMap(s => s.syms)
  const entry = { at: Date.now(), sections, fresh: takeNewSince(key, all) }
  listCache.set(key, entry)
  return entry
}

export function clearPagerCache() { listCache.clear() }

export default function usePager(mc, { vis = null, enabled = true } = {}) {
  const page = mc.state.page
  const cellCount = parseLayoutId(mc.state.layout).cellCount
  const pins = page?.pins || []
  const per = Math.max(1, cellCount - pins.length)
  const key = srcKey(page?.src)
  const sort = sortable(page?.src) ? (page?.sort || 'list') : 'list'

  const on = !!page && enabled
  const [list, setList] = useState(null)        // {key, sections, fresh}
  const [metric, setMetric] = useState(null)    // {key, sort, values}
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [reload, setReload] = useState(0)
  const forceRef = useRef(false)

  // Resolve the list whenever the source changes (or on Refresh).
  useEffect(() => {
    if (!page?.src) { setList(null); setError(null); return undefined }
    let live = true
    setLoading(true); setError(null)
    const force = forceRef.current
    forceRef.current = false
    loadList(page.src, force).then((entry) => {
      if (!live) return
      setList({ key, sections: entry.sections, fresh: entry.fresh })
      if (!entry.sections.length) setError(`${page.src.name} has no charts right now`)
    }).catch(() => { if (live) setError(`Couldn't load ${page.src.name}`) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [key, reload])   // eslint-disable-line react-hooks/exhaustive-deps

  // The sort's values for the whole list (one read).
  const allSyms = useMemo(() => (list && list.key === key ? list.sections.flatMap(s => s.syms) : []), [list, key])
  useEffect(() => {
    if (!allSyms.length || sort === 'list') { setMetric(null); return undefined }
    let live = true
    // A slow read never holds the grid: after 8 s the page fills in list order (the values that did come still label).
    const slow = new Promise(res => setTimeout(() => res({}), 8000))
    Promise.race([fetchMetric(sort, allSyms), slow]).then(values => { if (live) setMetric({ key, sort, values }) }).catch(() => { if (live) setMetric({ key, sort, values: {} }) })
    return () => { live = false }
  }, [allSyms, sort, key])

  const metricReady = sort === 'list' || (metric && metric.key === key && metric.sort === sort)
  const sections = useMemo(() => {
    if (!list || list.key !== key) return null   // this list is still loading
    if (sort === 'list') return list.sections
    if (!metricReady) return null   // wait for the values: never fill a page in one order and re-fill it in another
    return list.sections.map(s => ({ ...s, syms: sortSyms(s.syms, sort, metric.values) }))
  }, [list, key, sort, metric, metricReady])

  const pages = useMemo(() => (sections ? buildPages(sections, per) : []), [sections, per])
  const at = Math.min(page?.at || 0, Math.max(0, pages.length - 1))
  const cur = pages[at] || null

  // Keep the grid on the page: fill when the page (or its size, sort or list) changes, once per change.
  const filledRef = useRef('')
  const sig = cur ? `${key}|${sort}|${at}|${per}|${mc.state.layout}|${pins.join(',')}|${cur.syms.join(',')}` : ''
  useEffect(() => {
    if (!sig || sig === filledRef.current) return
    filledRef.current = sig
    mc.fillPage(cur.syms, { at })
  }, [sig])   // eslint-disable-line react-hooks/exhaustive-deps

  // The NEXT page loads in the background once this one has settled, at the timeframes on the grid, so a page turn paints
  // from the store instead of waiting on the network. Bounded: one page (≤16 names), at most two timeframes.
  const nextSyms = pages[at + 1]?.syms || null
  const tfKey = [...new Set((mc.state.cells || []).map(c => c.tf || 'D'))].slice(0, 2).join(',')
  useEffect(() => {
    if (!on || !nextSyms?.length) return undefined
    const t = setTimeout(() => {
      if (boardHiddenNow(vis)) return
      for (const tf of tfKey.split(',')) { try { prefetchBarsToIDB(nextSyms.slice(0, 16), tf) } catch { /* a warm never breaks paging */ } }
    }, 1500)
    return () => clearTimeout(t)
  }, [on, nextSyms?.join(','), tfKey, vis])   // eslint-disable-line react-hooks/exhaustive-deps

  // Each cell's place in the list: pinned cells have none; the rest count on from the page's first symbol.
  const cellTags = useMemo(() => {
    if (!cur) return []
    const pinSet = new Set(pins)
    const total = allSyms.length
    const out = []
    let k = 0
    for (let i = 0; i < cellCount; i++) {
      if (pinSet.has(i)) { out.push({ pinned: true }); continue }
      const sym = cur.syms[k]
      if (!sym) { out.push(null); k++; continue }
      out.push({
        sym,
        rank: cur.start + k + 1,
        total,
        metric: sort !== 'list' && metric?.values ? metricLabel(sort, metric.values[sym]) : '',
        isNew: !!list?.fresh?.has(sym),
      })
      k++
    }
    return out
  }, [cur, pins, cellCount, allSyms.length, sort, metric, list])

  // ── Turning pages ──
  const go = useCallback((dir) => {
    if (!page || !sections) return   // still loading this list (or its sort): never skip a list nobody has seen
    const n = pages.length
    const next = at + dir
    if (next >= 0 && next < n) { mc.setPageField({ at: next }); return }
    if (n > 1) mc.setPageField({ at: dir > 0 ? 0 : n - 1 })   // wrap around
  }, [page, sections, pages.length, at, mc])

  const goTo = useCallback((i) => { if (page && i >= 0 && i < pages.length) mc.setPageField({ at: i }) }, [page, pages.length, mc])

  const goRef = useRef(go)
  goRef.current = go

  // PageDown / PageUp turn the page from anywhere on the board (the screener's Charts view uses the same keys), except
  // while typing, and never while this board is hidden (the route or mode keep-alive holds it mounted off screen).
  useEffect(() => {
    if (!on) return undefined
    let off = null
    try {
      off = registerShortcuts({
        'multichart.page': (e) => {
          if (boardHiddenNow(vis)) return
          const t = e.target
          if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
          e.preventDefault()
          goRef.current(e.key === 'PageDown' ? 1 : -1)
        },
      })
    } catch { off = null }
    return () => { off?.() }
  }, [on, vis])

  return {
    on: !!page,
    src: page?.src || null,
    sort,
    pins,
    pages,
    at,
    cur,
    total: allSyms.length,
    allSyms,
    sections: sections || [],
    metric: metric?.key === key && metric?.sort === sort ? metric.values : null,
    fresh: list?.fresh || null,
    cellTags,
    loading: loading || (!!page && !metricReady && !!list),
    error,
    go,
    goTo,
    refresh: () => { forceRef.current = true; setReload(r => r + 1) },
  }
}

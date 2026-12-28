import { useEffect, useRef } from 'react'
import useSWR, { mutate } from 'swr'

// G11 - the cells of a table's indicator columns (POST /api/user-definitions/columns) and the columns the picker may
// add (GET /api/user-definitions/columns/catalog). Values are on the newest CLOSED daily bar, so there is no fast
// poll: the fetch runs when the columns or the symbols change, and once every 10 minutes while shown.

export const INDICATOR_COLUMNS_URL = '/api/user-definitions/columns'
export const INDICATOR_CATALOG_URL = '/api/user-definitions/columns/catalog'

/** The SWR key: keys in order, symbols de-duplicated and sorted. Null when there is nothing to compute.
 *  ⭐ (2026-12-12, plan item 4) `extra` (`{settings?, conditions?}`, `indicatorScan/columnSpecs.columnsRequestExtra`):
 *  the member's settings per column and the yes/no condition columns; it rides as a fourth key part (JSON), so a
 *  change of settings is a new request. Without it the key is the three parts it always was. */
export function indicatorColumnsKey(keys = [], syms = [], extra = null) {
  const ks = [...new Set(keys)]
  const ss = [...new Set(syms)].sort()
  const hasExtra = !!(extra && ((extra.settings && Object.keys(extra.settings).length)
    || (Array.isArray(extra.conditions) && extra.conditions.length)))
  const conds = hasExtra && Array.isArray(extra.conditions) ? extra.conditions.length : 0
  if (!(ks.length || conds) || !ss.length) return null
  const base = [INDICATOR_COLUMNS_URL, ks.join(','), ss.join(',')]
  return hasExtra ? [...base, JSON.stringify(extra)] : base
}

/** A refusal for every asked column when the server did not answer (named, never a blank that reads as a value). */
function wholeRefusal(keys, why) {
  return Object.fromEntries(keys.map((k) => [k, { label: 'Indicator', refused: { state: 'refused', word: 'Refused', why }, cells: {} }]))
}

export async function indicatorColumnsFetcher([url, keysJoined, symsJoined, extraJson]) {
  const keys = keysJoined ? keysJoined.split(',') : []
  let extra = {}
  try { extra = extraJson ? JSON.parse(extraJson) : {} } catch { extra = {} }
  // a condition column's refusal is named under its own key, like any column's
  const named = [...keys, ...(Array.isArray(extra.conditions) ? extra.conditions.map((c) => c.key) : [])]
  let r
  try {
    r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys, syms: symsJoined.split(','), ...extra }),
    })
  } catch {
    return { columns: wholeRefusal(named, 'the server could not be reached') }
  }
  if (r.status === 402) return { columns: wholeRefusal(named, 'indicator columns are part of the paid plan') }
  if (!r.ok) return { columns: wholeRefusal(named, `the server answered ${r.status}`) }
  return r.json()
}

export default function useIndicatorColumns(keys = [], syms = [], extra = null) {
  const key = indicatorColumnsKey(keys, syms, extra)
  const { data } = useSWR(key, indicatorColumnsFetcher, {
    refreshInterval: 10 * 60 * 1000,
    revalidateOnFocus: false,
    keepPreviousData: true,
  })
  return (data && data.columns) || null
}

/** The picker's indicator entries: `[{key, label, group, desc}]` (empty until asked for, or on any failure). */
export function useIndicatorColumnCatalog(enabled) {
  const { data } = useSWR(enabled ? INDICATOR_CATALOG_URL : null, (url) =>
    fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : { columns: [] })).catch(() => ({ columns: [] })),
  { revalidateOnFocus: false, dedupingInterval: 60 * 1000 })
  const list = (data && Array.isArray(data.columns)) ? data.columns : []
  return list.map((c) => ({
    key: c.key, label: c.label, group: 'indicators',
    // the server's own grouping of a many-output indicator (`indicator_columns.labels_for`): its display name and
    // the output's label, so a picker can list an indicator's outputs under it (absent for a house indicator)
    ...(typeof c.indicator === 'string' && c.indicator ? { indicator: c.indicator } : {}),
    ...(typeof c.output === 'string' && c.output ? { output: c.output } : {}),
    ...(typeof c.def_id === 'string' && c.def_id ? { defId: c.def_id } : {}),
    desc: c.group === 'UCT indicators'
      ? 'A UCT indicator, on the newest closed daily bar.'
      : 'Your saved indicator, on the newest closed daily bar. A cell it cannot compute says why.',
  }))
}

// ─── ⭐ (2026-12-28) THE CATALOG AND THE CELLS FOLLOW THE MEMBER'S SAVED INDICATORS ───
// The catalog is read once and kept (no focus revalidation); nothing told it that the member saved a new indicator, a
// new version of one, or deleted one. A surface that stays open (the board's My Indicators widget) offered a stale
// list until a reload, and kept the old version's value. A caller that holds the saved list hands its digest here:
// when it CHANGES, the catalog and every columns answer are read again. The first digest is the starting point, not
// a change (the mount's own fetch already ran).

/** The digest of a saved list (`useUserDefinitions().rows`): which definitions, at which version. Order-free. */
export function definitionsSignature(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r.def_id === 'string')
    .map((r) => `${r.def_id}:${r.version ?? ''}`)
    .sort()
    .join(',')
}

export function useIndicatorColumnsFollow(signature) {
  const seen = useRef(signature)
  useEffect(() => {
    if (seen.current === signature) return
    seen.current = signature
    mutate(INDICATOR_CATALOG_URL)
    mutate((key) => Array.isArray(key) && key[0] === INDICATOR_COLUMNS_URL)
  }, [signature])
}

import { useEffect, useRef } from 'react'
import useSWR, { mutate } from 'swr'
import { INDICATOR_CATALOG_URL } from './useIndicatorColumns'

// (2026-12-28) The tables a member's saved JavaScript indicators draw for one symbol, outside a chart
// (POST /api/user-definitions/tables, one indicator a request), and which of their indicators can draw one (the
// `tables` of GET /api/user-definitions/columns/catalog). A table is of the newest CLOSED daily bar, so there is no
// fast poll: the fetch runs when the indicators or the symbol change, and once every 10 minutes while shown.

export const INDICATOR_TABLES_URL = '/api/user-definitions/tables'

/** The SWR key: ids in order, the symbol. Null when there is nothing to ask. */
export function indicatorTablesKey(defIds = [], sym = null) {
  const ids = [...new Set(defIds)]
  return ids.length && sym ? [INDICATOR_TABLES_URL, ids.join(','), String(sym)] : null
}

const refusal = (why) => ({ state: 'refused', word: 'Refused', why })

async function one(url, defId, sym) {
  let r
  try {
    r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ def_id: defId, sym }),
    })
  } catch {
    return refusal('the server could not be reached')
  }
  if (r.status === 402) return refusal('indicator tables are part of the paid plan')
  if (!r.ok) return refusal(`the server answered ${r.status}`)
  try { return await r.json() } catch { return refusal('the server sent an answer that could not be read') }
}

/** `{[defId]: answer}`: every asked indicator has an answer, a refusal by name when the server gave none. */
export async function indicatorTablesFetcher([url, idsJoined, sym]) {
  const ids = idsJoined ? idsJoined.split(',') : []
  const answers = await Promise.all(ids.map((id) => one(url, id, sym)))
  return Object.fromEntries(ids.map((id, i) => [id, answers[i]]))
}

/** The answers by indicator id; null while the first is on its way. */
export default function useIndicatorTables(defIds = [], sym = null) {
  const { data } = useSWR(indicatorTablesKey(defIds, sym), indicatorTablesFetcher, {
    refreshInterval: 10 * 60 * 1000,
    revalidateOnFocus: false,
  })
  return data || null
}

/** The member's saved indicators that can draw a table: `[{def_id, name}]` (empty until asked for, or on a failure).
 *  `fresh`: a surface a member opens right after saving (the Your indicators list) reads the catalog again when it
 *  opens (its rows share one request), where a surface that stays open reads it once a minute at most. */
export function useIndicatorTableCatalog(enabled, { fresh = false } = {}) {
  const { data } = useSWR(enabled ? INDICATOR_CATALOG_URL : null, (url) =>
    fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : { columns: [] })).catch(() => ({ columns: [] })),
  { revalidateOnFocus: false, dedupingInterval: fresh ? 2 * 1000 : 60 * 1000 })
  return data && Array.isArray(data.tables) ? data.tables : []
}

/** A saved indicator changed (`useIndicatorColumns.definitionsSignature`): every table answer is read again. The first
 *  digest is the starting point, not a change. */
export function useIndicatorTablesFollow(signature) {
  const seen = useRef(signature)
  useEffect(() => {
    if (seen.current === signature) return
    seen.current = signature
    mutate((key) => Array.isArray(key) && key[0] === INDICATOR_TABLES_URL)
  }, [signature])
}

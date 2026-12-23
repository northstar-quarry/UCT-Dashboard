// app/src/components/search/useSymbolSearch.js — a small symbol search for surfaces that are not the palette
// (lane SR, 2026-12-23; first user: the phone app's onboarding watch step, top-tier audit round 3 #8).
//
// The palette's rules, in one hook: the Popular list matches on the keystroke (searchLocal.localMatches), the server is
// asked after PALETTE-style 150 ms of quiet, a newer text CANCELS the request in flight (AbortController), an answer to
// an older text is never shown, and the server's rows join under the local ones without moving them (mergeResults).
// No request until something is typed.
import { useEffect, useMemo, useRef, useState } from 'react'
import { POPULAR_RESULTS } from '../chart/symbolSearchModel'
import { localMatches, mergeResults } from '../../pages/charts/mobile/searchLocal'

export const SYMBOL_SEARCH_DEBOUNCE_MS = 150

/** `{ rows, searching, failed }` for `text`. Rows are `{ticker, name, type?}`; at most `limit`. */
export default function useSymbolSearch(text, { limit = 8, fetchImpl } = {}) {
  const q = String(text || '').trim().replace(/^[\^$]+(?=[A-Za-z0-9])/, '')
  const [answer, setAnswer] = useState({ q: '', rows: [], failed: false })
  const ctlRef = useRef(null)
  useEffect(() => {
    if (!q) return undefined
    const t = setTimeout(() => {
      ctlRef.current?.abort()
      const ctl = new AbortController()
      ctlRef.current = ctl
      const f = fetchImpl || ((u, o) => fetch(u, o))
      f(`/api/ticker-search?q=${encodeURIComponent(q)}&limit=${limit}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d) => { if (!ctl.signal.aborted) setAnswer({ q, rows: Array.isArray(d?.results) ? d.results : [], failed: false }) })
        .catch((e) => { if (e?.name !== 'AbortError' && !ctl.signal.aborted) setAnswer({ q, rows: [], failed: true }) })
    }, SYMBOL_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [q, limit, fetchImpl])
  useEffect(() => () => ctlRef.current?.abort(), [])
  const local = useMemo(() => (q ? localMatches(q, { popular: POPULAR_RESULTS }) : []), [q])
  const fresh = answer.q === q
  const rows = useMemo(
    () => (q ? mergeResults(q, local, fresh ? answer.rows.filter((r) => !r.breadth && !r.indicator && !r.economic) : []) : []).slice(0, limit),
    [q, local, fresh, answer, limit])
  return { rows, searching: Boolean(q) && !fresh, failed: fresh && answer.failed }
}

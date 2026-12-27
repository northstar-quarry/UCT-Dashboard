import { useCallback, useEffect, useRef, useState } from 'react'
import { listsMissing, surfaceOf } from './flowBootstrap'
import { fetchPartsBundle } from './flowParts'
import { traceDataset } from './flowKeyTrace'

/**
 * Fetch the lists an open tab reads, when it is opened.
 *
 * First paint leaves the raw trade lists out (they are megabytes, and the default tab
 * needs none of them), so each tab asks for its own: `DEFERRED_KEYS_BY_SURFACE` says which.
 *
 * Asks again whenever `D` is replaced without them (another range, a new data version). One
 * request per view and list at a time; a failed one is tried again when `D` next changes or
 * when the member presses Try again, never in a loop.
 *
 * @returns {{status: null | 'loading' | 'failed', retry: () => void}}
 */
export function useTabLists({ enabled, D, setD, tab, batch, csvFile, dateFilter, versionRef }) {
  const want = enabled ? listsMissing(D, surfaceOf(tab, { batch })).join(',') : ''
  const view = `${csvFile}|${dateFilter}`
  const key = `${view}|${want}`
  const viewNow = useRef(view)
  const asking = useRef(new Set())
  const [failed, setFailed] = useState(null)
  const [tries, setTries] = useState(0)

  useEffect(() => { viewNow.current = view }, [view])

  useEffect(() => {
    if (!want || asking.current.has(key)) return
    asking.current.add(key)
    fetchPartsBundle(csvFile, dateFilter, versionRef.current,
      { deadlineMs: 20000, parts: want.split(',') })
      .then((res) => (res && res.D) || null, () => null)
      .then((lists) => {
        asking.current.delete(key)
        if (viewNow.current !== view) return      // the member moved to another range
        setFailed(lists ? null : key)
        // Merge, never replace. `.__raw` unwraps the trace proxy, as the page's own merges do.
        if (lists) setD((prev) => (prev ? traceDataset({ ...(prev.__raw || prev), ...lists }) : prev))
      })
  }, [want, key, view, csvFile, dateFilter, versionRef, setD, D, tries])

  const retry = useCallback(() => { setFailed(null); setTries((n) => n + 1) }, [])
  return { status: !want ? null : failed === key ? 'failed' : 'loading', retry }
}

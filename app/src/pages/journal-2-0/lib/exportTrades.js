// The trades a member is looking at, as a file: the filter bar's Export and the trade log's View menu (TradeJournalTab.jsx).

/**
 * Build the server-authoritative export URL for the ACTIVE scope. `apiParams`
 * (snake_case, from `useScope`) already carries the whole FilterSpec —
 * account_id/date_from/date_to/symbol/sides/setups/tags — so the download ==
 * exactly what's on screen. URLSearchParams encodes each value ONCE (the codec
 * already member-encoded multi-value facets; never hand-concatenate → no
 * double-encode).
 *
 * `limit`/`offset` are DELIBERATELY excluded: the codec always emits them
 * (`DEFAULT_PAGE_SIZE`/0 — correct for the trades TABLE's page window), but the
 * export is intentionally the FULL match set. Passing them through would apply
 * `spec.limit` in `export_trades` and silently truncate the download to one
 * page (the B5 pagination leak). Omitting them leaves `spec.limit` None on the
 * server → unbounded.
 */
function buildExportUrl(format, apiParams) {
  const params = new URLSearchParams()
  params.set('format', format)
  for (const [k, v] of Object.entries(apiParams || {})) {
    if (k === 'limit' || k === 'offset') continue
    if (v == null || v === '') continue
    params.set(k, String(v))
  }
  return `/api/j2/trades/export?${params.toString()}`
}

/**
 * Navigate an anchor to the export endpoint so the browser downloads the
 * server-authoritative file (the backend's `Content-Disposition: attachment`
 * names it). Same-origin GET → the session cookie rides along.
 */
export function triggerExport(format, apiParams) {
  const a = document.createElement('a')
  a.href = buildExportUrl(format, apiParams)
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

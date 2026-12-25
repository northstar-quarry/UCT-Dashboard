/** The headline's one read. Exported so a page that names the next report date uses the strip's own (same key, no second read). */
export const snapshotFetcher = ([url, tickers, session]) => {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
  const t = ac ? setTimeout(() => ac.abort(), 10000) : null
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(session ? { tickers, session: true } : { tickers }),
    signal: ac?.signal,
  })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .finally(() => { if (t) clearTimeout(t) })
}

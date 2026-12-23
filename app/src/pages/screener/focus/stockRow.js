// One stock's row, by ticker. 404: the Screener holds no such stock. Anything else that is not a row
// (a refusal, a dropped connection) is "could not be checked", never a guess.
export async function fetchRow(ticker, columns) {
  const r = await fetch(`/api/screener/row/${encodeURIComponent(ticker)}?columns=${encodeURIComponent(columns.join(','))}`)
  if (r.status === 404) return { missing: true }
  if (!r.ok) throw new Error(`row ${r.status}`)
  const body = await r.json()
  if (!body || typeof body.row !== 'object' || !body.row) throw new Error('row shape')
  return { row: body.row, stale: body.stale === true }
}

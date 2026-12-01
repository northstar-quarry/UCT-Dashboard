import useSWR from 'swr'

// G11 - the cells of a table's indicator columns (POST /api/user-definitions/columns) and the columns the picker may
// add (GET /api/user-definitions/columns/catalog). Values are on the newest CLOSED daily bar, so there is no fast
// poll: the fetch runs when the columns or the symbols change, and once every 10 minutes while shown.

export const INDICATOR_COLUMNS_URL = '/api/user-definitions/columns'
export const INDICATOR_CATALOG_URL = '/api/user-definitions/columns/catalog'

/** The SWR key: keys in order, symbols de-duplicated and sorted. Null when there is nothing to compute. */
export function indicatorColumnsKey(keys = [], syms = []) {
  const ks = [...new Set(keys)]
  const ss = [...new Set(syms)].sort()
  return ks.length && ss.length ? [INDICATOR_COLUMNS_URL, ks.join(','), ss.join(',')] : null
}

/** A refusal for every asked column when the server did not answer (named, never a blank that reads as a value). */
function wholeRefusal(keys, why) {
  return Object.fromEntries(keys.map((k) => [k, { label: 'Indicator', refused: { state: 'refused', word: 'Refused', why }, cells: {} }]))
}

export async function indicatorColumnsFetcher([url, keysJoined, symsJoined]) {
  const keys = keysJoined.split(',')
  let r
  try {
    r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys, syms: symsJoined.split(',') }),
    })
  } catch {
    return { columns: wholeRefusal(keys, 'the server could not be reached') }
  }
  if (r.status === 402) return { columns: wholeRefusal(keys, 'indicator columns are part of the paid plan') }
  if (!r.ok) return { columns: wholeRefusal(keys, `the server answered ${r.status}`) }
  return r.json()
}

export default function useIndicatorColumns(keys = [], syms = []) {
  const key = indicatorColumnsKey(keys, syms)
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

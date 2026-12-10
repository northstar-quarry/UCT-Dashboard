// G11 (2026-11-29) - WATCHLIST AND SCREENER COLUMNS FROM ANY INDICATOR.
//
// A column key `ind:u_<12 hex>.<output>` is one of the member's saved indicators (their own, or one installed from a
// share); `ind:h:<address>` is a UCT house indicator. The server computes every cell on its own lane, the one H8's
// nightly re-check and the alerts use (`api/services/indicator_columns.py`); this module only turns its answer into
// the Watchlist's scan-column shape (`scanColumns`: `{label, short, width, cells: {SYM: {v, t, title}}}`).
//
// A cell is a value (dated on its bar), a Yes / No for a signal, or a REFUSAL BY NAME: its short word shows in the
// cell and the server's sentence is its tooltip. A refused cell has no number (`v` null), so it sorts with the
// blanks and is never read as a value.

export const INDICATOR_KEY_PREFIX = 'ind:'
const USER_KEY = /^ind:u_[0-9a-f]{12}\.[A-Za-z][A-Za-z0-9_]*$/
const HOUSE_KEY = /^ind:h:[a-z_][a-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?$/

/** Is `key` an indicator column? */
export function isIndicatorColumnKey(key) {
  const k = String(key || '')
  return USER_KEY.test(k) || HOUSE_KEY.test(k)
}

/** The indicator columns of a column order, in order. */
export function indicatorKeysOf(order) {
  return (Array.isArray(order) ? order : []).filter(isIndicatorColumnKey)
}

/** A number as a column shows it: enough digits to read, never a rounded-away sign. */
export function formatIndicatorValue(v) {
  if (!Number.isFinite(v)) return '-'
  const a = Math.abs(v)
  const digits = a >= 1000 ? 0 : a >= 100 ? 1 : a >= 1 ? 2 : 4
  return v.toFixed(digits)
}

/** One server cell → the Watchlist's `{v, t, title}`. */
export function cellView(cell) {
  if (!cell || typeof cell !== 'object') return { v: null, t: '-', title: 'Not computed yet' }
  if (cell.state === 'value' && Number.isFinite(cell.value)) {
    return { v: cell.value, t: formatIndicatorValue(cell.value), title: `On the ${cell.t} close` }
  }
  if (cell.state === 'signal' && typeof cell.fired === 'boolean') {
    return { v: cell.fired ? 1 : 0, t: cell.fired ? 'Yes' : 'No', title: `On the ${cell.t} close` }
  }
  if (cell.state === 'refused') {
    return { v: null, t: cell.word || 'Refused', title: cell.why || cell.reason || 'Not computed' }
  }
  return { v: null, t: '-', title: 'Not computed' }
}

/** The server's `{key: {label, refused?, cells}}` → `scanColumns` entries for `keys`, over `syms`. */
export function toScanColumns(columns, keys, syms) {
  const out = {}
  for (const key of keys) {
    const col = columns && columns[key]
    const label = (col && col.label) || 'Indicator'
    const cells = {}
    for (const s of syms || []) {
      const cell = col ? (col.refused || (col.cells && col.cells[s])) : null
      cells[s] = cellView(cell)
    }
    // the header's short label is the SERVER's (`indicator_columns.shorten`: cut at a word, never mid-word); this
    // never cuts a label itself (it was `slice(0, 13)`: "ATR Extensio…")
    const short = (col && typeof col.short === 'string' && col.short) || label
    out[key] = { label, short, width: 88, cells }
  }
  return out
}

// ─── ⭐ (2026-12-09) A LINK THAT OPENS THE SCREENER WITH ONE INDICATOR COLUMN ADDED ───
// Create Indicator's save receipt ("Use as a screener column") links here; the Screener (`ScannerShell.jsx`) adds the
// column to the member's kept columns (`IndicatorColumnsPicker`'s store) and takes the word out of the address.
export const SCREENER_COLUMN_PARAM = 'indicatorColumn'

/** `/screener?indicatorColumn=<key>` for a well-formed indicator column key, else null. */
export function screenerColumnHref(key) {
  return isIndicatorColumnKey(key) ? `/screener?${SCREENER_COLUMN_PARAM}=${encodeURIComponent(key)}` : null
}

/** The indicator column a page address asks for, or null (a malformed key is ignored, never added). */
export function columnFromSearch(search) {
  try {
    const v = new URLSearchParams(search || '').get(SCREENER_COLUMN_PARAM)
    return isIndicatorColumnKey(v) ? v : null
  } catch {
    return null
  }
}

/** `keys` with `key` added last (unchanged when already kept); past `cap` the oldest go first. */
export function withIndicatorColumn(keys, key, cap = Infinity) {
  const kept = Array.isArray(keys) ? keys : []
  if (!isIndicatorColumnKey(key) || kept.includes(key)) return kept
  const out = [...kept, key]
  return out.length > cap ? out.slice(out.length - cap) : out
}

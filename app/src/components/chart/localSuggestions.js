// ⭐⭐ (2026-11-28, the speed rig's search pass: the suggestion list lagged every keystroke by 350-400 ms) THE SUGGESTIONS
// RENDER FROM THIS BROWSER'S TICKER UNIVERSE IN THE KEYSTROKE'S OWN UPDATE; the server's answer only enriches them.
//
// The list used to be the instant "Go to {text}" row alone until a 150 ms debounce and a /api/ticker-search round trip
// replaced it. The universe (lib/tickerUniverse: the cap universe the server ranks plus the common shares beyond it) is
// already here for the typed warm, so the tickers the text can become are known at the key. The server stays the
// authority for what the browser does not hold: company names, ETFs and other types, breadth rows, name matches.
//
// The two rules the merge keeps:
//   1. NOTHING MOVES UNDER THE CURSOR. The highlighted row and every row above it keep their identity and place; a
//      server row for the same ticker only fills in its name / type / exchange. Rows below follow the server's order.
//   2. NOTHING THE MEMBER IS LOOKING AT DISAPPEARS. A local row the server did not list stays (after the server's).
// Local rows are offered only where the server's own rules would list them: the "All" chip (no type filter: the
// universe holds no types), ticker-shaped text (prefix of a symbol; a name search is the server's alone), and active
// symbols only (the universe holds no delisted names, the server's delisted rows come with its answer).
import { rankedCompletions, isKnownTicker } from '../../lib/tickerUniverse'

export const LOCAL_SUGGESTIONS_K = 40
const TICKERISH = /^[A-Z0-9][A-Z0-9.^-]{0,11}$/

const keyOf = (r) => String((r && r.ticker) || '').toUpperCase()

/**
 * The suggestion rows for `text` from the universe this browser holds, best first (exact > this member's history >
 * popularity > shorter > A-Z, lib/tickerUniverse rankedCompletions), each `{ ticker, name: null, _local: true }`, and the
 * "Go to {text}" row LAST when the text is no ticker of the universe (where the server's answer has always put it).
 * null when the universe is not held, the chip filters a type, or the text is not ticker-shaped: the caller keeps its
 * instant "Go to" row and waits for the server, as before.
 */
export function localSuggestionRows(text, { typeParam = '', score = null, k = LOCAL_SUGGESTIONS_K } = {}) {
  if (typeParam) return null
  const up = String(text || '').trim().toUpperCase()
  if (!up || !TICKERISH.test(up)) return null
  if (isKnownTicker(up) === null) return null
  const comp = rankedCompletions(up, k, { score })
  if (!comp.length) return null
  const rows = comp.map((t) => ({ ticker: t, name: null, _local: true }))
  // (2026-11-29, review of #3159) text that is no ticker of the universe keeps "Go to {text}" FIRST, its completions under
  // it: the highlighted row is what Enter opens (the typed text), never a longer ticker (GLD typed, GLDD first)
  if (!comp.includes(up)) rows.unshift({ ticker: up, name: null, _typed: true })
  return rows
}

/** Does this list hold rows rendered from the universe (so a server answer is merged into it, not swapped in)? */
export const hasLocalRows = (rows) => Array.isArray(rows) && rows.some((r) => r && r._local)

/**
 * The server's answer merged into the list on screen (see the two rules above). `keep`: the highlighted row's index
 * (rows 0..keep stay where they are). `typed`: the typed text, whose "Go to" row ends the list unless a row is that ticker.
 */
export function mergeServerRows(current, serverRows, { keep = 0, typed = '', arrowed = false } = {}) {
  const cur = Array.isArray(current) ? current : []
  const srv = (Array.isArray(serverRows) ? serverRows : []).filter((r) => r && typeof r.ticker === 'string')
  const bySrv = new Map()
  for (const r of srv) if (!bySrv.has(keyOf(r))) bySrv.set(keyOf(r), r)
  const up0 = String(typed || '').trim().toUpperCase()
  // a row of the universe enriched by the server stays a universe row (the list is still one the merge owns)
  const enrich = (r) => { const sr = bySrv.get(keyOf(r)); return sr ? (r._local ? { ...sr, _local: true } : sr) : r }
  // (review of #3159) ONLY AN ARROWED ROW IS PINNED. Not arrowed, row 0 is the typed text's: the exact ticker (the
  // server's row when it has one: GLD under "Go to GLD"), else the "Go to" row, as it stood before the answer.
  let head
  if (arrowed) head = cur.slice(0, Math.max(0, Math.min(keep, cur.length - 1)) + 1).map(enrich)
  else {
    const exact = bySrv.get(up0) || (cur[0] && !cur[0]._typed && keyOf(cur[0]) === up0 ? cur[0] : null)
    head = exact ? [enrich(exact)] : (cur[0] && cur[0]._typed ? [cur[0]] : [])
  }
  const k = arrowed ? head.length - 1 : 0
  const seen = new Set(head.map(keyOf))
  const out = [...head]
  for (const r of srv) { const key = keyOf(r); if (!seen.has(key)) { seen.add(key); out.push(r) } }
  for (const r of cur.slice(arrowed ? k + 1 : 0)) {
    if (!r || r._typed) continue
    const key = keyOf(r)
    if (!seen.has(key)) { seen.add(key); out.push(r) }
  }
  const up = String(typed || '').trim().toUpperCase()
  if (up && !out.some((r) => keyOf(r) === up && !r._typed) && !out.some((r) => r._typed && keyOf(r) === up)) {
    out.push({ ticker: up, name: null, _typed: true })
  }
  return out
}

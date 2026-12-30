// app/src/components/chart/sameNames.js
//
// (2026-12-30) Two of a member's indicators saved under one name looked the same in Your indicators, so nobody could
// tell which one a press would edit or delete. Each now says when it was saved: the day, then the minute when the day
// is the same, then its order when even that is. The rule and the words are the server's, which names such a pair's
// columns (`indicator_columns.display_names`), so the list and a column header call one indicator one thing.

const ET = 'America/New_York'

function savedWords(createdAt, withTime) {
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt <= 0) return ''
  const at = new Date(createdAt > 1e11 ? createdAt : createdAt * 1000)
  const day = at.toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric', year: 'numeric' })
  if (!withTime) return `saved ${day}`
  return `saved ${day} ${at.toLocaleTimeString('en-GB', { timeZone: ET, hour: '2-digit', minute: '2-digit' })}`
}

/** `{def_id: words}` for the indicators that share their name with another of `rows` (the store's rows); else none. */
export function sameNameWords(rows) {
  const groups = new Map()
  for (const r of Array.isArray(rows) ? rows : []) {
    const meta = r?.definition?.meta || {}
    const name = String(meta.name || meta.shortName || '').trim().toLowerCase()
    if (!r?.def_id || !name) continue
    groups.set(name, [...(groups.get(name) || []), r])
  }
  const out = {}
  for (const same of groups.values()) {
    if (same.length < 2) continue
    const told = [false, true].map((t) => same.map((r) => savedWords(r.created_at, t)))
      .find((words) => words.every(Boolean) && new Set(words).size === words.length)
    same.forEach((r, i) => { out[r.def_id] = told ? told[i] : `${i + 1} of ${same.length}` })
  }
  return out
}

// Why entering a trade is locked, in words: for the line above a board (DisciplineLockStrip) and the note in the log forms
// (DisciplineLockBanner).

/** How long until a lock ends: "in 12 min", "in 3 h 20 min", "in 2 days". Null when it has ended or names no time. */
export function endsIn(unlockAt, now = Date.now()) {
  const left = unlockAt ? Math.ceil((new Date(unlockAt).getTime() - now) / 60000) : 0
  if (!(left > 0)) return null
  if (left < 60) return `in ${left} min`
  if (left < 48 * 60) return `in ${Math.floor(left / 60)} h${left % 60 ? ` ${left % 60} min` : ''}`
  return `in ${Math.round(left / (24 * 60))} days`
}

/** One sentence for each reason, without its full stop. Empty when nothing is locked. */
export function lockReasons(state, now) {
  if (!state?.locked || !Array.isArray(state.reasons)) return []
  return state.reasons.map((r, i) => {
    const said = String(r.message || '').trim().replace(/\.+$/, '')
    const ends = endsIn(r.unlockAt, now)
    return { key: `${r.type || 'lock'}-${i}`, words: ends ? `${said}, ends ${ends}` : said }
  })
}

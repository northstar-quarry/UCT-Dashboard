// app/src/components/search/useHeldSymbols.js — the member's own symbols for the search box: their Flagged list and
// the symbols on their own watchlists (lane SR, 2026-12-23).
//
// ⛔ NO REQUEST OF ITS OWN. The flagged list is local (useFlagged), and the watchlists are the app shell's own read,
// announced through lib/userListsUrl (useUserTickerSet fetches it at the app root every 60 s). Opening the search must
// not cost a request, and the help screen ("?") must stay network-silent (CommandPalette.test.jsx).
import { useEffect, useMemo, useState } from 'react'
import { useFlagged } from '../../hooks/useFlagged'
import { onUserListsAnswer } from '../../lib/userListsUrl'

export function listSymbols(lists) {
  const out = []
  const seen = new Set()
  for (const wl of Array.isArray(lists) ? lists : []) {
    for (const item of (wl?.items || [])) {
      const s = String(item?.sym || item?.ticker || '').toUpperCase()
      if (s && !seen.has(s)) { seen.add(s); out.push(s) }
    }
  }
  return out
}

/** string[]: Flagged first (its own order), then the watchlists' symbols. */
export default function useHeldSymbols(enabled = true) {
  const { flagged } = useFlagged()
  const [lists, setLists] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    return onUserListsAnswer(setLists, { freshMs: Number.POSITIVE_INFINITY })
  }, [enabled])
  return useMemo(() => {
    const out = []
    const seen = new Set()
    for (const s of [...(Array.isArray(flagged) ? flagged : []), ...listSymbols(lists)]) {
      const u = String(s || '').toUpperCase()
      if (u && !seen.has(u)) { seen.add(u); out.push(u) }
    }
    return out
  }, [flagged, lists])
}

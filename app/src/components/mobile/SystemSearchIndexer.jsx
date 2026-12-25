import { useEffect } from 'react'
import useSWR from 'swr'
import { useAuth } from '../../context/AuthContext'
import { useFlagged } from '../../hooks/useFlagged'
import { USER_LISTS_URL, userListRows, userListsFetcher } from '../../hooks/useUserTickerSet'
import { systemSearch } from '../../lib/nativeBridge'
import { useTickerHub } from './TickerHubContext'

/** How long the lists must hold still before the phone's index is rewritten (a burst of edits = one write). */
export const WATCHLIST_SETTLE_MS = 4_000

/** Pure: every symbol on the member's lists (Flagged first, then each list in the server's order), each once, with
 *  the item's company name when the row carries one. The facade cleans and caps it again (uct-ios systemSearchList). */
export function watchlistEntries(lists, flagged = []) {
  const out = []
  const seen = new Set()
  const add = (sym, name) => {
    const s = String(sym || '').trim().toUpperCase()
    if (!s || seen.has(s)) return
    seen.add(s)
    out.push(typeof name === 'string' && name.trim() ? { symbol: s, name: name.trim() } : { symbol: s })
  }
  for (const s of Array.isArray(flagged) ? flagged : []) add(s)
  for (const wl of userListRows(lists)) {
    for (const it of Array.isArray(wl?.items) ? wl.items : []) add(it?.sym || it?.ticker, it?.name || it?.company_name)
  }
  return out
}

let lastSent = null

/**
 * The phone app's own search (uct-ios bridge v13 'system-search'): iOS Spotlight finds the member's stocks and Siri
 * suggests them for "Open NVDA in UCT"; Android shows the last four as launcher shortcuts. Mounted by Layout only in a
 * shell with the capability, lazily (nothing of this reaches first load anywhere else).
 *  - each ticker hub the member opens -> systemSearch.viewed (the app keeps the recent list);
 *  - their lists (the shell's own SWR key, the request LogoPrewarm already makes) -> setWatchlist, once they settle.
 * Sign-out and account deletion clear it (AuthContext forgetAppMember, AccountDelete); the app also wipes it itself.
 */
export default function SystemSearchIndexer() {
  const { user } = useAuth()
  const signedIn = user?.id != null
  const { sym } = useTickerHub()
  const { flagged } = useFlagged()
  // No `refreshInterval` on purpose: LogoPrewarm (app root) already refreshes this key every minute, and this hook is
  // handed each answer. A second timer here would only ask twice.
  const { data: lists } = useSWR(signedIn ? USER_LISTS_URL : null, userListsFetcher, { revalidateOnFocus: false })

  useEffect(() => {
    if (signedIn && sym) systemSearch('viewed', sym)
  }, [signedIn, sym])

  useEffect(() => {
    if (!signedIn || lists === undefined) return undefined
    const t = setTimeout(() => {
      const items = watchlistEntries(lists, flagged)
      const key = JSON.stringify(items)
      if (key === lastSent) return // nothing new for the index
      lastSent = key
      systemSearch('setWatchlist', items)
    }, WATCHLIST_SETTLE_MS)
    return () => clearTimeout(t)
  }, [signedIn, lists, flagged])

  useEffect(() => () => { lastSent = null }, [])
  return null
}

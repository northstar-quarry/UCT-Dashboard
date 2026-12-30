/**
 * Fetch the Company Panel's OTHER tabs the moment a symbol is opened.
 *
 * Server-side these payloads are already fast once warm (the news feed measures
 * 1-12ms, earnings 0.9ms from cache). What the member feels on a tab click is
 * the round trip, because each tab only starts its request when it mounts. So
 * the fix is not more caching -- it is asking earlier.
 *
 * Two mechanisms, because the tabs fetch two different ways:
 *   • SWR tabs  -> `preload`, which puts the request in SWR's own cache under
 *     the same key the component will use, so its first render already has data.
 *   • News      -> a plain fetch, so its first page is held here as a PROMISE
 *     and DockNews consumes it instead of issuing its own.
 *
 * ⚠️ The news entry is keyed by the exact URL DockNews builds, filters and all.
 * A prefetch under a different key is not a cache hit, it is a wasted request --
 * so the query string is built with the SAME `feedQuery` the component uses.
 *
 * Entries are single-use and dropped after being taken or on symbol change:
 * this is a head start, never a cache with its own staleness rules to reason
 * about. If a prefetch has not arrived when the tab mounts, the tab simply
 * fetches as it always did.
 */
import { preload } from 'swr'
import { SWRGlobalState, cache } from 'swr/_internal'

import { isPairShaped } from '../../../lib/pairShape'
import { feedQuery } from './newsFeedModel'
import { sectionFetcher } from '../../../components/research/sections/sectionFetch'
import { showXPosts } from '../../../lib/xPosts'

// TERM-033: the preload fetcher THROWS on a failed read, like the panels' own fetchers. It
// used to resolve a 502 to `null`, and SWR hands a preloaded result to the panel as its
// first answer, so a failed PREFETCH put "No earnings history" / "Ownership data is not
// available" on screen even though the panel itself had moved onto a throwing fetcher.
// A 402 stays an absent answer.
const json = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

const enc = encodeURIComponent

/** The SWR-keyed payloads, in the order a member is most likely to want them. */
export function panelKeys(sym) {
  const s = enc(sym)
  if (isPairShaped(sym)) return [`/api/fundamentals-full/${s}`]      // a coin's one other tab (`companyTabsFor`)
  return [
    `/api/fundamentals-full/${s}`,          // Overview + Ownership
    `/api/fundamentals/${s}`,               // Overview
    `/api/earnings-intel/${s}`,             // Earnings
    `/api/fundamentals-statements/${s}`,    // Financials
    `/api/research/ownership/${s}`,         // Ownership
  ]
}

/** Every class the company news feed shows except `social`, which is the curated X posts (api/services/news/sources.py). */
export const NEWS_CLASSES_NO_POSTS = 'primary,wire,journalism'

/**
 * What every company-news read carries inside the phone apps: the route's own `source_class` filter, so the server
 * sends no post from X at all (lib/xPosts.js). '' in a browser and the desktop app: the address they always asked for.
 * DockNews adds it to its own address too, because the head start below is keyed by that exact address.
 */
export const newsClassFilter = () => (showXPosts() ? '' : `&source_class=${NEWS_CLASSES_NO_POSTS}`)

/** The exact first-page URL DockNews requests with default filters. */
export function newsKey(sym, { limit = 25 } = {}) {
  return `/api/company-news/${enc(sym)}?${feedQuery({ limit })}${newsClassFilter()}`
}

const newsInflight = new Map()

/** TERM-033: what a FAILED news head start resolves to. It means "the head start did not
 *  arrive", never an answer: DockNews reads it by issuing its own request, and only that
 *  request's failure is shown ("News is temporarily unavailable" + Retry). */
export const NO_HEAD_START = null
const noHeadStart = () => NO_HEAD_START

/** Take a prefetched news response, if one is waiting for this exact URL. */
export function takeNewsPrefetch(url) {
  const p = newsInflight.get(url)
  if (p) newsInflight.delete(url)     // single use: never serve it twice
  return p
}

export function clearNewsPrefetch() {
  newsInflight.clear()
}

/**
 * True while SWR already has a request out for `key`. `preload` checks only its own list,
 * never SWR's in-flight requests, and the panel that is open starts its request in a LAYOUT
 * effect, before this dock's effect runs: a head start then sent the same request twice
 * (measured live 2026-12-11, every symbol switch, 3 ms apart).
 */
export function inFlight(key) {
  try {
    const FETCH = SWRGlobalState.get(cache)?.[2]
    return !!(FETCH && FETCH[key])
  } catch {
    return false
  }
}

/**
 * Start every panel request for `sym`. Safe to call repeatedly; SWR dedupes and
 * the news map holds one entry per URL.
 */
export function prefetchPanel(sym, { fetcher = json } = {}) {
  const s = (sym || '').trim()
  if (!s) return
  for (const key of panelKeys(s)) {
    if (inFlight(key)) continue
    try {
      // The panel that mounts awaits this same promise and sees its rejection; the
      // no-op handler only stops an UNTAKEN failed head start being reported as unhandled.
      preload(key, fetcher)?.catch?.(() => {})
    } catch {
      // A preload failure must never break the panel that is already rendering.
    }
  }
  const nk = newsKey(s)
  if (!newsInflight.has(nk)) {
    try {
      // Kept as the RAW response promise: DockNews needs the status code to
      // tell a membership gate (402) from an outage, which a parsed body loses.
      // TERM-033: a failed head start resolves to the named NO_HEAD_START sentinel above.
      const p = fetch(nk).catch(noHeadStart)
      newsInflight.set(nk, p)
    } catch {
      /* ignore */
    }
  }
}

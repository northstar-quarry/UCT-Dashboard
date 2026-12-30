// Where a page of its own (one trade, one stock, one day) goes back to: the place in the Journal it was opened from, by
// name. JournalWorkspace.jsx says where the member is. The way there is kept here because a trade's page is another
// route, which builds the Journal anew: a board, then a stock's page, then one of its trades leads back the same way.
// Leaving the Journal forgets it, and a page opened from a link uses its own `fallback`.
import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { dateWord } from '../../../lib/journal-2-0/format'

const DAY = '/journal-2-0/calendar/'
const STOCK = '/journal-2-0/position/'
/** The pages no board may stand for, as the bar and the menu call them. */
const PAGES = [['/journal/notebook', 'Notebook'], ['/journal/insights', 'All insights'], ['/journal/compass', 'Compass'], ['/journal/accounts', 'Accounts'], ['/journal/community', 'Community'],
  ['/journal/calendar', 'Calendar'], ['/journal/trades', 'Trades']]
const under = (pathname, root) => pathname === root || pathname.startsWith(`${root}/`)

/** The place an address is, `{ to, label }`, or null when it is not one to go back to (a trade's own page is not).
 *  `board`: the name of the board it shows, if it shows one. */
export function placeOf({ pathname, search = '' }, board = null) {
  const to = pathname + search
  if (pathname.startsWith(DAY)) return { to, label: dateWord(pathname.slice(DAY.length)) }
  if (pathname.startsWith(STOCK)) return { to, label: decodeURIComponent(pathname.slice(STOCK.length)).toUpperCase() }
  if (!under(pathname, '/journal')) return null
  const label = board || PAGES.find(([root]) => under(pathname, root))?.[1]
  return label ? { to, label } : null
}

let way = []
// One page whatever its address asks for; and the day's page turns its days without leaving a trail of them.
const pageOf = (to) => { const path = to.split('?')[0]; return path.startsWith(DAY) ? DAY : path }
const at = (page) => way.findIndex((place) => pageOf(place.to) === page)

/** The member is here now. A place on the way already ends the way there. */
export function rememberPlace(place) {
  if (!place) return
  const i = at(pageOf(place.to))
  way = [...(i < 0 ? way.slice(-20) : way.slice(0, i)), place]
}
export function forgetPlaces() { if (!/^\/journal(-2-0)?(\/|$)/.test(window.location.pathname)) way = [] }

/** The place this page was opened from; read once, as it opens. */
export function useWayBack(fallback) {
  const { pathname } = useLocation()
  const [place] = useState(() => { const i = at(pageOf(pathname)); return i < 0 ? way.at(-1) : way[i - 1] })
  return place || fallback
}

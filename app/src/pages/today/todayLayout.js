// app/src/pages/today/todayLayout.js — which Today widgets a member shows, and in what order (iOS app program, 2026-12-19).
//
// Stored as ONE server preference, `today_layout` = JSON `{ v: 1, order: [id...], hidden: [id...] }`, so the arrangement
// follows the member from the app to the phone browser to the iPad. `normalizeTodayLayout` is the only reader: it drops
// ids it does not know (a widget retired later), appends ids the stored value lacks (a widget added later shows up, at the
// end, instead of being invisible until the member finds a Reset), and never throws on a bad value.

export const TODAY_LAYOUT_KEY = 'today_layout'
// The market-news card's feed. Here, not in NewsWidget.jsx, so Today can refresh it without loading the lazy card.
export const NEWS_URL = '/api/news'

/** Every widget Today can show, in the default order. `to` is where the card's "Open" goes. */
export const TODAY_WIDGETS = Object.freeze([
  { id: 'wire', title: 'Morning Wire', icon: 'wire', to: '/morning-wire', open: 'Read the Wire' },
  // Lane AL (top-tier audit round 3, #3): My alerts opens the alert center and Movers the Screener; neither had a door.
  { id: 'alerts', title: 'My alerts', icon: 'bell', to: '/alerts', open: 'All alerts' },
  { id: 'breadth', title: 'Breadth and exposure', icon: 'breadth', to: '/breadth', open: 'Breadth' },
  { id: 'watchlist', title: 'My watchlist', icon: 'flag', to: '/charts', open: 'Charts' },
  { id: 'uct20', title: 'UCT 20', icon: 'star', to: '/uct-20', open: 'Full list' },
  { id: 'movers', title: 'Movers', icon: 'flame', to: '/screener', open: 'Screener' },
  { id: 'catalysts', title: 'Catalysts', icon: 'calendar', to: '/calendar', open: 'Calendar' },
  // Lane AL (round 3, #10): the top market headlines (NewsWidget.jsx). Last, so it joins a stored layout at the end, below
  // the fold. No header link: there is no market-news page, and each row opens its own story.
  { id: 'news', title: 'Market news', icon: 'document' },
])

const IDS = TODAY_WIDGETS.map((w) => w.id)
export const DEFAULT_TODAY_LAYOUT = Object.freeze({ v: 1, order: IDS, hidden: [] })

export function normalizeTodayLayout(raw) {
  let value = raw
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { value = null }
  }
  if (!value || typeof value !== 'object' || !Array.isArray(value.order)) return DEFAULT_TODAY_LAYOUT
  const order = []
  for (const id of value.order) if (IDS.includes(id) && !order.includes(id)) order.push(id)
  for (const id of IDS) if (!order.includes(id)) order.push(id)
  const hidden = Array.isArray(value.hidden) ? value.hidden.filter((id, i, a) => IDS.includes(id) && a.indexOf(id) === i) : []
  const watchlist = watchlistChoice(value.watchlist)
  return watchlist == null ? { v: 1, order, hidden } : { v: 1, order, hidden, watchlist }
}

// Lane AL (round 3, #10): the list "My watchlist" shows, chosen on the card. Kept in the same `today_layout` value, so
// the choice follows the member to every device with no new preference key: `'flagged'` or a watchlist's id. Anything
// else (a bad stored value) is no choice, and the card falls back to its default (flagged, else the first real list).
export const FLAGGED_CHOICE = 'flagged'
export function watchlistChoice(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() && v.length <= 80) return v.trim()
  return null
}

/** The layout with the watchlist card showing `choice` (null clears it). */
export function setTodayWatchlist(layout, choice) {
  const { watchlist: _drop, ...rest } = layout
  const c = watchlistChoice(choice)
  return c == null ? rest : { ...rest, watchlist: c }
}

/** Move `id` one place up (`delta` -1) or down (+1). Out of range: unchanged. */
export function moveWidget(layout, id, delta) {
  const order = [...layout.order]
  const i = order.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= order.length) return layout
  ;[order[i], order[j]] = [order[j], order[i]]
  return { ...layout, order }
}

export function setWidgetShown(layout, id, shown) {
  const hidden = layout.hidden.filter((h) => h !== id)
  if (!shown) hidden.push(id)
  return { ...layout, hidden }
}

export function visibleWidgets(layout) {
  return layout.order.filter((id) => !layout.hidden.includes(id)).map((id) => TODAY_WIDGETS.find((w) => w.id === id))
}

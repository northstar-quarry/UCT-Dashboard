/**
 * Where a closed trade opens. A share trade has a page of its own; an option trade opens in a window over the trade log, which
 * takes it from `openTrade` (tabs/TradeJournalTab.jsx).
 *
 * A row of closed trades that holds both kinds names an option trade by `strategyId`, and its `id` is "opt:<that>": the two tables
 * number their rows apart, so the page of a share trade would open another trade, or none.
 */
const at = (id) => encodeURIComponent(String(id))

export const tradeHref = (id) => `/journal-2-0/trade/${at(id)}`
export const optionHref = (id) => `/journal?j2tab=journal&openTrade=${at(id)}`
export const closedHref = (t) => (t?.strategyId ? optionHref(t.strategyId) : t?.id ? tradeHref(t.id) : null)

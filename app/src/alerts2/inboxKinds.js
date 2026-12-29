// app/src/alerts2/inboxKinds.js — which group a bell notification belongs to, for the Inbox's "Show in Inbox" choices
// (owner 12-28: "say they only want their alerts"). A group turned off is not listed in the bell and does not pop up
// or play; phone and browser push keep their own switches (Settings > Notifications).
//
// Groups come from the feed row's `type` (what the server wrote it as). Anything not named here is "Everything else",
// so a new kind of notification shows until the member says otherwise.

export const INBOX_KINDS = [
  { id: 'alerts', label: 'Your alerts', hint: 'price, indicator and trendline alerts' },
  { id: 'catalysts', label: 'Catalysts', hint: 'catalysts, gappers and the morning list' },
  { id: 'morning_wire', label: 'Morning Wire', hint: 'when a new one is out' },
  { id: 'uct20', label: 'UCT 20 changes', hint: 'names in and out' },
  { id: 'market', label: 'Market shifts', hint: 'regime and exposure changes' },
  { id: 'other', label: 'Everything else', hint: 'scanner matches, community and the rest' },
]

const IDS = new Set(INBOX_KINDS.map((k) => k.id))

export function inboxKindOf(row) {
  const t = String(row?.type || row?.data?.source || '').toLowerCase()
  if (row?.sample) return 'alerts'
  if (t.startsWith('catalyst')) return 'catalysts'
  if (t.startsWith('morning_wire')) return 'morning_wire'
  if (t.startsWith('uct20')) return 'uct20'
  if (t === 'regime_change' || t.startsWith('exposure')) return 'market'
  if (t === 'price_alert' || t === 'stop_hit' || /indicator|trendline|line_alert|move_alert/.test(t)) return 'alerts'
  return 'other'
}

/** The stored list, cleaned: known group ids only. */
export const cleanMuted = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => IDS.has(x)))] : [])

export const isMutedRow = (muted, row) => (muted && muted.length ? muted.includes(inboxKindOf(row)) : false)

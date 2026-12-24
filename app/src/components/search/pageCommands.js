// app/src/components/search/pageCommands.js — "Go to" a page of the app from the one search box (lane SR, 2026-12-23).
//
// The palette found tickers, companies, notes and Notebook commands, but typing "alerts", "morning wire" or "settings"
// found nothing (measured on production: /api/ticker-search answers [] for all three, and no row is built locally).
// Every `to` is a real route of App.jsx (pageCommands.test.js reads the route table).
//
// ⛔ ENTER STAYS WITH THE TICKER. A page row LEADS the palette only once the text is six letters or more and starts one
// of the page's own phrases (the Notebook commands' KEYS3 rule: a ticker is five letters at most, so "alerts" can only
// mean the page). A shorter match ("wire", "flow", "aler") is offered UNDER the tickers and notes, so Enter on "flow"
// still opens what it opened before.

export const PAGE_LEAD_MIN_CHARS = 6
const MIN_CHARS = 3

/** label: what the row says after "Go to"; phrases: what a member types for it (lower case). */
export const PAGE_COMMANDS = Object.freeze([
  { id: 'pg-today', label: 'Today', to: '/today', icon: 'sun', phrases: ['today', 'home'] },
  { id: 'pg-alerts', label: 'Alerts', to: '/alerts', icon: 'bell', phrases: ['alerts', 'my alerts', 'price alerts', 'notifications'] },
  { id: 'pg-wire', label: 'Morning Wire', to: '/morning-wire', icon: 'wire', phrases: ['morning wire', 'wire', 'premarket'] },
  { id: 'pg-settings', label: 'Settings', to: '/settings', icon: 'gear', phrases: ['settings', 'preferences', 'account settings'] },
  { id: 'pg-charts', label: 'Charts', to: '/charts', icon: 'chart', phrases: ['charts', 'chart workspace'] },
  { id: 'pg-dashboard', label: 'Dashboard', to: '/dashboard', icon: 'dashboard', phrases: ['dashboard'] },
  { id: 'pg-terminal', label: 'UCT Terminal', to: '/terminal', icon: 'board', phrases: ['uct terminal', 'terminal', 'calendar', 'earnings calendar'] },
  { id: 'pg-breadth', label: 'Breadth', to: '/breadth', icon: 'breadth', phrases: ['breadth', 'market breadth'] },
  { id: 'pg-screener', label: 'Screener', to: '/screener', icon: 'screener', phrases: ['screener', 'scanner', 'scans'] },
  { id: 'pg-uct20', label: 'UCT 20', to: '/uct-20', icon: 'flame', phrases: ['uct 20', 'uct20', 'leaders'] },
  { id: 'pg-options-flow', label: 'Options Flow', to: '/options-flow', icon: 'flow', phrases: ['options flow', 'flow'] },
  { id: 'pg-live-flow', label: 'Live Flow', to: '/live-massive', icon: 'flow', phrases: ['live flow', 'tape'] },
  { id: 'pg-flow-record', label: 'Flow Record', to: '/flow-scoreboard', icon: 'flow', phrases: ['flow record', 'scoreboard'] },
  { id: 'pg-catalysts', label: 'Catalysts History', to: '/catalysts/history', icon: 'bolt', phrases: ['catalysts', 'catalysts history'] },
  { id: 'pg-ai-search', label: 'AI Search', to: '/ai-search', icon: 'sparkle', phrases: ['ai search', 'ask ai'] },
  { id: 'pg-model-book', label: 'Model Book', to: '/model-book', icon: 'book', phrases: ['model book'] },
  { id: 'pg-formulas', label: 'Formula Reference', to: '/formulas/reference', icon: 'document', phrases: ['formula reference', 'formulas'] },
  { id: 'pg-journal', label: 'Journal', to: '/journal', icon: 'journal', phrases: ['journal', 'trade journal', 'trades'] },
  { id: 'pg-portfolio', label: 'Portfolio Risk', to: '/portfolio-heat', icon: 'shield', phrases: ['portfolio risk', 'portfolio heat', 'risk'] },
  { id: 'pg-desk', label: 'The Desk', to: '/desk', icon: 'desk', phrases: ['the desk', 'desk', 'videos'] },
  { id: 'pg-community', label: 'Community', to: '/community', icon: 'community', phrases: ['community', 'chat'] },
  { id: 'pg-support', label: 'Support', to: '/support', icon: 'info', phrases: ['support', 'help'] },
])

const norm = (q) => String(q || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Does `q` start a phrase, or a word inside one ("wire" in "morning wire")? */
const startsPhrase = (q, phrase) => phrase.startsWith(q) || phrase.split(' ').some((w) => w.startsWith(q))

/**
 * The page rows for `q`: `{ lead, trail }`. `lead` rows go above the tickers (six letters or more, the start of a
 * phrase); `trail` rows go under everything else. Each row is a palette command row (`kind: 'command'`, `to`).
 */
export function pageCommandRows(q) {
  const ql = norm(q)
  if (ql.length < MIN_CHARS) return { lead: [], trail: [] }
  const lead = []
  const trail = []
  for (const p of PAGE_COMMANDS) {
    const leads = ql.length >= PAGE_LEAD_MIN_CHARS && p.phrases.some((ph) => ph.startsWith(ql))
    if (!leads && !p.phrases.some((ph) => startsPhrase(ql, ph))) continue
    const row = { kind: 'command', id: p.id, label: `Go to ${p.label}`, icon: p.icon, to: p.to, keywords: [], page: true }
    ;(leads ? lead : trail).push(row)
  }
  return { lead, trail }
}

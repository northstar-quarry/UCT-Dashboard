// app/src/components/search/pageCommands.js — "Go to" a page of the app from the one search box (lane SR, 2026-12-23).
//
// The palette found tickers, companies, notes and Notebook commands, but typing "alerts", "morning wire" or "settings"
// found nothing (measured on production: /api/ticker-search answers [] for all three, and no row is built locally).
// Every `to` is a real route of App.jsx (pageCommands.test.js reads the route table).
//
// Release 2 (2026-12-23), spec B7d: the Help rows join them. "Report a problem", "Share an idea" and "Ask a question"
// open the report panel over the page the member is on (`action: 'door'`: the palette asks the Help host, nothing
// navigates); "Your reports" goes to the Support page. They say what they do, so they carry no "Go to".
//
// ⛔ ENTER STAYS WITH THE TICKER. A page row LEADS the palette only once the text is six letters or more and starts one
// of the page's own phrases (the Notebook commands' KEYS3 rule: a ticker is five letters at most, so "alerts" can only
// mean the page). A shorter match ("wire", "flow", "aler") is offered UNDER the tickers and notes, so Enter on "flow"
// still opens what it opened before.
//
// Fix round 2 (2026-12-23): a HELP row also leads when the text is one of its own words typed in full ("bug", "idea",
// "ask"), whatever its length: a member who types "bug" and presses Enter means the report, and before this the row
// sat under the tickers ("idea": under seven of them, off the first screen of rows). PART of a word ("ide", "prob")
// still sits under the tickers, and the pages keep the six-letter rule as it was.
//   - HELP_ALIASES ("help", "support", "feedback") name Help as a whole: each offers the three doors.
//   - A Help row the text NAMES (the text is the start of the row's own label: "report" for "Report a problem") is
//     marked `top`. The palette puts a `top` row above its own commands, so a command that only mentions the word
//     ("Earnings prep: reporting soon") does not take Enter from the row the member asked for by name.

import { HELP_DOORS } from '../feedbackDoor'

export const PAGE_LEAD_MIN_CHARS = 6
const MIN_CHARS = 3

/** label: what the row says after "Go to"; phrases: what a member types for it (lower case). */
export const PAGE_COMMANDS = Object.freeze([
  { id: 'pg-today', label: 'Today', to: '/today', icon: 'sun', phrases: ['today', 'home'] },
  { id: 'pg-alerts', label: 'My alerts', to: '/alerts', icon: 'bell', phrases: ['alerts', 'my alerts', 'price alerts', 'notifications'] },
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

/** The Help rows. label: the row's whole text (no "Go to"); door: the Help door it opens (components/feedbackDoor.js
 *  HELP_DOORS), or to: where it goes; phrases: what a member types for it. A list of its own, because PAGE_COMMANDS is
 *  "every row opens a real route" (pageCommands.test.js) and three of these open no route at all. */
export const HELP_COMMANDS = Object.freeze([
  { id: 'help-problem', label: 'Report a problem', door: HELP_DOORS.problem, icon: 'help', phrases: ['report', 'problem', 'bug', 'broken'] },
  { id: 'help-idea', label: 'Share an idea', door: HELP_DOORS.idea, icon: 'help', phrases: ['idea', 'feature', 'suggest', 'share'] },
  { id: 'help-question', label: 'Ask a question', door: HELP_DOORS.question, icon: 'help', phrases: ['question', 'ask'] },
  { id: 'help-reports', label: 'Your reports', to: '/support', icon: 'document', phrases: ['reports', 'your reports'] },
])

/** Words for Help as a whole. Typed in full (or six letters on the way to one) they offer the three doors; a shorter
 *  piece of one offers nothing, so "hel" and "sup" stay ticker searches. */
export const HELP_ALIASES = Object.freeze(['help', 'support', 'feedback'])

const norm = (q) => String(q || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Does `q` start a phrase, or a word inside one ("wire" in "morning wire")? */
const startsPhrase = (q, phrase) => phrase.startsWith(q) || phrase.split(' ').some((w) => w.startsWith(q))

/** A Help row as the palette runs it: a door (`action: 'door'`, `door`), or a place (`to`). `top` (only when true)
 *  asks the palette to put it above its own commands. */
const helpRow = (p, top) => ({
  kind: 'command', id: p.id, label: p.label, icon: p.icon,
  ...(p.door ? { action: 'door', door: p.door } : { to: p.to }),
  keywords: [], help: true, ...(top ? { top: true } : null),
})
const pageRow = (p) => ({ kind: 'command', id: p.id, label: `Go to ${p.label}`, icon: p.icon, to: p.to, keywords: [], page: true })

/**
 * The page and Help rows for `q`: `{ lead, trail }`. `lead` rows go above the tickers; `trail` rows go under
 * everything else. Each row is a palette command row (`kind: 'command'`, with `to`, or `action: 'door'` and `door`).
 * A page leads at six letters or more that start one of its phrases. A Help row leads on that rule too, and on one
 * of its own words typed in full. The pages come first.
 */
export function pageCommandRows(q) {
  const ql = norm(q)
  if (ql.length < MIN_CHARS) return { lead: [], trail: [] }
  const lead = []
  const trail = []
  const long = ql.length >= PAGE_LEAD_MIN_CHARS
  for (const p of PAGE_COMMANDS) {
    const leads = long && p.phrases.some((ph) => ph.startsWith(ql))
    if (!leads && !p.phrases.some((ph) => startsPhrase(ql, ph))) continue
    ;(leads ? lead : trail).push(pageRow(p))
  }
  for (const p of HELP_COMMANDS) {
    const own = [p.label.toLowerCase(), ...p.phrases]            // its name ("report a problem"), then its phrases
    const words = p.door ? [...own, ...HELP_ALIASES] : own
    const leads = words.includes(ql) || (long && words.some((w) => w.startsWith(ql)))
    if (leads) lead.push(helpRow(p, own[0].startsWith(ql)))
    else if (own.some((w) => startsPhrase(ql, w))) trail.push(helpRow(p))
  }
  return { lead, trail }
}

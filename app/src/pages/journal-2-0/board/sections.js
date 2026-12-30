// The Journal's pages as boards: which board an address opens, and which address a board has. Pure.
// The Journal is one section, its boards (JournalWorkspace.jsx). The old pages' addresses keep working because links,
// emails and shortcuts hold them: each opens the member's board for it. A link never makes a board: with no board for
// the address, the page itself is shown under the same bar.
import { NOTEBOOK_PATH } from '../lib/journalRoutes'
import { currentBoard } from './boardModel'

export const HOME = '/journal'
export const NOTEBOOK_WIDGET = 'notebook-page'
// `/journal/compass?part=day` opens the day recap: the widget each part of that page is on a board.
const COMPASS_PARTS = { week: 'week-review', day: 'day-recap', you: 'trader-profile' }
// `widgets`: what a board must hold to stand for the page. `pick`: the widgets that show what this address asks for by name, the best
// first, or null.
export const SECTIONS = Object.freeze({
  trades: { path: '/journal/trades', widgets: ['open-book', 'trade-log'],
    pick: (q) => { const seg = q.get('seg'); return seg === 'open' ? ['open-book'] : seg === 'closed' || seg === 'all' || q.has('openTrade') ? ['trade-log'] : null } },
  calendar: { path: '/journal/calendar', widgets: ['month-calendar'] },
  notebook: { path: NOTEBOOK_PATH, widgets: [NOTEBOOK_WIDGET] },
  insights: { path: '/journal/insights', widgets: ['insights-page'] },
  compass: { path: '/journal/compass', widgets: ['coach-chat', 'compass-page'],
    pick: (q) => { const part = COMPASS_PARTS[q.get('part')]; return part ? [part, 'compass-page'] : null } },
})
const NAMES = Object.keys(SECTIONS)
const bare = p => String(p || '').replace(/\/+$/, '').toLowerCase()

/** What an address asks for: `{ section }` a page a board can stand for, `{ page: true }` one that is only ever a
 *  page (accounts, a ticker's research), `{}` the boards themselves. */
export function addressOf(pathname) {
  const p = bare(pathname)
  if (p === HOME || p === `${HOME}/boards`) return {}
  const section = NAMES.find(n => SECTIONS[n].path === p)
  return section ? { section } : { page: true }
}
/** A board that is one Notebook and nothing else: drawn as the Notebook's own page, edge to edge. */
export const isNotebookBoard = board => board?.widgets.length === 1 && board.widgets[0].type === NOTEBOOK_WIDGET
const holds = (board, name) => board.widgets.some(w => SECTIONS[name].widgets.includes(w.type))
/** The page a board stands for: the one its preset is named after while it still holds it, or null. */
export function sectionOf(board) {
  if (!board) return null
  if (isNotebookBoard(board)) return 'notebook'
  return NAMES.includes(board.preset) && holds(board, board.preset) ? board.preset : null
}
export const pathOf = board => { const n = sectionOf(board); return n ? SECTIONS[n].path : HOME }

/** The board for a page and the widget the address names (or null): the open board when it stands for the page, else
 *  the first that does, else any board that holds it. Null when the member has none. */
export function boardFor(state, name, search = '') {
  const def = SECTIONS[name]
  if (!def) return null
  const want = def.pick?.(new URLSearchParams(search)) || null
  const shows = b => want.map(type => b.widgets.find(w => w.type === type)).find(Boolean) || null
  const has = b => Boolean(want ? shows(b) : holds(b, name))
  const cur = currentBoard(state)
  const board = [cur, ...state.boards].find(b => sectionOf(b) === name && has(b)) || [cur, ...state.boards].find(has)
  return board ? { board, widget: want ? shows(board) : null } : null
}

// CAPABILITY REGRESSION: the Screener page of boards for UCT Agent, for the SCREENER board (testing/harness.jsx) and
// agentScreenerBoard.test.js. The planner, the boards' rules and the page host are the real ones; an in-memory state stands in
// for the boards' hook (pages/screener/workspace/useScreenerWorkspace.js) and `live` for what AgentBridge.jsx hands over.
import { buildScreenerPageHost } from '../../../hosts/pageHosts'
import boardForAgent from '../../../../pages/screener/workspace/boardAgent'
import { currentBoard, takeBoards } from '../../../../pages/screener/workspace/boardModel'
import { RESULTS, typeName, typesFor } from '../../../../pages/screener/workspace/widgetTypes'

export const widget = (id, type, x, y, w, h, extra = {}) => ({ id, type, x, y, w, h, color: 'A', ...extra })
/** The screens there are: one of the member's own and one of UCT's, which goes by another name too. */
export const SCREENS = [
  { id: 's1', name: 'Breakouts', kind: 'saved', spec: { filters: [{ key: 'rs', op: 'gte', min: 90 }] } },
  { id: 'u1', name: 'Tight bases', aliases: ['TB'], kind: 'starter', spec: null },
]
/** Open: a list on the left, a chart beside it and two widgets under the chart. And a second board. */
export const TWO_BOARDS = [
  { id: 'b-1', name: 'Morning', preset: null, changed: false, widgets: [
    widget('w-list', RESULTS, 0, 0, 6, 20, { opts: { rows: 'line', nth: 0, screen: { id: 's1', name: 'Breakouts' } } }), widget('w-chart', 'chart', 6, 0, 18, 12),
    widget('w-groups', 'screenGroups', 6, 12, 9, 8), widget('w-news', 'news', 15, 12, 9, 8)] },
  { id: 'b-2', name: 'Swing', preset: null, changed: false, widgets: [widget('w-1', RESULTS, 0, 0, 12, 20), widget('w-2', 'chart', 12, 0, 12, 20)] },
]

/** { state, taken (every change the page was handed), words (what Create was handed), src, host, snap(), view() }. Set
 *  `writable`, `canCreate` or `gone` (the page has no boards) on it at any time. `options`: the page has the widgets about options. */
export function screenerStandIn({ tier = null, boards = TWO_BOARDS, options = false } = {}) {
  const st = { state: { boardId: boards[0].id, boards: structuredClone(boards), settings: {} }, taken: [], words: [], writable: true, canCreate: true, gone: false }
  st.src = boardForAgent(() => ({
    now: st.state, tier, options, writable: st.writable, canCreate: st.canCreate, screens: SCREENS, color: 'A', inUse: boards[0].widgets[0]?.id, extraColors: false, showing: () => null,
    take: change => { const next = takeBoards(st.state, change, typesFor(tier), 1); if (next === st.state) return false; st.taken.push(change); st.state = next; return true },
    create: words => { st.words.push(words); return true },
  }))
  st.host = buildScreenerPageHost({ read: () => ({}), saved: () => ({ saved: [], starters: [] }), location: () => '/screener', board: () => (st.gone ? null : st.src) })
  /** everything stored, for "unchanged" and "restored" (a board that was deleted stays to be had from the menu: not in it) */
  st.snap = () => JSON.stringify([st.state.boardId, st.state.boards, st.words])
  /** what a case asserts */
  st.view = () => { const b = currentBoard(st.state); return { board: b.name, boards: st.state.boards.length, widgets: b.widgets.map(w => typeName(w.type)), boxes: b.widgets.map(w => [w.x, w.y, w.w, w.h].join(' ')), words: st.words } }
  return st
}

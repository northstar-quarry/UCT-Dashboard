// app/src/pages/charts/storedAsShown.js — would the stored board come back as it is on the screen? (2027-01-01)
//
// The charts board, its linked tickers and the grid are stored once for a MEMBER, and the last window that saved them wins. A page that reloads
// ITSELF (lib/quietReload.js) must not come back with another chart (owner decision D1: the chart never moves by itself), so right before it
// does, the board is asked this. Judged is what IS on the screen:
//   • the grid or the workspace, whichever is open, never the one behind it: which of them opens, this tab keeps itself (grid/lastMode.js);
//   • the grid and the linked tickers as they are shown. ⛔ What this window saved last is no measure for those: a ticker popup on another page
//     saves its ticker as Group A (hooks/useAppFocus.js), and an open board goes on showing the one it has;
//   • the layout and the open template as this window built them, or saved them last (`saved`).
import { readGrid } from './grid/useMultiChartState'

const value = (raw) => { try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return raw } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const tickersOf = (raw) => Object.entries(value(raw) || {}).filter(([, sym]) => sym).sort()
/** All a grid shows: what it stores, without the open view and the cells' ids. (Read twice: one never stored is the default grid, which only
 *  the second reading brings into the same form.) */
const gridOf = (raw) => {
  const { mode: _mode, presentation: _presentation, cells, ...rest } = readGrid(readGrid(raw))
  return { ...rest, cells: cells.map(({ id: _id, ...cell }) => cell) }
}

/**
 * @param {object} stored  the server's preferences, by key
 * @param {{ grid: object|null, tickers: object, saved: (key: string) => any }} board  `grid`: the open grid's state, null in the workspace
 */
export function storedAsShown(stored, { grid, tickers, saved }) {
  if (grid) return same(gridOf(stored.multichart_state), gridOf(grid))
  return same(tickersOf(stored.charts_workspace_groups), tickersOf(tickers))
    && ['charts_workspace_layout', 'charts_active_template'].every((k) => same(value(stored[k]), value(saved(k))))
}

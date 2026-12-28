// What can be done with the boards, as plain groups of rows: the Layouts menu on a computer (WorkspaceMenus.jsx) and the
// Boards sheet on a phone (phone/RowSheet.jsx) draw the same ones.
//   [{ label, rows: [{ key, icon?, picture?, label, hint?, note?, on?, off?, run, sure? }] }]   `sure`: the words of a second press
// `picture`: the widgets of a board, drawn small in the icon's place on a computer (BoardPicture.jsx). `hint`: what the row is for: its
// tip on a computer, under its name on a phone. `note`: news about it (a count, a day), always on show.
import { MAX_BOARDS } from './boardModel'

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/** `full`: no more boards can be made (the ones on the other side count too, sides.js). `community`: useCommunity.jsx, or null. `others`: boards made elsewhere that can be copied here: [{ id, name, copy }]. `tidy`: there is empty space to fill. */
export default function boardItems({ workspace, api, presets, onPick, onRename, onNew, onStart = p => api.addPresetBoard(p), others = [], tidy = true, community = null, full = workspace.boards.length >= MAX_BOARDS }) {
  const { boards, board, canUndo, deleted } = workspace
  return [
    { label: 'Your boards', rows: boards.map(b => ({ key: b.id, picture: b.widgets, label: b.name, on: b.id === board.id, run: () => onPick(b.id) })) },
    { label: 'Start from', rows: [
      ...presets.map(p => ({ key: p.id, icon: 'board', picture: p.widgets, label: p.name, hint: p.blurb, off: full, run: () => onStart(p) })),
      { key: 'blank', icon: 'plus', label: 'Blank board', off: full, run: onNew },
      community && { key: 'community', icon: 'community', label: 'Community boards…', hint: 'Boards other members made.', note: community.waiting ? `${community.waiting} waiting for review` : undefined, run: community.browse },
    ].filter(Boolean) },
    { label: 'From your computer', rows: others.map(o => ({ key: `from-${o.id}`, icon: 'copy', label: o.name, off: full, run: o.copy })) },
    { label: 'This board', rows: [
      { key: 'undo', icon: 'refresh', label: 'Undo the last change', off: !canUndo, run: api.undo },
      tidy && { key: 'tidy', icon: 'columns', label: 'Fill the empty space', off: !board.widgets.length, run: api.tidyBoard },
      board.preset && { key: 'reset', icon: 'refresh', label: 'Back to how it started', off: !board.changed, run: () => api.resetBoard(board.id) },
      { key: 'rename', icon: 'edit', label: 'Rename', run: () => onRename(board.id) },
      { key: 'copy', icon: 'copy', label: 'Duplicate', off: full, run: () => api.duplicateBoard(board.id) },
      community && { key: 'share', icon: 'share', label: 'Share this board…', off: !board.widgets.length, run: community.share },
      { key: 'delete', icon: 'trash', label: 'Delete', sure: 'Delete this board?', off: boards.length <= 1, run: () => api.deleteBoard(board.id) },
    ].filter(Boolean) },
    { label: 'Recently deleted', rows: deleted.map(d => ({ key: `gone-${d.board.id}`, icon: 'clock', label: `Bring back ${d.board.name}`, note: d.at ? DAY.format(d.at) : undefined, off: full, run: () => api.restoreBoard(d.board.id) })) },
  ].filter(g => g.rows.length)
}

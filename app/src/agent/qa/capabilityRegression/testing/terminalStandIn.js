// CAPABILITY REGRESSION — the UCT Terminal board's page host for the TERMINAL board (gap audit N-A1): the REAL host
// (pages/terminal/terminalAgentHost.buildTerminalPageHost) over an in-memory store standing in for the layout hook
// (useTerminalLayout's `save` and `setGroupSym`). Starts on a four-panel board: CAL, DES, GP on group A (SPY), CN on B (QQQ).
// The Boards menu's library (useTerminalLayout's `library` / `saveLibrary`, the shell's `openNamed`) holds ONE saved board,
// "Swing" (two panels on group A = AMD, opened by the AMD preset).
import { boardSnapshot, channelSyms, defaultLayout, markOpened, normalizeLayout, normalizeLibrary, openBoard, serializeLayout, setCount } from '../../../../pages/terminal/boardModel'
import { arrangementOf } from '../../../../pages/terminal/boardLayout'
import { buildTerminalPageHost } from '../../../../pages/terminal/terminalAgentHost'

export const SWING = 'bswing'
const swingLibrary = () => normalizeLibrary({ v: 1, boards: [{ id: SWING, name: 'Swing', slug: 'swing', layout: boardSnapshot(setCount(defaultLayout(), 2), { A: 'AMD' }), updatedAt: 1, openedAt: 1 }],
  presets: { AMD: SWING }, favorites: [], keepCalendar: false })

export function terminalStandIn() {
  const st = { layout: normalizeLayout(setCount(defaultLayout(), 4)), groups: { A: 'SPY', B: 'QQQ' }, saves: 0, library: swingLibrary(), current: null }
  const save = (l) => { st.saves += 1; st.layout = normalizeLayout(l); return true }
  const setGroupSym = (c, s) => { st.groups = { ...st.groups, [c]: s || null } }
  const saveLibrary = (next) => { st.library = normalizeLibrary(next); return true }
  // the shell's openNamed (TerminalShell, no tabs): open the board's snapshot, its /charts groups follow, mark it opened
  const openNamed = (board) => {
    const { layout, compatSyms } = openBoard(board.layout)
    for (const [c, s] of Object.entries(compatSyms)) setGroupSym(c, s)
    save(layout)
    st.current = board.name
    saveLibrary(markOpened(st.library, board.id, 2))
    return true
  }
  const host = buildTerminalPageHost({
    read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: true, auth: {},
      library: st.library, saveLibrary, libraryStatus: 'ok', currentBoard: st.current, openNamed }),
    save,
    setGroupSym,
  })
  return {
    host, st,
    /** the whole stored board + the groups + the saved boards, for "unchanged" / "restored" */
    snap: () => JSON.stringify([serializeLayout(st.layout), Object.fromEntries(Object.entries(st.groups).filter(([, v]) => v)), JSON.stringify(st.library)]),
    /** what a case asserts: the count, the arrangement, each visible panel's code, the groups, each panel's view, the saved boards */
    view: () => ({ count: st.layout.count, arrangement: arrangementOf(st.layout).id, codes: st.layout.panels.slice(0, st.layout.count).map(p => p.code),
      groups: { ...st.groups }, views: st.layout.panels.slice(0, st.layout.count).map(p => p.view || null),
      boards: st.library.boards.map(b => b.name), current: st.current, presets: { ...st.library.presets } }),
  }
}

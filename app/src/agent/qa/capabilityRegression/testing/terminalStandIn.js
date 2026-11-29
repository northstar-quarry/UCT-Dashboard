// CAPABILITY REGRESSION — the UCT Terminal board's page host for the TERMINAL board (gap audit N-A1): the REAL host
// (pages/terminal/terminalAgentHost.buildTerminalPageHost) over an in-memory store standing in for the layout hook
// (useTerminalLayout's `save` and `setGroupSym`). Starts on a four-panel board: CAL, DES, GP on group A (SPY), CN on B (QQQ);
// `codes` ({ 4: 'MOST' }) puts another code in a panel. AUDIT #3108 (b): the shell's declared table columns (`columnsOf`) are
// the columns each code's panel DECLARES through PanelTable: DECLARED below for the codes a case uses (MOST: MoversPanel's
// own); a code not listed draws no table (CN, company news).
import { channelSyms, defaultLayout, normalizeLayout, serializeLayout, setCount } from '../../../../pages/terminal/boardModel'
import { arrangementOf } from '../../../../pages/terminal/boardLayout'
import { buildTerminalPageHost } from '../../../../pages/terminal/terminalAgentHost'

export const DECLARED = {
  MOST: [
    { key: 'sym', label: 'Symbol', store: 'sym', sortable: true, hideable: false },
    { key: 'last', label: 'Last ($)', store: 'last', sortable: true, hideable: true },
    { key: 'pct', label: '% Chg', store: 'pct', sortable: true, hideable: true },
    { key: 'volume', label: 'Volume', store: 'volume', sortable: true, hideable: true },
    { key: 'volVsAvg', label: 'Vol × avg', store: 'volVsAvg', sortable: true, hideable: true },
  ],
}

export function terminalStandIn({ codes = {} } = {}) {
  const start = normalizeLayout(setCount(defaultLayout(), 4))
  const layout = normalizeLayout({ ...start, panels: start.panels.map((p, i) => (codes[i + 1] ? { ...p, code: codes[i + 1], args: [] } : p)) })
  const st = { layout, groups: { A: 'SPY', B: 'QQQ' }, saves: 0 }
  const host = buildTerminalPageHost({
    read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: true, auth: {},
      columnsOf: (id) => DECLARED[st.layout.panels.find(p => p.id === id)?.code] || null }),
    save: (l) => { st.saves += 1; st.layout = normalizeLayout(l); return true },
    setGroupSym: (c, s) => { st.groups = { ...st.groups, [c]: s || null } },
  })
  return {
    host, st,
    /** the whole stored board + the groups, for "unchanged" / "restored" */
    snap: () => JSON.stringify([serializeLayout(st.layout), Object.fromEntries(Object.entries(st.groups).filter(([, v]) => v))]),
    /** what a case asserts: the count, the arrangement, each visible panel's code, the groups, each panel's view */
    view: () => ({ count: st.layout.count, arrangement: arrangementOf(st.layout).id, codes: st.layout.panels.slice(0, st.layout.count).map(p => p.code),
      groups: { ...st.groups }, views: st.layout.panels.slice(0, st.layout.count).map(p => p.view || null) }),
  }
}

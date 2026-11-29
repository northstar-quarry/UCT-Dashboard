// CAPABILITY REGRESSION — the UCT Terminal board's page host for the TERMINAL board (gap audit N-A1): the REAL host
// (pages/terminal/terminalAgentHost.buildTerminalPageHost) over an in-memory store standing in for the layout hook
// (useTerminalLayout's `save` and `setGroupSym`). Starts on a four-panel board: CAL, DES, GP on group A (SPY), CN on B (QQQ).
import { channelSyms, defaultLayout, normalizeLayout, serializeLayout, setCount } from '../../../../pages/terminal/boardModel'
import { arrangementOf } from '../../../../pages/terminal/boardLayout'
import { buildTerminalPageHost } from '../../../../pages/terminal/terminalAgentHost'

export function terminalStandIn() {
  const st = { layout: normalizeLayout(setCount(defaultLayout(), 4)), groups: { A: 'SPY', B: 'QQQ' }, saves: 0 }
  const host = buildTerminalPageHost({
    read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: true, auth: {} }),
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

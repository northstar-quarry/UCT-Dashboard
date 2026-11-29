// Gap audit N-A1: the UCT Agent working INSIDE the Terminal — terminal.board / runCommand / buildBoard / setPanelView over
// the Terminal's page host, through the registry, the planner, the runtime's commit (read-back ACK) and its Undo.
import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind, manifestFor } from './capabilities'
import { planOps } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { groupOfAction, routeManifest, routingNames, selectGroups, TERMINAL_WORDS } from './routing'
import { MANIFEST_CONTRACT } from './capabilities'
import { AgentContext } from './agentApp'
import { channelSyms, defaultLayout, normalizeLayout, serializeLayout, setCount } from '../pages/terminal/boardModel'
import { buildTerminalPageHost, useTerminalAgentHost } from '../pages/terminal/terminalAgentHost'

registerBuiltins()
const NAMES = ['terminal.board', 'terminal.runCommand', 'terminal.buildBoard', 'terminal.setPanelView']

function world(count = 4) {
  const st = { layout: normalizeLayout(setCount(defaultLayout(), count)), groups: { A: 'SPY', B: 'QQQ' }, writable: true, saves: [] }
  const host = buildTerminalPageHost({
    read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: st.writable, auth: {},
      // the shell's declared columns: those of the panel ON SCREEN (the stored board), as PanelTable declares them
      columnsOf: (id) => DECLARED[st.layout.panels.find(p => p.id === id)?.code] || null }),
    save: (l) => { st.saves.push(serializeLayout(l)); st.layout = normalizeLayout(l); return true },
    setGroupSym: (c, s) => { st.groups = { ...st.groups, [c]: s || undefined } },
  })
  return { st, host }
}
const targets = (host) => {
  const kind = getTargetKind('terminalBoard')
  return new Map(kind.list(host).map(s => [s.ref, { kind: 'terminalBoard', snap: s }]))
}
const run = async (host, ops) => {
  const plan = planOps(targets(host), ops)
  if (!plan.ok) return { plan }
  return { plan, res: await commitPlan(host, plan) }
}

// AUDIT #3108 (b): what a mounted table panel declares through the shell (PanelTable): MOST's columns (MoversPanel's own)
const MOST_COLS = [
  { key: 'sym', label: 'Symbol', store: 'sym', sortable: true, hideable: false },
  { key: 'last', label: 'Last ($)', store: 'last', sortable: true, hideable: true },
  { key: 'pct', label: '% Chg', store: 'pct', sortable: true, hideable: true },
  { key: 'volume', label: 'Volume', store: 'volume', sortable: true, hideable: true },
  { key: 'volVsAvg', label: 'Vol × avg', store: 'volVsAvg', sortable: true, hideable: true },
]
const DECLARED = { MOST: MOST_COLS }
/** the world with other codes on screen ({ 4: 'MOST' }) */
const onBoard = (w, codes) => {
  w.st.layout = normalizeLayout({ ...w.st.layout, panels: w.st.layout.panels.map((p, i) => (codes[i + 1] ? { ...p, code: codes[i + 1], args: [] } : p)) })
  return w
}

describe('registration: offered on the Terminal only', () => {
  it('the four capabilities exist, name the terminal surface only, and reach neither /charts nor another page', () => {
    for (const n of NAMES) expect(getCapability(n)?.surfaces, n).toEqual(['terminal'])
    const on = (surface) => manifestFor({ surface, createIndicator: true }).map(c => c.name)
    for (const n of NAMES) {
      expect(on('terminal'), n).toContain(n)
      for (const s of ['charts', 'screener', 'breadth', 'calendar', 'journal']) expect(on(s), `${n} on ${s}`).not.toContain(n)
    }
    expect(getCapability('terminal.buildBoard').risk).toBe('confirm')
    expect(getCapability('terminal.runCommand').risk).toBe('local')
    for (const n of NAMES) expect(groupOfAction(n), n).toBe('workspace')
  })
})

describe('writes: through the host\'s one door, receipted, and undone byte for byte', () => {
  it('runCommand: NVDA GEX lands in panel 2, its group follows, and Undo restores the stored board and the group exactly', async () => {
    const { st, host } = world()
    const before = serializeLayout(st.layout)
    const { plan, res } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'NVDA GEX', panel: 2 } }])
    expect(plan.ok).toBe(true)
    expect(decideMode('apply', plan)).toBe('apply')
    expect(res.ok).toBe(true)
    expect(res.lines.join(' ')).toMatch(/Opened NVDA GEX in panel 2/)
    expect(st.layout.panels[1].code).toBe('GEX')
    expect(st.groups.A).toBe('NVDA')
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(true)
    expect(serializeLayout(st.layout)).toBe(before)
    expect(st.groups.A).toBe('SPY')
  })

  it('buildBoard: a 6-panel board is PROPOSED, then built; Undo restores it byte for byte', async () => {
    const { st, host } = world()
    const before = serializeLayout(st.layout)
    const ops = [{ action: 'terminal.buildBoard', target: 'terminalBoard', args: { count: 6, arrangement: 'Two by three', panels: [
      { panel: 1, command: 'NVDA GP' }, { panel: 2, command: 'NVDA GEX' }, { panel: 3, command: 'NVDA DP' }] } }]
    const plan = planOps(targets(host), ops)
    expect(plan.ok).toBe(true)
    expect(decideMode('apply', plan)).toBe('propose')        // risk confirm: the member approves it first
    const res = await commitPlan(host, plan)
    expect(res.ok).toBe(true)
    expect(st.layout.count).toBe(6)
    expect(st.layout.arr).toEqual({ 6: '6b' })
    expect(st.layout.panels.slice(0, 3).map(p => p.code)).toEqual(['GP', 'GEX', 'DP'])
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(true)
    expect(serializeLayout(st.layout)).toBe(before)
    expect(st.groups.A).toBe('SPY')
  })

  it('setPanelView: sorts and hides on the view slot, and Undo removes the view key again', async () => {
    const { st, host } = onBoard(world(), { 4: 'MOST' })
    const before = serializeLayout(st.layout)
    const { res } = await run(host, [{ action: 'terminal.setPanelView', target: 'terminalBoard', args: { panel: 4, sort: 'pct', direction: null, hide: ['volume'], show: null, reset: null } }])
    expect(res.ok).toBe(true)
    expect(st.layout.panels[3].view).toEqual({ sort: { key: 'pct', dir: 'desc' }, cols: { hidden: ['volume'] } })
    await undoEntry(host, res.undo)
    expect(serializeLayout(st.layout)).toBe(before)
  })

  it('two steps of one plan stack on each other, and one Undo takes both back', async () => {
    const { st, host } = onBoard(world(), { 4: 'MOST' })
    const before = serializeLayout(st.layout)
    const { res } = await run(host, [
      { action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'NVDA GEX', panel: 2 } },
      { action: 'terminal.setPanelView', target: 'terminalBoard', args: { panel: 4, sort: 'pct', direction: 'asc', hide: null, show: null, reset: null } }])
    expect(st.layout.panels[1]).toMatchObject({ code: 'GEX' })
    expect(st.layout.panels[3]).toMatchObject({ code: 'MOST', view: { sort: { key: 'pct', dir: 'asc' } } })
    await undoEntry(host, res.undo)
    expect(serializeLayout(st.layout)).toBe(before)
  })

  it('Undo is refused when the member changed the board since (never overwrites their edit)', async () => {
    const { st, host } = world()
    const { res } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'NVDA FA', panel: 3 } }])
    st.layout = normalizeLayout({ ...st.layout, density: 'dense' })
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(false)
    expect(st.layout.density).toBe('dense')
  })

  it('refusals are said: a door, an unknown code, a read-only board; nothing is written', async () => {
    const { st, host } = world()
    for (const command of ['LIVE', 'NVDA ZZQX']) {
      const { plan } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command, panel: 1 } }])
      expect(plan.ok, command).toBe(false)
    }
    st.writable = false
    const { plan } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'MOST', panel: 1 } }])
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0].reason).toMatch(/read-only/)
    expect(st.saves).toEqual([])
  })
})

describe('AUDIT #3108 (a): a write that names no panel is asked back on a board of several, never put in the focused one', () => {
  it('two panels + "show AMD dark pool" (runCommand, panel null) → asks which, listing the panels; 0 changes', async () => {
    const { st, host } = world(2)
    const before = serializeLayout(st.layout)
    const groups = { ...st.groups }
    const { plan, res } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'AMD DP', panel: null } }])
    expect(plan.ok).toBe(false)
    expect(res).toBeUndefined()
    expect(plan.refusals[0].reason).toMatch(/^Which panel should AMD DP go in\? This board shows 2 panels \(1 \S.*, 2 \S.*\)/)
    expect(plan.refusals[0].reason).toMatch(/nothing was changed/)
    expect(st.saves).toEqual([])
    expect(serializeLayout(st.layout)).toBe(before)
    expect(st.groups).toEqual(groups)
  })
  it('setPanelView with no panel on a board of several asks too; 0 changes', async () => {
    const { st, host } = world(2)
    const { plan } = await run(host, [{ action: 'terminal.setPanelView', target: 'terminalBoard', args: { panel: null, sort: null, direction: null, hide: null, show: null, reset: true } }])
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0].reason).toMatch(/^Which panel should change\?/)
    expect(st.saves).toEqual([])
  })
  it('a board of exactly ONE panel has one place to put it: it runs there, with a receipt and Undo', async () => {
    const { st, host } = world(1)
    const before = serializeLayout(st.layout)
    const { plan, res } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'AMD DP', panel: null } }])
    expect(plan.ok).toBe(true)
    expect(res.ok).toBe(true)
    expect(st.layout.panels[0].code).toBe('DP')
    await undoEntry(host, res.undo)
    expect(serializeLayout(st.layout)).toBe(before)
  })
})

describe('the query and routing', () => {
  it('terminal.board says each panel\'s command', async () => {
    const { host } = world()
    const s = getTargetKind('terminalBoard').read(host, 'terminalBoard')
    const out = await getCapability('terminal.board').answer(s, {})
    expect(out).toMatch(/4 panels/)
    expect(out).toMatch(/Panel 2: SPY DES/)
  })
  it('on the Terminal the board words bring the workspace group; on every other page routing is unchanged', () => {
    const { host } = world()
    const names = routingNames(host)
    expect(names.terminal).toBe(true)
    expect(selectGroups('put NVDA GEX in panel 2', { names }).selected).toContain('workspace')
    expect('terminal' in routingNames({ charts: { list: () => [] } })).toBe(false)
    expect(selectGroups('put the gamma levels in panel 2', { names: routingNames({}) }).selected).not.toContain('workspace')
    expect(TERMINAL_WORDS.test('what is on my board')).toBe(true)
    const full = manifestFor({ surface: 'terminal', createIndicator: true })
    const r = routeManifest(full, 'make it a 6 panel board with nvda gex', { enabled: true, names, limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold })
    expect(r.manifest.map(c => c.name)).toEqual(expect.arrayContaining(NAMES))
  })
})

describe('AUDIT #3108 (b): column keys are the target panel\'s DECLARED columns, never a regex guess', () => {
  const view = (args) => ({ action: 'terminal.setPanelView', target: 'terminalBoard', args: { panel: 4, sort: null, direction: null, hide: null, show: null, reset: null, ...args } })
  it('an unknown key is refused with the panel\'s real column names; nothing is written', async () => {
    const { st, host } = onBoard(world(), { 4: 'MOST' })
    const { plan } = await run(host, [view({ sort: 'change' })])
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0].reason).toMatch(/“change” is not a column panel 4 \(MOST\) can sort by\. It sorts by: Symbol \(sym\), Last \(\$\) \(last\), % Chg \(pct\)/)
    const hidden = await run(host, [view({ hide: ['vol'] })])
    expect(hidden.plan.refusals[0].reason).toMatch(/“vol” is not a column panel 4 \(MOST\) can hide/)
    expect(st.saves).toEqual([])
  })
  it('a panel with no table (CN, company news) is refused: the key the old check let through is never stored', async () => {
    const { st, host } = world()
    const { plan } = await run(host, [view({ sort: 'time', hide: ['source'] })])
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0].reason).toBe('Panel 4 (CN) shows no table whose sort or columns I can change.')
    expect(st.saves).toEqual([])
  })
  it('the board entry names each table panel\'s columns for the model, and none for a panel without a table', () => {
    const { host } = onBoard(world(), { 4: 'MOST' })
    const s = getTargetKind('terminalBoard').read(host, 'terminalBoard')
    expect(s.panels[3].columns.map(c => c.key)).toEqual(['sym', 'last', 'pct', 'volume', 'volVsAvg'])
    expect(s.panels[1].columns).toBeUndefined()
  })
})

describe('the hook registers the host with the provider only while the Agent may show', () => {
  it('registers as surface terminal, and nothing when off (a pop-out) or outside a provider', () => {
    const regs = []
    const app = { allowed: true, registerPage: (p) => { regs.push(p); return () => {} }, navigate: () => {} }
    const wrap = ({ children }) => <AgentContext.Provider value={app}>{children}</AgentContext.Provider>
    const values = { layout: defaultLayout(), syms: {}, save: () => true, setGroupSym: () => {}, writable: true }
    renderHook(() => useTerminalAgentHost(values), { wrapper: wrap })
    expect(regs.map(r => r.surface)).toEqual(['terminal'])
    expect(regs[0].host.terminalBoard.snapshot().count).toBe(1)
    renderHook(() => useTerminalAgentHost({ ...values, off: true }), { wrapper: wrap })
    expect(regs.length).toBe(1)
    const { result } = renderHook(() => useTerminalAgentHost(values))
    expect(result.current).toBe(null)
  })
})

describe('AUDIT #3108 (c): the board is saved FIRST; the /charts groups move only when the save took', () => {
  // the same host over the same board, with fault injection: `failSave` = the layout hook refuses the save (useTerminalLayout's
  // `save` returns false while loading or guarded); `failGroup` = that group's setter throws
  function faulty() {
    const st = { layout: normalizeLayout(setCount(defaultLayout(), 4)), groups: { A: 'SPY', B: 'QQQ' }, writable: true, saves: [], failSave: false, failGroup: null }
    const host = buildTerminalPageHost({
      read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: st.writable, auth: {} }),
      save: (l) => { if (st.failSave) return false; st.saves.push(serializeLayout(l)); st.layout = normalizeLayout(l); return true },
      setGroupSym: (c, s) => { if (st.failGroup === c && s !== st.groups[c]) throw new Error('group refused'); st.groups = { ...st.groups, [c]: s || undefined } },
    })
    return { st, host }
  }
  it('fault injection: save → false leaves the groups AND the board unchanged (host apply)', () => {
    const { st, host } = faulty()
    const before = serializeLayout(st.layout)
    const groups = { ...st.groups }
    const r = host.terminalBoard.planner.command(null, {}, 'NVDA GEX', 2)
    expect(r.groups).toEqual({ A: 'NVDA' })                 // this write WOULD move group A
    st.failSave = true
    expect(host.terminalBoard.apply(r.serial, r.groups)).toBe(false)
    expect(st.groups).toEqual(groups)
    expect(serializeLayout(st.layout)).toBe(before)
  })
  it('fault injection through the runtime: the commit fails, nothing moved', async () => {
    const { st, host } = faulty()
    const before = serializeLayout(st.layout)
    st.failSave = true
    const { plan, res } = await run(host, [{ action: 'terminal.runCommand', target: 'terminalBoard', args: { command: 'NVDA GEX', panel: 2 } }])
    expect(plan.ok).toBe(true)
    expect(res.ok).toBe(false)
    expect(st.groups.A).toBe('SPY')
    expect(serializeLayout(st.layout)).toBe(before)
  })
  it('a group that will not move after the save puts back the board and the groups already moved', () => {
    const { st, host } = faulty()
    const before = serializeLayout(st.layout)
    st.failGroup = 'B'
    // B is moved second: A moves, B throws → A goes back, and the board is saved back as it was
    expect(host.terminalBoard.apply(host.terminalBoard.planner.command(null, {}, 'NVDA GEX', 2).serial, { A: 'NVDA', B: 'AMD' })).toBe(false)
    expect(st.groups).toMatchObject({ A: 'SPY', B: 'QQQ' })
    expect(serializeLayout(st.layout)).toBe(before)
  })
})

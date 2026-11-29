// The UCT Agent's page host for /terminal (gap audit N-A1): the pure planners over the board model, and the ONE door.
import { describe, it, expect } from 'vitest'
import { channelSyms, defaultLayout, normalizeLayout, serializeLayout, setCount } from './boardModel'
import { arrangementOf } from './boardLayout'
import { arrangementFor, boardSnapshot, buildTerminalPageHost, placeCommand, planBoard, planView } from './terminalAgentHost'

const four = () => normalizeLayout(setCount(defaultLayout(), 4))   // CAL, DES, GP on A; CN on B
const SYMS = { A: 'SPY', B: 'QQQ', C: null, D: null }

describe('placeCommand: the shell\'s own placement', () => {
  it('a ticker command on a linked panel loads its group (A-D through the /charts groups) and keeps the panel linked', () => {
    const r = placeCommand(four(), SYMS, 'nvda gex', 1)
    expect(r.ok).toBe(true)
    expect(r.layout.panels[1]).toMatchObject({ code: 'GEX', channel: 'A' })
    expect(r.groups).toEqual({ A: 'NVDA' })
    expect(r.layout.focus).toBe(1)
    expect(r.text).toBe('NVDA GEX')
  })
  it('a code needing a ticker borrows the panel\'s own; a market code takes none', () => {
    expect(placeCommand(four(), SYMS, 'FA', 2)).toMatchObject({ ok: true, text: 'SPY FA' })
    expect(placeCommand(four(), SYMS, 'DP', 2)).toMatchObject({ ok: true, text: 'DP' })   // DP has a market list: bare DP is it, as typed
    expect(placeCommand(four(), SYMS, 'MOST', 0)).toMatchObject({ ok: true, groups: {}, text: 'MOST' })
  })
  it.each([
    ['LIVE', /opens another page/], ['NVDA ZZZQ', /not a Terminal code|Unknown|ZZZQ/], ['NVDA GEX 999 FOO', /does not take/],
    ['', /Which Terminal command/], ['NVDA ALRT 200', /price alert/], ['CAL', /keeps the page's address/],
  ])('refuses %j, never guessing', (cmd, why) => {
    const r = placeCommand(four(), SYMS, cmd, 1)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(why)
  })
  it('refuses a panel the board does not show', () => {
    expect(placeCommand(four(), SYMS, 'NVDA GP', 6).error).toMatch(/panel from 1 to 4/)
  })
})

describe('planBoard', () => {
  it('count, arrangement and codes; the first ticker rides the group, another ticker\'s panel keeps its own', () => {
    const r = planBoard(four(), SYMS, { count: 6, arrangement: 'Two by three', panels: [
      { panel: 1, command: 'NVDA GP' }, { panel: 2, command: 'NVDA GEX' }, { panel: 3, command: 'NVDA DP' }, { panel: 4, command: 'AMD GP' }] })
    expect(r.ok).toBe(true)
    expect(r.layout.count).toBe(6)
    expect(arrangementOf(r.layout).id).toBe('6b')
    expect(r.groups).toEqual({ A: 'NVDA' })
    expect(r.layout.panels[3]).toMatchObject({ code: 'GP', channel: null, sym: 'AMD' })
    expect(r.layout.panels.slice(0, 3).map(p => p.code)).toEqual(['GP', 'GEX', 'DP'])
  })
  it('refuses a count the board cannot show, an arrangement of another count, a panel off the board, a panel named twice', () => {
    expect(planBoard(four(), SYMS, { count: 5 }).error).toMatch(/1, 2, 3, 4, 6 or 8/)
    expect(planBoard(four(), SYMS, { count: 2, arrangement: 'Three by two' }).error).toMatch(/2-panel board can be/)
    expect(planBoard(four(), SYMS, { count: 2, panels: [{ panel: 3, command: 'MOST' }] }).error).toMatch(/panel 3 is not one/)
    expect(planBoard(four(), SYMS, { panels: [{ panel: 1, command: 'MOST' }, { panel: 1, command: 'GP' }] }).error).toMatch(/named twice/)
  })
  it('the same build worked out twice is the same board, byte for byte (an approved proposal must match what it showed)', () => {
    const args = { count: 8, panels: [{ panel: 7, command: 'NVDA GEX' }] }
    const a = planBoard(four(), SYMS, args)
    const b = planBoard(four(), SYMS, args)
    expect(serializeLayout(a.layout)).toBe(serializeLayout(b.layout))
    expect(new Set(a.layout.panels.map(p => p.id)).size).toBe(8)
  })
  it('arrangements are found by id or label in any case', () => {
    expect(arrangementFor(4, '4C')?.id).toBe('4c')
    expect(arrangementFor(4, '6a')).toBe(null)
    expect(arrangementFor(4, '4c')?.id).toBe('4c')
    expect(arrangementFor(4, 'four COLUMNS')?.id).toBe('4c')
  })
})

// what a table panel declares through the shell (PanelTable's usePanelTable / usePanelColumns): MOST's own columns
const MOST_COLS = [
  { key: 'sym', label: 'Symbol', store: 'sym', sortable: true, hideable: false },
  { key: 'last', label: 'Last ($)', store: 'last', sortable: true, hideable: true },
  { key: 'pct', label: '% Chg', store: 'pct', sortable: true, hideable: true },
  { key: 'volume', label: 'Volume', store: 'volume', sortable: true, hideable: true },
]
const withMost = () => { const l = four(); return { ...l, panels: l.panels.map((p, i) => (i === 1 ? { ...p, code: 'MOST', args: [] } : p)) } }
// the host's live state as the shell gives it: the board on screen and the columns its table panels declare
const liveOn = (layout, byCode) => ({ live: { layout, columnsOf: (id) => byCode[layout.panels.find(p => p.id === id)?.code] || null } })

describe('planView', () => {
  it('sort, hide and show by the panel\'s DECLARED columns (key or label); reset removes the view key again', () => {
    const r = planView(withMost(), { panel: 2, sort: '% chg', direction: 'asc', hide: ['volume'] }, liveOn(withMost(), { MOST: MOST_COLS }))
    expect(r.ok).toBe(true)
    expect(r.layout.panels[1].view).toEqual({ sort: { key: 'pct', dir: 'asc' }, cols: { hidden: ['volume'] } })
    expect(r.line).toBe('Panel 2 (MOST): sorted by % Chg low to high; hid Volume')
    const back = planView(r.layout, { panel: 2, reset: true })
    expect('view' in back.layout.panels[1]).toBe(false)
    expect(serializeLayout(back.layout)).toBe(serializeLayout(withMost()))
  })
  it('refuses nothing to change', () => {
    expect(planView(four(), { panel: 1 }, liveOn(four(), {})).ok).toBe(false)
  })
})

describe('AUDIT #3108 (b): planView checks keys against the target panel\'s declared columns', () => {
  const opts = (l) => liveOn(l, { MOST: MOST_COLS })
  it('an unknown sort key is refused, naming the panel\'s real columns; nothing changes', () => {
    const r = planView(withMost(), { panel: 2, sort: 'change' }, opts(withMost()))
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/“change” is not a column panel 2 \(MOST\) can sort by/)
    expect(r.error).toMatch(/Symbol \(sym\), Last \(\$\) \(last\), % Chg \(pct\), Volume \(volume\)/)
  })
  it('an unknown or required column to hide / show is refused with the real names', () => {
    expect(planView(withMost(), { panel: 2, hide: ['vol'] }, opts(withMost())).error).toMatch(/“vol” is not a column panel 2 \(MOST\) can hide\. Its columns: Last/)
    expect(planView(withMost(), { panel: 2, hide: ['sym'] }, opts(withMost())).error).toMatch(/“sym” is not a column panel 2 \(MOST\) can hide/)
    expect(planView(withMost(), { panel: 2, show: ['nope'] }, opts(withMost())).error).toMatch(/can show/)
  })
  it('a panel that draws no table is refused (the key the old regex let through: time on CN)', () => {
    const r = planView(four(), { panel: 4, sort: 'time', hide: ['source'] }, opts(four()))
    expect(r.ok).toBe(false)
    expect(r.error).toBe('Panel 4 (CN) shows no table whose sort or columns I can change.')
    // and with no columns source at all, nothing is written either
    expect(planView(four(), { panel: 4, sort: 'time' }).ok).toBe(false)
  })
  it('a panel this plan just changed is not guessed: its table is not open yet', () => {
    const r = planView(withMost(), { panel: 2, sort: 'pct' }, { live: { layout: four(), columnsOf: () => MOST_COLS } })
    expect(r.error).toMatch(/only once this change is made/)
  })
})

describe('the page host: one door, byte for byte', () => {
  function world(start = four()) {
    const st = { layout: start, groups: { ...SYMS }, saves: 0, writable: true }
    const host = buildTerminalPageHost({
      read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: st.writable, auth: {},
        columnsOf: (id) => (st.layout.panels.find(p => p.id === id)?.code === 'MOST' ? MOST_COLS : null) }),
      save: (l) => { st.saves += 1; st.layout = normalizeLayout(l); return true },
      setGroupSym: (c, s) => { st.groups = { ...st.groups, [c]: s || null } },
    })
    return { st, host }
  }
  it('apply(serial) then apply(before) restores the stored board exactly', () => {
    const { st, host } = world()
    const before = host.terminalBoard.snapshot()
    const r = host.terminalBoard.planner.board(null, {}, { count: 8, panels: [{ panel: 5, command: 'NVDA GEX' }] })
    expect(host.terminalBoard.apply(r.serial, r.groups)).toBe(true)
    expect(host.terminalBoard.snapshot().serial).toBe(r.serial)
    expect(st.groups.A).toBe('NVDA')
    expect(host.terminalBoard.apply(before.serial, { A: 'SPY' })).toBe(true)
    expect(host.terminalBoard.snapshot().serial).toBe(before.serial)
    expect(st.groups.A).toBe('SPY')
  })
  it('(b) the host reads the shell\'s declared columns for the panel ON SCREEN, and says them in the snapshot', () => {
    const { host } = world(withMost())
    expect(host.terminalBoard.planner.view(null, {}, { panel: 2, sort: 'pct' })).toMatchObject({ ok: true })
    expect(host.terminalBoard.planner.view(null, {}, { panel: 2, sort: 'bogus' }).error).toMatch(/It sorts by: Symbol \(sym\)/)
    expect(host.terminalBoard.planner.view(null, {}, { panel: 4, sort: 'time' }).error).toMatch(/shows no table/)
    expect(host.terminalBoard.snapshot().panels[1].columns.map(c => c.key)).toEqual(['sym', 'last', 'pct', 'volume'])
    expect('columns' in host.terminalBoard.snapshot().panels[3]).toBe(false)
    // a plan step that put MOST in panel 1 first: its table is not open, so its columns are not guessed
    const step = host.terminalBoard.planner.command(null, {}, 'MOST', 1)
    expect(host.terminalBoard.planner.view(step.serial, step.groups, { panel: 1, sort: 'pct' }).error).toMatch(/only once this change is made/)
  })
  it('never writes while the stored board is read-only', () => {
    const { st, host } = world()
    st.writable = false
    expect(host.terminalBoard.apply(host.terminalBoard.snapshot().serial, {})).toBe(false)
    expect(st.saves).toBe(0)
  })
  it('the snapshot names each visible panel\'s command and the shapes a board can take', () => {
    const s = boardSnapshot(four(), SYMS)
    expect(s.panels.map(p => p.command)).toEqual(['CAL', 'SPY DES', 'SPY GP', 'QQQ CN'])
    const { host } = world()
    expect(host.terminalBoard.snapshot().shapes.map(x => x.count)).toEqual([1, 2, 3, 4, 6, 8])
  })
})

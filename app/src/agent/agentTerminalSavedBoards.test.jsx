// Terminal saved boards (11-29): terminal.saveBoard / openBoard / deleteBoard over the Terminal's page host
// (pages/terminal/terminalAgentHost `terminalSavedBoards`: the shell's library, saveLibrary and openNamed with boardModel's
// save / delete / restore), through the registry, the planner, the runtime's commit (read-back ACK) and its Undo.
// D31: a delete is always a card (risk confirm); its Undo puts the board back where it was, with its ticker presets.
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind, manifestFor } from './capabilities'
import { planOps } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { groupOfAction } from './routing'
import {
  boardSnapshot, channelSyms, defaultLayout, markOpened, normalizeLayout, normalizeLibrary, openBoard, serializeLayout, setCount,
} from '../pages/terminal/boardModel'
import { buildTerminalPageHost } from '../pages/terminal/terminalAgentHost'

registerBuiltins()
const NAMES = ['terminal.saveBoard', 'terminal.openBoard', 'terminal.deleteBoard']
const REF = 'terminalSavedBoards'

function world({ status = 'ok', boards = true } = {}) {
  const lib = normalizeLibrary({ v: 1, boards: [
    { id: 'bswing', name: 'Swing', slug: 'swing', layout: boardSnapshot(setCount(defaultLayout(), 2), { A: 'AMD' }), updatedAt: 1, openedAt: 1 },
    { id: 'bmacro', name: 'Macro', slug: 'macro', layout: boardSnapshot(setCount(defaultLayout(), 3), {}), updatedAt: 1, openedAt: 1 },
  ], presets: { AMD: 'bswing' }, favorites: [], keepCalendar: false })
  const st = { layout: normalizeLayout(setCount(defaultLayout(), 4)), groups: { A: 'SPY', B: 'QQQ' }, library: lib, status, current: null, libWrites: 0 }
  const save = (l) => { st.layout = normalizeLayout(l); return true }
  const setGroupSym = (c, s) => { st.groups = { ...st.groups, [c]: s || undefined } }
  const saveLibrary = (next) => { if (st.status !== 'ok') return false; st.libWrites += 1; st.library = normalizeLibrary(next); return true }
  const openNamed = (b) => {
    const { layout, compatSyms } = openBoard(b.layout)
    for (const [c, s] of Object.entries(compatSyms)) setGroupSym(c, s)
    save(layout)
    st.current = b.name
    saveLibrary(markOpened(st.library, b.id, 5))
    return true
  }
  const host = buildTerminalPageHost({
    read: () => ({ layout: st.layout, syms: channelSyms(st.layout, st.groups), writable: true, auth: {},
      ...(boards ? { library: st.library, saveLibrary, libraryStatus: st.status, currentBoard: st.current, openNamed } : {}) }),
    save, setGroupSym,
  })
  return { st, host }
}
const targets = (host) => new Map(getTargetKind(REF).list(host).map(s => [s.ref, { kind: REF, snap: s }]))
const plan = (host, action, args) => planOps(targets(host), [{ action, target: REF, args }])
const names = (st) => st.library.boards.map(b => b.name)

describe('registration: offered on the Terminal only, in the existing workspace group', () => {
  it('the three exist on the terminal surface only; delete is a card (D31), save and open are not', () => {
    const on = (surface) => manifestFor({ surface, createIndicator: true }).map(c => c.name)
    for (const n of NAMES) {
      expect(getCapability(n)?.surfaces, n).toEqual(['terminal'])
      expect(on('terminal'), n).toContain(n)
      for (const s of ['charts', 'screener', 'breadth', 'calendar', 'journal']) expect(on(s), `${n} on ${s}`).not.toContain(n)
      expect(groupOfAction(n), n).toBe('workspace')
    }
    expect(getCapability('terminal.deleteBoard').risk).toBe('confirm')
    expect(getCapability('terminal.deleteBoard').undo).toBe('exact')
    expect(getCapability('terminal.saveBoard').risk).toBe('local')
    expect(getCapability('terminal.openBoard').undo).toBe('none')
  })
  it('no library handed over (an older shell, a pop-out): no saved-boards target at all', () => {
    const { host } = world({ boards: false })
    expect(getTargetKind(REF).list(host)).toEqual([])
  })
})

describe('save → listed', () => {
  it('saves the board on screen under the new name, receipted; Undo deletes exactly that board', async () => {
    const { st, host } = world()
    const before = JSON.stringify(st.library)
    const p = plan(host, 'terminal.saveBoard', { name: 'Earnings' })
    expect(p.ok).toBe(true)
    expect(decideMode('apply', p)).toBe('apply')
    const res = await commitPlan(host, p)
    expect(res.ok).toBe(true)
    expect(res.lines.join(' ')).toMatch(/Saved this board as “Earnings”/)
    expect(names(st)).toEqual(['Swing', 'Macro', 'Earnings'])
    expect(st.library.boards[2].layout.count).toBe(4)
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(true)
    expect(JSON.stringify(st.library)).toBe(before)
  })
  it('a name already in use (any case or punctuation) is refused, never overwritten; nothing is written', () => {
    const { st, host } = world()
    for (const name of ['Swing', 'swing!', '  SWING ']) {
      const p = plan(host, 'terminal.saveBoard', { name })
      expect(p.ok, name).toBe(false)
      expect(p.refusals[0].reason, name).toMatch(/already have a board named “Swing” — I won't overwrite it/)
    }
    expect(plan(host, 'terminal.saveBoard', { name: '  ' }).ok).toBe(false)
    expect(st.libWrites).toBe(0)
  })
  it('an unreadable or newer library is never written over', () => {
    for (const status of ['unreadable', 'newer']) {
      const { st, host } = world({ status })
      const p = plan(host, 'terminal.saveBoard', { name: 'Earnings' })
      expect(p.ok, status).toBe(false)
      expect(p.refusals[0].reason, status).toMatch(/read-only/)
      expect(st.libWrites).toBe(0)
    }
  })
})

describe('open → the board shown', () => {
  it('opens through the shell\'s own open: the saved layout is on screen, its group follows, the receipt says so', async () => {
    const { st, host } = world()
    const p = plan(host, 'terminal.openBoard', { board: 'bswing' })
    expect(p.ok).toBe(true)
    const res = await commitPlan(host, p)
    expect(res.ok).toBe(true)
    expect(res.lines.join(' ')).toMatch(/Opened the board “Swing”/)
    expect(st.layout.count).toBe(2)
    expect(st.groups.A).toBe('AMD')
    expect(st.current).toBe('Swing')
    expect(names(st)).toEqual(['Swing', 'Macro'])
  })
  it('a board that is not saved is refused, and nothing opens', () => {
    const { st, host } = world()
    const before = serializeLayout(st.layout)
    const p = plan(host, 'terminal.openBoard', { board: 'bnope' })
    expect(p.ok).toBe(false)
    expect(p.refusals[0].reason).toMatch(/isn't in your saved boards/)
    expect(serializeLayout(st.layout)).toBe(before)
  })
})

describe('delete → a card, then gone; Undo puts it back', () => {
  it('is PROPOSED even when the model plans it as apply; approved, the board and its preset go; Undo restores both in place', async () => {
    const { st, host } = world()
    const before = JSON.stringify(st.library)
    const p = plan(host, 'terminal.deleteBoard', { board: 'bswing' })
    expect(p.ok).toBe(true)
    expect(decideMode('apply', p)).toBe('propose')          // D31: the card, never a silent delete
    expect(st.libWrites).toBe(0)                            // planning wrote nothing
    const res = await commitPlan(host, p)                    // the member pressed Apply
    expect(res.ok).toBe(true)
    expect(res.lines.join(' ')).toMatch(/Deleted the saved board “Swing”/)
    expect(names(st)).toEqual(['Macro'])
    expect(st.library.presets).toEqual({})
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(true)
    expect(JSON.stringify(st.library)).toBe(before)        // first in the list again, AMD opens it again
  })
  it('cancel → kept: a proposal that is never applied leaves the board', () => {
    const { st, host } = world()
    expect(decideMode('apply', plan(host, 'terminal.deleteBoard', { board: 'bswing' }))).toBe('propose')
    expect(names(st)).toEqual(['Swing', 'Macro'])
    expect(st.libWrites).toBe(0)
  })
  it('Undo after another board was saved under that name since is refused, and changes nothing', async () => {
    const { st, host } = world()
    const res = await commitPlan(host, plan(host, 'terminal.deleteBoard', { board: 'bmacro' }))
    expect(res.ok).toBe(true)
    await commitPlan(host, plan(host, 'terminal.saveBoard', { name: 'Macro' }))
    const after = JSON.stringify(st.library)
    const back = await undoEntry(host, res.undo)
    expect(back.ok).toBe(false)
    expect(JSON.stringify(st.library)).toBe(after)
  })
  it('one saved-board change at a time: a second in the same plan is refused', () => {
    const { host } = world()
    const p = planOps(targets(host), [
      { action: 'terminal.deleteBoard', target: REF, args: { board: 'bswing' } },
      { action: 'terminal.deleteBoard', target: REF, args: { board: 'bmacro' } }])
    expect(p.ok).toBe(false)
  })
})

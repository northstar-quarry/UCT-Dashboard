// UCT Terminal — the UCT AGENT's PAGE HOST for /terminal (gap audit N-A1, 2026-11-28).
//
// What the Agent may read and write on the Terminal, through the shell's OWN writers and nothing else:
//   read   the board on screen: how many panels, the arrangement, each visible panel's command and view
//   write  (a) open a Terminal code in a panel ("NVDA GEX in panel 2"): the same placement a typed command
//              makes (TerminalShell `run`): the panel keeps its group, a ticker on a linked panel loads into
//              that group, a view stays only when the code is the same;
//          (b) build a board: the panel count (boardModel PANEL_COUNTS, 1 to 8), its arrangement
//              (boardLayout ARRANGEMENTS) and codes in panels. The first ticker named rides the board's
//              active group; a panel given ANOTHER ticker is unlinked and keeps its own, so one board can
//              hold two stocks without one overwriting the other (the integrator's default);
//          (c) a panel's view slot: its sort and hidden columns (boardModel.setPanelView, normalizeView).
//   Every write is the WHOLE stored board (serializeLayout) plus the /charts groups A-D it moved, handed to
//   the layout hook's own `save` and `setGroupSym`. Undo hands back the board as it was, byte for byte.
//
// ⛔ Refused, never guessed: a door (a code that opens another page), a code that owns the URL (the
// calendar, the screener page: the shell keeps one of each), BOARD / aliases / addresses / ASK / row numbers
// / an alert being set (each runs only from the member's own command line), an argument the code does not
// take, a code the member's account does not have, and any write while the stored board is unreadable or
// newer (the shell shows a session copy then and never writes over it).
//
// The pure planners are exported (tests), and the hook registers the host with AgentProvider only while
// the Agent may show; outside a provider it registers nothing (agentApp.useAgentPageHost).
import { useEffect, useState } from 'react'
import { useAgentApp, useAgentPageHost } from '../../agent/agentApp'
import { BY_CODE, canonicalCode, flagOn, variantFor } from './functions'
import parseCommand, { normalizeInput } from './parseCommand'
import { applyArgs } from './args'
import { URL_OWNING_PANELS, panelNameFor } from './panels'
import {
  PANEL_COUNTS, applyChannelSym, isCompatChannel, normalizeLayout, normalizeView, panelChannel,
  panelSym, serializeLayout, setCount, setPanelView,
} from './boardModel'
import { ARRANGEMENTS, arrangementOf, arrangementsFor, setArrangement } from './boardLayout'

export const TERMINAL_SURFACE = 'terminal'
export const MAX_BOARD_PANELS = 8
const COMPAT = ['A', 'B', 'C', 'D']
const SORT_DIRS = ['asc', 'desc']

const plain = (v) => (typeof v === 'string' ? v.trim() : '')
const compatSyms = (syms) => Object.fromEntries(COMPAT.map((c) => [c, typeof syms?.[c] === 'string' && syms[c] ? syms[c].toUpperCase() : null]))
const commandOf = (panel, syms) => {
  if (!panel || !BY_CODE[panel.code]) return panel?.code || ''
  const sym = BY_CODE[panel.code].ticker ? panelSym(panel, syms) : null
  return [sym, panel.code, ...(panel.args || [])].filter(Boolean).join(' ')
}

/** Pure: the board as the Agent reads it. */
export function boardSnapshot(layout, syms) {
  const a = arrangementOf(layout)
  return {
    count: layout.count,
    focus: Math.min(layout.focus, layout.count - 1) + 1,
    arrangement: { id: a.id, label: a.label },
    arrangements: arrangementsFor(layout.count).map((x) => ({ id: x.id, label: x.label })),
    panels: layout.panels.slice(0, layout.count).map((p, i) => ({
      panel: i + 1, id: p.id, code: p.code, label: BY_CODE[p.code]?.label || p.code, command: commandOf(p, syms),
      sym: panelSym(p, syms), group: panelChannel(p), ...(p.view ? { view: p.view } : {}),
    })),
  }
}

/** Pure: every count and its arrangements (what a board can be built as). */
export const boardShapes = () => PANEL_COUNTS.map((n) => ({ count: n, arrangements: arrangementsFor(n).map((a) => ({ id: a.id, label: a.label })) }))

/** The arrangement `want` names for `count` (its id, or its label in any case), or null. */
export function arrangementFor(count, want) {
  const w = plain(want).toLowerCase()
  if (!w) return null
  const list = ARRANGEMENTS[count] || []
  return list.find((a) => a.id === w) || list.find((a) => a.label.toLowerCase() === w) || null
}

/**
 * Pure: what one command does to the board when it lands in visible panel `at` (0-based), or why not.
 * → { ok: true, layout, groups: { A: 'NVDA' }, text, sym } | { ok: false, error }
 * `link`: 'follow' (the shell's own placement) or 'own' (the panel is unlinked and keeps `sym`).
 */
export function placeCommand(layout, syms, text, at, { auth = null, link = 'follow' } = {}) {
  const raw = normalizeInput(plain(text))
  if (!raw) return { ok: false, error: 'Which Terminal command should I open? Say it as you would type it, like NVDA GEX.' }
  const cmd = parseCommand(raw, { aliases: {} })
  if (!cmd.ok) return { ok: false, error: cmd.error === 'empty' ? 'Which Terminal command should I open?' : String(cmd.error) }
  if (cmd.type !== 'function') {
    return { ok: false, error: `“${raw}” is not a function command. I can open a Terminal code in a panel (like NVDA GEX); BOARD, aliases, saved-item addresses, questions and row numbers run from your own command line.` }
  }
  if (cmd.channel) return { ok: false, error: 'Name the panel by its number instead of @group, and I will open it there.' }
  if (cmd.code === 'ALRT' && cmd.args?.length) return { ok: false, error: 'A price alert is set from your own command line (it creates an alert); I can open the alert list, SYM ALRT, in a panel.' }
  if (!Number.isInteger(at) || at < 0 || at >= layout.count) return { ok: false, error: `This board shows ${layout.count} panel${layout.count === 1 ? '' : 's'}: say a panel from 1 to ${layout.count}.` }
  const prev = layout.panels[at]
  let sym = cmd.sym || null
  let { variant, scope, reason, ignoredTicker } = variantFor(cmd.code, !!sym)
  if (reason === 'unknown') return { ok: false, error: `${cmd.code} is not a Terminal code. Type HELP in the Terminal for the list.` }
  if (!variant && reason === 'needs-ticker') {
    sym = panelSym(prev, syms)
    if (sym) { variant = BY_CODE[cmd.code].ticker; scope = 'ticker' }
  }
  if (!variant) return { ok: false, error: `${cmd.code} needs a ticker. Name one, like NVDA ${cmd.code}.` }
  if (ignoredTicker) return { ok: false, error: `${cmd.code} is market-wide and does not take ${cmd.sym}. Ask for ${cmd.code} on its own.` }
  if (!flagOn(auth, variant.flag)) return { ok: false, error: `${cmd.code} is not enabled for your account yet.` }
  if (variant.door) return { ok: false, error: `${cmd.code} opens another page, not a panel, so I can't put it on the board.` }
  const name = panelNameFor(variant)
  if (!name) return { ok: false, error: `${cmd.code} has no panel on this release.` }
  if (URL_OWNING_PANELS.has(name)) return { ok: false, error: `${cmd.code} keeps the page's address and the Terminal shows at most one of it: open it from your own command line.` }
  const applied = applyArgs(variant, cmd.args || [])
  if (applied.ignored.length) return { ok: false, error: `${cmd.code} does not take ${applied.ignored.join(' ')}, so nothing was opened.` }

  const channel = link === 'own' && scope === 'ticker' ? null : (prev.linkable === false ? null : panelChannel(prev))
  const { popout: _p, view: prevView, ...kept } = prev
  const panels = layout.panels.slice()
  panels[at] = {
    ...kept,
    ...(prevView && canonicalCode(cmd.code) === canonicalCode(prev.code) ? { view: prevView } : {}),
    code: cmd.code,
    args: cmd.args || [],
    channel,
    sym: !channel && scope === 'ticker' ? sym : prev.sym,
  }
  let next = { ...layout, focus: at, panels }
  const groups = {}
  if (scope === 'ticker' && channel) {
    if (isCompatChannel(channel)) groups[channel] = sym
    next = applyChannelSym(next, channel, sym)
  }
  return { ok: true, layout: next, groups, sym: scope === 'ticker' ? sym : null,
    text: [scope === 'ticker' ? sym : null, cmd.code, ...(cmd.args || [])].filter(Boolean).join(' ') }
}

/** The question asked when a write names no panel on a board of several (AUDIT #3108 (a)): the Agent never guesses
 *  the focused one. A board of ONE panel has only one place it can go, so it runs there. */
export function askWhichPanel(layout, syms, what) {
  const list = boardSnapshot(layout, syms).panels.map((p) => `${p.panel} ${p.command || p.code}`).join(', ')
  return `Which panel ${what}? This board shows ${layout.count} panels (${list}). Say the panel number; nothing was changed.`
}

/** A slot `setCount` added gets a NEW id from the clock (boardModel.newPanelId), so the same plan would differ each time it
 *  is worked out, and an approved proposal could never match what it showed. The Agent's added slots get ids from their
 *  place instead (`pa5`, `pa6`, ...), unique on the board. */
function steadyIds(before, after) {
  const had = new Set(before.panels.map((p) => p.id))
  const taken = new Set(had)
  return { ...after, panels: after.panels.map((p, i) => {
    if (had.has(p.id)) return p
    let id = `pa${i + 1}`
    for (let n = 2; taken.has(id); n++) id = `pa${i + 1}x${n}`
    taken.add(id)
    return { ...p, id }
  }) }
}

/** Pure: a whole board build. → { ok, layout, groups, lines } | { ok: false, error } */
export function planBoard(layout, syms, { count = null, arrangement = null, panels = null } = {}, { auth = null } = {}) {
  let next = layout
  const lines = []
  if (count != null) {
    if (!PANEL_COUNTS.includes(count)) return { ok: false, error: `A board shows ${PANEL_COUNTS.slice(0, -1).join(', ')} or ${PANEL_COUNTS.at(-1)} panels.` }
    if (count !== next.count) {
      next = steadyIds(layout, setCount(next, count))
      lines.push(`Showed ${count} panel${count === 1 ? '' : 's'}`)
    }
  }
  if (arrangement != null && plain(arrangement)) {
    const a = arrangementFor(next.count, arrangement)
    if (!a) {
      return { ok: false, error: `A ${next.count}-panel board can be ${arrangementsFor(next.count).map((x) => `“${x.label}”`).join(', ')}.` }
    }
    if (arrangementOf(next).id !== a.id) { next = setArrangement(next, a.id); lines.push(`Arranged it as ${a.label.toLowerCase()}`) }
  }
  const list = Array.isArray(panels) ? panels : []
  if (list.length > MAX_BOARD_PANELS) return { ok: false, error: `A board holds at most ${MAX_BOARD_PANELS} panels.` }
  const seen = new Set()
  const groups = {}
  let lead = null
  for (const item of list) {
    const n = item?.panel
    if (!Number.isInteger(n) || n < 1 || n > next.count) return { ok: false, error: `The board will show ${next.count} panel${next.count === 1 ? '' : 's'}: panel ${n ?? '?'} is not one of them.` }
    if (seen.has(n)) return { ok: false, error: `Panel ${n} is named twice.` }
    seen.add(n)
    const peek = parseCommand(normalizeInput(plain(item?.command)), { aliases: {} })
    const sym = peek.ok ? peek.sym || null : null
    if (sym && !lead) lead = sym
    const r = placeCommand(next, { ...syms, ...groups }, item?.command, n - 1, { auth, link: sym && sym !== lead ? 'own' : 'follow' })
    if (!r.ok) return { ok: false, error: `Panel ${n}: ${r.error}` }
    next = r.layout
    Object.assign(groups, r.groups)
    lines.push(`Put ${r.text} in panel ${n}`)
  }
  if (!lines.length) return { ok: false, error: 'Tell me how many panels, which arrangement, or which codes go in which panels.' }
  return { ok: true, layout: { ...next, focus: Math.min(layout.focus, next.count - 1) }, groups, lines }
}

// ── AUDIT #3108 (b): a sort or a column is checked against the columns the panel's table DECLARES (PanelTable, through the
// shell's `columnsOf`), never guessed. `liveColumns(live, panel)` → `[{ key, label, store, sortable, hideable }]` while that
// panel's table is on screen, `[]` when the panel draws no such table, or `{ pending: true }` when the plan being worked out
// changed what the panel shows (its table is not open yet). An unknown key, or a panel with no table, is refused with the
// panel's real column names.
// a key the stored view keeps (boardModel.normalizeView's own rule: a key outside it is dropped from the stored board)
const VIEW_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/
const colText = (c) => (c.label && c.label !== c.key ? `${c.label} (${c.key})` : c.key)
const listCols = (cols) => cols.map(colText).join(', ')
export function liveColumns(live, panel) {
  const on = live?.layout?.panels?.find((x) => x.id === panel.id)
  if (!on || on.code !== panel.code || JSON.stringify(on.args || []) !== JSON.stringify(panel.args || [])) return { pending: true }
  try { return (typeof live.columnsOf === 'function' && live.columnsOf(panel.id)) || [] } catch { return [] }
}

const keyOk = (k) => typeof k === 'string' && /^[A-Za-z0-9_.:-]{1,40}$/.test(k)
/** Pure: one panel's view (sort / hidden columns / back to its defaults). → { ok, layout, line } | { ok: false, error } */
// `live` (AUDIT #3108 (b)): the host's state now: the board on screen and the shell's `columnsOf`
export function planView(layout, { panel = null, sort = null, direction = null, hide = null, show = null, reset = false } = {}, { live = null } = {}) {
  const n = panel == null ? Math.min(layout.focus, layout.count - 1) + 1 : panel
  if (!Number.isInteger(n) || n < 1 || n > layout.count) return { ok: false, error: `This board shows ${layout.count} panel${layout.count === 1 ? '' : 's'}: say a panel from 1 to ${layout.count}.` }
  // AUDIT #3108 (a): no panel named on a board of several → ask which, never the focused one in silence
  if (panel == null && layout.count > 1) return { ok: false, ask: true, error: askWhichPanel(layout, {}, 'should change') }
  const p = layout.panels[n - 1]
  const cur = normalizeView(p.view) || {}
  if (reset) {
    if (!p.view) return { ok: true, layout, line: null }
    return { ok: true, layout: setPanelView(layout, p.id, undefined), line: `Put panel ${n} (${p.code}) back to its default sort and columns` }
  }
  const wantsSort = sort != null && !!plain(sort)
  const hides = Array.isArray(hide) ? hide : []
  const shows = Array.isArray(show) ? show : []
  if (!wantsSort && direction != null) return { ok: false, error: 'Which column should it sort by?' }
  if (!wantsSort && !hides.length && !shows.length) return { ok: false, error: 'Say how the panel should change: a column to sort by, columns to hide or show, or back to its defaults.' }
  const got = liveColumns(live, p)
  if (got && got.pending) return { ok: false, error: `Panel ${n} shows ${p.code} only once this change is made, so I can't see its columns yet: ask me to sort it once it is open.` }
  const cols = Array.isArray(got) ? got.filter((c) => c && typeof c.key === 'string') : []
  if (!cols.length) return { ok: false, error: `Panel ${n} (${p.code}) shows no table whose sort or columns I can change.` }
  // the declared column `name` names: its key or stored key, or its label in any case
  const findCol = (name) => {
    const w = plain(name)
    const lw = w.toLowerCase()
    return (keyOk(w) && (cols.find((c) => c.key === w) || cols.find((c) => c.store === w)))
      || cols.find((c) => String(c.label || '').toLowerCase() === lw) || cols.find((c) => c.key.toLowerCase() === lw) || null
  }
  const view = { ...cur }
  const said = []
  if (wantsSort) {
    const c = findCol(sort)
    const sortable = cols.filter((x) => x.sortable && VIEW_KEY_RE.test(x.key))
    if (!c || !c.sortable || !VIEW_KEY_RE.test(c.key)) {
      return { ok: false, error: `“${plain(sort)}” is not a column panel ${n} (${p.code}) can sort by. ${sortable.length ? `It sorts by: ${listCols(sortable)}.` : 'It has no column I can sort by.'}` }
    }
    const dir = direction == null ? 'desc' : direction
    if (!SORT_DIRS.includes(dir)) return { ok: false, error: 'Sort up (asc) or down (desc).' }
    view.sort = { key: c.key, dir }
    said.push(`sorted by ${c.label || c.key} ${dir === 'asc' ? 'low to high' : 'high to low'}`)
  }
  const hidden = new Set(cur.cols?.hidden || [])
  const hideable = cols.filter((x) => x.hideable && VIEW_KEY_RE.test(x.store || x.key))
  const names = { hid: [], showed: [] }
  for (const [list, add, word] of [[hides, true, 'hid'], [shows, false, 'showed']]) {
    for (const k of list) {
      const c = findCol(k)
      const store = c ? (c.store || c.key) : null
      if (!c || !c.hideable || !VIEW_KEY_RE.test(store)) {
        return { ok: false, error: `“${plain(k)}” is not a column panel ${n} (${p.code}) can ${add ? 'hide' : 'show'}. ${hideable.length ? `Its columns: ${listCols(hideable)}.` : 'It has no column I can hide or show.'}` }
      }
      if (add) hidden.add(store)
      else hidden.delete(store)
      names[word].push(c.label || c.key)
    }
  }
  if (hides.length || shows.length) {
    view.cols = { hidden: [...hidden] }
    if (names.hid.length) said.push(`hid ${names.hid.join(', ')}`)
    if (names.showed.length) said.push(`showed ${names.showed.join(', ')}`)
  }
  const next = setPanelView(layout, p.id, view)
  return { ok: true, layout: next, line: `Panel ${n} (${p.code}): ${said.join('; ')}` }
}

/** The host frame the Agent's `terminalBoard` kind reads (agent/capabilities/terminalBoard.js). */
export function buildTerminalPageHost({ read, save, setGroupSym, location, navigate }) {
  const now = () => {
    const v = read() || {}
    const layout = v.layout ? normalizeLayout(v.layout) : null
    return { layout, syms: v.syms || {}, writable: v.writable === true, auth: v.auth || null,
      // AUDIT #3108 (b): the columns each on-screen panel's table declares (TerminalShell's per-panel registry)
      columnsOf: typeof v.columnsOf === 'function' ? v.columnsOf : null }
  }
  return {
    surface: TERMINAL_SURFACE,
    location: typeof location === 'function' ? location : () => '/terminal',
    ...(navigate ? { navigate } : {}),
    terminalBoard: {
      /** null while the board has not loaded */
      snapshot() {
        const live = now()
        const { layout, syms, writable } = live
        if (!layout) return null
        const snap = boardSnapshot(layout, syms)
        // AUDIT #3108 (b): each panel's declared table columns (what setPanelView may name), when it draws one
        const panels = snap.panels.map((p) => {
          const c = liveColumns(live, layout.panels[p.panel - 1])
          return Array.isArray(c) && c.length ? { ...p, columns: c.map((x) => ({ key: x.key, label: x.label || x.key, sortable: !!x.sortable, hideable: !!x.hideable })) } : p
        })
        return { ...snap, panels, serial: serializeLayout(layout), groups: compatSyms(syms), writable, shapes: boardShapes() }
      },
      // the pure planners over a STATE (a serial + groups), so several steps of one plan stack
      planner: {
        command: (serial, groups, text, panel) => {
          const { layout, syms, auth } = now()
          const base = serial ? normalizeLayout(JSON.parse(serial)) : layout
          if (!base) return { ok: false, error: 'The Terminal board has not loaded yet.' }
          // AUDIT #3108 (a): no panel named on a board of several → ask which, never the focused one in silence
          if (panel == null && base.count > 1) return { ok: false, ask: true, error: askWhichPanel(base, { ...syms, ...groups }, `should ${plain(text) || 'it'} go in`) }
          const at = panel == null ? 0 : panel - 1
          const r = placeCommand(base, { ...syms, ...groups }, text, at, { auth })
          return r.ok ? { ...r, serial: serializeLayout(r.layout), line: `Opened ${r.text} in panel ${at + 1}` } : r
        },
        board: (serial, groups, args) => {
          const { layout, syms, auth } = now()
          const base = serial ? normalizeLayout(JSON.parse(serial)) : layout
          if (!base) return { ok: false, error: 'The Terminal board has not loaded yet.' }
          const r = planBoard(base, { ...syms, ...groups }, args, { auth })
          return r.ok ? { ...r, serial: serializeLayout(r.layout), line: r.lines.join('; ') } : r
        },
        view: (serial, _groups, args) => {
          const { layout } = now()
          const base = serial ? normalizeLayout(JSON.parse(serial)) : layout
          if (!base) return { ok: false, error: 'The Terminal board has not loaded yet.' }
          const r = planView(base, args, { live: now() })
          return r.ok ? { ...r, serial: serializeLayout(r.layout), groups: {} } : r
        },
      },
      /** The ONE write: the stored board and the A-D groups it moved, through the layout hook's own writers. */
      apply(serial, groups = {}) {
        const { writable } = now()
        if (!writable) return false
        let next
        try { next = normalizeLayout(JSON.parse(serial)) } catch { return false }
        // AUDIT #3108 (c): the board is SAVED FIRST, and the /charts groups move only once it took the save: a refused save
        // (loading, or a guarded board: useTerminalLayout `save` → false) leaves the groups and the board as they were.
        const { layout: was, syms: had } = now()
        if (save(next) === false) return false
        const moved = []
        try {
          for (const [ch, s] of Object.entries(groups || {})) {
            if (!COMPAT.includes(ch)) continue
            moved.push(ch)
            setGroupSym(ch, s || null)
          }
        } catch {
          // a group that would not move: put back the groups already moved and the board as it was, so nothing is half done
          for (const ch of moved) { try { setGroupSym(ch, had?.[ch] || null) } catch { /* keep going */ } }
          if (was) { try { save(was) } catch { /* the save door threw: nothing more can be done here */ } }
          return false
        }
        return true
      },
    },
  }
}

const here = () => { try { return window.location.pathname } catch { return null } }

/** TerminalShell's one line: `useTerminalAgentHost({ layout, syms, save, setGroupSym, writable, auth, off, columnsOf })`. */
export function useTerminalAgentHost(values) {
  const app = useAgentApp()
  const [made] = useState(() => {
    if (!app) return null
    let latest = { ...values, app }
    const host = buildTerminalPageHost({
      read: () => latest,
      save: (l) => latest.save?.(l),
      setGroupSym: (c, s) => latest.setGroupSym?.(c, s),
      location: () => here() || '/terminal',
      navigate: (to) => latest.app?.navigate(to),
    })
    return { host, set: (v) => { latest = v } }
  })
  useEffect(() => { made?.set({ ...values, app }) })
  useAgentPageHost(TERMINAL_SURFACE, values?.off ? null : made?.host || null)
  return made?.host || null
}

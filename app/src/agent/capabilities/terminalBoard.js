// ── TERMINAL BOARD capabilities (gap audit N-A1, 2026-11-28): the UCT Terminal board, through the shell's own writers ──
//
//   terminal.board          a QUERY: what the board shows (how many panels, the arrangement, each panel's command and view)
//   terminal.runCommand     a WRITE: open a Terminal code in a panel ("NVDA GEX in panel 2"), placed exactly as a typed
//                           command places it (pages/terminal/terminalAgentHost.placeCommand). Applies with a receipt.
//   terminal.buildBoard     a WRITE: the panel count, the arrangement and codes in panels in one go. Always PROPOSED
//                           (risk confirm): it can rearrange the whole board, so the member approves it first.
//   terminal.setPanelView   a WRITE: one panel's sort and hidden columns (its view slot), or back to its defaults.
//
// Every write is the whole stored board plus the /charts groups (A-D) it moved, handed to the page host's ONE door
// (`host.terminalBoard.apply`: the layout hook's own `save` and `setGroupSym`). Undo hands back the board exactly as it
// was, byte for byte (the serialized layout), and the groups it moved, refused if the member changed the board since.
// ⛔ This module imports nothing from the Terminal: the host carries the board model (it lives in the Terminal chunk),
// so the Agent panel's chunk does not grow by the Terminal's registry. Offered on the Terminal only (surfaces ['terminal']).

import { registerCapability, registerTargetKind, registerContextProvider } from '../capabilities'

const REF = 'terminalBoard'
const SURFACES = ['terminal']
const said = (args) => JSON.stringify(args || {})

function snap(host) {
  const src = host?.terminalBoard
  if (!src) return null
  const s = src.snapshot()
  if (!s) return null
  return { ref: REF, label: 'Terminal board', ...s, planner: src.planner }
}

/** The groups that differ between two `{A..D}` maps (what a write moved). */
function moved(before, after) {
  const out = {}
  for (const k of Object.keys(after || {})) if ((after[k] || null) !== (before?.[k] || null)) out[k] = after[k] || null
  return out
}

export const terminalBoardKind = {
  name: 'terminalBoard',
  source: 'terminalBoard',
  unavailable: "The Terminal board isn't available here. Open the UCT Terminal to work with its panels.",
  boardScoped: false,
  selfDescribing: true,
  persistsInCommit: true,
  list: (host) => { const s = snap(host); return s ? [s] : [] },
  read: (host, ref) => (ref === REF ? snap(host) : null),
  stateOf: (s) => ({ serial: s.serial, groups: { ...(s.groups || {}) }, said: {} }),
  patch: (before, after) => {
    const g = moved(before.groups, after.groups)
    if (after.serial === before.serial && !Object.keys(g).length) return null
    return { serial: after.serial, groups: g, from: { serial: before.serial, groups: Object.fromEntries(Object.keys(g).map(k => [k, before.groups?.[k] || null])) } }
  },
  async commit(host, ref, patch) {
    const src = host.terminalBoard
    if (!src) throw new Error('the Terminal board is not on this page')
    if (!src.snapshot()?.writable) throw new Error('the Terminal board is read-only right now (it is loading, or your stored board could not be read)')
    const ok = src.apply(patch.serial, patch.groups || {})
    if (!ok) throw new Error('the Terminal did not take the change')
    return {}
  },
  landed: (s, patch) => !!s && s.serial === patch.serial && Object.entries(patch.groups || {}).every(([k, v]) => (s.groups?.[k] || null) === (v || null)),
  undoPatch: (it) => (it.patch?.from ? { serial: it.patch.from.serial, groups: it.patch.from.groups || {}, from: { serial: it.patch.serial, groups: it.patch.groups || {} } } : null),
  fingerprint: (s) => `${s.serial}|${JSON.stringify(s.groups || {})}`,
}

/** One planner step over the state; the result's text is kept for the receipt. */
function step(kind, st, args, env) {
  const p = env?.target?.planner
  if (!p) return { ok: false, error: 'The Terminal board is not on this page.' }
  if (kind === 'command') return p.command(st.serial, st.groups, args.command, args.panel ?? null)
  if (kind === 'board') return p.board(st.serial, st.groups, { count: args.count ?? null, arrangement: args.arrangement ?? null, panels: args.panels ?? null })
  return p.view(st.serial, st.groups, { panel: args.panel ?? null, sort: args.sort ?? null, direction: args.direction ?? null, hide: args.hide ?? null, show: args.show ?? null, reset: args.reset === true })
}
const applyStep = (kind) => (st, args, env) => {
  const r = step(kind, st, args || {}, env)
  if (!r.ok || !r.serial) return st
  if (r.serial === st.serial && !Object.keys(r.groups || {}).length) return st
  return { ...st, serial: r.serial, groups: { ...st.groups, ...(r.groups || {}) }, said: { ...st.said, [said(args)]: r.line || null } }
}
const checkStep = (kind) => (st, args, env) => {
  if (!env?.target?.writable) return 'The Terminal board is read-only right now: it is still loading, or your stored board could not be read.'
  const r = step(kind, st, args || {}, env)
  return r.ok ? null : r.error
}
const describe = (_b, a, args) => a.said?.[said(args)] || null

function boardText(s) {
  const lines = [`The Terminal board shows ${s.count} panel${s.count === 1 ? '' : 's'} (${s.arrangement?.label || 'its default arrangement'}):`]
  for (const p of s.panels || []) {
    const v = p.view?.sort ? `, sorted by ${p.view.sort.key} ${p.view.sort.dir === 'asc' ? 'low to high' : 'high to low'}` : ''
    const h = p.view?.cols?.hidden?.length ? `, hiding ${p.view.cols.hidden.join(', ')}` : ''
    lines.push(`• Panel ${p.panel}: ${p.command || p.code} (${p.label})${p.group ? '' : ', not linked'}${v}${h}`)
  }
  return lines.join('\n')
}

let registered = false
export function registerTerminalBoardCapabilities() {
  if (registered) return
  registered = true
  registerTargetKind(terminalBoardKind)
  registerContextProvider({
    key: 'terminalBoard',
    build: (host, refFor) => {
      const s = snap(host)
      if (!s) return undefined
      return [{
        ref: refFor('terminalBoard', REF), label: 'The UCT Terminal board (open a code in a panel, build a board, sort a panel)',
        count: s.count, arrangement: s.arrangement?.label, focusedPanel: s.focus,
        // AUDIT #3108 (b): a panel whose table declares its columns names them (`key` or `key (Label)`): the only keys
        // terminal.setPanelView takes; a panel with no `columns` draws no table, so it cannot be sorted
        panels: (s.panels || []).map(p => ({ panel: p.panel, command: p.command, ...(p.view ? { view: p.view } : {}),
          ...(p.columns?.length ? { columns: p.columns.map(c => (c.label && c.label !== c.key ? `${c.key} (${c.label})` : c.key)) } : {}) })),
        shapes: (s.shapes || []).map(x => `${x.count}: ${x.arrangements.map(a => a.label).join(' / ')}`),
        ...(s.writable ? {} : { readOnly: true }),
      }]
    },
  })

  registerCapability({
    name: 'terminal.board',
    surfaces: SURFACES,
    target: 'terminalBoard', query: true,
    summary: 'Say what the UCT Terminal board shows now: how many panels, their arrangement, each panel\'s command and how it is sorted. Use it for "what is on my board?", "what\'s in panel 3?".',
    hints: 'target = the ref of the Terminal board entry.',
    args: { type: 'object', properties: {}, required: [], additionalProperties: false },
    answer(s) {
      if (!s) return 'The Terminal board is not available here.'
      return boardText(s)
    },
  })

  registerCapability({
    name: 'terminal.runCommand',
    surfaces: SURFACES,
    target: 'terminalBoard',
    summary: 'Open a Terminal code in one panel of the board, exactly as typing it on the command line does (a ticker and a code, like NVDA GEX, or a market code like MOST). Use it for "put NVDA GEX in panel 2", "show the dark pool prints for AMD here". Undo puts the panel back.',
    hints: 'target = the ref of the Terminal board entry. command = the Terminal command as typed (TICKER CODE ARGS, e.g. "NVDA GEX", "AMD DP", "MOST"); never invent a code. panel = the panel number on the board (1 is top left); null only when the board shows ONE panel (on a board of several, a request that names no panel is asked back, never put in the focused one).',
    args: { type: 'object', properties: { command: { type: 'string' }, panel: { type: ['integer', 'null'] } }, required: ['command', 'panel'], additionalProperties: false },
    check: checkStep('command'),
    apply: applyStep('command'),
    noop: () => 'That panel already shows it',
    describe,
  })

  registerCapability({
    name: 'terminal.buildBoard',
    surfaces: SURFACES,
    target: 'terminalBoard',
    risk: 'confirm',
    summary: 'Build the Terminal board in one go: how many panels it shows (1, 2, 3, 4, 6 or 8), their arrangement, and which command goes in which panel. Use it for "make it a 6-panel board with NVDA GEX and DP beside the chart". Shown for approval first; Undo puts the board back.',
    hints: 'target = the ref of the Terminal board entry. count = 1, 2, 3, 4, 6 or 8, or null to keep it. arrangement = one of that count\'s arrangement names from the entry\'s shapes, or null for its default. '
      + 'panels = [{panel, command}] (panel 1 is top left; command as typed, e.g. "NVDA GP"), or null to keep the panels. The first ticker named follows the board\'s group; a panel given another ticker keeps its own.',
    args: {
      type: 'object',
      properties: {
        count: { type: ['integer', 'null'] }, arrangement: { type: ['string', 'null'] },
        panels: { type: ['array', 'null'], items: { type: 'object', properties: { panel: { type: 'integer' }, command: { type: 'string' } }, required: ['panel', 'command'], additionalProperties: false } },
      },
      required: ['count', 'arrangement', 'panels'], additionalProperties: false,
    },
    check: checkStep('board'),
    apply: applyStep('board'),
    noop: () => 'The board is already like that',
    describe,
  })

  registerCapability({
    name: 'terminal.setPanelView',
    surfaces: SURFACES,
    target: 'terminalBoard',
    summary: 'Change how one panel of the Terminal board shows its table: the column it sorts by, columns hidden or shown, or back to its default sort and columns. Use it for "sort panel 2 by change", "hide the volume column in panel 1". Undo puts the view back.',
    hints: 'target = the ref of the Terminal board entry. panel = the panel number; null only when the board shows ONE panel (otherwise it is asked back). sort = the column key to sort by (as the panel\'s own column names it), or null. direction = asc|desc (null = desc). '
      + 'hide / show = column keys, or null. reset = true to put the panel back to its defaults (then leave the rest null).',
    args: {
      type: 'object',
      properties: {
        panel: { type: ['integer', 'null'] }, sort: { type: ['string', 'null'] }, direction: { type: ['string', 'null'], enum: ['asc', 'desc', null] },
        hide: { type: ['array', 'null'], items: { type: 'string' } }, show: { type: ['array', 'null'], items: { type: 'string' } }, reset: { type: ['boolean', 'null'] },
      },
      required: ['panel', 'sort', 'direction', 'hide', 'show', 'reset'], additionalProperties: false,
    },
    check: checkStep('view'),
    apply: applyStep('view'),
    noop: () => 'That panel is already shown that way',
    describe,
  })
}

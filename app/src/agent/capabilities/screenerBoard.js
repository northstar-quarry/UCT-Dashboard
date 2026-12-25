// ── SCREENER BOARD capabilities (2026-12-23): the boards on /screener, through the page's own writer ──
//
//   screener.board         a QUERY: what the open board shows, and the names of the member's boards
//   screener.openBoard     a WRITE: open one of the member's boards, add a ready-made one, or start a blank one
//   screener.addWidget     a WRITE: one widget on the board (a Results widget may open a named screen), or in a widget's tabs
//   screener.changeWidget  a WRITE: remove, move, resize, trade places, tabs, follow another widget's list, copy
//   screener.arrangeBoard  a WRITE: fill the empty space, or an even grid / columns / rows; the board's name
//   screener.create        opens Create with the member's words: a screen, a column, a widget about a list, a formula
//
// The page carries the planner (pages/screener/workspace/boardAgent.js: each step is one of the boards' own rules), so this file
// imports nothing from the Screener. A write is every board it touched, handed to the ONE door of the boards
// (`host.screenerBoard.take`), which saves it as any change. Undo hands those boards back as they were, keeps what a widget has
// written about itself since (its screen, its timeframe), and is refused once the member has changed one of them.
// ⛔ Deleting a board is the member's own press: it is not offered here.
// Offered only while the page has boards (`ctx.boards`, useAgent): the Screener page before them has none.
import { registerCapability, registerTargetKind, registerContextProvider } from '../capabilities'

const REF = 'screenerBoard'
const LOADING = 'Your boards are still loading, or could not be read.'
const said = (args) => JSON.stringify(args || {})
const snap = (host) => {
  const src = host?.screenerBoard
  const now = src?.snapshot() || null
  return now && { ref: REF, label: 'Screener board', ...now, src }
}

export const screenerBoardKind = {
  name: REF,
  source: REF,
  unavailable: "The Screener's boards aren't available here. Open the Screener to work with them.",
  boardScoped: false,
  selfDescribing: true,
  persistsInCommit: true,
  list: (host) => { const s = snap(host); return s ? [s] : [] },
  read: (host, ref) => (ref === REF ? snap(host) : null),
  stateOf: (s) => ({ plan: s.src.nothing(), create: null, said: {} }),
  patch(before, after) {
    if (after.create) return { create: after.create }
    const { open, was, moved } = after.plan, set = { ...after.plan.set, ...after.plan.full }
    if (open === before.plan.open && !Object.keys(set).length) return null
    return { open, set, moved, back: { open: before.plan.open, set: was, moved: Object.fromEntries(Object.entries(moved).map(([to, from]) => [from, to])) } }
  },
  async commit(host, ref, patch) {
    const src = host.screenerBoard
    if (!src) throw new Error('the boards are not on this page')
    if (patch.create ? !src.create?.(patch.create) : !src.take(patch)) throw new Error('the Screener did not take the change')
    return {}
  },
  landed: (s, patch) => !!s && (!!patch.create || s.src.landed(patch)),
  undoPatch: ({ patch }) => (patch?.back ? { ...patch.back, back: { open: patch.open, set: patch.set, moved: patch.moved } } : null),
  // What "Do it" is held to: the boards as they would be, less what differs each time that is worked out (the ids of what is
  // new) and what a widget writes about itself meanwhile (its options, but for the screen a new list opens on).
  approvalPatch(patch) {
    if (!patch?.set) return patch
    const had = new Set(Object.values(patch.back.set).filter(Boolean).flatMap((b) => [b.id, ...b.widgets.flatMap((w) => [w.id, ...(w.wtabs || []).map((t) => t.id)])]))
    const name = (id) => (had.has(id) ? id : 'new')
    const part = ({ id, opts, wtabs, wtabOrder, ...rest }) => ({ ...rest, id: name(id), ...(had.has(id) ? {} : { screen: opts?.screen ?? null }),
      ...(wtabs ? { wtabs: wtabs.map(part), wtabOrder: wtabOrder?.map(name) } : {}) })
    return { open: name(patch.open), boards: Object.entries(patch.set).map(([id, b]) => [name(id), b && { ...b, id: name(id), widgets: b.widgets.map(part) }]) }
  },
  fingerprint: (s) => s.print,
  // Undo is about the boards it touched (or which one was open): a change on another does not stand in its way.
  fingerprintFor: (_host, s, item) => { const ids = Object.keys(item.patch?.set || {}); return ids.length ? s.src.printOf(ids) : s.open },
}

const applyStep = (kind) => (st, args, env) => {
  const r = env?.target?.src?.step(kind, st.plan, args || {})
  return r?.ok && r.plan !== st.plan ? { ...st, plan: r.plan, said: { ...st.said, [said(args)]: r.line } } : st
}
const checkStep = (kind) => (st, args, env) => {
  const s = env?.target
  if (!s) return screenerBoardKind.unavailable
  if (!s.writable) return `${LOADING} Nothing can be changed right now.`
  if (st.create) return 'Create opens by itself. Ask for the rest once that is done.'
  // (a screen opened AFTER a board step waits for it: screener.openSaved `deferredAfter`. The other way about, Undo could not
  // tell which list to put back)
  if (env.peer?.('screenerPage') && (kind === 'open' || TAKES_A_LIST.has(args?.change))) return 'Do that in two steps: the change to the board first, then the screen to open on it.'
  const r = s.src.step(kind, st.plan, args || {})
  return r.ok ? null : r.error
}
const TAKES_A_LIST = new Set(['remove', 'into tabs', 'out of tabs'])
const describe = (_b, a, args) => a.said?.[said(args)] || null
const place = (w) => [w.place, w.link && `linked ${w.link}`, w.tabs && `with tabs: ${w.tabs.join(', ')}`].filter(Boolean).join(', ')

function boardText(s) {
  const n = s.widgets.length
  const lines = [n ? `“${s.name}” has ${n} widget${n === 1 ? '' : 's'}:` : `“${s.name}” is empty.`]
  for (const w of s.widgets) lines.push(`${w.n}. ${w.widget}${w.shows ? `: ${w.shows}` : ''}${place(w) ? ` (${place(w)})` : ''}`)
  if (s.boards.length > 1) lines.push(`Your boards: ${s.boards.join(', ')}.`)
  return lines.join('\n')
}
let registered = false
export function registerScreenerBoardCapabilities() {
  if (registered) return
  registered = true
  registerTargetKind(screenerBoardKind)
  registerContextProvider({
    key: REF,
    compact: ([s]) => [{ ...s, canAdd: 'ask screener.board', notHere: undefined, wider: undefined }],
    build: (host, refFor) => {
      const s = snap(host)
      if (!s) return undefined
      return [{
        ref: refFor('screenerBoard', REF), label: 'The Screener board (the widgets on it, the member\'s other boards, the ready-made ones)',
        board: s.name, widgets: s.widgets, ...(s.widgets.some((w) => w.widget === 'Results') ? { anotherScreenInTheListThatIsThere: 'screener.openSaved' } : {}), myBoards: s.boards, readyMade: s.ready, canAdd: s.canAdd, notHere: s.notHere,
        ...(s.phone ? { phone: 'one widget at a time, in this order: left / right move it one place, top / bottom to the first / last. Pressing a stock opens its chart and news', onAComputerOrTablet: s.wider } : {}), ...(s.writable ? {} : { readOnly: true }),
      }]
    },
  })

  const ALREADY = 'It is already like that'
  const common = { surfaces: ['screener'], available: (ctx) => ctx.surface === 'screener' && ctx.boards === true, target: REF }
  const entry = 'target = the ref of the Screener board entry. '
  const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

  registerCapability({
    ...common,
    name: 'screener.board', query: true,
    summary: 'Say what the open Screener board shows: its widgets, where each one is and what it follows, and the names of the member\'s boards. Use it for "what is on my board?", "which boards do I have?".',
    hints: entry,
    args: obj({}),
    answer: (s) => (!s ? screenerBoardKind.unavailable : s.writable ? boardText(s) : LOADING),
  })

  registerCapability({
    ...common,
    name: 'screener.openBoard',
    summary: 'Open a board on the Screener: one of the member\'s own, a copy of a ready-made one, or a new blank one. Use it for "open my Swing board", "give me the two screens board", "start a new board called Earnings".',
    hints: `${entry}board = a name from myBoards or readyMade, or the name for a new blank board. start = mine, ready or blank; null looks among the member's own first, then the ready-made ones. A whole setup they describe = start blank, then one screener.addWidget for each widget: the board they have stays as it is. "Open Swing and put Breakouts on it" = this, then screener.openSaved: it goes to that board's list.`,
    args: obj({ board: { type: 'string' }, start: { type: ['string', 'null'], enum: ['mine', 'ready', 'blank', null] } }),
    check: checkStep('open'), apply: applyStep('open'), describe,
    noop: () => 'That board is already open',
  })

  registerCapability({
    ...common,
    name: 'screener.addWidget',
    summary: 'Add ONE NEW widget to the open Screener board: a chart, ANOTHER Results list (on a named screen if one is given), a breakdown, news, a watchlist, and so on. One op for each widget. NOT for "put Breakouts on my list" or "open Swing and put Breakouts on it": the list is there already, so that is screener.openSaved.',
    hints: `${entry}widget = a name from canAdd. screen = the name of a saved or UCT screen, only with Results ("another list with Breakouts on it"), else null. follow = the number of the widget whose list and chart it should share; 0 = on its own; null = the list in use (almost always). `
      + 'tab_of = the number of a widget to put it in the tabs of, else null. UCT finds its place and makes room: change it afterwards only when they name a side of the board. A widget they name that is in notHere cannot be added at all, one in onAComputerOrTablet not on a phone: say so, never add another in its place. A widget about particular fields or rules ("RS by sector") is screener.create.',
    args: obj({ widget: { type: 'string' }, screen: { type: ['string', 'null'] }, follow: { type: ['integer', 'null'] }, tab_of: { type: ['integer', 'null'] } }),
    check: checkStep('add'), apply: applyStep('add'), describe,
    noop: () => 'Nothing was added',
  })

  registerCapability({
    ...common,
    name: 'screener.changeWidget',
    summary: 'Change ONE widget of the open Screener board: remove it, move it to a side, make it wider or taller, trade places with another, put it in another\'s tabs, make it follow another widget\'s list, or copy it.',
    hints: `${entry}widget = its number in widgets; numbers stay the same through a whole plan, and added widgets take the next ones. change = what to do. other = the number of the second widget for swap, "into tabs" and follow, else null. `
      + 'remove = only a widget they asked to lose, never to make room or to tidy. To fill a side of the board = left or right, then taller. If several widgets could be meant, ask. Which screen the list in use shows is screener.openSaved, not this; a copy of a list on another screen is screener.addWidget.',
    coerce: { change: { delete: 'remove', close: 'remove', duplicate: 'copy', up: 'top', down: 'bottom', 'move left': 'left', 'move right': 'right', bigger: 'wider', larger: 'wider', smaller: 'narrower', 'swap with': 'swap', tabs: 'into tabs', untab: 'out of tabs', link: 'follow', unlink: 'alone' } },
    args: obj({ widget: { type: 'integer' }, change: { type: 'string', enum: ['remove', 'left', 'right', 'top', 'bottom', 'wider', 'narrower', 'taller', 'shorter', 'swap', 'into tabs', 'out of tabs', 'follow', 'alone', 'copy'] }, other: { type: ['integer', 'null'] } }),
    check: checkStep('change'), apply: applyStep('change'), describe,
    noop: () => ALREADY,
  })

  registerCapability({
    ...common,
    name: 'screener.arrangeBoard',
    summary: 'Arrange the whole open Screener board, or rename it: fill the empty space, or show its widgets as an even grid, as columns or as rows. Use it for "clean this up", "it is cluttered", "fill the screen", "call this board Core".',
    hints: `${entry}how = fill, grid, columns or rows, or null to leave them; to tidy or clean up is grid, as the only step: every widget stays. name = the board's new name, or null to keep it. No action deletes a board: say it is in the menu of the board's tab.`,
    args: obj({ how: { type: ['string', 'null'], enum: ['fill', 'grid', 'columns', 'rows', null] }, name: { type: ['string', 'null'] } }),
    check: (st, args, env) => (args.how || args.name ? checkStep('arrange')(st, args, env) : 'Say how to arrange the board, or its new name.'),
    apply: applyStep('arrange'), describe,
    noop: () => ALREADY,
  })

  registerCapability({
    ...common,
    name: 'screener.create',
    undo: 'none',
    deferred: true,                  // it opens a window over the board, so the board's own steps are done first
    summary: 'Open Create on the Screener with the member\'s own words: it reads them into a plan for a new or changed screen, columns, a widget about a list or a formula, and puts it on the board when they agree.',
    hints: `${entry}words = what they asked for, in their words, whole. Use it when they want something MADE on the board ("make me a screen of…", "add a column for…", "a chart of RS by sector"), and for every new screen on RS, a UCT rating or a theme, which screener.run cannot use. A question about stocks that wants an answer here is not this. It asks for itself what is unclear, so do not ask first. A widget that is in canAdd is screener.addWidget, never this; so is a list on a screen that is there by its name (savedScreens, UCT's own): widget Results, screen = that name. Once in a plan; it opens after the other steps.`,
    args: obj({ words: { type: 'string' } }),
    check: (st, { words }, env) => (!env?.target?.canCreate ? 'Create is not available on your account right now.' : !String(words || '').trim() ? 'Say what to make.'
      : Object.keys(st.plan.set).length || st.plan.open !== env.target.open ? 'Create opens by itself. Ask for it once the board is the way you want it.' : null),
    apply: (st, { words }) => ({ ...st, create: String(words).trim().slice(0, 600) }),
    describe: (_b, a) => (a.create ? 'Opened Create with your words' : null),
    noop: () => 'Nothing to make',
  })
}

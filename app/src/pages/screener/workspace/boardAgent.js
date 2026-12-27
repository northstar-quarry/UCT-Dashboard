// The Screener's boards as UCT Agent reads and changes them; its half is agent/capabilities/screenerBoard.js, and the page loads
// this one only for a member who has the Agent (AgentBridge.jsx). Every step is one of the boards' own rules (boardModel.js)
// worked out on a plan and nothing else:
//   { open, set, was, moved, order }   the board that would be in front; each board that would be different, and what it is now;
//                                      where a widget came from when it went into or out of tabs; what each widget is called by
// So the steps of one request stack, the page takes them as one change, and Undo hands back what was there.
import { tileWidgets } from '../../charts/placement/arrange'
import { GROUP_NAME, NOT_LINKED, linkGroups } from '../../charts/colorGroups'
import { addWidgetTab, sanitizeWidgetTabs } from '../../charts/widgetTabs'
import {
  COLS, MAX_BOARDS, MAX_TABS, MAX_WIDGETS, ROWS, acceptBoxes, addBoard, addPresetBoard, addWidget, currentBoard, dropWidget, inOrder,
  moveInColumn, pickBoard, removeWidget, renameBoard, replaceWidget, roomFor, roomInColumn, shapeOf, tabInto, tidyBoard, untab,
} from './boardModel'
import { OPTION_PRESETS, presetsFor } from './presets'
import { GROUPS, HEAT, MENU_TYPES, NOT_ON_MENU, NUMBERS, PLOT, RESULTS, SPREAD, isOptionType, typeMeta, typeName, typesFor } from './widgetTypes'

export const CHANGES = Object.freeze(['remove', 'left', 'right', 'top', 'bottom', 'wider', 'narrower', 'taller', 'shorter', 'swap', 'into tabs', 'out of tabs', 'follow', 'alone', 'copy'])
export const ARRANGE = Object.freeze(['fill', 'grid', 'columns', 'rows'])
const NEEDS_OTHER = { swap: 'trade places with', 'into tabs': 'go in the tabs of', follow: 'follow' }
const PHONE_CHANGES = ['remove', 'left', 'right', 'top', 'bottom', 'swap', 'copy']
const NO_COLOR = 'Every color is in use on this board, so a list cannot have one of its own.'
const NO_ROOM = 'There is no room left on this board for that widget. Close or shrink one first.'
const FULL = `This board is full: ${MAX_WIDGETS} widgets is the most. Remove one first.`
const ONE_BY_ONE = 'A phone shows the widgets of a board one at a time, so there is nothing to arrange. They can be moved left or right, or to the first or last place, traded, copied or removed.'

const plain = s => String(s ?? '').toLowerCase().replace(/[“”"'`‘’]/g, '').replace(/[^\p{L}\p{N}%+&.-]+/gu, ' ').trim()
const list = (xs, most = 12) => (xs.length > most ? `${xs.slice(0, most).join(', ')} and ${xs.length - most} more` : xs.join(', '))
/** What a person's words mean among `all`: { hit }, { many } or {}. The whole name first (the first of `namesOf` before the others
 *  it goes by), then one name that holds the words. */
export function named(all, words, namesOf) {
  const said = plain(words).replace(/^(?:my|the|a|an) /, '').replace(/ (?:widget|board)s?$/, '')
  if (!said) return {}
  const names = all.map(x => [x, namesOf(x).filter(Boolean).map(plain)])
  const is = n => n === said || n === plain(words) || n === said.replace(/s$/, '') || n === `${said}s`
  const same = names.filter(([, ns]) => ns.some(is)), first = same.filter(([, ns]) => is(ns[0]))
  if (first.length === 1) return { hit: first[0][0] }
  if (same.length) return same.length === 1 ? { hit: same[0][0] } : { many: same.map(([x]) => x) }
  const held = names.filter(([, ns]) => ns.some(n => ` ${n} `.includes(` ${said} `)))
  return held.length === 1 ? { hit: held[0][0] } : held.length ? { many: held.map(([x]) => x) } : {}
}

// What the Agent is told it can add: the menu's name, and of a widget that reads a list, that it does ("add fundamentals" became a
// Numbers widget without it).
const OF_A_LIST = new Set([NUMBERS, GROUPS, SPREAD, PLOT, HEAT])
export const offerName = t => `${typeMeta(t).label}${OF_A_LIST.has(t) ? ' (of a whole list)' : ''}`

/** Where a widget is, in words: "top right", "left", "the whole board". */
export function placeOf({ x, y, w, h }) {
  if (w === COLS && h === ROWS) return 'the whole board'
  const third = (from, size, all) => { const mid = (from + size / 2) / all; return mid < 0.4 ? 0 : mid > 0.6 ? 2 : 1 }
  const up = h === ROWS ? '' : ['top', '', 'bottom'][third(y, h, ROWS)], across = w === COLS ? '' : ['left', '', 'right'][third(x, w, COLS)]
  if (up && across) return w / COLS > 0.7 ? up : h / ROWS > 0.7 ? across : `${up} ${across}`
  return up || across || 'middle'
}
const linkOf = color => (color === NOT_LINKED ? null : GROUP_NAME[color] || null)

/** The boards as they would be by now. */
const boardsBy = (now, plan) => {
  const had = new Set(now.boards.map(b => b.id))
  return { ...now, boardId: plan.open, boards: [...now.boards.map(b => plan.set[b.id] || b), ...Object.values(plan.set).filter(b => !had.has(b.id))] }
}
// `full`: the boards a plan started from nothing, as they end: with their empty space filled, since nobody has placed anything there.
export const nothingYet = now => ({ open: currentBoard(now).id, set: {}, was: {}, moved: {}, order: {}, full: {} })
const SMALLER = ['narrower', 'shorter']
function filled(plan, kind, args, next, phone) {
  const id = next.boardId, { [id]: had, ...others } = plan.full
  if (kind === 'open' ? args.start !== 'blank' || phone : !had) return plan
  return { ...plan, full: SMALLER.includes(args.change) ? others : { ...others, [id]: currentBoard(tidyBoard(next)) } }
}
// The numbers a member and the Agent call the widgets by: reading order as the board was when the request came, then the added
// ones in turn, so "2" is one widget from the first step of a plan to the last.
const numbersOf = (plan, board) => { const known = plan.order[board.id] || inOrder(board.widgets).map(w => w.id); return [...known, ...board.widgets.map(w => w.id).filter(id => !known.includes(id))] }
function after(now, plan, next, moves = []) {
  const from = boardsBy(now, plan), set = { ...plan.set }, was = { ...plan.was }, order = { ...plan.order }
  const moved = { ...plan.moved, ...Object.fromEntries(moves.map(([a, b]) => [b, plan.moved[a] || a])) }
  for (const b of next.boards) {
    const before = from.boards.find(x => x.id === b.id)
    if (before === b) continue
    set[b.id] = b
    was[b.id] = now.boards.find(x => x.id === b.id) || null
    order[b.id] = numbersOf(plan, before || b)
  }
  return { open: next.boardId, set, was, moved, order, full: plan.full }
}

/** One change worked out on `plan`: { ok, plan, line } or { ok: false, error }. `ctx`: { types, tier, presets, offered (the
 *  types its menu has), screens (the library), color (the list in use's), extraColors, seed }. */
export function step(kind, now, plan, args, ctx) {
  const state = boardsBy(now, plan), board = currentBoard(state), phone = ctx.tier === 'phone'
  const numbers = numbersOf(plan, board)
  const no = error => ({ ok: false, error })
  const yes = (next, line, moves) => ({ ok: true, plan: next === state ? plan : filled(after(now, plan, next, moves), kind, args, next, phone), line })
  const at = n => board.widgets.find(w => w.id === numbers[n - 1]) || null
  const count = board.widgets.length
  const notThere = n => no(count ? `There is no widget ${n} on “${board.name}”. It has ${list(inOrder(board.widgets).map(w => `${numbers.indexOf(w.id) + 1} ${called(w)}`), 16)}.` : `“${board.name}” is empty.`)
  const called = w => (w.type === RESULTS && w.opts?.screen?.name) || typeName(w.type)
  const the = w => `“${called(w)}”`
  const { seed } = ctx // another one for every step, so no two make the same id
  const parts = board.widgets.flatMap(w => [w, ...(w.wtabs || [])]), lists = parts.filter(w => w.type === RESULTS).length
  // A color nothing else on the board has. `but`: a widget whose own color, and its tabs', does not count.
  const freeColor = but => { const used = new Set(parts.filter(x => x !== but && !but?.wtabs?.includes(x)).map(x => x.color)); return linkGroups(ctx.extraColors === true).find(c => !used.has(c)) }
  // Its tabs of the same color go along: they are one thing to look at.
  const colored = (w, color) => replaceWidget(state, w.id, { ...w, color, ...(w.wtabs ? { wtabs: w.wtabs.map(t => (t.color === w.color && !(color === NOT_LINKED && t.type === RESULTS) ? { ...t, color } : t)) } : {}) }, ctx.types)

  if (kind === 'open') {
    const { board: words, start } = args
    if (state.boards.length >= MAX_BOARDS && start === 'blank') return no(`You have ${MAX_BOARDS} boards, which is the most. Delete one first.`)
    if (start === 'blank') { const next = addBoard(state, plain(words) ? words : 'New board', seed); return yes(next, `Made a blank board, “${currentBoard(next).name}”`) }
    const mine = start === 'ready' ? {} : named(state.boards, words, b => [b.name])
    if (mine.many) return no(`More than one of your boards is called something like “${words}”: ${list(mine.many.map(b => b.name))}. Which one?`)
    if (mine.hit) return yes(pickBoard(state, mine.hit.id), `Opened “${mine.hit.name}”`)
    const made = start === 'mine' ? {} : named(ctx.presets, words, p => [p.name, p.id])
    if (made.many) return no(`More than one ready-made board is called something like “${words}”: ${list(made.many.map(p => p.name))}. Which one?`)
    if (!made.hit) return no(`There is no board called “${words}”. Yours: ${list(state.boards.map(b => b.name))}. Ready-made: ${list(ctx.presets.map(p => p.name))}.`)
    if (state.boards.length >= MAX_BOARDS) return no(`You have ${MAX_BOARDS} boards, which is the most. Delete one first.`)
    const next = addPresetBoard(state, made.hit, seed, ctx.types)
    return yes(next, `Added the ready-made board “${currentBoard(next).name}” and opened it`)
  }

  // A widget of `type` put on the board: { next, line } or { error }.
  const put = (type, extra, said) => {
    if (count >= MAX_WIDGETS) return no(FULL)
    const room = phone ? roomInColumn(board.widgets) : roomFor(board.widgets, type, ctx.types)
    const next = room && addWidget(state, type, seed, ctx.types, extra, room)
    if (!next || next === state) return no(phone ? FULL : NO_ROOM)
    const gave = phone ? 0 : room.resize.length
    return yes(next, `${said}${gave ? `; ${gave === 1 ? 'one widget' : `${gave} widgets`} made room for it` : ''}`)
  }

  if (kind === 'add') {
    const goesBy = t => [typeMeta(t).label, typeName(t), offerName(t), t]
    const found = named(ctx.offered, args.widget, goesBy)
    if (found.many) return no(`“${args.widget}” could be ${list(found.many.map(t => typeMeta(t).label))}. Which one?`)
    const wider = phone && !found.hit && named(MENU_TYPES, args.widget, goesBy).hit
    if (wider) return no(`${typeMeta(wider).label} is for a board on a computer or a tablet. On a phone, press a stock to open its chart and news.`)
    if (!found.hit) return no(`There is no widget called “${args.widget}”. There are ${list(ctx.offered.map(t => typeMeta(t).label), 60)}.`)
    const type = found.hit
    let opts = null
    if (args.screen) {
      if (type !== RESULTS) return no(`Only a Results widget opens a screen of its own. ${typeName(type)} reads the list it is linked to.`)
      const screen = named(ctx.screens, args.screen, s => [s.name, ...(s.aliases || [])])
      if (screen.many) return no(`More than one screen is called something like “${args.screen}”: ${list(screen.many.map(s => s.name))}. Which one?`)
      if (!screen.hit) return no(`There is no screen called “${args.screen}”. To make one from words, ask me to create it.`)
      const { id, name, kind: of, spec } = screen.hit
      opts = { spec: spec || { filters: [] }, screen: { id, name, kind: of, spec: spec || { filters: [] } } }
    }
    const beside = args.follow ? at(args.follow) : null, host = args.tab_of ? at(args.tab_of) : null
    if (args.follow && !beside && count) return notThere(args.follow) // (on an empty board there is nothing to follow yet)
    if (args.tab_of && !host) return notThere(args.tab_of)
    const free = freeColor()
    if (type === RESULTS && args.follow === 0 && !free && !phone) return no(NO_COLOR)
    const wanted = phone ? 'A' : beside ? beside.color : args.follow === 0 ? (type === RESULTS ? free : NOT_LINKED) : ctx.color
    const color = !wanted || (type === RESULTS && wanted === NOT_LINKED) ? 'A' : wanted // a list always has a color
    const own = type === RESULTS ? { rows: phone ? 'two' : 'line', nth: lists, ...(opts || {}) } : null
    const what = opts ? `a Results widget on “${opts.screen.name}”` : `${/^[aeiou]/i.test(typeMeta(type).label) ? 'an' : 'a'} ${typeMeta(type).label} widget`
    if (host) {
      if (phone) return no('A phone shows the widgets of a board one at a time, so they have no tabs.')
      if (sanitizeWidgetTabs(host).tabs.length >= MAX_TABS) return no(`${the(host)} has ${MAX_TABS} tabs, which is the most.`)
      const next = replaceWidget(state, host.id, addWidgetTab(host, { type, color, ...(own ? { opts: own } : {}) }), ctx.types)
      return next === state ? no('That tab could not be added.') : yes(next, `Added ${what} in the tabs of ${the(host)}`)
    }
    return put(type, { color, ...(own ? { opts: own } : {}) }, `Added ${what}`)
  }

  if (kind === 'change') {
    const w = at(args.widget), how = args.change
    if (!w) return notThere(args.widget)
    if (phone && !PHONE_CHANGES.includes(how)) return no(ONE_BY_ONE)
    const other = args.other ? at(args.other) : null
    if (NEEDS_OTHER[how] && args.other && !other) return notThere(args.other)
    if (NEEDS_OTHER[how] && (!other || other === w)) return no(`Which widget should ${the(w)} ${NEEDS_OTHER[how]}?`)
    const boxed = (next, line, error, moves) => (next === state ? no(error) : yes(next, line, moves))
    switch (how) {
      case 'remove': return yes(removeWidget(state, w.id), `Removed ${the(w)}`)
      case 'copy': return put(w.type, w, `Added a copy of ${the(w)}`)
      case 'follow': return yes(colored(w, other.color), `${the(w)} now follows ${the(other)}`)
      case 'alone': {
        const list = w.type === RESULTS
        if (list && !parts.some(x => x !== w && !w.wtabs?.includes(x) && x.color === w.color)) return yes(state)
        const free = freeColor(w)
        return list && !free ? no(NO_COLOR) : yes(colored(w, list ? free : NOT_LINKED), `${the(w)} is on its own now`)
      }
      case 'into tabs': {
        const next = tabInto(state, w.id, other.id, seed)
        const come = currentBoard(next).widgets.find(x => x.id === other.id).wtabs?.slice(other.wtabs?.length || 0) || []
        return boxed(next, `Put ${the(w)} in the tabs of ${the(other)}`, `${the(other)} has no room for more tabs.`, [w.id, ...(w.wtabs || []).map(t => `${w.id}:${t.id}`)].slice(0, come.length).map((from, i) => [from, `${other.id}:${come[i].id}`]))
      }
      case 'out of tabs': {
        const { tabs, active } = sanitizeWidgetTabs(w)
        if (!tabs.length) return no(`${the(w)} has no tabs.`)
        const tab = tabs[active - 1] || tabs.at(-1)
        const next = untab(state, w.id, tab.id, seed, ctx.types)
        return boxed(next, `Gave the ${typeName(tab.type)} tab a place of its own`, NO_ROOM, [[`${w.id}:${tab.id}`, currentBoard(next).widgets.at(-1).id]])
      }
      case 'swap': {
        const next = traded(state, board, w, other, ctx.types)
        return next ? yes(next, `${the(w)} and ${the(other)} traded places`) : no(`${the(w)} and ${the(other)} cannot trade places: one of them would be too small.`)
      }
      case 'left': case 'right': case 'top': case 'bottom': {
        const upDown = how === 'top' || how === 'bottom'
        const next = !phone ? toEdge(state, w, how, ctx.types) : moveInColumn(state, w.id, (how === 'left' || how === 'top' ? -1 : 1) * (upDown ? count : 1))
        if (!next) return no(`${the(w)} cannot go ${upDown ? `to the ${how}` : `to the ${how} side`}: the widgets there have no room to give.`)
        return yes(next, `Moved ${the(w)} ${phone ? (upDown ? `to the ${how === 'top' ? 'first' : 'last'} place` : `one place to the ${how}`) : upDown ? `to the ${how}` : `to the ${how} side`}`)
      }
      case 'wider': case 'narrower': case 'taller': case 'shorter':
        return boxed(sized(state, board, w, how, ctx.types), `Made ${the(w)} ${how}`, `${the(w)} cannot be ${how}: nothing beside it has room to give or take.`)
      default: return no('That is not something I can do to a widget.')
    }
  }

  // kind === 'arrange': the whole board, or its name
  let next = state
  const said = []
  if (args.how) {
    if (phone) return no(ONE_BY_ONE)
    if (!count) return no(`“${board.name}” is empty.`)
    const boxes = args.how === 'fill' ? null : tileWidgets(board.widgets, board.widgets.map(w => w.id), args.how, COLS, ROWS)
    const moved = boxes ? acceptBoxes(state, board.widgets.map(w => ({ id: w.id, ...boxes[w.id] })), ctx.types) : tidyBoard(state)
    if (boxes && moved === state && board.widgets.some(w => ['x', 'y', 'w', 'h'].some(k => boxes[w.id][k] !== w[k]))) return no(`There is not room to show ${count} widgets as ${args.how}: one of them would be too small.`)
    if (moved !== state) said.push(args.how === 'fill' ? 'Filled the empty space' : `Arranged the board as ${args.how === 'grid' ? 'a grid' : args.how}`)
    next = moved
  }
  if (args.name) {
    const renamed = renameBoard(next, board.id, args.name)
    if (renamed !== next) said.push(`Named the board “${currentBoard(renamed).name}”`)
    next = renamed
  }
  return yes(next, said.join('. '))
}

const withBoxes = (state, board, boxes, types) => acceptBoxes(state, board.widgets.map(w => ({ id: w.id, ...(boxes[w.id] || { x: w.x, y: w.y, w: w.w, h: w.h }) })), types)
// Side by side (or one above the other) they trade sides, each as wide (as tall) as it was; otherwise each takes the other's place.
function traded(state, board, a, b, types) {
  const [l, r] = a.x < b.x ? [a, b] : [b, a], [t, u] = a.y < b.y ? [a, b] : [b, a], box = w => ({ x: w.x, y: w.y, w: w.w, h: w.h })
  const tries = [
    ...(a.y === b.y && a.h === b.h && l.x + l.w === r.x ? [{ [r.id]: { ...box(r), x: l.x }, [l.id]: { ...box(l), x: l.x + r.w } }] : []),
    ...(a.x === b.x && a.w === b.w && t.y + t.h === u.y ? [{ [u.id]: { ...box(u), y: t.y }, [t.id]: { ...box(t), y: t.y + u.h } }] : []),
    { [a.id]: box(b), [b.id]: box(a) },
  ]
  for (const boxes of tries) { const next = withBoxes(state, board, boxes, types); if (next !== state) return next }
  return null
}
// Against that side of the board, dropped there as a drag would: the others make room. Null: they cannot.
function toEdge(state, w, side, types) {
  const across = side === 'left' || side === 'right'
  const [p, s, all] = across ? ['x', 'w', COLS] : ['y', 'h', ROWS]
  const to = side === 'left' || side === 'top' ? 0 : all - w[s]
  if (w[p] === to) return state
  const next = dropWidget(state, w.id, { x: w.x, y: w.y, w: w.w, h: w.h, [p]: to }, types)
  return next === state ? null : next
}
// A quarter more or less: one of its edges moves, and the whole line it is part of with it, so what is on the other side of that
// line gives or takes the space and a board without gaps stays one. The largest step up to a quarter that the board takes.
function sized(state, board, w, how, types) {
  const across = how === 'wider' || how === 'narrower', grow = how === 'wider' || how === 'taller'
  const [p, s, q, t, all] = across ? ['x', 'w', 'y', 'h', COLS] : ['y', 'h', 'x', 'w', ROWS]
  const end = o => o[p] + o[s], meet = (a, b) => a[q] < b[q] + b[t] && b[q] < a[q] + a[t]
  for (let by = Math.max(1, Math.round(w[s] / 4)); by >= 1; by--) {
    for (const far of [true, false]) {
      const line = far ? end(w) : w[p], to = line + (far === grow ? by : -by)
      if (line === 0 || line === all) continue
      const on = new Set([w])
      for (let n = 0; n !== on.size;) { n = on.size; for (const o of board.widgets) if ((o[p] === line || end(o) === line) && [...on].some(x => meet(x, o))) on.add(o) }
      const boxes = Object.fromEntries([...on].map(o => [o.id, { x: o.x, y: o.y, w: o.w, h: o.h, ...(end(o) === line ? { [s]: to - o[p] } : { [p]: to, [s]: end(o) - to }) }]))
      const next = withBoxes(state, board, boxes, types)
      if (next !== state) return next
    }
  }
  return state
}

/** What the page shows, for the Agent: { name, widgets: [{ n, widget, shows, inUse, place, link, tabs }], boards, ready, canAdd, notHere, wider, phone }. */
export function read(now, ctx) {
  const board = currentBoard(now), phone = ctx.tier === 'phone'
  return {
    name: board.name, phone, most: MAX_WIDGETS,
    widgets: inOrder(board.widgets).map((w, i) => {
      const { tabs } = sanitizeWidgetTabs(w), shows = ctx.showing?.(w) || (w.type === RESULTS ? w.opts?.screen?.name : null)
      return { n: i + 1, widget: typeName(w.type), ...(shows ? { shows } : {}), ...(ctx.inUse && String(ctx.inUse).split(':')[0] === w.id ? { inUse: true } : {}), ...(phone ? {} : { place: placeOf(w), link: linkOf(w.color) }), ...(tabs.length ? { tabs: tabs.map(t => typeName(t.type)) } : {}) }
    }),
    boards: now.boards.map(b => b.name), ready: ctx.presets.map(p => p.name), canAdd: ctx.offered.map(offerName),
    notHere: NOT_ON_MENU.map(offerName), ...(phone ? { wider: MENU_TYPES.filter(t => !ctx.offered.includes(t)).map(offerName) } : {}),
  }
}
/** The boards a change is about, as text: what is on each, where, and its name. What a widget keeps for itself is not in it. */
export const printOf = (boards, ids) => JSON.stringify(ids.map(id => {
  const b = boards.find(x => x.id === id)
  return b ? [id, b.name, b.widgets.map(w => [w.id, shapeOf(w), w.x, w.y, w.w, w.h])] : [id]
}))

// (the board to go back to may be gone by the time of an Undo: the one that is open stays open)
const landed = (now, { open, set }) => (now.boardId === open || !now.boards.some(b => b.id === open)) && Object.entries(set).every(([id, b]) => printOf(now.boards, [id]) === printOf(b ? [b] : [], [id]))

/** What the page hands the Agent's host. `live()`: { now (the boards as they are this moment), tier, writable, canCreate, screens,
 *  color, inUse, extraColors, options (the page has the widgets about options), showing(widget), take(patch), create(words) }. */
export default function boardForAgent(live) {
  let steps = 0
  const about = v => ({ ...v, types: typesFor(v.tier), presets: [...presetsFor(v.tier), ...(v.options ? OPTION_PRESETS : [])], offered: v.tier === 'phone' ? Object.keys(typesFor(v.tier)) : v.options ? MENU_TYPES : MENU_TYPES.filter(t => !isOptionType(t)) })
  return {
    snapshot() {
      const v = live(), { now } = v
      return { ...read(now, about(v)), open: now.boardId, print: `${now.boardId} ${printOf(now.boards, now.boards.map(b => b.id))}`, writable: v.writable, canCreate: v.canCreate }
    },
    nothing: () => nothingYet(live().now),
    step(kind, plan, args) { const v = live(); steps += 1; return step(kind, v.now, plan, args, { ...about(v), seed: `${Date.now().toString(36)}${(steps % 1296).toString(36)}` }) },
    printOf: ids => printOf(live().now.boards, ids),
    landed: patch => landed(live().now, patch),
    take: patch => live().take(patch),
    create: words => live().create(words),
  }
}

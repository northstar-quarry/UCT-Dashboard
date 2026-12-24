// One widget's own look: the fine settings in its settings window. ONE table says what each setting is called,
// which kinds of widget it applies to, what it can be and what it is when the member has not chosen. The settings
// window draws its rows from this table and the widget reads its look through `lookOf`, so a row and what it
// changes cannot disagree. Values live in the widget's flat `opts` bag (boardModel.setWidget) under these keys, so
// they are saved, undone, duplicated and carried between devices with the widget. Only settings that change
// something are here: a switch that does nothing is worse than no switch.
const tick = (key, group, name, hint, on, def = true) => Object.freeze({ key, group, name, hint, kind: 'tick', def, on })
const choice = (key, group, name, hint, options, on) => Object.freeze({ key, group, name, hint, kind: 'choice', def: options[0][0], options: Object.freeze(options), on })

/** Every kind of thing a board widget can be: the engine's views, a bar payload drawn its own way (`columns`, the
 *  calendar `months`: their rows are days in order, so they take no order or row count), and a piece of the
 *  Journal (`part`). */
export const KINDS = Object.freeze(['number', 'compare', 'progress', 'bar', 'columns', 'months', 'line', 'scatter', 'heat', 'table', 'list', 'part'])
/** The kind a widget is drawn as: a table when shown as one, its own drawing of a bar payload, else its view. */
export const kindOf = ({ part = false, table = false, view, look } = {}) => (part ? 'part' : table ? 'table'
  : view === 'bar' && KINDS.includes(look) ? look : KINDS.includes(view) ? view : 'number')
const ENGINE = KINDS.filter(k => k !== 'part')
const ROWS = ['bar', 'table', 'list']

export const LOOK_OPTIONS = Object.freeze([
  // the frame: every widget
  tick('head', 'Frame', 'Show the title', 'Off, the widget is its content alone. Its menu stays in the corner. A phone always shows the title.', KINDS),
  choice('card', 'Frame', 'Card', 'How this widget sits on the board.',
    [['board', 'Same as the board'], ['filled', 'Filled'], ['outlined', 'Outlined'], ['bare', 'No card']], KINDS),
  // figures
  choice('fig', 'Figures', 'Figure size', 'Fit the widget shrinks a long amount to its column.',
    [['auto', 'Fit the widget'], ['s', 'Small'], ['m', 'Medium'], ['l', 'Large']], ['number']),
  choice('align', 'Figures', 'Line up', null, [['left', 'Left'], ['center', 'Centre']], ['number']),
  tick('counts', 'Figures', 'Say what each figure is made from', 'The "from 28 trades" line under a figure.', ['number']),
  // rows: bars, tables, lists
  choice('rows', 'Rows', 'Rows shown', 'The rest are counted under the widget, never dropped silently.',
    [['all', 'All'], ['5', 'First 5'], ['10', 'First 10'], ['20', 'First 20']], ROWS),
  choice('sort', 'Rows', 'Order', 'By the first figure of each row.',
    [['ranked', 'As ranked'], ['high', 'Largest first'], ['low', 'Smallest first'], ['name', 'A to Z']], ROWS),
  choice('dense', 'Rows', 'Row height', null, [['roomy', 'Comfortable'], ['compact', 'Compact']], ['table', 'list']),
  tick('bars', 'Rows', 'Small bar beside each row', null, ['list']),
  // bars
  choice('thick', 'Bars', 'Bar thickness', null, [['regular', 'Regular'], ['thin', 'Thin'], ['thick', 'Thick']], ['bar']),
  choice('tone', 'Bars', 'Bar color', 'One color still grows a loss to the left of the zero line.',
    [['sign', 'Gains and losses'], ['plain', 'One color']], ['bar']),
  // lines
  // Off by default: a dot on every day reads as a toy; the line alone is the Charts board's look.
  tick('dots', 'Line', 'Mark each period', 'Off, a point still shows under the pointer and on the keyboard.', ['line'], false),
  tick('fill', 'Line', 'Fill under the line', 'A single series only.', ['line']),
  tick('dd', 'Line', 'Shade drawdowns', 'On a running total, the gap below its high.', ['line']),
  // every engine widget
  tick('notes', 'Notes', 'Show the notes under it', 'They stay in "What this shows" either way.', ENGINE),
])
export const LOOK_KEYS = Object.freeze(LOOK_OPTIONS.map(o => o.key))
const allowed = o => (o.kind === 'tick' ? [true, false] : o.options.map(x => x[0]))

/** The settings a widget of this kind has, in the window's order. An unknown kind has the frame's only. */
export const optionsFor = kind => LOOK_OPTIONS.filter(o => o.on.includes(KINDS.includes(kind) ? kind : 'part'))

/** The look a widget draws with: every setting of its kind, resolved. Anything stored that is not a known value
 *  (an older client's, a typo) reads as the default. */
export function lookOf(kind, opts) {
  const bag = opts && typeof opts === 'object' ? opts : {}
  const out = {}
  for (const o of optionsFor(kind)) out[o.key] = allowed(o).includes(bag[o.key]) ? bag[o.key] : o.def
  return out
}
/** What to store for a setting: nothing for the default (so Reset and a fresh widget are the same thing). */
export function storedLook(key, value) {
  const o = LOOK_OPTIONS.find(x => x.key === key)
  return o && allowed(o).includes(value) && value !== o.def ? value : undefined
}
/** The patch that puts every look setting back to its default. */
export const RESET_LOOK = Object.freeze(Object.fromEntries(LOOK_KEYS.map(k => [k, undefined])))
/** The groups of a kind's settings, in order: `[[group, [option, ...]], ...]`. */
export function groupsFor(kind) {
  const out = []
  for (const o of optionsFor(kind)) {
    const g = out.find(x => x[0] === o.group)
    if (g) g[1].push(o); else out.push([o.group, [o]])
  }
  return out
}

const num = r => (typeof r?.v1 === 'number' && Number.isFinite(r.v1) ? r.v1 : null)
const ORDERS = {
  // a row with no figure always sinks to the end, whichever way the rest run
  high: (a, b) => (num(a) === null) - (num(b) === null) || num(b) - num(a),
  low: (a, b) => (num(a) === null) - (num(b) === null) || num(a) - num(b),
  name: (a, b) => String(a?.label ?? '').localeCompare(String(b?.label ?? ''), undefined, { numeric: true, sensitivity: 'base' }),
}
/** A payload's rows in the member's order and count. The rows cut are ADDED to `truncated`, so the widget says
 *  "n more not shown": a shorter list is never passed off as the whole. The payload itself is never changed. */
export function shapeRows(payload, look) {
  if (!payload || !Array.isArray(payload.rows) || !look) return payload
  let rows = payload.rows
  if (Object.hasOwn(ORDERS, look.sort)) rows = [...rows].sort(ORDERS[look.sort])   // a stable sort: ties keep the ranked order
  const cap = Number(look.rows)
  let cut = 0
  if (Number.isInteger(cap) && cap > 0 && rows.length > cap) { cut = rows.length - cap; rows = rows.slice(0, cap) }
  if (rows === payload.rows) return payload
  return { ...payload, rows, ...(cut ? { truncated: (Number(payload.truncated) || 0) + cut } : {}) }
}

// app/src/components/chart/builder/editor/jsApi.js
//
// ─── WHAT A UCT JAVASCRIPT INDICATOR CAN CALL, AS ONE LIST (2026-12-27) ─────────────────────────────
//
// The Code tab's editor offers these as the member types `bar.` and `bar.ta.` (`jsCompletions.js`), and a reference
// page can print the same rows. Two sources, neither restated:
//
//   · the HELPERS (`bar.ta.*`, the library parts of `bar`, `bar.trade.*`) are the engine's own table,
//     `engine/jsLane/helperTable.json`, which `jsLaneLibrary.test.js` holds equal to what the runtime attaches;
//   · the BASE of `bar` (prices, drawings, reads) is `BAR_BASE` below. ⛔ It is a list of NAMES the runtime owns:
//     `jsApi.test.js` runs a program that lists `bar`'s own members and holds this table equal to it, both ways, so a
//     member the runtime gains or drops fails that test until this table follows.
//
// A row is `{ name, call, returns, note }`: `call` is the name with its arguments ('' for a plain value).
import { ta as TA_ROWS, bar as BAR_ROWS, tools as TOOL_ROWS } from '../../engine/jsLane/helperTable.json'

/** The base members of `bar`: `[name, arguments or null for a value, returns, note]`. */
const BAR_BASE = Object.freeze([
  ['open', null, 'number', "this bar's open"],
  ['high', null, 'number', "this bar's high"],
  ['low', null, 'number', "this bar's low"],
  ['close', null, 'number', "this bar's close"],
  ['volume', null, 'number', "this bar's volume"],
  ['hl2', null, 'number', '(high + low) / 2'],
  ['hlc3', null, 'number', '(high + low + close) / 3'],
  ['ohlc4', null, 'number', '(open + high + low + close) / 4'],
  ['time', null, 'number', "this bar's start, in milliseconds since 1970 (UTC)"],
  ['index', null, 'number', 'which bar this is: 0 is the oldest bar loaded'],
  ['count', null, 'number', 'how many bars are loaded'],
  ['isFirst', null, 'true | false', 'true on the oldest bar loaded'],
  ['isLast', null, 'true | false', 'true on the newest bar: draw a table or a summary here'],
  ['session', null, '{day, minute, weekday, regular, opens, isNew, halfDay, beforeHoliday, afterHoliday, ismarket, ispremarket, ispostmarket}', "this bar's New York trading session"],
  ['input', null, 'object', 'the settings you declared in inputs, by key: bar.input.length'],
  ['state', null, 'object', 'one object kept from bar to bar, for running values'],
  ['ta', null, 'object', 'the indicator helpers: bar.ta.sma, bar.ta.rsi, ...'],
  ['trade', null, 'object', 'a backtest position: bar.trade.enter, exit, stats, ...'],
  ['set', '(name, value)', 'value', 'name a series so the helpers and bar.past can read its history'],
  ['past', '(source, k = 1)', 'number | null', 'the value of a series k bars ago'],
  ['data', '(id)', 'number | null', 'a UCT data read on this bar; the id must be listed in data'],
  ['use', '(name)', 'number | null', "one of your saved indicators on this bar; list its name in uses: ['My indicator']"],
  ['symbol', "(ticker, src = 'close', tf)", 'number | null', "another symbol's value on this bar; list the ticker in symbols"],
  ['tf', "(code, src = 'close', k = 0)", 'number | null', 'this symbol on the last closed period of a higher timeframe; list the code in timeframes'],
  ['tfTa', '(code, name, src, len, k)', 'number | null', 'a helper computed on a higher timeframe, k closed periods back: bar.tfTa(\'D\', \'atr\', 14)'],
  ['intrabars', "('5', src = 'close', { extended })", 'number[]', "the bars inside this one, oldest first: '1', '5', '15', '30' or '60' minutes, or 'D' in a weekly or monthly bar"],
  ['label', '(id, x, y, text, {color, textColor, style, size})', 'id', 'a text callout at a bar and a price'],
  ['shape', '(id, x, y, kind, {size, height, angle, color, border, offsetX, offsetY})', 'id', 'a circle, square, diamond, triangle, star or heart of so many pixels'],
  ['line', '(id, x1, y1, x2, y2, {color, width, style, extend})', 'id', 'a line between two points'],
  ['box', '(id, x1, y1, x2, y2, {border, bg, width, style, extend, text})', 'id', 'a rectangle between two points'],
  ['table', '(id, position, rows, {bg, border, frame})', 'id', 'a table in a corner of the pane; a cell is a text, a number, or { text, color, bg, span, spark: [values], meter: 0 to 100 }'],
  ['linefill', '(id, line1, line2, {color, wedge})', 'id', 'shading between two lines you drew'],
  ['polyline', '(id, [[x, y], ...], {color, fill, width, closed, curved})', 'id', 'a path through several points'],
  ['remove', '(id)', '', 'delete a drawing by its id'],
  ['alert', '(message)', '', 'an alert on this bar, with your message'],
  ['log', '(...values)', '', 'a note beside this bar, read in “Look inside a bar”; never drawn'],
])

const nameOf = (signature) => String(signature).split('(')[0].trim()
const argsOf = (signature) => { const s = String(signature); const i = s.indexOf('('); return i < 0 ? null : s.slice(i) }
const row = (name, args, returns, note) => Object.freeze({ name, call: args ? `${name}${args}` : '', returns: returns || '', note: note || '' })
const fromTable = (rows) => rows.map(([signature, returns, note]) => row(nameOf(signature), argsOf(signature), returns, note))

/** `bar.ta.*`: every helper, as the engine's table lists it. */
export function taHelpers() { return fromTable(TA_ROWS) }

/** `bar.*`: the base members, then the library parts the engine's table lists. One row per name. */
export function barMembers() {
  const base = BAR_BASE.map(([name, args, returns, note]) => row(name, args, returns, note))
  const seen = new Set(base.map((r) => r.name))
  return [...base, ...fromTable(BAR_ROWS).filter((r) => !seen.has(r.name))]
}

/** The names `BAR_BASE` declares, for the test that holds them equal to the runtime's. */
export const BAR_BASE_NAMES = Object.freeze(BAR_BASE.map(([name]) => name))

/** `bar.trade.*`: the table's one trade row lists its calls apart by " / ", the first spelled `trade.enter(...)`. */
export function tradeCalls() {
  const found = TOOL_ROWS.find(([signature]) => String(signature).startsWith('trade.'))
  if (!found) return []
  const [signature, , note] = found
  return String(signature).split(' / ').map((part) => {
    const call = part.trim().replace(/^trade\./, '')
    return row(nameOf(call), argsOf(call), '', nameOf(call) === 'enter' ? note : '')
  }).filter((r) => /^[A-Za-z_]\w*$/.test(r.name))
}

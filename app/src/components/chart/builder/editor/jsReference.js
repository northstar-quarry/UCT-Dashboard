// app/src/components/chart/builder/editor/jsReference.js
//
// ─── THE REFERENCE A BUILDER READS BESIDE THE CODE (2026-12-27) ─────────────────────────────────────
//
// THE GAP. What a JavaScript indicator can read and call was written down for the UCT Agent only
// (`api/data/script_lane_contract.md`); a member typing a program had the completion popup and nothing to browse.
//
// WHAT THIS IS. The same facts as rows a member can search and insert, in groups:
//   · `bar.` values and functions, `bar.ta.` helpers, `bar.trade.` calls: `jsApi.js`'s rows (the engine's own table and
//     the base list its test holds to the runtime);
//   · the output types and the setting types a program declares, each with a line that can be pasted as written;
//   · UCT's data, read with `bar.data(id)`: every read of the engine's vocabulary (`engine/ast/parse.js`
//     FORMULA_DATA_READS, the two generated lists) that the data registry serves to a script, under the kind of data it is.
//
// ⛔ EVERY NAME HERE IS HELD TO THE RUNTIME BY `jsReference.test.js`: the output types are the sandbox's own list both
// ways, and ONE program made of every `insert` line below runs in the real sandbox and stores every setting. A row the
// runtime would refuse fails that test, so nothing here can teach a member something that does not run.
import { barMembers, taHelpers, tradeCalls } from './jsApi'
import { OUTPUT_TYPES, SETTING_TYPES } from '../authoring/scriptTypes'
import { FORMULA_DATA_READS } from '../../engine/ast/parse.js'
import { checkData } from '../../engine/dataRegistry.js'
import SEARCH_DOC from './jsSearchWords.json'

export { OUTPUT_TYPES, SETTING_TYPES }

/** `[type, the line to declare one, what compute returns for it]`. The key before the colon is only an example. */
const OUTPUTS = Object.freeze([
  ['line', "avg: { type: 'line', label: 'Average', color: '#2962ff' },", 'Return a number for each bar, or null for no value.'],
  ['step', "level: { type: 'step', label: 'Level', color: '#ff9800' },", 'A stepped line. Return a number, or null.'],
  ['area', "zone: { type: 'area', label: 'Area', color: '#26a69a' },", 'A line with the area under it shaded. Return a number, or null.'],
  ['histogram', "hist: { type: 'histogram', label: 'Histogram', color: '#26a69a' },", 'A bar per bar of the chart. Return a number, or null.'],
  ['marker', "signal: { type: 'marker', label: 'Signal', position: 'below', shape: 'triangleUp', color: '#26a69a' },", 'Return true on the bars to mark.'],
  ['value', "reading: { type: 'value', legend: true, label: 'Reading' },", 'A number that is not drawn. With legend: true it is shown beside the name; with header: true it also goes in the chart header when you save.'],
  ['hline', "mid: { type: 'hline', price: 50, color: '#787b86' },", 'A level at a fixed price. Nothing is returned for it.'],
  ['fill', "band: { type: 'fill', between: ['avg', 'close'], color: '#26a69a33' },", 'Shades between two lines. Return a colour, null for no fill, or nothing for its own colour.'],
  ['background', "shade: { type: 'background', color: '#2962ff22' },", 'Shades the whole bar. Return true (or a colour) on the bars to shade.'],
  ['barcolor', "paint: { type: 'barcolor', color: '#2962ff' },", 'Recolours the chart’s candles. Return true (or a colour), or null to leave the candle.'],
  ['candles', "mine: { type: 'candles' },", 'Candles of your own. Return { open, high, low, close }, or null.'],
  ['arrow', "push: { type: 'arrow', colorUp: '#26a69a', colorDown: '#ef5350' },", 'An up arrow where the number is above 0, a down arrow where below.'],
])

/** `[type, the line to declare one, how the program reads it]`. */
const SETTINGS = Object.freeze([
  ['int', "length: { type: 'int', default: 14, min: 1, max: 500, label: 'Length' },", 'A whole number.'],
  ['float', "mult: { type: 'float', default: 2, min: 0, label: 'Multiplier' },", 'A number with decimals.'],
  ['bool', "show: { type: 'bool', default: true, label: 'Show signals' },", 'On or off.'],
  ['color', "tint: { type: 'color', default: '#2962ff', label: 'Colour' },", 'A colour the member picks.'],
  ['choice', "kind: { type: 'choice', options: ['SMA', 'EMA'], default: 'EMA', label: 'Average type' },", 'One of a list. The value is the option’s text.'],
  ['source', "src: { type: 'source', default: 'close', label: 'Source' },", 'Which price to read: close, open, high, low, hl2, hlc3, ohlc4 or volume.'],
  ['symbol', "versus: { type: 'symbol', default: 'SPY', label: 'Compare with' },", 'A ticker. Read it with bar.symbol(bar.input.versus).'],
  ['session', "hours: { type: 'session', default: '0930-1600', label: 'Session' },", 'Trading hours as HHMM-HHMM. Test a bar with bar.inSession(bar.input.hours).'],
  ['date', "start: { type: 'date', default: '2025-01-02', label: 'Start date' },", 'A calendar day, as YYYY-MM-DD: typed, or set by clicking a bar on the chart. Compare it with bar.session.day.'],
  ['price', "level: { type: 'price', label: 'Level' },", 'A price set by clicking the chart. It is null until it is set.'],
  ['text', "caption: { type: 'text', default: '', label: 'Caption' },", 'Words the member types, up to 64 characters.'],
])

/** The types the rows above document, in their order (the test holds them equal to `scriptTypes.js`). */
export const DOCUMENTED = Object.freeze({ outputs: OUTPUTS.map(([type]) => type), settings: SETTINGS.map(([type]) => type) })

/** The words a member searches by that a helper's short name does not hold ("moving average" finds sma and ema):
 *  `jsSearchWords.json`, data beside the helper table it describes. ⛔ Search words only: nothing there is shown, and
 *  the test holds every key to a helper the lane has. */
export const SEARCH_WORDS = Object.freeze({ ...SEARCH_DOC.words })

const declared = (rows, where) => rows.map(([type, insert, note]) => Object.freeze({
  name: type, label: `type: '${type}'`, insert, detail: where, note,
}))
const called = (prefix, rows, words = {}) => rows.map((r) => Object.freeze({
  name: r.name, label: `${prefix}${r.call || r.name}`, insert: `${prefix}${r.call || r.name}`, detail: r.returns, note: r.note,
  ...(words[r.name] ? { words: words[r.name] } : {}),
}))

/** The kinds of data a member looks for, and the vocabulary families each holds. ⛔ A family named nowhere here lands
 *  under "Other UCT data": a read the vocabulary gains is listed the day it lands, never dropped for want of a heading. */
const DATA_KINDS = Object.freeze([
  ['data-company', 'Company financials', 'From company filings, as UCT knew them on each bar.', ['financial', 'earnings', 'dividends', 'splits']],
  ['data-stock', 'UCT’s own values for this stock', 'RS, grades, base structure, valuation and balance sheet ratios, estimates, short interest, options and flow readings, universe membership.', ['uct_screener_symbol', 'uct_universe_symbol']],
  ['data-breadth', 'Market breadth', 'How many stocks are advancing, above their averages, at new highs.', ['uct_breadth', 'breadth_library', 'breadth', 'mi_breadth', 'mi_mcclellan', 'uct_volume_breadth']],
  ['data-mood', 'Positioning, sentiment and volatility', 'Futures positioning, surveys, put/call, volatility measures.', ['mi_positioning', 'mi_sentiment', 'mi_volatility']],
  ['data-economy', 'The economy', 'Rates, inflation, employment and other published series.', ['econ', 'econ_fred', 'fred']],
  ['data-markets', 'Indexes and crypto', 'Index and crypto levels.', ['index', 'crypto']],
])
const OTHER_DATA = Object.freeze(['data-other', 'Other UCT data', 'More series a program can read.'])
const TF_WORDS = Object.freeze({ D: 'daily', W: 'weekly', M: 'monthly' })

/** What a read is, in the fewest words that name it: its words up to the first bracketed aside. */
export function leadWords(words) {
  const text = String(words || '').trim()
  const aside = text.indexOf(' (')
  const lead = aside > 20 ? text.slice(0, aside) : text
  return lead.length > 160 ? `${lead.slice(0, 157).trimEnd()}…` : lead
}

/** The data groups: every vocabulary read the registry serves to a script, once, under its kind. */
export function dataGroups() {
  const byFamily = new Map()
  for (const read of Object.values(FORMULA_DATA_READS)) {
    if (!checkData(read.ticker).served) continue
    if (!byFamily.has(read.family)) byFamily.set(read.family, [])
    byFamily.get(read.family).push(Object.freeze({
      name: read.ticker, label: `bar.data('${read.ticker}')`, insert: `bar.data('${read.ticker}')`, declare: read.ticker,
      detail: `on ${(read.charts || []).map((c) => TF_WORDS[c] || c).join(', ')} charts`, note: leadWords(read.words), words: read.words,
    }))
  }
  const groups = []
  for (const [key, title, about, families] of DATA_KINDS) {
    const rows = families.flatMap((f) => { const r = byFamily.get(f) || []; byFamily.delete(f); return r })
    if (rows.length) groups.push({ key, title, about: `${about} Read with bar.data(id); pressing one also lists it in data: [ ].`, rows })
  }
  const rest = [...byFamily.values()].flat()
  if (rest.length) groups.push({ key: OTHER_DATA[0], title: OTHER_DATA[1], about: `${OTHER_DATA[2]} Read with bar.data(id); pressing one also lists it in data: [ ].`, rows: rest })
  return groups
}

const DATA_LIST = /\bdata\s*:\s*\[([^\]]*)\]/
/**
 * Where to list `id` in a program's `data: [...]`, as one text change `{at, insert}`; null when the program already
 * lists it or declares no `data` list to add it to.
 */
export function declareData(source, id) {
  const text = String(source || '')
  const m = DATA_LIST.exec(text)
  if (!m) return null
  if (m[1].includes(`'${id}'`) || m[1].includes(`"${id}"`)) return null
  const at = m.index + m[0].length - 1
  const held = m[1].trim()
  return { at, insert: !held ? `'${id}'` : held.endsWith(',') ? ` '${id}'` : `, '${id}'` }
}

/** `name` as a JavaScript string in the program's text. */
const jsString = (name) => `'${String(name).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

export const SAVED_GROUP = 'saved'
/**
 * ⭐⭐ (2026-12-29) THE MEMBER'S OWN SAVED INDICATORS, as the group a program's author reads: one that can be used is a
 * row that puts `bar.use('Name')` in the program (and lists the name in `uses`); one that cannot is listed with the
 * check's own sentence, so "why is mine not here" is answered where the member looks. `indicators` is the server's
 * list (`GET /api/user-definitions/uses/usable`: each answer is the check's own, `definition_uses.usable_for_script`).
 */
export function savedGroup(indicators) {
  const list = (Array.isArray(indicators) ? indicators : []).filter((x) => x && typeof x.name === 'string' && x.name)
  const rows = list.map((x) => {
    const read = `bar.use(${jsString(x.name)})`
    // (2026-12-29) which output a bare name reads, and how another one is asked (the server's own list of them)
    const others = (Array.isArray(x.outputs) ? x.outputs : []).filter((k) => typeof k === 'string' && k && k !== x.output)
    const main = typeof x.output === 'string' && x.output && others.length ? `Its ${x.output} output` : 'Its main output'
    const more = others.length
      ? ` Another output (${others.join(', ')}) is read by name: uses: { mine: { indicator: ${jsString(x.name)}, output: ${jsString(others[0])} } }, then bar.use('mine').`
      : ''
    return Object.freeze(x.usable
      ? { id: String(x.def_id), name: x.name, label: read, insert: read, use: x.name, detail: `version ${x.version}`,
          note: `${main} on each bar, as the indicator is when you press Apply.${more}`, words: `${x.name} saved indicator my own formula program` }
      : { id: String(x.def_id), name: x.name, label: x.name, insert: '', disabled: true, detail: '',
          note: String(x.why || 'It cannot be used inside a program.'), words: `${x.name} saved indicator my own` })
  })
  const usable = rows.filter((r) => !r.disabled).length
  return {
    key: SAVED_GROUP, title: 'Your saved indicators', rows,
    about: usable
      ? 'Read one with bar.use(name); pressing one also lists it in uses: [ ]. The program keeps a copy of it as it is when you press Apply.'
      : 'A program can read an indicator you have saved (a formula or a JavaScript one), with bar.use(name). You have none it can use yet.',
  }
}

const USES_LIST = /\buses\s*:\s*\[([^\]]*)\]/
const USES_MAP = /\buses\s*:\s*\{/
const DECLARATION = /\bindicator\s*\(\s*\{/
/**
 * Where to list the saved indicator `name` in a program's `uses`, as one text change `{at, insert}`: at the end of its
 * `uses: [...]` list; as one more entry of its `uses: {...}` map (read by its own name); or, when the program
 * declares none, a new `uses: ['Name'],` line at the top of the declaration. Null when it is already listed, or the
 * text holds no `indicator({` to add it to.
 */
export function declareUse(source, name) {
  const text = String(source || '')
  const lit = jsString(name)
  const list = USES_LIST.exec(text)
  if (list) {
    if (list[1].includes(lit) || list[1].includes(JSON.stringify(String(name)))) return null
    const held = list[1].trim()
    return { at: list.index + list[0].length - 1, insert: !held ? lit : held.endsWith(',') ? ` ${lit}` : `, ${lit}` }
  }
  const map = USES_MAP.exec(text)
  if (map) {
    const at = map.index + map[0].length
    const end = text.indexOf('}', at)
    const body = end < 0 ? text.slice(at) : text.slice(at, end)
    if (body.includes(`${lit}:`) || body.includes(`${lit} :`)) return null
    return { at, insert: ` ${lit}: ${lit},` }
  }
  const open = DECLARATION.exec(text)
  if (!open) return null
  return { at: open.index + open[0].length, insert: `\n  uses: [${lit}],` }
}

/** One JavaScript string or bare word at the start of `text`: `[its value, how many characters it took]`, or null. */
function nameAt(text) {
  const q = text[0]
  if (q === "'" || q === '"') {
    let out = ''
    for (let i = 1; i < text.length; i++) {
      if (text[i] === '\\') { out += text[i + 1] || ''; i++; continue }
      if (text[i] === q) return [out, i + 1]
      out += text[i]
    }
    return null
  }
  const word = /^[A-Za-z_$][\w$]*/.exec(text)
  return word ? [word[0], word[0].length] : null
}
const OWN_NAME = /\bindicator\s*\(\s*\{[^{}]*?\bname\s*:\s*(?=['"])/
/** The name a program's text gives itself (`indicator({ name: '...' })`), or '' when it gives none. */
export function declaredName(source) {
  const text = String(source || '')
  const at = OWN_NAME.exec(text)
  const got = at ? nameAt(text.slice(at.index + at[0].length)) : null
  return got ? got[0].trim() : ''
}

/**
 * (2026-12-29) The names a program's text reads its saved indicators by, in the order it declares them: the entries of
 * `uses: [...]`, or the keys of `uses: {...}` (its own keys only, never those of an entry written as an object). What
 * `bar.use(` can be handed as the text stands; `[]` when it declares none.
 */
export function declaredUses(source) {
  const text = String(source || '')
  const out = []
  const list = USES_LIST.exec(text)
  if (list) {
    let rest = list[1]
    while (rest.length) {
      const got = /^['"]/.test(rest) ? nameAt(rest) : null
      if (got) { if (got[0] && !out.includes(got[0])) out.push(got[0]); rest = rest.slice(got[1]) } else rest = rest.slice(1)
    }
    return out
  }
  const map = USES_MAP.exec(text)
  if (!map) return out
  let depth = 1
  let key = true                 // is the next name a key of the map itself (after its `{` or one of ITS commas)?
  for (let i = map.index + map[0].length; i < text.length && depth > 0; i++) {
    const c = text[i]
    if (c === '{' || c === '[' || c === '(') { depth++; continue }
    if (c === '}' || c === ']' || c === ')') { depth--; continue }
    if (depth === 1 && c === ',') { key = true; continue }
    if (c === ':') { key = false; continue }                 // (a colon inside a value's text never reaches here: `nameAt` takes a string whole)
    const got = /['"A-Za-z_$]/.test(c) ? nameAt(text.slice(i)) : null
    if (!got) continue
    if (key && /^\s*:/.test(text.slice(i + got[1])) && got[0] && !out.includes(got[0])) out.push(got[0])
    i += got[1] - 1
  }
  return out
}

/** The reference, in the order a member meets it: `[{key, title, about, rows: [{name, label, insert, detail, note}]}]`. */
export function referenceGroups() {
  const members = barMembers()
  return [
    { key: 'values', title: 'This bar', about: 'Read on every bar inside compute(bar).', rows: called('bar.', members.filter((r) => !r.call)) },
    { key: 'calls', title: 'History, other symbols, drawings', about: 'Functions on bar.', rows: called('bar.', members.filter((r) => r.call)) },
    { key: 'ta', title: 'Indicator helpers', about: 'bar.ta.: moving averages, oscillators, bands, pivots and more.', rows: called('bar.ta.', taHelpers(), SEARCH_WORDS) },
    { key: 'trade', title: 'Backtest', about: 'bar.trade.: enter, add to, exit and measure a position.', rows: called('bar.trade.', tradeCalls()) },
    { key: 'outputs', title: 'Output types', about: 'What the indicator draws. Each line goes inside outputs: { ... }.', rows: declared(OUTPUTS, 'in outputs') },
    { key: 'settings', title: 'Setting types', about: 'What the member can change. Each line goes inside inputs: { ... }; read it as bar.input.<key>.', rows: declared(SETTINGS, 'in inputs') },
    ...dataGroups(),
  ]
}

/** The groups holding only the rows every word of `query` is found in (name, what is inserted, what it returns, its
 *  note, its search words); a group with none is left out. An empty query is every row. */
export function searchReference(groups, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return groups
  const hit = (r) => { const hay = `${r.label} ${r.insert} ${r.detail} ${r.note} ${r.words || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)) }
  return groups.map((g) => ({ ...g, rows: g.rows.filter(hit) })).filter((g) => g.rows.length)
}

/** A whole program built from every output and setting line above, for the test that runs them in the sandbox. */
export function everyDeclarationProgram() {
  return `indicator({
  name: 'Every declaration', pane: 'own',
  inputs: {
${SETTINGS.map(([, line]) => `    ${line}`).join('\n')}
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
${OUTPUTS.map(([, line]) => `    ${line}`).join('\n')}
  },
  compute(bar) {
    return { avg: bar.close, level: bar.close, zone: bar.close, hist: 1, signal: bar.index % 5 === 0, reading: 1,
      shade: bar.index % 7 === 0, paint: bar.index % 9 === 0, mine: { open: bar.open, high: bar.high, low: bar.low, close: bar.close },
      push: bar.close - bar.open }
  },
})`
}

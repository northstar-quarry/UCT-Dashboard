// ⭐⭐ (2026-12-27) A LOOK INSIDE A JAVASCRIPT INDICATOR'S RUN, for the member who wrote or edited it.
//
// The Code tab runs the program AS TYPED on the chart's bars with the sandbox's `inspect` switch on (`jsRun.js`,
// `prelude.js` __LOG), and reads back, for any one bar:
//   · what every declared output drew there (or why it drew nothing);
//   · the value of every series the program named with `bar.set`;
//   · the lines `bar.log(...)` wrote on that bar.
// A run that STOPS still hands over what it logged and the bar it stopped on, which is usually the answer.
//
// ⛔ WHAT THIS LOOK DOES NOT HAVE, SAID TO THE MEMBER (`unsuppliedOf`): it runs on the chart's own bars. Another
// symbol, a higher timeframe, UCT data and the days inside a bar are fetched by the chart, not by the dock, so here
// they read empty. The look names each one the program uses instead of showing its emptiness as the program's fault.
import { loadSandbox, runScript, ScriptLaneError } from '../../engine/jsLane/jsSandbox.js'
import { CHECK_BARS } from '../authoring/jsScriptAnswer'
import { whyEmpty, emptyWords, valueText } from './barInspection'
import { readError } from '../authoring/handEdit'

/** How many log lines one list shows before "Show all". */
export const LOG_PAGE = 30

const DRAWN_ONLY = Object.freeze({
  hline: 'A level that follows a setting: the same on every bar.',
  fill: 'Shading between two outputs: it has no number of its own.',
})
const YES_NO = new Set(['marker', 'background', 'barcolor'])

/** The reads this look cannot supply that the program uses, as sentences (none: []). */
export function unsuppliedOf(meta, source) {
  const said = []
  const data = Array.isArray(meta && meta.data) ? meta.data : []
  const symbols = Array.isArray(meta && meta.symbols) ? meta.symbols : []
  const timeframes = Array.isArray(meta && meta.timeframes) ? meta.timeframes : []
  if (data.length) said.push(`UCT data (${data.join(', ')})`)
  if (symbols.length) said.push(`other symbols (${symbols.join(', ')})`)
  if (timeframes.length) said.push(`higher timeframes (${timeframes.join(', ')})`)
  if (/\bbar\s*\.\s*intrabars\s*\(/.test(String(source || ''))) said.push('the days inside a bar')
  if (!said.length) return []
  return [`This look runs on the chart’s own bars only. It does not fetch ${said.join(', or ')}, so those read empty here and anything built from them is empty. On the chart they are filled.`]
}

/**
 * Run `source` on the chart's bars and keep everything a member can look at.
 * `{ok: true, bars, outputs: [{key, title, type}], columns, named, logs, logsDropped, notes}` or
 * `{ok: false, error: {message, line}, bars, logs, logsDropped, stoppedAt}`.
 */
export async function lookInside(source, chart, { maxBars = CHECK_BARS } = {}) {
  const bars = (chart && Array.isArray(chart.bars) ? chart.bars : []).slice(-maxBars)
  try {
    const Q = await loadSandbox()
    const ticker = chart && (typeof chart.symbol === 'string' ? chart.symbol : chart.ctx && chart.ctx.sym)
    const r = runScript(Q, source, { bars, data: {}, ticker, inspect: true })
    const seen = r.inspect || {}
    const outputs = Object.entries(r.meta.outputs || {}).map(([key, o]) => ({
      key, type: String((o && o.type) || 'line'), title: typeof (o && o.label) === 'string' && o.label.trim() ? o.label.trim() : key,
      ...(o && o.names && typeof o.names === 'object' ? { names: o.names } : {}),
      ...(Number.isInteger(o && o.offset) && o.offset ? { offset: o.offset } : {}),
      ...(typeof (o && o.price) === 'number' && Number.isFinite(o.price) ? { price: o.price } : {}),
    }))
    return { ok: true, bars, outputs, columns: r.columns, named: seen.named || {}, logs: seen.logs || {},
      logsDropped: seen.logsDropped || 0, notes: unsuppliedOf(r.meta, source) }
  } catch (e) {
    const seen = (e && e.inspect) || {}
    const text = e instanceof ScriptLaneError ? `${e.code}: ${e.message}` : String((e && e.message) || e)
    return { ok: false, error: readError(text), bars, logs: seen.logs || {}, logsDropped: seen.logsDropped || 0,
      stoppedAt: Number.isInteger(seen.stoppedAt) ? seen.stoppedAt : null }
  }
}

/**
 * One bar of a look: `{values: [{name, kind: 'output'|'series', type, text, empty}], logs: [line]}`. `text` is the value
 * as a member reads it; `empty` is the sentence for a value that is not there (and `text` is then '').
 */
export function readJsBar(look, index, { dateOf = null } = {}) {
  if (!look || !look.ok) return { values: [], logs: [] }
  const row = (name, kind, type, column, names = null) => {
    if (kind === 'output' && DRAWN_ONLY[type]) return { name, kind, type, text: '', empty: DRAWN_ONLY[type] }
    const why = whyEmpty(column, index)
    if (why) {
      // a yes/no output with nothing on this bar is simply "no", which is what the member wants to read
      if (kind === 'output' && YES_NO.has(type) && why.code !== 'not-run') return { name, kind, type, text: 'no', empty: null }
      return { name, kind, type, text: '', empty: emptyWords(why, { dateOf, index }) }
    }
    const v = column[index]
    if (kind === 'output' && type === 'marker') return { name, kind, type, text: v ? 'yes' : 'no', empty: null }
    const named = names && Number.isInteger(v) && typeof names[String(v)] === 'string' ? ` (${names[String(v)]})` : ''
    return { name, kind, type, text: `${valueText(v)}${named}`, empty: null }
  }
  const values = [
    ...look.outputs.map((o) => ({
      // a fixed level is its price on every bar
      ...(o.type === 'hline' && o.price !== undefined ? { name: o.title, kind: 'output', type: o.type, text: valueText(o.price), empty: null }
        : row(o.title, 'output', o.type, look.columns[o.key], o.names || null)),
      key: o.key, ...(o.offset ? { offset: o.offset } : {}) })),
    ...Object.keys(look.named).map((name) => row(name, 'series', 'series', look.named[name])),
  ]
  const logs = Array.isArray(look.logs[index]) ? look.logs[index] : []
  return { values, logs }
}

/** Every bar that logged, newest first: `[{index, lines}]`. */
export function logList(look) {
  if (!look || !look.logs) return []
  return Object.keys(look.logs).map(Number).filter((i) => Number.isInteger(i) && Array.isArray(look.logs[i]) && look.logs[i].length)
    .sort((a, b) => b - a).map((index) => ({ index, lines: look.logs[index] }))
}

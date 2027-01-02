// app/src/components/chart/engine/scriptIntrabars.js
//
// ⭐⭐⭐ (2026-12-31) THE MINUTES INSIDE EACH CHART BAR, FOR A JAVASCRIPT INDICATOR: `bar.intrabars('5', 'volume')`.
//
// ⚰️ An estimated footprint on a daily chart was answered "can't be built". A program could read only the DAYS inside a week or month, while the pasted-Pine lane
// already read our 1 to 60 minute bars inside a day (`lowerTf.js`). This connects the two: the same bars, fetched once and cached by the
// same hook (`useLowerTfSources`), cut to the trading session by the same function (`lowerTf.js::intrabarSeries`).
//
// THE RULE, one for the chart and the server (`script_server_lane.minute_intrabar_column`; one table of cases holds both,
// `tests/fixtures/js_minute_intrabars.json`):
//   * a daily, weekly or monthly bar holds the bars of its own sessions, 09:30 to the close, or 04:00 to 20:00 when asked `extended`;
//   * a bar of a chart in minutes holds the bars from its own start to the next bar's, extended ones only where the chart shows them;
//   * at the chart's own timeframe a bar holds itself. A timeframe above the chart's is refused by name;
//   * a bar whose minutes we do not hold reads [] and the indicator says from which day they are held. Nothing is invented.
import { etClockAt } from '../indicators.js'
import { tradingViewCloseMinute, SESSION_OPEN_MINUTE } from '../../../lib/marketClock/tradingViewSession.js'
import { intrabarSeries, intrabarGroups, lowerTfSourceOf, BARS_ROUTE_MAX } from './lowerTf.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { SCRIPT_INTRABAR_MINUTES, scriptReadsOf } from './jsLane/scriptReads.js'

const CALLS = /\bbar\s*\.\s*intrabars\s*\(/
const SESSIONS_IN = { D: 1, W: 5, M: 23 }
const minutes = (tf) => (/^[1-9][0-9]*$/.test(String(tf)) ? Number(tf) : null)

const FIRST_ARG = /\bbar\s*\.\s*intrabars\s*\(\s*(?:(['"])(\w+)\1|bar\s*\.\s*input\s*\.\s*([A-Za-z_$][\w$]*)\s*[,)]|)/g
/** ⭐⭐ (2027-01-01) WHICH MINUTES ITS SETTINGS ARE ON, or null when its calls do not say. "Use 1 minute" is a setting over ['1', '5',
 *  '15'], and every option was fetched and waited for: a year of 1-minute bars for a chart set to 5. Only where every call names its
 *  minutes as text or as one `choice` setting; any other spelling reads every one it declares, as before. */
function chosenCodes(def, inputs) {
  const specs = new Map((def.inputs || []).filter((x) => x && Array.isArray(x.options)).map((x) => [x.key, x]))
  const out = new Set()
  for (const m of String(def.compute.source).matchAll(FIRST_ARG)) {
    if (m[2]) { out.add(m[2]); continue }
    const spec = m[3] && specs.get(m[3])
    if (!spec) return null
    const at = inputs && inputs[m[3]] !== undefined && inputs[m[3]] !== null ? inputs[m[3]] : spec.default
    out.add(String(at))
  }
  return out
}

/** The minute codes this program reads inside the bars of a `chartTf` chart: declared, below the chart, and the program does call
 *  `bar.intrabars` (one that declares '5' for `bar.tf` reads no minutes on a daily chart, so none are fetched for it). With a
 *  setting that picks them (`inputs`, else its default), the picked ones alone. */
export function scriptMinuteCodes(def, chartTf, inputs = null) {
  const c = def && def.compute
  if (!c || c.kind !== 'script' || !CALLS.test(String(c.source || ''))) return []
  const own = minutes(chartTf)
  if (own === null && !SESSIONS_IN[chartTf]) return []
  const chosen = chosenCodes(def, inputs)
  return scriptReadsOf(def).timeframes.filter((t) => SCRIPT_INTRABAR_MINUTES.includes(t) && (own === null || Number(t) < own)
    && (!chosen || chosen.has(t)))
}

/** How many store bars cover `barCount` chart bars (the store's day is 16 hours long), never above what the bars route answers. */
export function scriptMinuteDepth(code, chartTf, barCount) {
  const src = Number(lowerTfSourceOf(code))
  const n = Math.max(1, barCount || 0) + 1
  const own = minutes(chartTf)
  const want = own === null ? n * SESSIONS_IN[chartTf] * (960 / src) : n * Math.ceil(own / src)
  return Math.min(Math.ceil(want), BARS_ROUTE_MAX)
}

/** `[{tf, bars}]`: the windows a chart's visible programs need, the deepest per store timeframe. EMPTY, so no request, for a chart
 *  with none (`useLowerTfSources`). */
export function scriptMinuteWindows(instances, defOf, chartTf, barCount) {
  const best = new Map()
  for (const inst of Array.isArray(instances) ? instances : []) {
    if (!inst || inst.hidden === true) continue
    for (const code of scriptMinuteCodes(typeof defOf === 'function' ? defOf(inst.defId) : null, chartTf, inst.inputs)) {
      const tf = lowerTfSourceOf(code)
      best.set(tf, Math.max(best.get(tf) || 0, scriptMinuteDepth(code, chartTf, barCount)))
    }
  }
  return [...best].map(([tf, bars]) => ({ tf, bars })).sort((a, b) => Number(a.tf) - Number(b.tf))
}

/** Two lists of windows as one, the deeper of each. */
export function mergeWindows(a, b) {
  if (!b.length) return a
  const out = a.map((w) => ({ ...w }))
  for (const w of b) {
    const same = out.find((x) => x.tf === w.tf && !x.symbol)
    if (same) same.bars = Math.max(same.bars, w.bars)
    else out.push(w)
  }
  return out
}

/** null when the program reads no minutes here; `{pending: true}` while they load; else `{sig}`, which changes when they do. Bars the
 *  store does not hold are settled, never a wait without end: each chart bar then reads []. */
export function scriptMinuteSupply(def, lowerTf, chartTf, inputs = null) {
  const codes = scriptMinuteCodes(def, chartTf, inputs)
  if (!codes.length) return null
  const parts = []
  for (const src of new Set(codes.map(lowerTfSourceOf))) {
    const e = lowerTf && typeof lowerTf.get === 'function' ? lowerTf.get(src) : null
    const bars = e && Array.isArray(e.bars) ? e.bars : []
    if (!bars.length && (!e || e.status === SOURCE_STATUS.LOADING)) return { pending: true }
    const last = bars[bars.length - 1]
    parts.push(`${src}:${bars.length}:${last ? `${bars[0].t}/${last.t}/${last.c}/${last.v}` : e.status}`)
  }
  return { sig: parts.join(',') }
}

const clockOf = (t) => {
  const p = typeof t === 'number' ? etClockAt(t) : null
  return p ? { ymd: p.y * 10000 + p.m * 100 + p.d, minute: p.h * 60 + p.min } : null
}
/** Does a chart in minutes show bars outside the regular session? */
function showsExtended(chartBars) {
  return chartBars.some((b) => {
    const c = clockOf(b && b.t)
    const close = c ? tradingViewCloseMinute(c.ymd) : null
    return close !== null && (c.minute < SESSION_OPEN_MINUTE || c.minute >= close)
  })
}

const _series = new WeakMap()          // store bars -> Map(code|extended -> series)
function seriesOf(storeBars, code, extended) {
  let by = _series.get(storeBars)
  if (!by) { by = new Map(); _series.set(storeBars, by) }
  const key = `${code}|${extended}`
  if (!by.has(key)) by.set(key, intrabarSeries(storeBars, code, lowerTfSourceOf(code), null, extended))
  return by.get(key)
}
const _groups = new WeakMap()          // series -> WeakMap(chart bars -> Map(chartTf -> groups))
function groupsOf(chartBars, series, chartTf, extended) {
  let by = _groups.get(series)
  if (!by) { by = new WeakMap(); _groups.set(series, by) }
  let of = by.get(chartBars)
  if (!of) { of = new Map(); by.set(chartBars, of) }
  if (!of.has(chartTf)) of.set(chartTf, groupsFor(chartBars, series, chartTf, extended))
  return of.get(chartTf)
}
function groupsFor(chartBars, series, chartTf, extended) {
  const own = minutes(chartTf)
  // (`intrabarGroups` leaves the bars outside the regular session out of an extended series: a program that asks for them gets them)
  if (own === null) return intrabarGroups(chartBars, extended ? { ...series, ends: undefined } : series, chartTf)
  const at = series.bars
  let j = 0
  return chartBars.map((b, i) => {
    const from = b && b.t
    if (typeof from !== 'number') return []
    const next = chartBars[i + 1]
    const to = Math.min(from + own * 60, next && typeof next.t === 'number' ? next.t : Infinity)
    while (j < at.length && at[j].t < from) j += 1
    const out = []
    for (let k = j; k < at.length && at[k].t < to; k += 1) out.push(k)
    return out
  })
}

const PICK = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' }
const valueOf = (b, field) => {
  if (field === 'time') return typeof b.t === 'number' ? b.t * 1000 : null
  if (field === 'minute') { const c = clockOf(b.t); return c ? c.minute : null }
  const x = b[PICK[field]]
  return typeof x === 'number' && Number.isFinite(x) ? x : null
}

/** Per chart bar, `field` of every `code`-minute bar inside it, oldest first (`time` in ms, `minute` the minutes after midnight in New
 *  York it starts at). null where `code` is above the chart's timeframe. */
export function minuteIntrabarColumn(chartBars, storeBars, chartTf, code, field, extended = false) {
  const list = Array.isArray(chartBars) ? chartBars : []
  const own = minutes(chartTf)
  if (own === null ? !SESSIONS_IN[chartTf] : Number(code) > own) return null
  if (own === Number(code)) return list.map((b) => [valueOf(b, field)])
  const bars = Array.isArray(storeBars) ? storeBars : []
  if (!bars.length) return list.map(() => [])
  const ext = own === null ? extended === true : showsExtended(list)
  const series = seriesOf(bars, String(code), ext)
  return groupsOf(list, series, String(chartTf), ext).map((g) => (g || []).map((j) => valueOf(series.bars[j], field)))
}

/** What the indicator says of minutes the store does not hold, or null: `{code, reason}`. */
export const MINUTES_FROM_DAY = 'script:minutes-from-day'
/** (2026-12-31) That note for every minute timeframe a program reads here, as sentences (Create Indicator's own card and Code tab). */
export function minutesHeldNotesOf(def, chartBars, lowerTf, chartTf, who) {
  return scriptMinuteCodes(def, chartTf).map((code) => {
    const held = lowerTf && typeof lowerTf.get === 'function' ? lowerTf.get(lowerTfSourceOf(code)) : null
    const col = held && minuteIntrabarColumn(chartBars, held.bars, chartTf, code, 'time', true)
    const said = col && minutesHeldNote(chartBars, col, code, who || 'this symbol')
    return said ? said.reason : null
  }).filter(Boolean)
}

export function minutesHeldNote(chartBars, column, code, who) {
  const at = column.findIndex((x) => x.length)
  if (at === 0 || !column.length) return null
  if (at < 0) return { code: MINUTES_FROM_DAY, reason: `UCT holds no ${code}-minute bars of ${who} for the bars shown, so what this indicator reads inside each bar is empty.` }
  const t = chartBars[at].t
  const c = typeof t === 'number' ? clockOf(t) : null
  const day = c ? `${String(c.ymd).slice(0, 4)}-${String(c.ymd).slice(4, 6)}-${String(c.ymd).slice(6)}` : String(t).slice(0, 10)
  return { code: MINUTES_FROM_DAY, reason: `The ${code}-minute bars inside each bar of ${who} are held from ${day}. Older bars have none, so this indicator reads nothing inside them.` }
}

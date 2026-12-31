// app/src/components/chart/engine/pineFinancial.js
//
// ─── ⭐⭐ TRACK 4 F1b — `request.financial` ON THE CHART'S OWN SYMBOL, AS UCT DATA (engine 95, e95) ─────────
//
// A Pine script's `request.financial(syminfo.tickerid, "<ID>", "<period>"[, gaps])` reads a company figure. UCT answers
// it from its own point-in-time fundamentals store (company filings, F1a: `GET /api/pine/financial/<symbol>`), NEVER
// from TradingView's figures, and a plot that reads it is NEVER graded MATCH (Studio ruling 2026-11-14: our
// fundamentals are UCT data, said so in the member's words). TradingView may date a figure at the earnings release;
// UCT dates it when its filing became public, which can be days later.
//
// It rides E2's rails (`pineEvents.js`), so it is isolated exactly as an event read is:
//   * the PARSE rewrite (`pine.js::eventAsSecurity`, via `pineEvents.js::eventCallParts`) turns the call into
//     `request.security(<financial read>, timeframe.period, close)`: a string node marked `event`, venue `EVENT_VENUE`,
//     ticker `EV-F<id code>-<period letter><gaps>` (`financialCallParts`), one series per id, period and `gaps`;
//   * the STATIC refusals (`financialStaticRefusal`): an id or period UCT does not serve (each by its own name and
//     reason, from `pineDataCatalog.json`), another symbol, another currency, an argument not written as a constant;
//   * the PLACEMENT (`placeFinancial`): each figure steps on the first chart bar whose session close is at or after its
//     `knownFrom` (F1a: the first session whose close follows the filing's public instant). `gaps_off` carries it,
//     `gaps_on` reads it on that bar and `na` elsewhere. A bar where UCT does not know a current figure (before the
//     first filing that yields it, a filing that left it UNKNOWN, a figure past its `staleFrom`) is WITHHELD by name,
//     never `na`, never the older value carried: the series starts after the chart's LAST unknown bar, so both lanes
//     withhold every bar before it under `FINANCIAL_UNKNOWN_CODE` (the host per bar, the runtime lane by its depth).
//
// ⛔⛔ THE SYNTHETIC SPELLING IS NEVER A SYMBOL: only the rewrite's marked node carries `EVENT_VENUE`; `EV-F…` written by a
// script is refused by name, and a financial read is never handed to `/api/bars` (`otherSymbols.js::fetchableOtherSymbols`).
// Its supply is the chart's `FINANCIAL_KEY` entry (`financialSupply.js`), asked of F1a's door only.

import CATALOG from './pineDataCatalog.json'
import { isoDay, isoWeekDayOf, isoDayPlus, SERIES_UNKNOWN_BEFORE_FIRST, SERIES_EVENT_RECORD, FINANCIAL_UNKNOWN_CODE } from './ast/interpret'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar.js'
import { etOffsetAtSec } from '../../../lib/marketClock/etOffset.js'

export { FINANCIAL_UNKNOWN_CODE }
/** The chart's secondary-map key for its own symbol's financial figures (`useSecondarySources` → `financialSupply.js`). */
export const FINANCIAL_KEY = '@financial'
/** A financial read's ticker: `EV-F<id code>-<period letter><gaps>` (served shape) or `EV-F<id code>-X<why>` (refused by
 *  name: `S` another symbol, `C` another currency, `A` an argument not written as a constant, `P` a period not written as
 *  one of TradingView's). TICKER_SHAPE-safe (9 characters). */
export const FINANCIAL_TICKER = /^EV-F([A-Z]{2})-([QTYHD][01]|X[SCAP]|[QT]B[1-8]|YB[1-3]|DB[1-7])(?:@([A-Z]{1,5}(?:\.[A-Z])?))?$/
/** ⭐⭐ (2026-11-30) — A FORMULA'S READ OF ANOTHER SYMBOL'S EARNINGS: `EV-F<code>-<form>@<SYMBOL>` (`EV-FRA-D0@NVDA`), the
 *  shape of the chart-scoped reads (`SECTOR:ETF@AAPL`). Its supply is that symbol's own entry of the same door
 *  (`financialKeyOf`), placed on THIS chart's bars by the same rule (`placeFinancial`). Served for a field this function
 *  says yes to, and refused by name for any other (`financialStaticRefusal`, `other-symbol:financial-symbol`). A Pine
 *  script never writes it: `request.financial` / `request.earnings` of another symbol stays `XS`, refused by name. */
export function financialOtherSymbolServed(spec) {
  // an earnings report read one report at a time is dated by its report and placed by that date alone; a field derived
  // on the chart's own daily bars (the gap across a report) would be measured on the wrong symbol's bars, a CURRENT level
  // is the chart symbol's own today, and a filing figure rides the filings door (another symbol's not served yet)
  return !!spec && typeof spec === 'object' && Number.isInteger(spec.reportLag) && spec.derive !== 'gap' && !spec.current
}
/** The chart's secondary-map key for ANOTHER symbol's financial figures (`@financial:NVDA`); the chart's own is
 *  `FINANCIAL_KEY`. Never a bars key (`heldKeyParts` reads `<TICKER>@D`; this has no `@` after its first character). */
export function financialKeyOf(symbol) {
  const s = String(symbol == null ? '' : symbol).trim().toUpperCase()
  return s ? `${FINANCIAL_KEY}:${s}` : FINANCIAL_KEY
}
/** The symbol a financial secondary key names (`@financial:NVDA` → `NVDA`), `''` for the chart's own, null otherwise. */
export function financialKeySymbol(key) {
  const k = String(key == null ? '' : key)
  if (k === FINANCIAL_KEY) return ''
  return k.startsWith(`${FINANCIAL_KEY}:`) && k.length > FINANCIAL_KEY.length + 1 ? k.slice(FINANCIAL_KEY.length + 1) : null
}
export const isFinancialKey = (key) => financialKeySymbol(key) !== null
/** ⭐⭐ E106 (2026-11-29) — THE LAG FORM, a FORMULA's read only (Pine never writes it: `request.financial` has no such
 *  argument): `EV-F<code>-<Q|T>B<k>` is the figure for the period k quarters before the latest one known on each bar
 *  (`B1` the previous quarter, `B4` the same quarter a year earlier), point in time (`lagFinancialField`).
 *  ⭐ FUNDAMENTALS DEPTH (2026-11-30): k from 1 to 8 (two years of quarters), and `YB<k>` (k 1 to 3) the fiscal year k
 *  years before the latest one reported (`FY0` is the period's own read, `EV-F<code>-Y0`).
 *  ⭐⭐ E107 (2026-11-30) — and `EV-F<code>-DB<k>` (k 1..7) of a field read one EARNINGS REPORT at a time (`reportLag` in
 *  the catalog): the value of the report k reports before the latest one known on each bar (`reportLagField`). */
const LAG_FORM = /^([QT])B([1-8])$|^(Y)B([1-3])$|^(D)B([1-7])$/
/** Months between one period and the one before it, by the lag form's period letter. */
const LAG_MONTHS = Object.freeze({ Q: 3, T: 3, Y: 12 })
/** ⭐⭐ E107 — what a field's `derive` computes on the chart's own DAILY bars (`deriveReportField`, `deriveDaysSince`). */
export const FINANCIAL_DERIVES = Object.freeze(['daysSince', 'gap'])
/** The catalogue's period source of a LATEST-ONLY field (one point, the latest report): `placeFinancial`'s `latestOnly`. */
export const LATEST_ONLY_SERIES = 'latest_report_day'
/** The id codes of an id UCT does not know, and of an id not written as a constant string. */
const UNKNOWN_ID = 'ZZ'
const UNREAD_ID = 'XX'
/** The chart timeframes a financial read is served on: a figure is dated by session, so never intraday. */
export const FINANCIAL_TIMEFRAMES = Object.freeze(['D', 'W', 'M'])

const FIN = (CATALOG && CATALOG.families && CATALOG.families.financial) || {}
const own = (o) => Object.entries(o || {}).filter(([k, v]) => !k.startsWith('_') && v && typeof v === 'object')
/** id -> {code, unit, periods: {FQ: series}} (served) or {code, why} (refused by name). One authority: the catalog. */
const SERVED = Object.freeze(Object.fromEntries(own(FIN.fields)))
/** ⭐⭐ E106 Unit 3 — the ids a PINE script may name: a `formulaOnly` field (UCT's own options log) is read by a formula's
 *  data vocabulary only, never by `request.financial` (TradingView has no such id). */
const PINE_SERVED = Object.freeze(Object.fromEntries(own(FIN.fields).filter(([, s]) => !s.formulaOnly)))
const REFUSED = Object.freeze(Object.fromEntries(own(FIN.fieldsRefused)))
const ID_BY_CODE = Object.freeze(Object.fromEntries([...own(FIN.fields), ...own(FIN.fieldsRefused)].map(([id, s]) => [s.code, id])))
const PERIODS = Object.freeze(Object.fromEntries(own(FIN.periods)))
const PERIOD_BY_LETTER = Object.freeze(Object.fromEntries(Object.entries(PERIODS).map(([p, s]) => [s.letter, p])))
const ARGS = Object.freeze(['symbol', 'financial_id', 'period', 'gaps', 'ignore_invalid_symbol', 'currency'])

/** What UCT serves, in the member's words: `TOTAL_REVENUE` (`FQ`, `TTM`), … */
export function financialServedList() {
  return Object.entries(PINE_SERVED).map(([id, s]) => `\`${id}\` (${Object.keys(s.periods || {}).map((p) => `\`${p}\``).join(', ')})`)
    .join(', ')
}

// ─── the parse half ─────────────────────────────────────────────────────────────────────────────────────────

/** `0` / `1` for a `gaps` argument written as a constant, `null` when it cannot be read before the run. */
function gapsOf(v) {
  if (v === undefined) return 0
  if (!v) return null
  if (v.type === 'name') {
    if (v.name === 'barmerge.gaps_on') return 1
    if (v.name === 'barmerge.gaps_off' || v.name === 'na') return 0
    return null
  }
  if (v.type === 'number' && v.tok && (v.tok.value === 'true' || v.tok.value === 'false')) return v.tok.value === 'true' ? 1 : 0
  return null
}

function currencyIsIdentity(v) {
  if (v === undefined) return true
  return !!v && v.type === 'name' && ['na', 'currency.NONE', 'currency.USD', 'syminfo.currency'].includes(v.name)
}

const constString = (v) => (v && v.type === 'string' && typeof v.value === 'string' ? v.value.trim() : null)

/** ⭐ THE PARSE READING of a `request.financial` call: `{family: 'financial', ticker, symbol}`, or null for any other
 *  node. Nothing is resolved (a parse sees no bindings): an id, period or `gaps` not written as a constant is refused. */
export function financialCallParts(node) {
  if (!node || node.type !== 'call' || node.name !== 'request.financial') return null
  const args = node.args || []
  const slots = new Array(ARGS.length).fill(undefined)
  let k = 0
  let unread = args.length > ARGS.length
  for (const a of args) {
    if (!a) { unread = true; continue }
    const at = a.name ? ARGS.indexOf(a.name) : k++
    if (at < 0 || slots[at] !== undefined) { unread = true; continue }
    slots[at] = a.value
  }
  const [symbol, idNode, periodNode, gapsNode, , currencyNode] = slots
  const id = constString(idNode)
  let code = UNREAD_ID
  if (id !== null) code = (PINE_SERVED[id] || REFUSED[id]) ? (PINE_SERVED[id] || REFUSED[id]).code : UNKNOWN_ID
  const periodName = constString(periodNode)
  const period = periodName !== null && PERIODS[periodName] ? PERIODS[periodName].letter : null
  const gaps = gapsOf(gapsNode)
  let suffix
  if (unread || symbol === undefined || id === null || gaps === null) suffix = 'XA'
  else if (period === null) suffix = 'XP'
  else if (!currencyIsIdentity(currencyNode)) suffix = 'XC'
  else suffix = `${period}${gaps}`
  return { family: 'financial', ticker: `EV-F${code}-${suffix}`, symbol: symbol === undefined ? null : symbol }
}

/** ⭐⭐ e98 E4 — A `request.financial` WHOSE PERIOD IS NOT WRITTEN AS A CONSTANT, READ AS ONE CALL PER PERIOD THE CATALOG
 *  NAMES: `{periodNode, arms: [{period, call}]}` (each `call` the same call with its period written as that constant, in
 *  the catalog's order), or null (the period is a constant, absent, or the call is not a `request.financial`).
 *  TradingView takes a simple-string period, a setting included (`period = input.string("FQ", options = ["FQ", "FY",
 *  "TTM"])`); the parse (`pine.js::eventAsSecurity`) turns this into `periodNode == "FQ" ? <FQ read> : … : <the call as
 *  written>`, so the setting selects one read the way an enum knob selects an arm (`enumCompare`, pruned per instance
 *  at bind), each arm's read judged by its own period (`financialStaticRefusal`: a period UCT does not serve stays
 *  refused by name), and a value matching no catalog period falls to the call as written (`XP`, refused by name). */
export function financialPeriodArms(node) {
  if (!node || node.type !== 'call' || node.name !== 'request.financial') return null
  const args = node.args || []
  let k = 0
  let at = -1
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]
    if (!a) return null
    if (a.name === 'period' || (!a.name && k === 2)) { at = i; break }
    if (!a.name) k += 1
  }
  if (at < 0) return null
  const periodNode = args[at].value
  if (!periodNode || constString(periodNode) !== null) return null
  const arms = Object.keys(PERIODS).map((period) => ({
    period,
    call: { ...node, args: args.map((a, i) => (i === at ? { ...a, value: { type: 'string', value: period, tok: periodNode.tok || node.tok } } : a)) },
  }))
  return { periodNode, arms }
}

// ─── the read ───────────────────────────────────────────────────────────────────────────────────────────────

const ZZ_WHY = () => `the financial id this \`request.financial\` reads is not one UCT serves; UCT serves ${financialServedList()} `
  + 'from company filings'
const XX_WHY = '`request.financial`\'s financial id is not written as a constant string, so which figure it reads cannot be '
  + 'known before the script runs'

/** `{code, family, field, period, series, unit, gaps, lookahead: null, why, refused}` for a financial ticker, or null. */
export function financialReadOf(ticker) {
  const m = FINANCIAL_TICKER.exec(String(ticker == null ? '' : ticker).trim().toUpperCase())
  if (!m) return null
  const code = m[1]
  const id = ID_BY_CODE[code] || null
  if (!id && code !== UNKNOWN_ID && code !== UNREAD_ID) return null
  const lagM = LAG_FORM.exec(m[2])
  const lag = lagM ? Number(lagM[2] || lagM[4] || lagM[6]) : null
  // a report-by-report lag (`DB<k>`) has no months between periods: it counts reports (`reportLagField`)
  const lagMonths = lagM ? LAG_MONTHS[lagM[1] || lagM[3]] || null : null
  const shaped = !m[2].startsWith('X')
  const period = shaped ? PERIOD_BY_LETTER[m[2][0]] || null : null
  if (shaped && !period) return null
  const served = id ? SERVED[id] : null
  const series = served && period ? (served.periods || {})[period] || null : null
  let refused = null
  if (code === UNKNOWN_ID) refused = ZZ_WHY()
  else if (code === UNREAD_ID) refused = XX_WHY
  else if (REFUSED[id]) refused = `\`${id}\` is not served: ${REFUSED[id].why}`
  else if (period && !series) {
    // ⭐ fundamentals depth: a field's own reason for a period (`periodsWhy`) before the period's general one
    const why = (served.periodsWhy && served.periodsWhy[period]) || (PERIODS[period] && PERIODS[period].why)
    refused = `\`${id}\` is served for ${Object.keys(served.periods || {}).map((p) => `\`${p}\``).join(' and ')} only`
      + `${why ? ` (\`${period}\`: ${why})` : ''}`
  }
  // ⭐⭐ E107 — a report-by-report lag (`DB<k>`) only of a field read one earnings report at a time, and only as far back
  // as the catalog serves it (`reportLag`)
  const reportLag = served && Number.isInteger(served.reportLag) ? served.reportLag : null
  if (!refused && lag !== null && period === 'D' && !(reportLag !== null && lag <= reportLag)) {
    refused = `\`${id}\` is not read one earnings report at a time, so it has no form ${lag} report${lag === 1 ? '' : 's'} back`
  }
  const derive = served && FINANCIAL_DERIVES.includes(served.derive) ? served.derive : null
  // ⭐⭐ (2026-11-30) a read of ANOTHER symbol (`@<SYMBOL>`): only of a shaped read of a field served that way
  const symbol = m[3] || null
  const symbolRefused = !!symbol && !refused && !(shaped && served && financialOtherSymbolServed(served))
  return { code: `F${code}`, family: 'financial', field: id, period, series, unit: served ? served.unit || null : null,
    symbol, symbolRefused,
    value: null, float32: false, gaps: shaped ? m[2][1] === '1' : null, lookahead: null, why: shaped ? null : m[2][1],
    refused, periodRefused: !!(refused && served && period && !series), lag, lagMonths,
    // ⭐⭐ E107 — `reportLag`: the lag counts reports (`reportLagField`), never fiscal periods; `derive`: the value is
    // computed on the chart's own daily bars (`deriveReportField`); `charts`: the timeframes such a field is served on
    ...(reportLag !== null ? { reportLag } : {}),
    ...(derive ? { derive } : {}),
    ...(served && served.current === true ? { current: true } : {}),
    ...(served && Array.isArray(served.charts) ? { charts: [...served.charts] } : {}) }
}
export const isFinancialTicker = (ticker) => financialReadOf(ticker) !== null

/** How a member reads a financial read in a sentence: `request.financial` (`TOTAL_REVENUE`, `FQ`, `barmerge.gaps_on`). */
export function financialLabel(ticker) {
  const r = financialReadOf(ticker)
  if (!r) return `\`${ticker}\``
  const parts = []
  if (r.field) parts.push(`\`${r.field}\``)
  if (r.period) parts.push(`\`${r.period}\``)
  if (r.gaps === true) parts.push('`barmerge.gaps_on`')
  // ⭐⭐ (2026-11-30) a formula's read of another symbol is named by its own spelling, with that symbol
  if (r.symbol) return `\`sym('${String(ticker).trim().toUpperCase()}', close)\` (${r.symbol}'s \`${r.field}\`)`
  // ⭐ (2026-12-14, set d impossible_refuse-D002 / alerts-D005) a UCT-served field is named as a member reads it, from the
  // catalogue's own disclosure ("UCT's GEX call wall"), its id kept after it: a JavaScript build's member never wrote
  // `request.financial`, and the chart said it to them raw
  const plain = r.field ? plainFieldName(r.field) : null
  if (plain) return `${plain} (${parts.join(', ')})`
  return `\`request.financial\`${parts.length ? ` (${parts.join(', ')})` : ''}`
}

/** A UCT-served field's plain name as a member reads it: "UCT's GEX call wall", from the catalogue's `label`; null for a
 *  field that is not UCT's own (`UCT_`) or has no label. */
export function plainFieldName(field) {
  const f = String(field || '')
  if (!f.startsWith('UCT_')) return null
  const spec = (((CATALOG.families || {}).financial || {}).fields || {})[f]
  return spec && typeof spec.label === 'string' && spec.label ? `UCT's ${spec.label}` : null
}

/** ⭐ THE STATIC REFUSAL of a financial read (its ticker alone, before any chart): `{code, reason}`, or null for a read
 *  the bind decides. `codes` is `otherSymbols.js::OTHER_SYMBOL_REFUSAL` (passed in: no import cycle). */
export function financialStaticRefusal(ticker, codes) {
  const r = financialReadOf(ticker)
  if (!r) return { code: codes.EVENT_SPELLING, reason: financialSpellingReason(ticker) }
  const tail = ', so what this indicator draws from it is not computed.'
  // an id not written as a constant is an argument the door cannot read; any other refused id is named first (it is
  // the most specific thing a member can change)
  if (r.code === `F${UNREAD_ID}`) return { code: codes.FINANCIAL_ARGUMENT, reason: `${r.refused}${tail}` }
  if (r.refused && !r.periodRefused) return { code: codes.FINANCIAL_FIELD, reason: `${r.refused}${tail}` }
  // ⭐⭐ (2026-11-30) another symbol's read of a field not served that way (`financialOtherSymbolServed`), by name
  if (r.symbolRefused) {
    const spec = r.field ? SERVED[r.field] : null
    const why = spec && spec.derive === 'gap'
      ? `it is measured on the daily bars of the symbol it is about, and a formula on this chart holds only this chart's bars`
      : spec && spec.current ? 'it is a current level, served for the chart\'s own symbol only'
        : 'UCT serves another symbol\'s earnings reports (the reported EPS, its estimate and the days since each report), '
          + 'not its other figures'
    return { code: codes.FINANCIAL_SYMBOL, reason: `\`${r.field || 'this figure'}\` of another symbol (${r.symbol}) is not `
      + `served: ${why}${tail}` }
  }
  if (r.why === 'S') {
    return { code: codes.FINANCIAL_SYMBOL, reason: 'this `request.financial` reads another symbol\'s figures; UCT serves '
      + `\`request.financial\` for the chart's own symbol only (\`syminfo.tickerid\`)${tail}` }
  }
  if (r.why === 'C') {
    return { code: codes.FINANCIAL_CURRENCY, reason: 'this `request.financial` asks for its figures converted into another '
      + `currency; UCT serves them as filed, in US dollars${tail}` }
  }
  if (r.why === 'P') {
    return { code: codes.FINANCIAL_PERIOD, reason: 'the period this `request.financial` reads is not written as one of '
      + `\`FQ\`, \`FY\`, \`FH\`, \`TTM\` or \`D\` in a constant string, so which figure it reads cannot be known before the script runs${tail}` }
  }
  if (r.why === 'A') {
    return { code: codes.FINANCIAL_ARGUMENT, reason: 'a symbol or `gaps` argument of this `request.financial` is not written '
      + 'as a constant this door can read before the script runs (or the call has an argument it does not take), so '
      + `which bars it reads is not known${tail}` }
  }
  if (r.periodRefused) return { code: codes.FINANCIAL_PERIOD, reason: `${r.refused}${tail}` }
  return null
}

/** The sentence for a financial ticker a script WROTE as a symbol (never the rewrite's marked read). */
export function financialSpellingReason(ticker) {
  return `\`${String(ticker).trim().toUpperCase()}\` is the name UCT gives a financial read inside its engine, not a symbol; `
    + 'a script reads company figures with `request.financial`, so what this indicator draws from it is not computed.'
}

// ─── the placement ──────────────────────────────────────────────────────────────────────────────────────────

const ISO = /^\d{4}-\d{2}-\d{2}$/
export function financialTimeframeCode(tf) {
  const s = String(tf == null ? '' : tf).trim().toUpperCase()
  if (s === 'D' || s === '1D') return 'D'
  if (s === 'W' || s === '1W') return 'W'
  if (s === 'M' || s === '1M') return 'M'
  return null
}

/** The first and last session of the calendar run `days` (Monday..Friday, or a month), by the exchange calendar; the
 *  first and last weekday when the calendar names no session in it. */
function sessionsIn(days) {
  let open = null
  let close = null
  let firstWeekday = null
  let lastWeekday = null
  for (const d of days) {
    if (!d) continue
    const [y, m, dd] = d.split('-').map(Number)
    const dow = new Date(Date.UTC(y, m - 1, dd)).getUTCDay()
    if (dow >= 1 && dow <= 5) {
      if (firstWeekday === null) firstWeekday = d
      lastWeekday = d
    }
    if (isTradingDay(d)) {
      if (open === null) open = d
      close = d
    }
  }
  return { open: open || firstWeekday, close: close || lastWeekday }
}

function weekOf(day) {
  const monday = isoWeekDayOf(day, 1)
  return sessionsIn([0, 1, 2, 3, 4].map((k) => isoDayPlus(monday, k)))
}

function monthOf(day) {
  const first = `${day.slice(0, 7)}-01`
  const out = []
  for (let k = 0; k < 31; k += 1) {
    const d = isoDayPlus(first, k)
    if (!d || d.slice(0, 7) !== day.slice(0, 7)) break
    out.push(d)
  }
  return sessionsIn(out)
}

/** For each chart bar, the session its period opens on and closes on (ISO days), or null when a day cannot be read. */
export function financialBarSessions(bars, tfCode) {
  const out = []
  for (const b of Array.isArray(bars) ? bars : []) {
    const day = b && isoDay(b.t)
    if (!day) return null
    out.push(tfCode === 'W' ? weekOf(day) : tfCode === 'M' ? monthOf(day) : { open: day, close: day })
  }
  return out
}

function firstWhere(n, pick) {
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pick(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * ⭐⭐ THE PLACED SERIES of one financial read on these chart bars: `{series, from, unknown}` (rows keyed by the chart
 * bars' own `t`, from the first bar after the chart's last UNKNOWN bar on), or `{why}` when a bar's day cannot be read.
 *   `field.points`  F1a's points, each `{knownFrom: 'YYYY-MM-DD', v: number|null, staleFrom: 'YYYY-MM-DD'|null}`.
 * A bar is UNKNOWN when no figure has landed yet, when the figure in force is a GAP (`v: null`, the store's "not
 * derivable from the newest filing"), or when its session close is on or after the figure's `staleFrom`. `unknown`
 * says why the newest unknown bar is unknown (`before` / `gap` / `stale`) and its day, for the member's sentence.
 */
const DAY_MS = 86400000
const MATCH_DAYS = 20                 // fiscal periods end on varying days (52/53-week years): a period within 20 days is it
const dayNum = (iso) => Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / DAY_MS
function monthsBefore(iso, months) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`)
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - months)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, last))
  return d.toISOString().slice(0, 10)
}

/**
 * ⭐⭐ E106 — the LAG FORM's points (`EV-F<code>-<Q|T>B<k>`): each point of the field, in publication order, carries the
 * figure for the fiscal period `3k` months before ITS OWN period, as UCT held it AT THAT POINT'S publication (the newest
 * point published no later, whose period ends within `MATCH_DAYS` of that date). Matched by PERIOD END, never by counting
 * points: an amended filing is one more point for the same period and must not shift "four quarters back". A period UCT
 * did not hold is a gap. The result is placed by `placeFinancial` exactly like the field itself.
 * ⭐ FUNDAMENTALS DEPTH (2026-11-30): `months` is the step (`LAG_MONTHS`: 3 for a quarter, 12 for a fiscal year's
 * `YB<k>`, read over the FY field's points). A RESTATEMENT published later never reaches back: a point only ever reads
 * points published no later than itself, so a bar drawn before a restatement keeps what it read.
 */
export function lagFinancialField(field, lag, months = 3) {
  const pts = (field && Array.isArray(field.points) ? field.points : [])
    .filter((p) => p && typeof p.periodEnd === 'string' && ISO.test(p.periodEnd))
  const out = pts.map((p) => {
    const target = dayNum(monthsBefore(p.periodEnd, months * lag))
    let best = null
    for (const q of pts) {
      if (!(typeof q.v === 'number' && Number.isFinite(q.v))) continue
      if (!(q.publicAt <= p.publicAt)) continue
      if (Math.abs(dayNum(q.periodEnd) - target) > MATCH_DAYS) continue
      if (!best || q.publicAt >= best.publicAt) best = q
    }
    const v = best ? best.v : null
    return { ...p, v, method: v === null ? 'gap' : p.method, staleFrom: v === null ? null : p.staleFrom,
      lagPeriodEnd: best ? best.periodEnd : null }
  })
  return { ...field, points: out }
}

/**
 * ⭐⭐ E107 (2026-11-30) — A REPORT-BY-REPORT LAG (`EV-F<code>-DB<k>`): each point of a field read one earnings report at a
 * time (one point per report, in report order: `pine_financial_uct.report_points`) carries the value of the report `k`
 * reports before it. Counted by REPORT, never by fiscal period (an earnings report is one row; nothing amends it). A report
 * with fewer than `k` before it in UCT's record is a GAP (withheld by name), never a neighbour. Placed by
 * `placeFinancial` exactly like the field itself, so point in time: the k-th previous report as it stood on each bar.
 */
export function reportLagField(field, lag) {
  const pts = (field && Array.isArray(field.points) ? field.points : [])
    .filter((p) => p && typeof p.knownFrom === 'string' && ISO.test(p.knownFrom))
    .slice().sort((a, b) => (a.publicAt - b.publicAt) || (a.periodEnd < b.periodEnd ? -1 : a.periodEnd > b.periodEnd ? 1 : 0))
  const out = pts.map((p, j) => {
    const src = j - lag >= 0 ? pts[j - lag] : null
    const v = src && typeof src.v === 'number' && Number.isFinite(src.v) ? src.v : null
    return { ...p, v, method: v === null ? 'gap' : p.method, lagPeriodEnd: src ? src.periodEnd : null }
  })
  return { ...field, points: out }
}

/**
 * ⭐⭐ E107 — A REPORT FIELD WHOSE VALUE IS DERIVED ON THE CHART'S OWN DAILY BARS (`derive: 'gap'`): each report's value is
 * the percent from the last close BEFORE its report date to the first open AFTER it. UCT does not hold whether a report
 * came before the open or after the close, so the move spans both (the catalog's words say so). A report whose two bars
 * are not both in hand, or whose bars skip a session between them (a hole in the chart's bars), is a GAP: never a move
 * measured across a missing day. `bars` are DAILY bars (`t` a session day); a point's `periodEnd` is its report date.
 */
export function deriveReportField(field, bars, derive) {
  if (derive !== 'gap') return field
  const days = (Array.isArray(bars) ? bars : []).map((b) => (b ? isoDay(b.t) : null))
  const n = days.length
  const out = (field && Array.isArray(field.points) ? field.points : []).map((p) => {
    const d = p && typeof p.periodEnd === 'string' && ISO.test(p.periodEnd) ? p.periodEnd : null
    let v = null
    if (d) {
      const b = firstWhere(n, (j) => days[j] !== null && days[j] > d)
      const a = firstWhere(n, (j) => days[j] !== null && days[j] >= d) - 1
      if (a >= 0 && b < n && b - a <= 2) {
        // every session strictly between the two bars other than the report date itself must be in hand (none skipped)
        let whole = true
        for (let k = 1, x = isoDayPlus(days[a], 1); x && x < days[b] && k < 15; k += 1, x = isoDayPlus(x, 1)) {
          if (x !== d && isTradingDay(x) && !days.includes(x)) whole = false
        }
        const c = bars[a].c
        const o = bars[b].o
        if (whole && typeof c === 'number' && c > 0 && typeof o === 'number' && Number.isFinite(o)) v = (o / c - 1) * 100
      }
    }
    return { ...p, v, method: v === null ? 'gap' : p.method }
  })
  return { ...field, points: out }
}

/** Today's date in New York, `YYYY-MM-DD`: the default where the host does not say (`ctx.today`, `otherSymbols.js`). */
const wallNow = () => Date.now()
const todayInNewYork = () => { const s = wallNow() / 1000; return new Date((s + etOffsetAtSec(s)) * 1000).toISOString().slice(0, 10) }

/** ⭐⭐ E107 — `derive: 'daysSince'`: a placed report series carries its report date's day number (days since
 *  1970-01-01, `pine_financial_uct.report_points`); each bar reads the calendar days from that date to its own day.
 *  ⭐⭐ (2026-12-22, scoring run X056) A BAR OF A WEEK OR A MONTH ends on its last session, so it counts to that session
 *  (never to the day the bar is stamped with: a Friday that was a holiday, a month's 1st). The bar still being made has
 *  not reached its last session: it counts to `today` (New York), the number the daily chart shows at that moment. */
export function deriveDaysSince(series, tfCode = 'D', today = todayInNewYork()) {
  if (!Array.isArray(series)) return series
  const spans = tfCode === 'D' ? null : financialBarSessions(series, tfCode)
  for (let i = 0; i < series.length; i += 1) {
    const row = series[i]
    let day = isoDay(row.t)
    if (tfCode !== 'D') {
      const { open, close } = (spans && spans[i]) || {}
      day = open && close && today >= open && today < close ? today : close
    }
    const v = row.c
    const d = day && typeof v === 'number' && Number.isFinite(v) ? Math.round(dayNum(day) - v) : NaN
    row.o = d; row.h = d; row.l = d; row.c = d
  }
  return series
}

/**
 * ⭐⭐ (2026-12-22, scoring run X056) THE CHARTS A READ IS PLACED ON: the catalogue's own list, or daily, weekly and
 * monthly where it names none. A DAYS-SINCE read is listed as daily, the chart it was written for, but it needs no daily
 * bar: the last report known by a week's or a month's end is one date, and the days from it to that end are a count, so
 * it is placed on all three (`deriveDaysSince`). The move across a report (`gap`) does need the two daily bars around it.
 * ⛔ The server (alerts, scans) and the builder's own list are untouched: they keep to the catalogue, by name.
 */
export function financialChartsOf(read) {
  if (!read || !Array.isArray(read.charts) || read.derive === 'daysSince') return FINANCIAL_TIMEFRAMES
  return read.charts
}

/** ⭐⭐ (2026-12-11, gallery anchored-vwap-earnings) — `opts.latestOnly`: a LATEST-ONLY read (the catalogue's
 *  `latest_report_day`, `UCT_LATEST_EARNINGS_DAYS_SINCE`) holds ONE point by definition: the field has no value on any bar
 *  before it, so those bars are KNOWN `na` (a series that starts late, as TradingView reads one), never withheld as
 *  unknown. Withheld, `na(x)` was never true before the report and `x[1]` ate the first known bar as warm-up, so the
 *  catalogue's own anchor (`not na(x) and na(x[1])`) could never fire: 0 values on all 1,499 AAPL bars. */
export function placeFinancial(gaps, field, bars, tfCode, opts = {}) {
  const sessions = financialBarSessions(bars, tfCode)
  if (!sessions) return { why: 'a chart bar\'s date cannot be read' }
  const n = sessions.length
  const pts = (field && Array.isArray(field.points) ? field.points : [])
    .filter((p) => p && typeof p.knownFrom === 'string' && ISO.test(p.knownFrom))
  const landed = new Array(n).fill(-1)
  pts.forEach((p, k) => {
    const i = firstWhere(n, (j) => sessions[j].close >= p.knownFrom)
    if (i < n) landed[i] = k            // ascending: the newest figure landing on a bar is the one read there
  })
  const vals = new Array(n)
  let cur = -1
  let last = -1
  let unknown = null
  for (let i = 0; i < n; i += 1) {
    // a figure public before the chart's first bar is carried into it, but it did not step there (`gaps_on` reads `na`)
    const stepped = landed[i] >= 0 && (i > 0 || pts[landed[i]].knownFrom >= sessions[0].open)
    if (landed[i] >= 0) cur = landed[i]
    const p = cur >= 0 ? pts[cur] : null
    const known = !!p && typeof p.v === 'number' && Number.isFinite(p.v)
    let why = null
    // before the first figure, a filing could have stepped on any bar with a value UCT does not hold
    // ⭐⭐ … unless the read is latest-only: before its one point the field holds no value, known (`opts.latestOnly`)
    if (!p && opts.latestOnly === true) { vals[i] = NaN; continue }
    if (!p) why = 'before'
    // ⭐ gaps_on reads a figure on its own step bar only (`na` on every other, whatever is in force), so what is
    // unknown there is a GAP's own step bar; gaps_off carries, so a gap or a stale figure is unknown on every bar
    else if (gaps ? stepped && !known : !known) why = 'gap'
    else if (!gaps && typeof p.staleFrom === 'string' && ISO.test(p.staleFrom) && sessions[i].close >= p.staleFrom) why = 'stale'
    if (why) {
      last = i
      unknown = { why, day: isoDay(bars[i].t) }
      continue
    }
    vals[i] = gaps && !stepped ? NaN : p.v
  }
  const from = last + 1
  const series = []
  for (let i = from; i < n; i += 1) series.push({ t: bars[i].t, o: vals[i], h: vals[i], l: vals[i], c: vals[i], v: 0 })
  return { series, from, unknown }
}

/** Mark a placed financial series as E2 marks an event series: a bar before its first row is unknown (withheld by
 *  name), and the record it was placed from (`SERIES_EVENT_RECORD`, family `financial`). */
export function markFinancialSeries(series, record) {
  Object.defineProperty(series, SERIES_UNKNOWN_BEFORE_FIRST, { value: true, enumerable: false })
  Object.defineProperty(series, SERIES_EVENT_RECORD, { value: Object.freeze({ ...record, family: 'financial' }), enumerable: false })
  return series
}

/** ⭐ The per-bar words for a bar a financial read withholds (`FINANCIAL_UNKNOWN_CODE`). */
export function financialUnknownSentence({ symbol, field, period, from, unknown }) {
  const what = `${symbol ? `${symbol}'s ` : ''}\`${field || 'financial figure'}\`${period ? ` (\`${period}\`)` : ''}`
  const at = from ? `Not drawn before ${from}` : 'Not drawn'
  const why = unknown && unknown.why
  if (why === 'gap') {
    return `${at}: on ${unknown.day} UCT did not know a current figure for ${what} (the newest company filing did not yield `
      + 'it), so what this read carries across that bar is not known here.'
  }
  if (why === 'stale') {
    return `${at}: on ${unknown.day} the latest figure UCT held for ${what} described a fiscal period too old to be current `
      + '(no newer company filing yielded it), so it is not carried there.'
  }
  return `${at}: UCT's figures for ${what} come from company filings, and none that yields it had become public before `
    + 'then, so what it read on earlier bars is not known here.'
}

/** The disclosure a plot that reads `request.financial` carries (the member's words; never graded as TradingView's). */
export const FINANCIAL_DATA_WORDS = 'UCT data (company filings)'
export const FINANCIAL_SOURCE_NOTE = 'This script reads `request.financial`. It uses UCT data (company filings), not '
  + "TradingView's figures: each value is dated when its filing became public, which can be days after the earnings "
  + "release, and its figures can differ from TradingView's."

// app/src/components/chart/engine/dataRegistry.js
//
// ⭐⭐ D1 (plan-beat-deepvue 2026-12-12) — THE ONE DATA REGISTRY, the browser's reader. Every read an indicator makes is
// right or refused by name. The registry is DATA (`builder/authoring/dataRegistry.json`): each source an indicator can
// read, its timeframes, history, known gaps, last verification, and the sentences a reply carries (caveat) or a refusal
// says. Twin of `api/services/data_registry.py` (the door's self-check, alerts, scans): both are held to ONE fixture of
// cases (`tests/fixtures/data_registry_cases.json`), so the chart and the server answer every read the same way.
//
// ⛔ Restates nothing it can read: the other-symbol bounds are crossContext.json's, a data id's timeframes the vocabulary's
// own `charts`, and the per-symbol intraday gap (the ffseed ABSENT ledger) is HANDED IN (`noIntraday`): unknown is never
// claimed as absent.
// ⛔ A leaf (JSON only): any module may import it without a cycle.
import REGISTRY from '../builder/authoring/dataRegistry.json'
import CROSS from '../builder/authoring/crossContext.json'
import READS from './ast/formulaDataReads.json'
import READS_UCT from './ast/formulaDataReadsUct.json'
import { DEEPVUE_READS } from './jsLane/deepvueReads.js'

export const DATA_REGISTRY = REGISTRY
export const REGISTRY_CODES = Object.freeze({
  UNSERVABLE: 'other-symbol:unservable',
  AMBIGUOUS: 'other-symbol:ambiguous',
  FAN_OUT: 'other-symbol:fan-out',
  TIMEFRAME: 'script:timeframe',
  UNKNOWN_READ: 'script:data-unknown',
  DATA_TIMEFRAME: 'script:data-timeframe',
  NO_INTRADAY: 'script:no-intraday',
})
const C = REGISTRY_CODES

const VOCAB = new Map([...READS.reads, ...READS_UCT.reads].map((r) => [String(r.ticker).toUpperCase(), r]))
const SOURCES = new Map(REGISTRY.sources.map((s) => [s.id, s]))
const FAMILY_OWNER = new Map(REGISTRY.sources.flatMap((s) => (s.families || []).map((f) => [f, s.id])))
const TICKER_RE = new RegExp(CROSS.tickerPattern)
const AMBIGUOUS = new Set(CROSS.ambiguousBare)
const INTRADAY = REGISTRY.timeframes.intraday
const DAILY = REGISTRY.timeframes.daily

export const registrySource = (id) => {
  const s = SOURCES.get(id)
  if (!s) throw new Error(`no data registry source ${id}`)
  return s
}

/** A chart / read timeframe as the registry's code (`1D` -> `D`), or null. */
export function normTf(tf) {
  if (tf == null) return null
  let t = String(tf).trim().toUpperCase()
  if (!t) return null
  t = REGISTRY.timeframes.aliases[t] || t
  return INTRADAY.includes(t) || DAILY.includes(t) ? t : null
}
export const isIntradayTf = (tf) => INTRADAY.includes(normTf(tf))
/** `15` -> `15-minute`, `D` -> `daily`. */
export function tfWords(tf) {
  const t = normTf(tf) || String(tf)
  return ({ D: 'daily', W: 'weekly', M: 'monthly' })[t] || `${t}-minute`
}
const fmt = (template, kw) => Object.entries(kw).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), template)
const verdict = (kind, read, source, code = null, sentence = '', caveats = []) =>
  ({ kind, read, source, served: code === null, code, sentence, caveats })

/** The source's "approximate" sentence when its last agreement is below its bar, else ''. */
export function approximateSentence(src) {
  const v = src.verification || {}
  if (v.agreement == null || v.bar == null || Number(v.agreement) >= Number(v.bar)) return ''
  return fmt(REGISTRY.approximate, { label: src.label[0].toUpperCase() + src.label.slice(1), agreement: v.agreement,
    against: v.against || 'its source', date: v.date || 'an unknown date', bar: v.bar })
}
/** What a reply carries for a read of `src`: its caveat, else its approximate sentence (never both). */
export function sourceCaveats(src) {
  const c = (src.caveat || '').trim()
  if (c) return [c]
  const a = approximateSentence(src)
  return a ? [a] : []
}

const storeKey = (t) => { const m = /^([A-Z]{1,5})\.([A-Z])$/.exec(t); return m ? `${m[1]}-${m[2]}` : t }

// ── bar.symbol ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const indexRow = (ticker) => (registrySource('index').indexes || {})[String(ticker || '').trim().toUpperCase()] || null

export function indexSentence(ticker) {
  const t = String(ticker).trim().toUpperCase()
  const row = indexRow(t)
  if (!row) return ''
  const dataRead = row.dataRead ? `, but UCT serves it as daily data with bar.data('${row.dataRead}') (daily and monthly charts)` : ''
  const standIn = row.standIn ? ` (on any timeframe, ${row.standIn} stands in as the tradable ETF)` : ''
  return fmt(registrySource('index').refusal, { symbol: t, name: row.name, dataRead, standIn })
}

/** (2026-12-22) a name of market breadth ('ADV-NYSE') is no listing: the UCT data read that serves it, or ''. */
export function breadthReadSentence(ticker) {
  const id = DEEPVUE_READS[String(ticker || '').trim().toUpperCase()]
  return id ? `UCT serves ${String(ticker).trim()} as its own daily count with bar.data('${id}') (daily charts).` : ''
}

/** `bar.symbol(ticker)` on a chart of `chartTf` (null: not known yet). `noIntraday`: the symbols PROVEN to have no
 *  intraday bars, or null when unknown (then nothing is refused for it). */
export function checkSymbol(ticker, chartTf = null, noIntraday = null) {
  const t = String(ticker || '') // ⛔ never trimmed or upper-cased here: a lower-case spelling is no listing (the old guard's rule)
  if (!TICKER_RE.test(t)) {
    return verdict('bar.symbol', t, 'bars.other_symbol', C.UNSERVABLE,
      [fmt(registrySource('bars.other_symbol').refusal, { symbol: t }), breadthReadSentence(t)].filter(Boolean).join(' '))
  }
  if (AMBIGUOUS.has(t)) {
    const sentence = indexSentence(t) || `${t} also names a market index, commodity or breadth series outside the bar `
      + 'store, so which instrument it means cannot be settled; it is not computed.'
    return verdict('bar.symbol', t, indexRow(t) ? 'index' : 'bars.other_symbol', C.AMBIGUOUS, sentence)
  }
  const tf = normTf(chartTf)
  const intraday = INTRADAY.includes(tf)
  if (intraday && noIntraday != null && new Set([...noIntraday].map((s) => String(s).trim())).has(t)) {
    return verdict('bar.symbol', t, 'bars.intraday', C.NO_INTRADAY,
      fmt(registrySource('bars.intraday').refusal, { symbol: t, tf: tfWords(tf) }))
  }
  return verdict('bar.symbol', t, 'bars.other_symbol', null, '',
    sourceCaveats(registrySource(intraday ? 'bars.intraday' : 'bars.daily')))
}

/** The shared other-symbol guard's code (`crossSymbolCode.js` / `alert_user_series.cross_symbol_refusal`), from here. */
export function symbolsRefusalCode(tickers) {
  if (!tickers || !tickers.length) return null
  const vs = tickers.map((t) => checkSymbol(t))
  for (const code of [C.UNSERVABLE, C.AMBIGUOUS]) if (vs.some((v) => v.code === code)) return code
  if (new Set(tickers.map((t) => storeKey(String(t).trim()))).size > CROSS.maxOtherSymbols) return C.FAN_OUT
  return null
}

// ── bar.tf ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function checkTimeframe(code, chartTf = null) {
  const c = String(code || '').trim().toUpperCase()
  const allowed = CROSS.scriptTimeframes
  // (2026-12-31) the minutes read inside each bar (`bar.intrabars`) are declared in the same list
  if (!allowed.includes(c) && !CROSS.scriptIntrabarMinutes.includes(c)) {
    return verdict('bar.tf', c, 'bars.higher_timeframe', C.TIMEFRAME,
      fmt(registrySource('bars.higher_timeframe').refusal, { tf: c, allowed: allowed.join(' or ') }))
  }
  if (c === 'D' && isIntradayTf(chartTf)) {
    return verdict('bar.tf', c, 'bars.daily_on_intraday', null, '', sourceCaveats(registrySource('bars.daily_on_intraday')))
  }
  return verdict('bar.tf', c, 'bars.higher_timeframe', null, '',
    INTRADAY.includes(normTf(c)) ? sourceCaveats(registrySource('bars.intraday')) : [])
}

// ── bar.data ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const baseDataId = (id) => String(id || '').trim().toUpperCase().split('@')[0]

/** The registry source that owns `id`, or null. */
export function dataSource(id) {
  const rid = baseDataId(id)
  for (const s of REGISTRY.sources) if (s.match && new RegExp(s.match).test(rid)) return s.id
  const row = VOCAB.get(rid)
  return row ? (FAMILY_OWNER.get(row.family) || null) : null
}

export function checkData(id, chartTf = null) {
  const rid = baseDataId(id)
  const sid = dataSource(rid)
  if (sid === null) return verdict('bar.data', rid, null, C.UNKNOWN_READ, fmt(REGISTRY.unknownRead, { id: rid }))
  if (sid === 'member_own') return verdict('bar.data', rid, sid)
  const src = registrySource(sid)
  const row = VOCAB.get(rid) || {}
  const tf = normTf(chartTf)
  const charts = (row.charts && row.charts.length) ? row.charts : (src.timeframes || [])
  if (tf !== null && charts.length && !charts.includes(tf)) {
    return verdict('bar.data', rid, sid, C.DATA_TIMEFRAME, fmt(src.dataTimeframeRefusal || REGISTRY.dataTimeframeRefusal,
      { id: rid, tf: tfWords(tf), charts: charts.map(tfWords).join(', ') }))
  }
  const caveats = sourceCaveats(src)
  if (src.estimateMatch && new RegExp(src.estimateMatch).test(rid)) caveats.push(src.estimateCaveat)
  for (const r of Object.values(src.indexes || {})) {
    if (r.dataRead === rid && r.dataCaveat && !caveats.includes(r.dataCaveat)) caveats.push(r.dataCaveat)
  }
  return verdict('bar.data', rid, sid, null, '', caveats)
}

// ── a whole declaration ─────────────────────────────────────────────────────────────────────────────────────────────────
export function checkDeclaration({ symbols = [], timeframes = [], data = [], chartTf = null, noIntraday = null } = {}) {
  const out = symbols.map((t) => checkSymbol(t, chartTf, noIntraday))
  if (symbolsRefusalCode(symbols) === C.FAN_OUT) {
    const listed = [...new Set(symbols.map((t) => String(t).trim()))].sort()
    out.push(verdict('bar.symbol', listed.join(','), 'bars.other_symbol', C.FAN_OUT,
      `This indicator reads ${listed.length} other symbols (${listed.join(', ')}), and one indicator may read at most `
      + `${CROSS.maxOtherSymbols}, so none of them is fetched and nothing that reads them is computed.`))
  }
  return [...out, ...timeframes.map((c) => checkTimeframe(c, chartTf)), ...data.map((d) => checkData(d, chartTf))]
}
export const registryRefusal = (verdicts) => verdicts.find((v) => !v.served) || null
export function registryCaveats(verdicts) {
  const out = []
  for (const v of verdicts) if (v.served) for (const c of v.caveats) if (c && !out.includes(c)) out.push(c)
  return out
}

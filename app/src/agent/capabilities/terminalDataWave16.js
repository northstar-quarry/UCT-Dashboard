// Terminal data wave 16 (gap audit A1 / A2) — four LOCAL-ONLY capabilities over four model-isolated data kinds (MD-1 §4.25):
//   stock.optionsVolatility   options.volatility     one stock's volatility stats, term structure and skew (VOL with OVS)
//   stock.edgarSearch        filings.search         a full-text search of the SEC filing paragraphs UCT has indexed (FSRC)
//   stock.edgarChanges       filings.blackline      what changed between a company's last two 10-K or 10-Q filings (FIL)
//   stock.fundamentalsHistory fundamentals.history   one company's metrics over time, point in time (FUND)
//
// Each answer is built in the browser from ONE read of its own kind and shown to the MEMBER ONLY: every capability is
// `localOnly` (its name is in turn.LOCAL_ONLY_ACTIONS on the server), every kind is model-isolated, and nothing the read
// returns reaches a model provider. All four were isolated as the builder's default; nobody decided otherwise.
//
// What every answer keeps to: the date is the DATA'S OWN (a session, a build time, a filing day, when a filing became public),
// never the time of the ask; a number that does not exist is never 0; a cut list says so and from which end; nothing held
// and a failed read are never "none"; a record, never a forecast; no envelope note is echoed.
//
// Dark by construction: each is registered only while the server serves its own kind (UCT_AGENT_DATA_KINDS, fail closed; an
// isolated kind also needs its own UCT_AGENT_ISOLATED_KINDS entry). Nothing here arms anything.
// ROUTING: no new group (all 56 of turn.MAX_GROUPS are in use). The volatility answer joins wave 3's EXISTING words-only
// `marketBoards` (beside the gamma walls and max pain); the three filing answers join wave 12's `stockResearch` (beside the
// filings feed), as GUESTS (routing.js setGuestAction, AUDIT of #3066): ONLY WHILE IT IS REGISTERED is it listed there, are its
// own words (WAVE16_ROUTE_WORDS) armed there and does the host's title name it (GUEST_PHRASES); with none of its guests a host
// is exactly routing.js's, so each host keeps the size its own wave pins and a dark server routes as before.
import { registerCapability } from '../capabilities'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'
import { GROUPS, setGuestAction } from '../routing'
import { stampET } from './marketDataFacts'
import { kindServed, usable, noRead, plural, dayText, money, NO_TURN } from './terminalDataFormat'
import { formatNumber, formatCompactTerminal } from '../../lib/presentation/presentationPrimitives'

export const KINDS = Object.freeze({ vol: 'options.volatility', search: 'filings.search', changes: 'filings.blackline', fund: 'fundamentals.history' })
export const CAPABILITIES = Object.freeze({ vol: 'stock.optionsVolatility', search: 'stock.edgarSearch', changes: 'stock.edgarChanges', fund: 'stock.fundamentalsHistory' })
export const PANELS = Object.freeze({ vol: 'VOL and OVS', search: 'FSRC', changes: 'FIL', fund: 'FUND' })
/** the existing words-only group each capability joins (routing.js lists it there by action) */
export const ROUTE_GROUPS = Object.freeze({ vol: 'marketBoards', search: 'stockResearch', changes: 'stockResearch', fund: 'stockResearch' })
export const NOT_ADVICE = 'not a forecast and not advice'
export const SEARCH_DEFAULT_ROWS = 10
export const SEARCH_MAX_ROWS = 40
export const CHANGES_DEFAULT_ROWS = 3
export const CHANGES_MAX_ROWS = 10
export const FUND_DEFAULT_ROWS = 4
export const FUND_MAX_ROWS = 12
const TEXT_ROWS = 6
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const int = (v) => (Number.isInteger(v) ? v : null)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
const list = (v) => (Array.isArray(v) ? v.filter(r => r && typeof r === 'object') : [])
const clamp = (v, max, fallback) => (Number.isInteger(v) ? Math.min(Math.max(v, 1), max) : fallback)
const count = (n) => formatNumber(n, { decimals: 0 })
const shortDay = (ymd) => (dayText(ymd) || '').replace(/^\w+, /, '') || null
const unclean = (what, none) => ({ text: `I couldn't read ${what}: UCT's data did not answer cleanly. ${none}` })
const more = (n) => `${n} more ${n === 1 ? 'is' : 'are'} in the table.`
const TICKER = /^[A-Z0-9]{1,10}(?:-[A-Z0-9]{1,4}){0,2}$/
const tickerOf = (s) => { const t = String(s || '').trim().toUpperCase().replace(/^\$/, '').replace(/\./g, '-'); return TICKER.test(t) ? t : null }
const askStock = (what, none) => ({ text: `Which stock's ${what} should I read? Give me one ticker. ${none}` })
const at = (iso, fetched) => (str(iso) ? stampET(iso, fetched) : null)
const volPct = (v) => (num(v) === null ? null : `${(v * 100).toFixed(1)}%`)                 // the vendor's IV and UCT's HV are fractions
const volPts = (v) => (num(v) === null ? null : `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v * 100).toFixed(1)} vol points`)

// ── stock.optionsVolatility ← options.volatility ─────────────────────────────────────────────────────────────────────
export const VOL_RECORD = `Realized volatility is computed from daily closes; implied volatility is the vendor's, with UCT's arithmetic over it: ${NOT_ADVICE}.`
const VOL_NONE = 'No volatility figure is stated. That is not the same as no volatility.'

/** Pure: an `options.volatility` envelope → the answer. */
export function answerFromVolatility(envl) {
  const sym = str(envl?.data?.symbol) || str(envl?.params_echo?.symbol) || 'the stock'
  const what = `${sym}'s volatility`
  if (!usable(envl)) return { text: noRead(what, envl, 'it is not held on the server (it is kept a minute after the VOL or OVS panel works it out, and this answer never reads bars or an option chain), or the read failed. Open VOL in UCT, then ask again', VOL_NONE) }
  const d = envl.data
  const stats = obj(d.stats)
  const term = obj(d.term)
  const skew = obj(d.skew)
  if (!stats || !term || !skew) return unclean(what, VOL_NONE)
  const lines = [`${sym}'s volatility as UCT holds it:`]
  const rows = []
  if (stats.state === 'off') lines.push('The volatility stats are switched off on this server.')
  else if (stats.state !== 'held') lines.push(`The volatility stats for ${sym} are not held. That is not the same as none.`)
  else {
    const rv = obj(stats.realized) || {}
    if (rv.state === 'held') {
      const hv = [['hv10', '10'], ['hv20', '20'], ['hv30', '30']].map(([k, n]) => `${n} sessions ${volPct(rv[k]) || 'not computed'}`)
      lines.push(`• Realized (close to close, through ${shortDay(rv.through) || 'a session it does not give'}): ${hv.join(', ')}`)
      for (const [k, n] of [['hv10', '10'], ['hv20', '20'], ['hv30', '30']]) rows.push({ what: `Realized ${n} sessions`, value: volPct(rv[k]) || 'n/a', when: shortDay(rv.through) || 'n/a' })
    } else lines.push('• Realized volatility: the daily closes are not held, so it is not stated.')
    if (stats.iv30_state === 'held') {
      lines.push(`• 30-day constant-maturity implied volatility: ${volPct(stats.iv30) || 'not computed (the expirations held do not bracket 30 days)'}`)
      lines.push(`• Variance risk premium (30-day IV minus 30-session realized): ${volPts(stats.vrp_points) || 'not stated (one side is missing)'}`)
      rows.push({ what: '30-day implied', value: volPct(stats.iv30) || 'n/a', when: at(stats.iv30_built_at, envl.fetched_at) || 'n/a' })
      rows.push({ what: 'Risk premium', value: volPts(stats.vrp_points) || 'n/a', when: at(stats.iv30_built_at, envl.fetched_at) || 'n/a' })
    } else lines.push('• 30-day implied volatility: no option chain is held, so it is not stated.')
  }
  if (term.state === 'off') lines.push('The term structure is switched off on this server.')
  else if (term.state !== 'held') lines.push(`The term structure for ${sym} is not held. That is not the same as none.`)
  else {
    lines.push(`At-the-money implied volatility by expiration (built from a chain ${at(term.built_at, envl.fetched_at) || 'at a time it does not give'}, UCT's own time):`)
    for (const p of list(term.points).slice(0, TEXT_ROWS)) lines.push(`• ${shortDay(p.expiration)}${int(p.dte) !== null ? ` (${plural(p.dte, 'day')})` : ''}: ${volPct(p.atm_iv) || `not stated${str(p.reason) ? ` (${p.reason})` : ''}`}`)
    if (list(term.points).length > TEXT_ROWS) lines.push(more(list(term.points).length - TEXT_ROWS))
    if (term.cut) lines.push(`${count(term.total)} expirations are held and the nearest ${count(term.count)} are in this answer: the far end is cut.`)
    for (const p of list(term.points)) rows.push({ what: `ATM IV ${shortDay(p.expiration) || ''}`.trim(), value: volPct(p.atm_iv) || 'n/a', when: at(term.built_at, envl.fetched_at) || 'n/a' })
  }
  if (skew.state === 'off') lines.push('The skew table is switched off on this server.')
  else if (skew.state !== 'held') lines.push(`The skew table for ${sym} is not held. That is not the same as none.`)
  else {
    lines.push(`Skew by expiration, risk reversal (call IV minus put IV) and butterfly at 25 delta (built ${at(skew.built_at, envl.fetched_at) || 'at a time it does not give'}):`)
    for (const r of list(skew.tenors).slice(0, TEXT_ROWS)) lines.push(`• ${shortDay(r.expiration)}: risk reversal ${volPts(r.rr_25d) || 'not stated'}, butterfly ${volPts(r.bf_25d) || 'not stated'}`)
    if (skew.cut) lines.push(`${count(skew.total)} expirations are held and the nearest ${count(skew.count)} are in this answer: the far end is cut.`)
  }
  lines.push(VOL_RECORD)
  const facts = { symbol: sym, iv30: stats.state === 'held' ? num(stats.iv30) : null, hv30: stats.state === 'held' ? num(obj(stats.realized)?.hv30) : null }
  if (!rows.length) return { text: lines.join('\n'), facts }
  return { text: lines.join('\n'), facts, table: { columns: [{ key: 'what', label: 'What' }, { key: 'value', label: 'Value' }, { key: 'when', label: 'As of' }], rows } }
}

export async function answerVolatility(args = {}) {
  const sym = tickerOf(args.symbol)
  if (!sym) return askStock('volatility', VOL_NONE)
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read ${sym}'s volatility: ${NO_TURN}.` }
  const envl = await readData('options.volatility', { symbol: sym }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromVolatility(envl)
}

// ── stock.edgarSearch ← filings.search ──────────────────────────────────────────────────────────────────────────────
export const SEARCH_RECORD = 'Each hit is the filing\'s own words around the match, not a summary and not advice.'
const SEARCH_NONE = 'No match is stated. That is not the same as the company never saying it.'
export const FORM_WORDS = Object.freeze({ '10-k': '10-K', '10k': '10-K', annual: '10-K', '10-q': '10-Q', '10q': '10-Q', quarterly: '10-Q' })
export const SECTION_WORDS = Object.freeze({ risk: 'risk', risks: 'risk', 'risk factors': 'risk', mdna: 'mdna', 'md&a': 'mdna', mda: 'mdna', 'management discussion': 'mdna' })
const formOf = (v) => (str(v) ? FORM_WORDS[str(v).toLowerCase()] || undefined : null)
const sectionOf = (v) => (str(v) ? SECTION_WORDS[str(v).toLowerCase()] || undefined : null)

/** Pure: a `filings.search` envelope → the answer. */
export function answerFromFilingSearch(envl) {
  const sym = str(envl?.data?.symbol) || str(envl?.params_echo?.symbol)
  const what = `the filings${sym ? ` of ${sym}` : ''} UCT has indexed`
  if (!usable(envl)) return { text: noRead(what, envl, 'they are not indexed on the server (this answer never asks the SEC or starts an index), or the read failed. FSRC in UCT searches its own filings', SEARCH_NONE) }
  const d = envl.data
  if (!Array.isArray(d.hits)) return unclean(what, SEARCH_NONE)
  const hits = list(d.hits)
  const scope = sym ? `${sym}'s newest 10-K and 10-Q` : 'the newest 10-K and 10-Q of every company indexed'
  const lines = [`"${str(d.query) || ''}" in ${scope}, risk factors and MD&A only, best match first${d.indexed_at ? ` (indexed ${at(d.indexed_at, envl.fetched_at)}, UCT's own time)` : ''}:`]
  if (!hits.length) lines.push('No paragraph matched in the filings held. That is not the same as the company never saying it.')
  for (const h of hits.slice(0, TEXT_ROWS)) lines.push(`• ${h.symbol} ${h.form}${shortDay(h.filed) ? ` filed ${shortDay(h.filed)}` : ''}, ${str(h.section_label) || 'a section'}: "${str(h.snippet) || ''}"`)
  if (hits.length > TEXT_ROWS) lines.push(more(hits.length - TEXT_ROWS))
  if (d.cut) lines.push(`More paragraphs matched than the ${count(hits.length)} in this answer: the weaker matches are cut.`)
  lines.push(SEARCH_RECORD)
  const facts = { query: str(d.query), symbol: sym || null, shown: hits.length }
  if (!hits.length) return { text: lines.join('\n'), facts }
  return { text: lines.join('\n'), facts,
    table: { columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'form', label: 'Form' }, { key: 'filed', label: 'Filed' }, { key: 'section', label: 'Section' }, { key: 'snippet', label: 'Words' }],
      rows: hits.map(h => ({ symbol: h.symbol, form: h.form, filed: shortDay(h.filed) || 'n/a', section: str(h.section_label) || 'n/a', snippet: str(h.snippet) || 'n/a' })) } }
}

export async function answerFilingSearch(args = {}) {
  const query = str(args.query)
  if (!query) return { text: `Which words should I search the filings for? ${SEARCH_NONE}` }
  const sym = args.symbol == null || !str(args.symbol) ? null : tickerOf(args.symbol)
  if (sym === null && str(args.symbol)) return askStock('filings', SEARCH_NONE)
  const form = formOf(args.form)
  const section = sectionOf(args.section)
  if (form === undefined || section === undefined) return { text: `Should I search the 10-K or the 10-Q, and the risk factors or the MD&A (or all of them)? ${SEARCH_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't search the filings: ${NO_TURN}.` }
  const envl = await readData('filings.search', { query: query.slice(0, 400), symbol: sym, form, section, rows: clamp(args.rows, SEARCH_MAX_ROWS, SEARCH_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromFilingSearch(envl)
}

// ── stock.edgarChanges ← filings.blackline ──────────────────────────────────────────────────────────────────────────
export const CHANGES_RECORD = 'A comparison of the two filings\' own words, not a summary and not advice.'
const CHANGES_NONE = 'No change is stated. That is not the same as no changes.'

/** Pure: a `filings.blackline` envelope → the answer. */
export function answerFromFilingChanges(envl) {
  const sym = str(envl?.data?.symbol) || str(envl?.params_echo?.symbol) || 'the company'
  const form = str(envl?.data?.form) || str(envl?.params_echo?.form) || '10-K'
  const what = `what changed in ${sym}'s ${form}`
  if (!usable(envl)) return { text: noRead(what, envl, 'the comparison is not held on the server (it is worked out the first time FIL is opened for it, and this answer never asks the SEC), or the read failed. Open FIL in UCT, then ask again', CHANGES_NONE) }
  const d = envl.data
  const sections = list(d.sections)
  if (!sections.length) return unclean(what, CHANGES_NONE)
  const newer = obj(d.newer) || {}
  const older = obj(d.older) || {}
  const lines = [`What changed between ${sym}'s ${form} filed ${shortDay(newer.filing_date) || 'on a day it does not give'} and the one filed ${shortDay(older.filing_date) || 'on a day it does not give'}, paragraph by paragraph:`]
  const rows = []
  for (const s of sections) {
    const c = obj(s.counts)
    if (s.state !== 'ok' || !c) { lines.push(`• ${s.label}: not compared${str(s.reason) ? ` (${s.reason})` : ''}. That is not the same as no changes.`); continue }
    const n = (k) => (int(c[k]) !== null ? count(c[k]) : 'n/a')
    lines.push(`• ${s.label}: ${n('added')} added, ${n('removed')} removed, ${n('changed')} changed (${n('boilerplate_changed')} only in years, dates or figures), ${n('moved')} moved, ${n('unchanged')} unchanged`)
    for (const t of (Array.isArray(s.added) ? s.added : []).slice(0, 2)) lines.push(`  New: "${t}"`)
    for (const t of (Array.isArray(s.removed) ? s.removed : []).slice(0, 2)) lines.push(`  Gone: "${t}"`)
    rows.push({ section: s.label, added: n('added'), removed: n('removed'), changed: n('changed'), unchanged: n('unchanged') })
  }
  lines.push(CHANGES_RECORD)
  const facts = { symbol: sym, form, newer: newer.filing_date || null, older: older.filing_date || null }
  if (!rows.length) return { text: lines.join('\n'), facts }
  return { text: lines.join('\n'), facts,
    table: { columns: [{ key: 'section', label: 'Section' }, { key: 'added', label: 'Added' }, { key: 'removed', label: 'Removed' }, { key: 'changed', label: 'Changed' }, { key: 'unchanged', label: 'Unchanged' }], rows } }
}

export async function answerFilingChanges(args = {}) {
  const sym = tickerOf(args.symbol)
  if (!sym) return askStock('filing changes', CHANGES_NONE)
  const form = formOf(args.form)
  if (form === undefined) return { text: `Should I compare the last two 10-K or the last two 10-Q filings? ${CHANGES_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read what changed in ${sym}'s filings: ${NO_TURN}.` }
  const envl = await readData('filings.blackline', { symbol: sym, form: form || '10-K', rows: clamp(args.rows, CHANGES_MAX_ROWS, CHANGES_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromFilingChanges(envl)
}

// ── stock.fundamentalsHistory ← fundamentals.history ─────────────────────────────────────────────────────────────────
export const FUND_RECORD = `Each value as it was known when its filing became public, from the SEC's XBRL data: a record, ${NOT_ADVICE}.`
const FUND_NONE = 'No figure is stated. That is not the same as no results.'
/** the member's words → the store's own series ids (fundamentals_pit/catalog.py) */
export const METRIC_WORDS = Object.freeze({
  revenue: ['revenue_ttm'], sales: ['revenue_ttm'], 'quarterly revenue': ['revenue_q'], eps: ['eps_diluted_ttm'], earnings: ['eps_diluted_ttm'],
  'quarterly eps': ['eps_diluted_q'], 'net income': ['net_income_ttm'], profit: ['net_income_ttm'],
  margins: ['gross_margin_ttm', 'operating_margin_ttm', 'net_margin_ttm'], margin: ['gross_margin_ttm', 'operating_margin_ttm', 'net_margin_ttm'],
  'gross margin': ['gross_margin_ttm'], 'operating margin': ['operating_margin_ttm'], 'net margin': ['net_margin_ttm'],
  'free cash flow': ['fcf_ttm'], fcf: ['fcf_ttm'], 'cash flow': ['operating_cash_flow_ttm', 'fcf_ttm'],
  growth: ['revenue_growth_ttm', 'eps_growth_ttm'], 'revenue growth': ['revenue_growth_ttm'], 'eps growth': ['eps_growth_ttm'],
  roe: ['roe_ttm'], roa: ['roa_ttm'], cash: ['cash'], assets: ['assets'], liabilities: ['liabilities'], equity: ['equity'], shares: ['shares_outstanding'],
})
/** "revenue, margins and eps" → series ids (null = the store's default set; undefined = a word it cannot read) */
export function metricsOf(v) {
  const s = str(v)
  if (!s) return null
  const out = []
  for (const part of s.toLowerCase().split(/\s*(?:,|\+|\band\b|&|\/)\s*/).map(x => x.trim()).filter(Boolean)) {
    const ids = METRIC_WORDS[part]
    if (!ids) return undefined
    for (const id of ids) if (!out.includes(id)) out.push(id)
  }
  return out.length ? out.slice(0, 12) : null
}
const fundValue = (v, unit) => {
  if (num(v) === null) return null
  if (unit === 'usd') return formatCompactTerminal(v, { money: true, absent: null })
  if (unit === 'usd_per_share') return money(v)
  if (unit === 'percent') return `${v.toFixed(1)}%`
  if (unit === 'ratio') return `${v.toFixed(2)}x`
  if (unit === 'shares') return formatCompactTerminal(v, { absent: null })
  return formatNumber(v, { decimals: 2 })
}

/** Pure: a `fundamentals.history` envelope → the answer. */
export function answerFromFundamentals(envl) {
  const sym = str(envl?.data?.symbol) || str(envl?.params_echo?.symbol) || 'the company'
  const what = `${sym}'s metrics over time`
  if (!usable(envl)) return { text: noRead(what, envl, 'they are not held on the server (they are kept a few minutes after the FUND panel reads them, and this answer never downloads them), or the read failed. Open FUND in UCT, then ask again at once', FUND_NONE) }
  const d = envl.data
  const metrics = list(d.metrics)
  if (!metrics.length) return unclean(what, FUND_NONE)
  const lines = [`${sym}${str(d.name) ? ` (${d.name})` : ''} over time, each value as known when its filing became public:`]
  const rows = []
  for (const m of metrics) {
    const pts = list(m.points)
    const shown = pts.map(p => `${fundValue(p.value, m.unit) || 'no value'}${shortDay(p.period_end) ? ` (period to ${shortDay(p.period_end)})` : ''}`)
    lines.push(`• ${m.name}: ${shown.join(', ')}`)
    if (m.cut) lines.push(`  ${count(m.total)} values are held and the newest ${count(m.count)} are in this answer: the older end is cut.`)
    for (const p of pts) rows.push({ metric: m.name, period: shortDay(p.period_end) || 'n/a', value: fundValue(p.value, m.unit) || 'n/a', public: shortDay((str(p.effective) || '').slice(0, 10)) || 'n/a' })
  }
  if (Array.isArray(d.missing) && d.missing.length) lines.push(`${plural(d.missing.length, 'metric is', 'metrics are')} not carried for ${sym} (never 0).`)
  if (d.withheld_split_sensitive) lines.push('Per-share values that depend on the split history are withheld: the split history is unverified.')
  lines.push('A value updates when the 10-Q or 10-K is filed, which can follow the earnings release by days.')
  lines.push(FUND_RECORD)
  const facts = { symbol: sym, metrics: metrics.map(m => m.id) }
  return { text: lines.join('\n'), facts,
    table: { columns: [{ key: 'metric', label: 'Metric' }, { key: 'period', label: 'Period end' }, { key: 'value', label: 'Value' }, { key: 'public', label: 'Public' }], rows } }
}

export async function answerFundamentals(args = {}) {
  const sym = tickerOf(args.symbol)
  if (!sym) return askStock('metrics over time', FUND_NONE)
  const series = metricsOf(args.metrics)
  if (series === undefined) return { text: `Which metrics should I read: revenue, EPS, margins, free cash flow or growth? ${FUND_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read ${sym}'s metrics over time: ${NO_TURN}.` }
  const envl = await readData('fundamentals.history', { symbol: sym, series, rows: clamp(args.rows, FUND_MAX_ROWS, FUND_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromFundamentals(envl)
}

// ── routing words (armed on each capability's own existing group only while it is registered) ────────────────────────────
const NOT_A_SCREEN = '^(?!.*\\b(?:scans?|screens?|screener|filters?|find stocks|alerts?|notify|widgets?|page|tab|panel|watchlists?|my|portfolio|positions?)\\b)'
const NOT_A_MEANING = '(?!.*\\b(?:explain|define|definition|meaning|means?|calculated|how (?:is|are|do|does) .* (?:work|works))\\b)'
  + '(?!what(?:\'s|’s| is| are) (?:an? |the )?(?:volatility|implied volatility|a vol surface|volatility surface|skew|a risk reversal|a 10-?k|a 10-?q|blackline|fundamentals)\\W*$)'
const OURS = `${NOT_A_SCREEN}${NOT_A_MEANING}`
export const WAVE16_ROUTE_WORDS = Object.freeze({
  vol: [
    new RegExp(`${OURS}.*\\b(?:vol(?:atility)? surface|vol(?:atility)? stats|volatility term structure|iv term structure|term structure of (?:implied )?vol(?:atility)?)\\b`),
    new RegExp(`${OURS}.*\\b(?:variance risk premium|(?:options|vol|volatility|iv) skew|risk reversals?|skew (?:on|for|of|in) (?:the )?\\$?[a-z]{1,5})\\b`),
    new RegExp(`${OURS}.*\\b30[- ]day (?:implied vol(?:atility)?|iv)\\b`),
  ],
  search: [
    new RegExp(`${OURS}.*\\bsearch (?:the |its |their |[a-z]{1,5}(?:'s|’s)? )?(?:sec )?(?:filings?|10-?ks?|10-?qs?|risk factors|md&a)\\b`),
    new RegExp(`${OURS}.*\\b(?:filings?|10-?ks?|10-?qs?|risk factors|md&a) (?:that )?(?:mentions?|mentioning|talking about|that talk about|discussing)\\b`),
    new RegExp(`${OURS}.*\\b(?:mentions?|mentioned) (?:of )?.*\\bin (?:the |its |their |[a-z]{1,5}(?:'s|’s)? )?(?:sec )?(?:filings?|10-?ks?|10-?qs?|risk factors|md&a)\\b`),
  ],
  changes: [
    new RegExp(`${OURS}.*\\bwhat changed in (?:the |its |their |[a-z]{1,5}(?:'s|’s) )?(?:latest |last |new(?:est)? )?(?:10-?k|10-?q|annual report|risk factors)\\b`),
    new RegExp(`${OURS}.*\\b(?:filing|10-?k|10-?q|risk factor) (?:changes|blackline|diff)\\b|^${OURS.slice(1)}.*\\bnew risk factors\\b`),
    new RegExp(`${OURS}.*\\bcompare (?:the |its |their |[a-z]{1,5}(?:'s|’s) )?(?:last two|two latest|latest two) (?:10-?ks|10-?qs|annual reports|filings)\\b`),
  ],
  fund: [
    new RegExp(`${OURS}.*\\b(?:revenue|sales|eps|earnings|margins?|free cash flow|fcf|fundamentals) (?:over time|history|trend|by quarter|each quarter|quarter by quarter)\\b`),
    new RegExp(`${OURS}.*\\bhistor(?:y|ical) (?:of )?(?:the |its |[a-z]{1,5}(?:'s|’s)? )?(?:revenue|eps|margins?|fundamentals|free cash flow)\\b`),
    new RegExp(`${OURS}.*\\bpoint[- ]in[- ]time fundamentals\\b`),
  ],
})
/** what each guest adds to its host's title while it is there (routing.js guestTitle) */
export const GUEST_PHRASES = Object.freeze({ vol: 'options volatility', search: 'filing search', changes: 'filing changes', fund: 'fundamentals history' })
/** Adds (or takes back) ONE capability on its own existing group: listed by action, its words, and the group's title. */
function armRoutes(key, on) {
  const g = GROUPS.find(x => x.id === ROUTE_GROUPS[key])
  if (!g) return
  setGuestAction(g.id, CAPABILITIES[key], on, GUEST_PHRASES[key])
  for (const re of WAVE16_ROUTE_WORDS[key]) {
    const i = g.words.indexOf(re)
    if (on && i < 0) g.words.push(re)
    if (!on && i >= 0) g.words.splice(i, 1)
  }
}

// ── registration: each capability only while the server serves ITS kind ───────────────────────────────────────────────
// ⚠️ THE WORDS OF A NAME, A SUMMARY AND ITS HINTS JOIN THE TYPO LEXICON (nl/lexicon.js: every lowercase word of three letters
// or more; a word in CAPITALS does not), so the text below is written in CAPITALS (agentTerminalDataWave16.test.js). No
// argument carries an enum.
const TARGET_HINT = 'target = the ref of the stockData entry.'
const NO_FIGURES = 'reply: one short line, no figures.'
const HELD_ONLY = 'Answered only from what the SERVER already HOLDS, so it may say none is held.'
const nullStr = { type: ['string', 'null'] }
const nullInt = { type: ['integer', 'null'] }
const COMMON = Object.freeze({ surfaces: ['*'], target: 'market', query: true })
const SPECS = {
  vol: () => registerCapability({ ...COMMON,
    name: 'stock.optionsVolatility',      // a LITERAL: the server's local-only mirror rail reads it (tests/test_uct_agent_breadth.py)
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'ONE STOCK\'s VOLATILITY as UCT HOLDS it (VOL and OVS): REALIZED VOLATILITY over 10, 20 and 30 SESSIONS, the 30-DAY IMPLIED VOLATILITY and the VARIANCE RISK PREMIUM, AT-THE-MONEY IV BY EXPIRATION (TERM STRUCTURE) and the 25-DELTA RISK REVERSAL and BUTTERFLY (SKEW). '
      + 'For "VOL SURFACE", "REALIZED VOLATILITY", "SKEW".',
    hints: `${TARGET_HINT} SYMBOL = ONE TICKER. EACH PART HAS its OWN TIME (the LAST SESSION, or when UCT BUILT it from a CHAIN): never today. Not ADVICE. ${HELD_ONLY} `
      + `IV HISTORY, IV RANK and the EXPECTED MOVE are not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false },
    answer: (_snap, args) => answerVolatility(args || {}),
  }),
  search: () => registerCapability({ ...COMMON,
    name: 'stock.edgarSearch',           // a LITERAL: the server's local-only mirror rail reads it
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'A FULL-TEXT SEARCH of the SEC FILINGS UCT has INDEXED (FSRC): the RISK FACTORS and MD&A of EACH COMPANY\'s NEWEST 10-K and 10-Q, for ONE COMPANY or EVERY COMPANY INDEXED, BEST MATCH FIRST, EACH HIT with its FILING DAY and the FILING\'s OWN WORDS. '
      + 'For "SEARCH the FILINGS for", "10-K MENTIONS of".',
    hints: `${TARGET_HINT} QUERY = the WORDS to FIND (AND, OR, NOT, "PHRASE", NEAR/5 WORK). SYMBOL = ONE TICKER or null for EVERY COMPANY. FORM = 10-K, 10-Q or null. SECTION = RISK, MDNA or null. ROWS 1-${SEARCH_MAX_ROWS} (null = ${SEARCH_DEFAULT_ROWS}). EACH HIT HAS its FILING DAY: never today. ${HELD_ONLY} `
      + `The LATEST FILINGS FEED and EARNINGS CALL TEXT are not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { query: { type: 'string' }, symbol: nullStr, form: nullStr, section: nullStr, rows: nullInt }, required: ['query', 'symbol', 'form', 'section', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerFilingSearch(args || {}),
  }),
  changes: () => registerCapability({ ...COMMON,
    name: 'stock.edgarChanges',          // a LITERAL: the server's local-only mirror rail reads it
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'WHAT CHANGED BETWEEN ONE COMPANY\'s LAST TWO 10-K (or 10-Q) FILINGS (FIL): PER SECTION (RISK FACTORS, MD&A) HOW MANY PARAGRAPHS were ADDED, REMOVED, CHANGED and MOVED, with the NEW and REMOVED PARAGRAPHS\' OWN WORDS. '
      + 'For "WHAT CHANGED in the 10-K", "NEW RISK FACTORS".',
    hints: `${TARGET_HINT} SYMBOL = ONE TICKER. FORM = 10-K or 10-Q (null = 10-K). ROWS 1-${CHANGES_MAX_ROWS} PARAGRAPHS (null = ${CHANGES_DEFAULT_ROWS}). The date is the NEWER FILING\'s DAY: never today. ${HELD_ONLY} `
      + `A SEARCH of the FILINGS is not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { symbol: { type: 'string' }, form: nullStr, rows: nullInt }, required: ['symbol', 'form', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerFilingChanges(args || {}),
  }),
  fund: () => registerCapability({ ...COMMON,
    name: 'stock.fundamentalsHistory',    // a LITERAL: the server's local-only mirror rail reads it
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'ONE COMPANY\'s METRICS OVER TIME (FUND): REVENUE, EPS, MARGINS, FREE CASH FLOW, GROWTH and MORE, EACH VALUE as KNOWN WHEN its 10-Q or 10-K BECAME PUBLIC, from the SEC\'s XBRL DATA, NEWEST LAST. '
      + 'For "REVENUE HISTORY", "MARGINS OVER TIME".',
    hints: `${TARGET_HINT} SYMBOL = ONE TICKER. METRICS = WORDS like REVENUE, EPS, MARGINS, FREE CASH FLOW, GROWTH (null = the USUAL SET). ROWS 1-${FUND_MAX_ROWS} VALUES PER METRIC (null = ${FUND_DEFAULT_ROWS}). EACH VALUE HAS its OWN DAY: never today. A RECORD, not a FORECAST. ${HELD_ONLY} `
      + `TODAY\'s PROFILE NUMBERS and ESTIMATES are not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { symbol: { type: 'string' }, metrics: nullStr, rows: nullInt }, required: ['symbol', 'metrics', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerFundamentals(args || {}),
  }),
}
const unregister = {}

/** Idempotent; registers each of the four ONLY while the server serves its kind. Returns the names registered by this call. */
export function registerTerminalWave16Capabilities() {
  const added = []
  for (const key of Object.keys(KINDS)) {
    if (unregister[key] || !kindServed(KINDS[key])) continue
    unregister[key] = SPECS[key]()
    armRoutes(key, true)
    added.push(CAPABILITIES[key])
  }
  return added
}
export const _resetTerminalWave16ForTest = () => {
  for (const k of Object.keys(unregister)) { unregister[k]?.(); delete unregister[k] }
  for (const k of Object.keys(WAVE16_ROUTE_WORDS)) armRoutes(k, false)
}

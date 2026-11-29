// Terminal data wave 15 (gap audit N-A4 / N-A5) — three LOCAL-ONLY capabilities over three model-isolated data kinds (MD-1 §4.24):
//   stock.ftdMarket        market.failsToDeliver    the market's biggest SEC fails to deliver in the newest period (the bare FTD)
//   stock.oiChangeMarket   options.oiChangeMarket   the biggest open-interest changes across the market (the bare OIC)
//   stock.relatedPeers     peers.related            one stock's licensed related companies (PEER's held list)
//
// Each answer is built in the browser from ONE read of its own kind and shown to the MEMBER ONLY: every capability is
// `localOnly` (its name is in turn.LOCAL_ONLY_ACTIONS on the server), every kind is model-isolated, and nothing the read
// returns reaches a model provider. All three were isolated as the builder's default; nobody decided otherwise.
//
// What every answer keeps to: the date is the DATA'S OWN (a settlement date, a logged session, when the vendor was asked),
// never the time of the ask; a number that does not exist is never 0; a cut list says so and from which end; nothing held
// and a failed read are never "none"; a record, never a forecast; no envelope note is echoed.
//
// Dark by construction: each is registered only while the server serves its own kind (UCT_AGENT_DATA_KINDS, fail closed; an
// isolated kind also needs its own UCT_AGENT_ISOLATED_KINDS entry). Nothing here arms anything.
// ROUTING: no new group (all 56 of turn.MAX_GROUPS are in use). All three join wave 11's EXISTING words-only `marketTables`
// group as GUESTS (routing.js setGuestAction, AUDIT of #3066): ONLY WHILE IT IS REGISTERED is each listed there, are its own
// words (WAVE15_ROUTE_WORDS) armed there and does the group's title name it (GUEST_PHRASES); with none of them the group is
// exactly routing.js's, so it keeps the size wave 11 pins and a dark server routes as before.
import { registerCapability } from '../capabilities'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'
import { GROUPS, setGuestAction } from '../routing'
import { stampET } from './marketDataFacts'
import { kindServed, usable, noRead, plural, dayText, money, NO_TURN } from './terminalDataFormat'
import { formatNumber } from '../../lib/presentation/presentationPrimitives'

export const KINDS = Object.freeze({ ftd: 'market.failsToDeliver', oic: 'options.oiChangeMarket', peers: 'peers.related' })
export const CAPABILITIES = Object.freeze({ ftd: 'stock.ftdMarket', oic: 'stock.oiChangeMarket', peers: 'stock.relatedPeers' })
export const PANELS = Object.freeze({ ftd: 'FTD', oic: 'OIC', peers: 'PEER' })
export const ROUTE_GROUP = 'marketTables'
export const NOT_ADVICE = 'not a forecast and not advice'
export const FTD_DEFAULT_ROWS = 15
export const FTD_MAX_ROWS = 50
export const OIC_DEFAULT_ROWS = 15
export const OIC_MAX_ROWS = 50
export const PEERS_DEFAULT_ROWS = 10
export const PEERS_MAX_ROWS = 20
const TEXT_ROWS = 6
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const int = (v) => (Number.isInteger(v) ? v : null)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const list = (v) => (Array.isArray(v) ? v.filter(r => r && typeof r === 'object') : [])
const clamp = (v, max, fallback) => (Number.isInteger(v) ? Math.min(Math.max(v, 1), max) : fallback)
const count = (n) => formatNumber(n, { decimals: 0 })
const signed = (n) => (int(n) === null ? 'n/a' : `${n > 0 ? '+' : n < 0 ? '-' : ''}${count(Math.abs(n))}`)
const pctText = (v) => (num(v) === null ? null : `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v).toFixed(1)}%`)
const shortDay = (ymd) => (dayText(ymd) || '').replace(/^\w+, /, '') || null
const more = (n) => `${n} more ${n === 1 ? 'is' : 'are'} in the table.`
const TICKER = /^[A-Z0-9]{1,10}(?:-[A-Z0-9]{1,4}){0,2}$/
const tickerOf = (s) => { const t = String(s || '').trim().toUpperCase().replace(/^\$/, '').replace(/\./g, '-'); return TICKER.test(t) ? t : null }

// ── stock.ftdMarket ← market.failsToDeliver ──────────────────────────────────────────────────────────────────────────
export const FTD_RECORD = `The SEC's fails-to-deliver file as UCT holds it: a record, ${NOT_ADVICE}.`
const FTD_NONE = 'No fail is stated. That is not the same as no fails.'
export const FTD_RANK_WORDS = Object.freeze({ shares: 'shares', share: 'shares', size: 'shares', value: 'value', dollars: 'value', dollar: 'value' })

/** Pure: a `market.failsToDeliver` envelope → the answer. */
export function answerFromFtdMarket(envl) {
  const what = 'the market\'s fails to deliver'
  if (!usable(envl)) return { text: noRead(what, envl, 'the list is not held on the server yet (this answer never works it out), or the read failed. Open FTD in UCT, then ask again', FTD_NONE) }
  const d = envl.data
  if (!Array.isArray(d.rows)) return { text: `I couldn't read ${what}: UCT's data did not answer cleanly. ${FTD_NONE}` }
  const rows = list(d.rows)
  const by = d.rank === 'value' ? 'value' : 'shares'
  const lines = [`The biggest fails to deliver in the SEC's file for ${shortDay(d.period?.from) || 'a day it does not give'} to ${shortDay(d.period?.through) || 'a day it does not give'}, by the largest single-day balance in ${by}:`]
  if (!rows.length) lines.push('No security in that file has a fail reported. That is not the same as no fails ever.')
  for (const r of rows.slice(0, TEXT_ROWS)) {
    const p = by === 'value' ? r.peak_value : r.peak
    const v = by === 'value' ? (money(num(p?.value)) || 'no value') : (int(p?.quantity) !== null ? `${count(p.quantity)} shares` : 'n/a')
    lines.push(`• ${r.symbol}${str(r.description) ? ` (${r.description})` : ''}: ${v} on ${shortDay(p?.settle_date) || 'a day it does not give'}, listed on ${plural(int(r.days_listed) ?? 0, 'settlement date')}`)
  }
  if (rows.length > TEXT_ROWS) lines.push(more(rows.length - TEXT_ROWS))
  if (d.cut) lines.push(`${count(d.total)} securities are ranked and the biggest ${count(rows.length)} are in this answer: the small end is cut.`)
  if (int(d.no_price)) lines.push(`${plural(d.no_price, 'security carries', 'securities carry')} no price in the file, so no value (never $0).`)
  lines.push('Each figure is one day\'s balance of shares that failed to deliver, never a sum of days. The SEC posts each half-month some weeks later.')
  lines.push(FTD_RECORD)
  const facts = { rank: by, through: d.period?.through || null, shown: rows.length, total: int(d.total) }
  if (!rows.length) return { text: lines.join('\n'), facts }
  return { text: lines.join('\n'), facts,
    table: { columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'peak', label: 'Largest balance' }, { key: 'value', label: 'Its value' }, { key: 'day', label: 'Day' }, { key: 'days', label: 'Days listed' }],
      rows: rows.map(r => ({ symbol: r.symbol, peak: int(r.peak?.quantity) !== null ? count(r.peak.quantity) : 'n/a', value: money(num(r.peak_value?.value)) || 'n/a',
        day: shortDay((by === 'value' ? r.peak_value : r.peak)?.settle_date) || 'n/a', days: int(r.days_listed) !== null ? String(r.days_listed) : 'n/a' })) } }
}

export async function answerFtdMarket(args = {}) {
  const raw = str(args.rank)
  const rank = raw ? FTD_RANK_WORDS[raw.toLowerCase()] || null : 'shares'
  if (!rank) return { text: `Should I rank the fails by shares or by value? ${FTD_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read the market's fails to deliver: ${NO_TURN}.` }
  const envl = await readData('market.failsToDeliver', { rank, rows: clamp(args.rows, FTD_MAX_ROWS, FTD_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromFtdMarket(envl)
}

// ── stock.oiChangeMarket ← options.oiChangeMarket ────────────────────────────────────────────────────────────────────
export const OIC_RECORD = `Open interest counts open contracts, not who opened them or which way: a record, ${NOT_ADVICE}.`
const OIC_NONE = 'No change is stated. That is not the same as no change.'
export const OIC_SIDE_WORDS = Object.freeze({ any: 'any', both: 'any', all: 'any', calls: 'call', call: 'call', puts: 'put', put: 'put' })
export const OIC_VIEW_WORDS = Object.freeze({ stocks: 'stocks', stock: 'stocks', underlyings: 'stocks', contracts: 'contracts', contract: 'contracts' })

/** Pure: an `options.oiChangeMarket` envelope → the answer. */
export function answerFromOiMarket(envl) {
  const what = 'the market\'s open-interest changes'
  if (!usable(envl)) return { text: noRead(what, envl, 'they are not held on the server yet (this answer never works them out), or the read failed. Open OIC in UCT, then ask again', OIC_NONE) }
  const d = envl.data
  if (!Array.isArray(d.rows)) return { text: `I couldn't read ${what}: UCT's data did not answer cleanly. ${OIC_NONE}` }
  const rows = list(d.rows)
  const byStock = d.view !== 'contracts'
  const side = d.side === 'call' ? 'calls only' : d.side === 'put' ? 'puts only' : 'calls and puts'
  const lines = [`The biggest open-interest changes across UCT's options log, ${byStock ? 'by stock' : 'by contract'}, ${side}: the log of ${shortDay(d.session) || 'a day it does not give'} against ${shortDay(d.prior_session) || 'a day it does not give'}${d.read_at ? ` (worked out ${stampET(d.read_at, envl.fetched_at)}, UCT's own time)` : ''}:`]
  if (!rows.length) lines.push('No contract in both files changed its open interest.')
  for (const r of rows.slice(0, TEXT_ROWS)) {
    if (byStock) lines.push(`• ${r.symbol}: ${signed(r.change)} contracts${pctText(r.change_pct) ? ` (${pctText(r.change_pct)})` : ''}; calls ${signed(r.call_change)}, puts ${signed(r.put_change)}`)
    else lines.push(`• ${str(r.symbol) || r.contract} ${shortDay(r.expiration) || ''} ${num(r.strike) !== null ? money(r.strike) : ''} ${r.type}: ${signed(r.change)}${pctText(r.change_pct) ? ` (${pctText(r.change_pct)})` : ''}`.replace(/\s+/g, ' '))
  }
  if (rows.length > TEXT_ROWS) lines.push(more(rows.length - TEXT_ROWS))
  if ((int(d.matched) ?? 0) > rows.length) lines.push(`${count(d.matched)} ${byStock ? 'stocks' : 'contracts'} changed and the biggest ${count(rows.length)} are in this answer: the small end is cut.`)
  if (Array.isArray(d.skipped_sessions) && d.skipped_sessions.length) lines.push('The two log files are not consecutive sessions, so the change spans more than one.')
  if (envl.stale) lines.push('A newer session may be logged and not yet on this server: this answer never looks for one.')
  lines.push('Open interest is published the morning after the session it counts.')
  lines.push(OIC_RECORD)
  const facts = { view: byStock ? 'stocks' : 'contracts', side: d.side || 'any', session: d.session || null, shown: rows.length }
  if (!rows.length) return { text: lines.join('\n'), facts }
  const table = byStock
    ? { columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'change', label: 'OI change' }, { key: 'pct', label: '%' }, { key: 'calls', label: 'Calls' }, { key: 'puts', label: 'Puts' }],
      rows: rows.map(r => ({ symbol: r.symbol, change: signed(r.change), pct: pctText(r.change_pct) || 'n/a', calls: signed(r.call_change), puts: signed(r.put_change) })) }
    : { columns: [{ key: 'contract', label: 'Contract' }, { key: 'change', label: 'OI change' }, { key: 'pct', label: '%' }, { key: 'oi', label: 'Open interest' }],
      rows: rows.map(r => ({ contract: r.contract, change: signed(r.change), pct: pctText(r.change_pct) || 'n/a', oi: int(r.oi) !== null ? count(r.oi) : 'n/a' })) }
  return { text: lines.join('\n'), facts, table }
}

export async function answerOiMarket(args = {}) {
  const rv = str(args.view)
  const view = rv ? OIC_VIEW_WORDS[rv.toLowerCase()] || null : 'stocks'
  const rs = str(args.side)
  const side = rs ? OIC_SIDE_WORDS[rs.toLowerCase()] || null : 'any'
  if (!view || !side) return { text: `Should I read it by stock or by contract, and calls, puts or both? ${OIC_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read the market's open-interest changes: ${NO_TURN}.` }
  const envl = await readData('options.oiChangeMarket', { view, side, rows: clamp(args.rows, OIC_MAX_ROWS, OIC_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromOiMarket(envl)
}

// ── stock.relatedPeers ← peers.related ───────────────────────────────────────────────────────────────────────────────
export const PEERS_RECORD = 'A list of related businesses as the market-data vendor gives it, not a ranking and not advice.'
const PEERS_NONE = 'No peer is stated. That is not the same as no peers.'

/** Pure: a `peers.related` envelope → the answer. */
export function answerFromPeers(envl) {
  const sym = str(envl?.data?.symbol) || str(envl?.params_echo?.symbol) || 'the stock'
  const what = `${sym}'s related companies`
  if (!usable(envl)) return { text: noRead(what, envl, 'no licensed list is held on the server for it (this answer never asks the vendor or works peers out another way), or the read failed. PEER in UCT shows its own peers', PEERS_NONE) }
  const d = envl.data
  const peers = Array.isArray(d.peers) ? d.peers.filter(p => typeof p === 'string') : []
  if (!peers.length) return { text: `I couldn't read ${what}: UCT's data did not answer cleanly. ${PEERS_NONE}` }
  const lines = [`${sym}'s related companies as the market-data vendor lists them, closest first, cut to stocks UCT can chart${d.asked_at ? ` (asked ${stampET(d.asked_at, envl.fetched_at)}, UCT's own time)` : ''}: ${peers.join(', ')}.`]
  lines.push(PEERS_RECORD)
  return { text: lines.join('\n'), facts: { symbol: sym, peers, asked_at: d.asked_at || null },
    table: { columns: [{ key: 'n', label: '#' }, { key: 'symbol', label: 'Symbol' }], rows: peers.map((p, i) => ({ n: String(i + 1), symbol: p })) } }
}

export async function answerPeers(args = {}) {
  const sym = tickerOf(args.symbol)
  if (!sym) return { text: `Which stock's related companies should I read? Give me one ticker. ${PEERS_NONE}` }
  const turnId = currentTurnId()
  if (!turnId) return { text: `I couldn't read ${sym}'s related companies: ${NO_TURN}.` }
  const envl = await readData('peers.related', { symbol: sym, rows: clamp(args.rows, PEERS_MAX_ROWS, PEERS_DEFAULT_ROWS) }, { purpose: 'answer', turnId })   // a LITERAL: qa/modelIsolation reads it
  return answerFromPeers(envl)
}

// ── routing words (armed on wave 11's `marketTables` only while each capability is registered) ──────────────────────────
const NOT_A_SCREEN = '^(?!.*\\b(?:scans?|screens?|screener|filters?|find|alerts?|notify|widgets?|page|tab|panel|watchlists?|my|portfolio|positions?)\\b)'
const NOT_A_MEANING = '(?!.*\\b(?:explain|define|definition|meaning|means?|calculated|how (?:is|are|do|does) .* (?:work|works))\\b)'
  + '(?!what(?:\'s|’s| is| are) (?:an? |the )?(?:fails? to deliver|ftds?|open interest|peers?|related companies)\\W*$)'
const OURS = `${NOT_A_SCREEN}${NOT_A_MEANING}`
const NOT_ONE_STOCK = '(?!.*\\b(?:for|of|on|in|at|by) \\$?[a-z]{1,5}(?:\'s|’s)?\\s*$)'
export const WAVE15_ROUTE_WORDS = Object.freeze({
  ftd: [
    new RegExp(`${OURS}${NOT_ONE_STOCK}.*\\b(?:biggest|largest|most|top|highest|market(?:'s|’s)?|across the market)\\b.*\\b(?:fails[\\s-]to[\\s-]deliver|ftds?)\\b`),
    new RegExp(`${OURS}${NOT_ONE_STOCK}.*\\b(?:fails[\\s-]to[\\s-]deliver|ftds?)\\b.*\\b(?:market[\\s-]wide|across the market|biggest|largest|leaders|list)\\b`),
  ],
  oic: [
    new RegExp(`${OURS}${NOT_ONE_STOCK}.*\\b(?:biggest|largest|top|most)\\b.*\\b(?:open[\\s-]interest|oi) (?:changes?|increases?|builds?|jumps?)\\b`),
    new RegExp(`${OURS}${NOT_ONE_STOCK}.*\\b(?:open[\\s-]interest|oi) (?:changes?|increases?|builds?) (?:across|in) the (?:whole )?market\\b`),
  ],
  peers: [
    new RegExp(`${OURS}.*\\b(?:related companies|licensed peers|peer companies|companies (?:like|similar to)|competitors of|peers (?:of|for))\\b`),
    new RegExp(`${OURS}.*\\b[a-z]{1,5}(?:'s|’s) (?:peers|competitors|related companies)\\b`),
  ],
})
/** what each guest adds to the group's title while it is there (routing.js guestTitle) */
export const GUEST_PHRASES = Object.freeze({ ftd: 'market fails to deliver', oic: 'market OI change', peers: 'related peers' })
function armRoutes(key, on) {
  const g = GROUPS.find(x => x.id === ROUTE_GROUP)
  if (!g) return
  setGuestAction(g.id, CAPABILITIES[key], on, GUEST_PHRASES[key])
  for (const re of WAVE15_ROUTE_WORDS[key]) {
    const i = g.words.indexOf(re)
    if (on && i < 0) g.words.push(re)
    if (!on && i >= 0) g.words.splice(i, 1)
  }
}

// ── registration: each capability only while the server serves ITS kind ───────────────────────────────────────────────
// ⚠️ THE WORDS OF A NAME, A SUMMARY AND ITS HINTS JOIN THE TYPO LEXICON (nl/lexicon.js: every lowercase word of three letters
// or more; a word in CAPITALS does not), so the text below is written in CAPITALS (agentTerminalDataWave15.test.js).
const TARGET_HINT = 'target = the ref of the stockData entry.'
const NO_FIGURES = 'reply: one short line, no figures.'
const HELD_ONLY = 'Answered only from what the SERVER already HOLDS, so it may say none is held.'
const nullStr = { type: ['string', 'null'] }
const nullInt = { type: ['integer', 'null'] }
const COMMON = Object.freeze({ surfaces: ['*'], target: 'market', query: true })
const SPECS = {
  ftd: () => registerCapability({ ...COMMON,
    name: 'stock.ftdMarket',              // a LITERAL: the server's local-only mirror rail reads it (tests/test_uct_agent_breadth.py)
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'The MARKET\'s BIGGEST SEC FAILS TO DELIVER in the NEWEST PERIOD (the BARE FTD): EACH SECURITY\'s LARGEST ONE-DAY BALANCE (SHARES or VALUE), its NEWEST BALANCE and HOW MANY DAYS it was LISTED. '
      + 'For "the BIGGEST FAILS TO DELIVER".',
    hints: `${TARGET_HINT} No SYMBOL. RANK = SHARES or VALUE (null = SHARES). ROWS 1-${FTD_MAX_ROWS} (null = ${FTD_DEFAULT_ROWS}). The date is the PERIOD's LAST SETTLEMENT DATE: never today. A RECORD, not ADVICE. ${HELD_ONLY} `
      + `ONE STOCK\'s FAILS are not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { rank: nullStr, rows: nullInt }, required: ['rank', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerFtdMarket(args || {}),
  }),
  oic: () => registerCapability({ ...COMMON,
    name: 'stock.oiChangeMarket',         // a LITERAL: the server's local-only mirror rail reads it
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'The BIGGEST OPEN-INTEREST CHANGES ACROSS the MARKET from UCT\'s OPTIONS LOG (the BARE OIC): BY STOCK or BY CONTRACT, CALLS, PUTS or BOTH, BETWEEN the TWO NEWEST LOGGED SESSIONS. '
      + 'For "the BIGGEST OPEN INTEREST CHANGES".',
    hints: `${TARGET_HINT} No SYMBOL. VIEW = STOCKS or CONTRACTS (null = STOCKS). SIDE = ANY, CALL or PUT (null = ANY). ROWS 1-${OIC_MAX_ROWS} (null = ${OIC_DEFAULT_ROWS}). The date is the NEWER LOGGED SESSION: never today. A RECORD, not ADVICE. ${HELD_ONLY} `
      + `ONE STOCK\'s OPEN INTEREST CHANGE is not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { view: nullStr, side: nullStr, rows: nullInt }, required: ['view', 'side', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerOiMarket(args || {}),
  }),
  peers: () => registerCapability({ ...COMMON,
    name: 'stock.relatedPeers',           // a LITERAL: the server's local-only mirror rail reads it
    localOnly: true,                    // ⛔ a model-isolated kind: the member sees the card, a model never sees a value
    summary: 'ONE STOCK\'s RELATED COMPANIES as the MARKET-DATA VENDOR LISTS them (the LICENSED PEER LIST), CLOSEST FIRST, CUT to STOCKS UCT CAN CHART. '
      + 'For "RELATED COMPANIES", "PEERS OF".',
    hints: `${TARGET_HINT} SYMBOL = ONE TICKER. ROWS 1-${PEERS_MAX_ROWS} (null = ${PEERS_DEFAULT_ROWS}). The date is WHEN the VENDOR was ASKED: never today. Not ADVICE. ${HELD_ONLY} `
      + `A THEME\'s or an INDUSTRY\'s STOCKS are not this answer. ${NO_FIGURES}`,
    args: { type: 'object', properties: { symbol: { type: 'string' }, rows: nullInt }, required: ['symbol', 'rows'], additionalProperties: false },
    answer: (_snap, args) => answerPeers(args || {}),
  }),
}
const unregister = {}

/** Idempotent; registers each of the three ONLY while the server serves its kind. Returns the names registered by this call. */
export function registerTerminalWave15Capabilities() {
  const added = []
  for (const key of Object.keys(KINDS)) {
    if (unregister[key] || !kindServed(KINDS[key])) continue
    unregister[key] = SPECS[key]()
    armRoutes(key, true)
    added.push(CAPABILITIES[key])
  }
  return added
}
export const _resetTerminalWave15ForTest = () => {
  for (const k of Object.keys(unregister)) { unregister[k]?.(); delete unregister[k] }
  for (const k of Object.keys(WAVE15_ROUTE_WORDS)) armRoutes(k, false)
}

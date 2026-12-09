// app/src/components/chart/builder/authoring/preflight.js
//
// ─── SLICE 2 — THE BROWSER'S COPY OF THE CONVERSATION PRE-FLIGHT ─────────────
//
// An explicit request for ANOTHER SYMBOL or ANOTHER TIMEFRAME is unsupported in
// conversational authoring however it is phrased. Caught here, the member gets
// the answer at once and no request leaves the browser (no model call, no cost).
//
// ⛔ A LATENCY / COST SHORTCUT, NOT A BOUNDARY. The server runs the SAME rules
// (`api/services/conversation_preflight.py`, authoritative) on every turn, and
// its post-call gates stay behind that. Both read one rules file
// (`preflightRules.json`) and assert one case table (`preflightCases.json`).
//
// ⛔ CONSERVATIVE: see the server module's docstring. Ambiguous → the model.

import RULES from './preflightRules.json'
import CROSS from './crossContext.json'
import DATA_READS_UCT from '../../engine/ast/formulaDataReadsUct.json'
import TABLE from '../../engine/ast/closedTable.json'

export const GATE_SYMBOL = 'unsupported:other-symbol'
export const GATE_TIMEFRAME = 'unsupported:other-timeframe'
/** ⭐ PHASE 5 — an other-symbol spelling that also names an index / commodity. */
export const GATE_SYMBOL_AMBIGUOUS = 'unsupported:symbol-ambiguous'

const AMBIGUOUS = new Set(CROSS.ambiguousBare)
/** ⭐⭐ (2026-12-02, owner ruling) a bare spelling the formula vocabulary serves as Cboe's own read (`VIX` is
 *  `CBOE:VIX`, spot, the VIX chart's own bars; `VVIX`, `VXN`) is a READ the request names, not an ambiguous ticker: it
 *  goes to the assistant. The server's preflight holds the same rule (`conversation_preflight.served_index_read`). */
// ⭐⭐ (2026-12-01, lane D1) and the cash indexes (`INDEX:SPX` ...), and DXY (FRED's broad dollar index), as the server's
// `conversation_preflight.served_index_read` reads them
const SERVED_INDEX_READS = new Set([...(DATA_READS_UCT.reads || [])
  .map((r) => String((r && r.ticker) || '').toUpperCase())
  .filter((t) => t.startsWith('CBOE:') || t.startsWith('INDEX:')).map((t) => t.slice(t.indexOf(':') + 1)),
  ...((DATA_READS_UCT.reads || []).some((r) => r && r.ticker === 'FRED:DTWEXBGS') ? ['DXY'] : [])])
// ⭐ PHASE 5 — the calculation ladder, ranked (D/W/M above every intraday code).
const RANK = { D: 10000, W: 50000, M: 210000 }
const rankOf = (code) => (code in RANK ? RANK[code] : Number(code.slice(0, -1)))
const LADDER = CROSS.calculationTimeframes.map((c) => (c in RANK ? c : `${c}m`))

const NOT_TICKERS = new Set([
  ...RULES.notTickers.map((w) => w.toUpperCase()),
  ...Object.keys(TABLE.functions || {}).map((n) => n.toUpperCase()),
  ...Object.keys(TABLE.series || {}).map((n) => n.toUpperCase()),
])

const escapeRe = (w) => w.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')
const PHRASE_SOURCE = '\\b(?:' + RULES.notTickerPhrases
  .map((p) => p.split(/[\s-]+/).map(escapeRe).join('[\\s-]+'))
  .join('|') + ')\\b'

const RE = {
  compare: new RegExp(RULES.compareCue, 'i'),
  directCue: () => new RegExp(RULES.useCue, 'g'),            // case-SENSITIVE: the ticker as typed
  ticker: () => new RegExp(RULES.tickerToken, 'g'),
  tfNum: () => new RegExp(RULES.tfNumeric, 'gi'),
  tfWord: () => new RegExp(RULES.tfWord, 'gi'),
  after: new RegExp(RULES.tfContextAfter, 'i'),
  minuteLetterAfter: new RegExp(RULES.tfMinuteLetterAfter, 'i'),
  before: new RegExp(RULES.tfContextBefore, 'i'),
  habit: new RegExp(RULES.tfContextHabit, 'i'),
  possessive: () => new RegExp(RULES.possessiveTicker, 'g'),  // case-SENSITIVE
  adjacent: () => new RegExp(RULES.adjacentTicker, 'g'),      // case-SENSITIVE
  // ⭐ P3: "CAN SLIM" is a method, not ticker CAN (space or hyphen between words)
  phrases: () => new RegExp(PHRASE_SOURCE, 'gi'),
}

const Q = Object.fromEntries(['clauseSplit', 'discourse', 'trailingQuestion', 'interrogativeLead',
  'advisoryLead', 'compareLead', 'requestLead', 'wantLead'].map((k) => [k, new RegExp(RULES.questionShape[k], 'i')]))

const ADJACENT_NOUNS = new Set([
  ...RULES.adjacentNouns.map((w) => w.toLowerCase()),
  ...Object.keys(TABLE.functions || {}).map((n) => n.toLowerCase()),
  ...Object.keys(TABLE.series || {}).map((n) => n.toLowerCase()),
])

function clauses(message) {
  return message.split(Q.clauseSplit)
    .filter((p) => p && p.trim())
    .map((p) => p.trim().replace(Q.discourse, '').trim())
    .filter(Boolean)
}

/**
 * ⭐ P3 — what the member's words ARE (the server's `conversation_preflight.shape`,
 * same rules file): 'authoring' | 'question' | 'compare' | 'other'. An authoring
 * clause anywhere wins ("Add the McGinley Dynamic. What do you think?").
 */
export function messageShape(message) {
  if (typeof message !== 'string' || !message.trim()) return 'other'
  const cs = clauses(message)
  for (const c of cs) {
    if (Q.advisoryLead.test(c)) continue
    if (Q.requestLead.test(c) || Q.wantLead.test(c)) return 'authoring'
  }
  if (Q.trailingQuestion.test(message.trim())) return 'question'
  if (cs.some((c) => Q.interrogativeLead.test(c) || Q.advisoryLead.test(c))) return 'question'
  if (cs.some((c) => Q.compareLead.test(c))) return 'compare'
  return 'other'
}

export const isQuestion = (message) => messageShape(message) === 'question'

const normSym = (s) => (typeof s === 'string' && s.trim() ? s.trim().replace(/^\$/, '').toUpperCase() : null)

/** A chart timeframe code → 'D' | 'W' | 'M' | '<minutes>m'; null when unknown. */
export function normTf(tf) {
  if (typeof tf !== 'string') return null
  const t = tf.trim()
  // ⭐ PHASE 5 — the app's own intraday codes are BARE minutes ('5', '60').
  if (/^\d+$/.test(t)) return `${Number(t)}m`
  let m = /^(\d+)\s*m$/.exec(t)
  if (m) return `${Number(m[1])}m`
  m = /^(\d+)\s*[hH]$/.exec(t)
  if (m) return `${Number(m[1]) * 60}m`
  if (/^1?[dD]$/.test(t)) return 'D'
  if (/^1?[wW]$/.test(t)) return 'W'
  if (/^1?M$/.test(t)) return 'M'
  return null
}

export function tfWords(code) {
  if (code === 'D') return 'daily'
  if (code === 'W') return 'weekly'
  if (code === 'M') return 'monthly'
  const n = Number(code.slice(0, -1))
  return n % 60 === 0 ? `${n / 60}-hour` : `${n}-minute`
}

function tickers(message) {
  const out = []
  for (const m of message.matchAll(RE.ticker())) {
    const t = m[1].toUpperCase()
    if (!NOT_TICKERS.has(t) && !out.includes(t)) out.push(t)
  }
  return out
}

function otherSymbol(raw, chartSym) {
  const message = raw.replace(RE.phrases(), (m) => ' '.repeat(m.length))
  const ts = tickers(message)
  if (RE.compare.test(message) && ts.length) {
    if (chartSym) {
      const others = ts.filter((t) => t !== chartSym)
      if (others.length) return others[0]
    } else if (ts.length >= 2) {
      return ts[1]
    }
  }
  if (chartSym) {
    for (const m of message.matchAll(RE.directCue())) {
      const t = m[1].toUpperCase()
      if (!NOT_TICKERS.has(t) && t !== chartSym) return t
    }
    // ⭐ P3: "SPY's RSI", "use QQQ's close" — a possessive ticker …
    for (const m of message.matchAll(RE.possessive())) {
      const t = m[1].toUpperCase()
      if (!NOT_TICKERS.has(t) && t !== chartSym) return t
    }
    // … and "SPY RSI above 50" — a ticker directly before an indicator / bar word.
    for (const m of message.matchAll(RE.adjacent())) {
      const t = m[1].toUpperCase()
      if (!NOT_TICKERS.has(t) && t !== chartSym && ADJACENT_NOUNS.has(m[2].toLowerCase())) return t
    }
  }
  return null
}

/** ⭐ P3 — the other-symbol DETECTOR alone, question or not (server twin:
 *  `conversation_preflight.other_symbol`). */
export function otherSymbolNamed(message, chart = null) {
  if (typeof message !== 'string' || !message.trim()) return null
  const c = chart && typeof chart === 'object' ? chart : {}
  return otherSymbol(message, normSym(c.sym))
}

function wantedTimeframe(message) {
  const hits = []
  for (const m of message.matchAll(RE.tfNum())) {
    const n = Number(m[1])
    if (!(n > 0)) continue
    // ⭐⭐ (2026-12-06 exam class E) a capital M is months, never minutes ("the 6M high"); the server reads it the same way
    // (`conversation_preflight._wanted_timeframe`)
    if (m[2] === 'M') continue
    const unit = m[2].toLowerCase()
    // ⭐⭐ (2026-12-07 diag 262168a) a bare lowercase m is ambiguous ("the 6m high"): minutes only when the words say so
    // ("5m bars", "use the 5m"); otherwise the model reads it (`conversation_preflight._wanted_timeframe` holds the same)
    if (unit === 'm' && !(RE.minuteLetterAfter.test(message.slice(m.index + m[0].length))
      || RE.before.test(message.slice(0, m.index)))) continue
    hits.push([m.index, m.index + m[0].length, unit.startsWith('m') ? `${n}m` : `${n * 60}m`])
  }
  for (const m of message.matchAll(RE.tfWord())) {
    const code = { daily: 'D', weekly: 'W', monthly: 'M', hourly: '60m' }[m[1].toLowerCase()]
    hits.push([m.index, m.index + m[0].length, code])
  }
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [start, end, code] of hits) {
    // ⭐⭐ (2026-12-05) a timeframe in what the member says they usually do is context, not the ask (`tfContextHabit`)
    if (RE.habit.test(message.slice(0, start))) continue
    if (RE.after.test(message.slice(end)) || RE.before.test(message.slice(0, start))) return code
  }
  return null
}

/**
 * @param {string} message
 * @param {{sym?: string, tf?: string}|null} chart
 * @returns {null | {gate: string, reason: string, detail: string}}
 */
export function preflight(message, chart = null) {
  if (typeof message !== 'string' || !message.trim()) return null
  const c = chart && typeof chart === 'object' ? chart : {}
  const chartSym = normSym(c.sym)
  const chartTf = normTf(c.tf)

  // ⭐ P3: a QUESTION is never intercepted — about another symbol or another
  // timeframe alike. Only the model can answer it (the server refuses a CHANGE
  // that comes back for a question naming another ticker).
  if (isQuestion(message)) return null

  // ⭐ PHASE 5: another symbol is AUTHORABLE (`sym`) — unless its spelling is ambiguous.
  const other = otherSymbol(message, chartSym)
  if (other && AMBIGUOUS.has(other) && !SERVED_INDEX_READS.has(other)) {
    return { gate: GATE_SYMBOL_AMBIGUOUS, detail: other,
      reason: RULES.copy[GATE_SYMBOL_AMBIGUOUS].replaceAll('{symbol}', other) }
  }
  // ⭐ PHASE 5: a HIGHER timeframe is authorable; LOWER, or off the ladder, is not.
  if (chartTf) {
    const wanted = wantedTimeframe(message)
    if (wanted && wanted !== chartTf) {
      if (rankOf(wanted) < rankOf(chartTf)) {
        return {
          gate: GATE_TIMEFRAME, detail: wanted,
          reason: RULES.copy[GATE_TIMEFRAME].replaceAll('{wanted}', tfWords(wanted)).replaceAll('{chart}', tfWords(chartTf)),
        }
      }
      if (!LADDER.includes(wanted)) {
        return { gate: GATE_TIMEFRAME, detail: wanted,
          reason: RULES.copy[`${GATE_TIMEFRAME}:ladder`].replaceAll('{wanted}', tfWords(wanted)) }
      }
    }
  }
  return null
}

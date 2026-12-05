// ── REQUEST CLAUSES: what the member asked for, read WITHOUT the plan (owner directive 2026-12-05) ──────────────────────
//
// Owner (verbatim): "ensure fulfillment verification compares what the user actually requested against what was
// accomplished, not merely whether every step the model chose to include in its plan executed. A model that silently omits
// a requested action is still failing."
//
// The member's message is split into clauses by its STRUCTURE only, never by a list of action phrases:
//   hard boundaries  . ; ! ? newline, a comma (not inside a number), and the sequencing words then · also · plus · next ·
//                    after that (a closed class of connectives, not verbs)
//   soft boundary    "and" / "&": split only when BOTH sides carry content words ("buy and hold" stays whole)
// Each clause's content words come from vocabulary the app already exposes, typed as
//   OBJECTS  indicators (the indicator catalog's names, and the acronym options its inputs declare: SMA, EMA, …), timeframes
//            (the timeframe grammar, timeframeWords.js), and numbers that belong to nothing else (values being set)
//   TARGETS  symbols (upper-case tickers in the member's own casing) and chart positions (top/bottom/left/right/first/…)
// A number right next to an indicator ("RSI 14", "SMA 200", "200-day SMA"), a timeframe ("15 min") or a position ("bottom 2")
// belongs to it and is not a separate object. A clause that opens with a question word (what/which/who/when/where/why/how)
// asks, it does not change anything, and is not a request clause. A clause with no content words (politeness, chit-chat) is
// not a request clause either. Pure; nothing leaves the browser.

import { parseTimeframe } from './capabilities/timeframeWords'

const TF_ENUM = ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M']
const QUESTION = /^(?:what|which|who|whom|whose|when|where|why|how)\b/i
const SEQ = /\b(?:and then|after that|then|also|plus|next)\b/gi
const POSITION = /\b(?:top|bottom|left|right|first|second|third|fourth|last|upper|lower|middle|both|all)\b/gi
const COUNT_WORD = '(?:one|two|three|four|five|six|\\d{1,2})'
const LEAD = /^(?:\s|and\b|&|but\b|so\b|then\b|also\b|plus\b|next\b|after that\b|please\b|,)+/i

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ⛔ NO REGEX LOOKBEHIND (iOS 16 floor: Safari < 16.4 throws on any lookbehind group, agentNoLookbehindStrings). "Not preceded by" is
// checked BY HAND: a match whose start follows a `bad` character is rejected and the scan resumes ONE character later,
// exactly where the engine would try next with the lookbehind — the same matches, in the same places.
export const ALNUM = /[A-Za-z0-9]/
export const ALNUM_DOT = /[A-Za-z0-9.]/
export const ALNUM_DOLLAR_DOT = /[A-Za-z0-9$.]/
/** Every match of the GLOBAL regex `re` in `s` whose start is not right after a character `bad` matches. */
export function scanBounded(re, s, bad) {
  const out = []
  const str = String(s ?? '')
  re.lastIndex = 0
  for (let m; (m = re.exec(str)); ) {
    if (m.index > 0 && bad.test(str[m.index - 1])) { re.lastIndex = m.index + 1; continue }
    out.push(m)
    if (m[0] === '') re.lastIndex++
  }
  re.lastIndex = 0
  return out
}

/**
 * The vocabulary: [{ id, names: string[] }] — names matched case-insensitively on word boundaries, longest first.
 * `fromCatalogRows` builds it from the indicator catalog's rows ({ id, name, shortName, inputs[{ options[{ value, label }] }] }):
 * each row's names, plus each input option whose label is an upper-case acronym (SMA, EMA, …) as `${row.id}:${value}`.
 */
export function vocabFromCatalogRows(rows) {
  const out = []
  for (const r of rows || []) {
    if (!r || typeof r.id !== 'string') continue
    const names = [...new Set([r.id, r.name, r.shortName].filter(n => typeof n === 'string' && n.trim().length >= 2))]
    out.push({ id: r.id, names })
    for (const inp of Array.isArray(r.inputs) ? r.inputs : []) {
      for (const o of Array.isArray(inp?.options) ? inp.options : []) {
        const label = String(o?.label ?? '')
        if (/^[A-Z]{2,5}$/.test(label)) out.push({ id: `${r.id}:${String(o.value).toLowerCase()}`, names: [label] })
      }
    }
  }
  return out
}

// One entry per NAME (several rows may share one: SMA is an option of three averages) → every id it may mean. An acronym
// ("RSI", "SMA") or a name of several words matches in any case; a single ordinary word ("Series", "Aroon") only as the
// catalog writes it, capitalised — so "a series of" is not an indicator.
function compileVocab(vocab) {
  const byName = new Map()
  for (const v of vocab || []) for (const n of v.names || []) {
    const name = String(n)
    const key = name.toLowerCase()
    if (!byName.has(key)) byName.set(key, { n: name, ids: [] })
    if (!byName.get(key).ids.includes(v.id)) byName.get(key).ids.push(v.id)
  }
  const pairs = [...byName.values()].sort((a, b) => b.n.length - a.n.length)
  return pairs.map(p => {
    const anyCase = /\s/.test(p.n.trim()) || !/[a-z]/.test(p.n) || /[^A-Za-z]/.test(p.n) || p.n === p.n.toLowerCase()
    return { ids: p.ids, re: new RegExp(`${esc(p.n)}(?![A-Za-z0-9])`, anyCase ? 'gi' : 'g') }   // start boundary: scanBounded(…, ALNUM)
  })
}
const compiled = new WeakMap()
const vocabRes = (vocab) => {
  if (!Array.isArray(vocab)) return []
  if (!compiled.has(vocab)) compiled.set(vocab, compileVocab(vocab))
  return compiled.get(vocab)
}

/** Mark [start, end) as taken; true when it overlaps nothing taken yet. */
const take = (taken, s, e) => {
  if (taken.some(([a, b]) => s < b && a < e)) return false
  taken.push([s, e]); return true
}

/** The indicator ids the vocabulary finds in a string (for the coverage pool too). */
export function indicatorIdsIn(text, vocab) {
  const ids = new Set()
  const taken = []
  for (const { ids: all, re } of vocabRes(vocab)) {
    for (const m of scanBounded(re, String(text || ''), ALNUM)) if (take(taken, m.index, m.index + m[0].length)) for (const id of all) ids.add(id)
  }
  return ids
}

/** The canonical timeframe a span spells ('W', '60', …) or null — the app's own timeframe grammar. */
export function timeframeOf(s) {
  return parseTimeframe(String(s || '').replace(/^(\d+)\s*-\s*/, '$1 '), TF_ENUM)
}
const TF_RE = /(?:(\d{1,4})\s*-?\s*(minutes?|mins?|hours?|hrs?|hr|days?|weeks?|wks?|months?|mo|m|h|d|w)|(hourly|daily|weekly|monthly))(?![A-Za-z0-9])/gi

/** The content words of one clause: [{ word, type: 'object'|'target', kind, canon }]. */
export function contentWords(text, vocab) {
  const s = String(text || '')
  const taken = []
  const words = []
  // indicators, with an adjacent number ("RSI 14", "SMA 200", "200-day SMA", "rsi(7)") absorbed
  for (const { ids, re } of vocabRes(vocab)) {
    for (const m of scanBounded(re, s, ALNUM)) {
      let a = m.index, b = m.index + m[0].length
      const after = /^\s*\(?\s*\d{1,4}\s*\)?/.exec(s.slice(b))
      if (after) b += after[0].length
      const before = /\d{1,4}\s*-?\s*(?:day|period|bar|week)?\s*$/i.exec(s.slice(0, a))
      if (before) a -= before[0].length
      if (take(taken, a, b)) words.push({ word: m[0], type: 'object', kind: 'indicator', canon: ids[0], ids, at: m.index })
    }
  }
  for (const m of scanBounded(TF_RE, s, ALNUM)) {
    const canon = timeframeOf(m[0])
    if (canon && take(taken, m.index, m.index + m[0].length)) words.push({ word: m[0], type: 'object', kind: 'timeframe', canon, at: m.index })
  }
  POSITION.lastIndex = 0
  for (let m; (m = POSITION.exec(s)); ) {
    let a = m.index, b = m.index + m[0].length
    const after = new RegExp(`^\\s+${COUNT_WORD}(?![A-Za-z0-9])`, 'i').exec(s.slice(b))
    if (after) b += after[0].length
    const before = new RegExp(`${COUNT_WORD}\\s+$`, 'i').exec(s.slice(0, a))
    if (before) a -= before[0].length
    if (take(taken, a, b)) words.push({ word: m[0], type: 'target', kind: 'position', canon: m[0].toLowerCase(), at: m.index })
  }
  for (const m of scanBounded(/\$?([A-Z]{1,5}(?:\.[A-Z])?)(?![A-Za-z0-9])/g, s, ALNUM_DOLLAR_DOT)) {
    const sym = m[1]
    if (sym.length < 2 && !m[0].startsWith('$')) continue           // "I", "A": a word, not a ticker
    if (take(taken, m.index, m.index + m[0].length)) words.push({ word: m[0], type: 'target', kind: 'symbol', canon: sym, at: m.index })
  }
  for (const m of scanBounded(/\d+(?:\.\d+)?(?![A-Za-z0-9])/g, s, ALNUM_DOT)) {
    if (take(taken, m.index, m.index + m[0].length)) words.push({ word: m[0], type: 'object', kind: 'number', canon: String(Number(m[0])), at: m.index })
  }
  return words.sort((x, y) => x.at - y.at).map(w => { const { at, ...rest } = w; void at; return rest })
}

/** Split at hard boundaries: [{ text, start }] with offsets into the message. */
function hardSplit(msg) {
  const cuts = [0]
  for (const m of msg.matchAll(/[.;!?\n]+(?=\s|$)|,(?!\d)/g)) cuts.push(m.index, m.index + m[0].length)
  SEQ.lastIndex = 0
  for (const m of msg.matchAll(SEQ)) cuts.push(m.index, m.index)
  cuts.push(msg.length)
  const pts = [...new Set(cuts)].sort((a, b) => a - b)
  const out = []
  for (let i = 0; i < pts.length - 1; i++) {
    const text = msg.slice(pts[i], pts[i + 1])
    if (/[^\s.;!?,\n]/.test(text)) out.push({ text, start: pts[i] })
  }
  return out
}

/** Split one piece at "and"/"&" only where both sides carry content words. */
function softSplit(piece, vocab) {
  const ands = [...piece.text.matchAll(/\s(?:and|&)\s/gi)].map(m => m.index)
  if (!ands.length) return [piece]
  const out = []
  let from = 0
  for (const at of ands) {
    const left = piece.text.slice(from, at)
    const rest = piece.text.slice(at)
    if (contentWords(left, vocab).length && contentWords(rest.replace(/^\s(?:and|&)\s/i, ' '), vocab).length) {
      out.push({ text: left, start: piece.start + from })
      from = at
    }
  }
  out.push({ text: piece.text.slice(from), start: piece.start + from })
  return out
}

/**
 * The member's request clauses: [{ text, start, end, words }] — `text` is the member's own words (trimmed of the leading
 * connective), `words` its content words. Question clauses and clauses with no content words are left out.
 */
export function requestClauses(message, vocab) {
  const msg = String(message || '')
  const out = []
  for (const hard of hardSplit(msg)) {
    for (const p of softSplit(hard, vocab)) {
      const lead = LEAD.exec(p.text)?.[0].length || 0
      const raw = p.text.slice(lead)
      const text = raw.replace(/[\s,.;!?]+$/, '')
      if (!text) continue
      if (QUESTION.test(text)) continue
      const words = contentWords(text, vocab)
      if (!words.length) continue
      const start = p.start + lead
      out.push({ text, start, end: start + text.length, words })
    }
  }
  return out
}

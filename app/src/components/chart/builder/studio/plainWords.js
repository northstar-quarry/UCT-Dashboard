// app/src/components/chart/builder/studio/plainWords.js
//
// ─── ⭐ CREATE INDICATOR IN A TRADER'S WORDS (design round 2026-12-01, ruling C+B+A) ─────────
//
// Everything the studio shows a member passes through here first. The engine and the door speak
// in codes ("uar#0.1.0.1", "MY:OWN_ENTRIES", "named:formula") and in sentences written for the
// assistant ("the UCT Agent did not build that named indicator to UCT's checked formula, so nothing
// was changed -- Schaff Trend Cycle"). A trader who does not know indicator names reads none of
// that. Pure functions, no React, so each rule is held by a unit test (`plainWords.test.js`).
//
// THE RULES (audit of 2026-12-01, problems 3, 6, 7, 8 and "plain setting names"):
//   1. Never show an engine code: slot ids, journal series ids, guard ids and gate ids become words
//      or go.
//   2. A refusal is a friendly sentence that starts with a capital, has no double dash, and ALWAYS
//      offers a next step as a button: the closest thing UCT can build.
//   3. A build that failed says what to change and offers 2 or 3 rephrasings.
//   4. One consolidated reply: a note that repeats or contradicts the reply is dropped.

import { withoutGuardIds } from '../../engine/ast/guardIdText'
import { FAILURE_WORDS, accessState, retryCannotHelp } from '../authoring/failureWords'
import { busyWords } from './busyWords'

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()

/** The journal and house series a formula can read, in a member's words. */
const SERIES_WORDS = Object.freeze({
  'MY:OWN_ENTRIES': 'your trade entries',
  'MY:OWN_EXITS': 'your trade exits',
  'MY:OWN_TRADES': 'your trades',
  'MY:OWN_POSITIONS': 'your open positions',
})

/** `MY:OWN_STOP_LEVELS` -> "your stop levels"; `COT:ES_NET` -> "es net". */
function seriesWords(code) {
  if (SERIES_WORDS[code]) return SERIES_WORDS[code]
  const [ns, rest = ''] = code.split(':')
  const words = rest.replace(/^OWN_/, '').replace(/_/g, ' ').toLowerCase()
  return ns === 'MY' ? `your ${words}` : words
}

/** A slot id: `uar#0.1.0.1`, `value#1.0`. */
const SLOT_ID = /[a-z0-9_]+#\d+(?:\.\d+)+/i
const SLOT_ID_G = new RegExp(SLOT_ID.source, 'gi')

/**
 * Rule 1: one sentence with every engine code turned into words or removed, starting with a capital.
 * Idempotent: plainText(plainText(s)) === plainText(s).
 */
export function plainText(input) {
  let s = clean(withoutGuardIds(clean(input)))
  if (!s) return ''
  // "(the 10-bar window is in slots uar#0.1.0.1 and uar#1.1.0.1 and can be changed in the settings)"
  s = s.replace(/\s*\(([^()]*)\)/g, (whole, inner) => {
    if (!SLOT_ID.test(inner)) return whole
    const kept = inner.replace(/\s*(?:is|are)?\s*in slots? [^,;)]*?(?=\s+and can|[,;]|$)/i, '')
      .replace(SLOT_ID_G, '').replace(/\s+and\s+(?=and|$)/g, ' ').replace(/\s{2,}/g, ' ').trim()
    return kept && !SLOT_ID.test(kept) && kept.length > 3 ? ` (${kept})` : ''
  })
  s = s.replace(/\s*\bin slots? [a-z0-9_#.\s,]+?(?:and [a-z0-9_#.]+)?(?=[\s.,;]|$)/gi, (m) => (SLOT_ID.test(m) ? '' : m))
  s = s.replace(SLOT_ID_G, 'this setting')
  // journal / house series ids, and a list of them in brackets ("(MY:OWN_ENTRIES and MY:OWN_EXITS)")
  s = s.replace(/\s*\((?:\s*(?:and\s+)?(?:MY:[A-Z0-9_]{2,}|[A-Z]{2,}:[A-Z0-9]+_[A-Z0-9_]+)\s*,?)+\)/g, '')
  // (a ticker, `NYSE:AD` or `NASDAQ:AAPL`, is a trader's own word and stays; only the member's and the house's codes are worded)
  s = s.replace(/\b(?:MY:[A-Z0-9_]{2,}|[A-Z]{2,}:[A-Z0-9]+_[A-Z0-9_]+)\b/g, (code) => seriesWords(code))
  // internal words a trader never needs
  s = s.replace(/\bUCT's checked formula\b/gi, "UCT's tested version")
  s = s.replace(/\bthe UCT Agent\b/g, 'I').replace(/\bThe UCT Agent\b/g, 'I')
  // rule 2: no double dashes. "x -- Name" reads "x: Name"
  // ⛔⛔ (2026-12-12, 359 of 6,975 saved replies) A NUMBER, A TIME, A RANGE, A TICKER, A LINK AND A FORMULA ARE NEVER TOUCHED. A space
  // was put after EVERY comma and colon ("09: 30", "1, 000, 000", "NYSE: AD") and the dash of "10–20%" became a colon ("10: 20%").
  // A dash between two numbers is a range and stays; no space is ever added inside a word.
  s = s.replace(/(\d%?)\s*[–—]\s*(?=[$\d])/g, '$1\u0001').replace(/\s*(?:--|—|–)\s*/g, ': ').replace(/\u0001/g, '\u2013')
  s = s.replace(/\s+([,.;:])(?=\s|$)/g, '$1').replace(/:\s*:/g, ':').replace(/\s{2,}/g, ' ').trim()
  s = s.replace(/^I couldn't/, 'I couldn’t')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** A reply that may hold a short list: each line plain, the breaks kept. */
export const plainParagraphs = (text) => String(text == null ? '' : text).split('\n').map((l) => plainText(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim()

/** Several lines, each plain, empty ones and repeats dropped. */
export function plainLines(lines) {
  const out = []
  const seen = new Set()
  for (const l of Array.isArray(lines) ? lines : []) {
    const p = plainText(l)
    const k = p.toLowerCase()
    if (!p || seen.has(k)) continue
    seen.add(k)
    out.push(p)
  }
  return out
}

// ─── SETTINGS AND OUTPUTS IN PLAIN WORDS ────────────────────────────────────────

/** The unit one bar is, for the chart's timeframe. */
export function barUnit(tf, n = 2) {
  const t = String(tf || 'D').toUpperCase()
  const one = t === 'D' ? 'day' : t === 'W' ? 'week' : t === 'M' ? 'month' : 'bar'
  return n === 1 ? one : `${one}s`
}

/** The function names a caption starts with, as a trader says them. */
const FN_WORDS = Object.freeze({
  ema: 'average', sma: 'average', wma: 'average', rma: 'average', ma: 'average', hma: 'average', vwma: 'volume-weighted average',
  lowest: 'lowest', highest: 'highest', atr: 'average range', rsi: 'RSI', roc: 'rate of change', stdev: 'spread',
  'bollinger': 'band', change: 'change', sum: 'total', avg: 'average', mean: 'average',
})
const SOURCE_WORDS = Object.freeze({ close: 'close', low: 'low', high: 'high', open: 'open', volume: 'volume', hl2: 'midpoint', hlc3: 'typical price' })

/**
 * A setting from `derivedSettings.settingsOf` ("Lowest 10 (Low)", role "length") as a plain name and unit:
 * `{name: "Days back for the lowest low", unit: "days"}`. Never the engine caption's code-like form.
 */
export function plainSetting(setting, { tf = 'D' } = {}) {
  const caption = clean(setting && setting.caption)
  const role = clean(setting && setting.role)
  const m = caption.match(/^([A-Za-z%]+)\s+[-\d.]+\s*(?:\(([^)]*)\))?/)
  const fn = m ? m[1].toLowerCase() : ''
  const src = m && m[2] ? m[2].split(',')[0].trim().toLowerCase() : ''
  const srcWord = SOURCE_WORDS[src] || ''
  const fnWord = FN_WORDS[fn] || ''
  const unit = barUnit(tf)
  if (role === 'length' || role === 'bars back') {
    if (fn === 'lowest' || fn === 'highest') return { name: `${cap(unit)} back for the ${fn} ${srcWord || 'price'}`, unit }
    if (fnWord === 'average' || fnWord === 'volume-weighted average') {
      return { name: `${cap(unit)} in the ${srcWord && srcWord !== 'close' ? `${srcWord} ` : ''}${fnWord}`, unit }
    }
    if (fnWord) return { name: `${cap(unit)} in the ${fnWord}`, unit }
    if (role === 'bars back') return { name: `How many ${unit} back`, unit }
    return { name: `${cap(unit)} it looks back`, unit }
  }
  if (role === 'multiple') return { name: fnWord ? `Times the ${fnWord}` : 'How many times', unit: 'x' }
  if (role === 'level') return { name: fnWord ? `${cap(fnWord)} level` : 'Level', unit: '' }
  return { name: fnWord ? cap(fnWord) : 'Number', unit: '' }
}
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/** An output's label as a chip: "EMA 5" -> "5-day avg", "SMA 50 (Volume)" -> "50-day avg volume". */
export function plainOutputName(label, { tf = 'D' } = {}) {
  const l = clean(label)
  const avg = /\b(?:EMA|SMA|WMA|MA|HMA|RMA)\s*(\d+)(?:\s*\(([^)]*)\))?/gi
  const out = l.replace(avg, (_, n, srcRaw) => {
    const src = srcRaw ? srcRaw.trim().toLowerCase() : ''
    return `${n}-${barUnit(tf, 1)} avg${src && src !== 'close' ? ` ${SOURCE_WORDS[src] || src}` : ''}`
  })
  return plainText(out)
}

// ─── FLIPS (the choices the tool made for you) ─────────────────────────────────

/**
 * A flip's `about` ("Undercut and rally: UCT's, The lowest low of the last 10 bars") as the chip's words:
 * `{topic: "Undercut and rally", current: "the lowest low of the last 10 bars"}`.
 */
export function flipWords(flip) {
  const about = clean(flip && flip.about)
  const i = about.indexOf(':')
  const topic = i > 0 ? about.slice(0, i).trim() : ''
  let current = (i > 0 ? about.slice(i + 1) : about).trim()
  // the source of the choice ("UCT's", "your habit", "your saved answer") is not part of the reading
  current = current.replace(/^(?:UCT['’]s(?: standard| default)?|your (?:habit|usual|saved answer|own)|standard|default)\s*,\s*/i, '')
  current = plainText(current)
  return { topic: plainText(topic), current: current ? current.charAt(0).toLowerCase() + current.slice(1) : '' }
}

/** Two readings that differ only in one number: `{from, to}`, else null ("last 10 bars" vs "last 20 bars"). */
export function numberSwap(a, b) {
  const na = clean(a).toLowerCase().match(/-?\d+(?:\.\d+)?/g) || []
  const nb = clean(b).toLowerCase().match(/-?\d+(?:\.\d+)?/g) || []
  if (na.length !== 1 || nb.length !== 1) return null
  if (clean(a).toLowerCase().replace(na[0], '#') !== clean(b).toLowerCase().replace(nb[0], '#')) return null
  const from = Number(na[0])
  const to = Number(nb[0])
  return Number.isFinite(from) && Number.isFinite(to) && from !== to ? { from, to } : null
}

// ─── REFUSALS, WITH A NEXT STEP ────────────────────────────────────────────────

/** Futures and currencies a trader asks for, and the US-listed fund that tracks each. */
const TRACKERS = Object.freeze({
  ES: ['SPY', 'the S&P 500 ETF'], MES: ['SPY', 'the S&P 500 ETF'], SPX: ['SPY', 'the S&P 500 ETF'],
  NQ: ['QQQ', 'the Nasdaq 100 ETF'], MNQ: ['QQQ', 'the Nasdaq 100 ETF'], NDX: ['QQQ', 'the Nasdaq 100 ETF'],
  RTY: ['IWM', 'the Russell 2000 ETF'], YM: ['DIA', 'the Dow ETF'], CL: ['USO', 'the oil ETF'],
  GC: ['GLD', 'the gold ETF'], SI: ['SLV', 'the silver ETF'], NG: ['UNG', 'the natural gas ETF'],
  ZB: ['TLT', 'the long bond ETF'], ZN: ['IEF', 'the 10-year Treasury ETF'], VIX: ['VIXY', 'the VIX futures ETF'],
  EURUSD: ['FXE', 'the euro ETF'], USDJPY: ['FXY', 'the yen ETF'], GBPUSD: ['FXB', 'the pound ETF'],
  DXY: ['UUP', 'the dollar ETF'], BTC: ['IBIT', 'the bitcoin ETF'], BTCUSD: ['IBIT', 'the bitcoin ETF'], ETH: ['ETHA', 'the ether ETF'],
})

/** (2027-01-02, tfresh-029) the same markets said by name: "S&P futures" carries no root, so no fund was offered. */
const TRACKED_NAMES = Object.freeze([[/s&p/i, 'ES'], [/nasdaq/i, 'NQ'], [/russell/i, 'RTY'], [/\bdow\b/i, 'YM'], [/crude|\boil\b/i, 'CL'], [/\bgold\b/i, 'GC'],
  [/silver/i, 'SI'], [/natural gas/i, 'NG'], [/bond|treasury/i, 'ZB'], [/\bvix\b|volatility/i, 'VIX'], [/bitcoin/i, 'BTC']])
/** An index future's night session is asked for; the fund that follows the index has hours of its own before the open. */
const NIGHT = /\b(?:overnight|globex|night|pre-?market|before the open)\b/i
const INDEX_FUNDS = ['SPY', 'QQQ', 'IWM', 'DIA']

/** Named indicators UCT cannot build to its tested version yet, and the closest thing it can. */
const NEAREST = Object.freeze([
  [/schaff/i, [['MACD with its signal line', 'MACD 23 50 with a 10 signal line'], ['Stochastic of price', 'Stochastic 10 3 3']]],
  [/ehlers|fisher transform/i, [['RSI', 'RSI 10 with lines at 30 and 70'], ['Rate of change', 'Rate of change over 10 days']]],
  [/ichimoku/i, [['Two averages crossing', 'Arrow when the 9-day average crosses above the 26-day average']]],
  [/supertrend/i, [['A trailing stop under price', 'Draw a stop that trails 3 ATR under price']]],
  [/squeeze|ttm/i, [['Tight range forming', 'Mark days the 20-day Bollinger bands are inside the Keltner channel']]],
  [/kst|know sure thing/i, [['Rate of change', 'Rate of change over 10, 15, 20 and 30 days averaged']]],
  [/minervini|trend template/i, [['Price above the key averages', 'Close above the 50, 150 and 200-day averages']]],
])

/** The name a refusal is about: the server's "-- Name" tail, else the member's own words. */
function namedIn(reason, words) {
  const tail = clean(reason).split(/\s+--\s+|\s+—\s+/).slice(1).join(' ').trim()
  return tail || clean(words)
}

/** What the member asked for, in their own capitalisation, short. */
const titleOf = (s) => { const t = clean(s).replace(/[.?!]+$/, ''); return t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t }

/**
 * Rule 3: 2 or 3 smaller asks the member can send as they are, for a request that could not be built
 * in one go. Known recipes first, then the request split at its joins, then one generic.
 */
export function rephrasings(words) {
  const w = clean(words)
  const out = []
  const add = (s) => { const t = clean(s); if (t && t.length > 3 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t) }
  if (/minervini|trend template/i.test(w)) {
    add('Close above the 50, 150 and 200-day averages')
    add('The 200-day average rising for at least a month')
    add('Within 25% of the 52-week high and at least 30% above the 52-week low')
    return out.slice(0, 3)
  }
  const stripped = w.replace(/\ball\s+\d+\s+(?:criteria|conditions|rules)\b/gi, '').replace(/\s{2,}/g, ' ')
  const clauses = stripped.split(/\s*(?:,|;|\band then\b|\bthen\b|\band\b|\bwith\b|\bplus\b)\s*/i)
    .map((c) => c.trim()).filter((c) => c.split(/\s+/).length >= 2)
  if (clauses.length >= 2) {
    add(`${cap(clauses[0])}`)
    add(`${cap(clauses[0])}, and ${clauses[1]}`)
  }
  if (/\b(light up|signal|arrow|mark|alert|buy|sell)\b/i.test(w)) add(`Just the lines for: ${titleOf(stripped.replace(/,?\s*(?:light up|signal|arrow|mark|alert|buy|sell)\b.*$/i, ''))}`)
  // one idea that would not build: the same idea as a mark on the chart, said the way the assistant reads best
  const core = titleOf(stripped).replace(/^(?:show me|mark|draw|arrow|color|colour|highlight)\s+(?:when\s+|the days\s+)?/i, '')
  if (out.length < 2 && core) add(`Mark the days ${core.charAt(0).toLowerCase()}${core.slice(1)}`)
  if (out.length < 2 && core) add(`Draw a line for ${core.charAt(0).toLowerCase()}${core.slice(1)}`)
  return out.slice(0, 3)
}

/** The door's sentence without its closing "Ask again ...": the button under it says that. */
// (2026-12-21) …but "Asking again will not help until it is served" is the door saying a retry cannot work, and is kept
const withoutAskAgain = (s) => clean(s).replace(/\s*(?:Ask again\b|Asking again\b(?! will not help)|Try (?:it )?again\b)[^.]*\.?$/i, '').trim()

/** The first parts of a request that NAMES several, as asks of their own; [] for a request with one part. */
function partsOf(words) {
  if (/minervini|trend template/i.test(words || '')) return rephrasings(words).slice(0, 2).map((a) => ({ label: a, message: a }))
  const parts = clean(words).split(/\s*(?:,\s*(?:and\s+)?|;|\band then\b|\bplus\b|\bwith\b)\s*/i).map((c) => c.trim()).filter((c) => c.split(/\s+/).length >= 3)
  return parts.length >= 2 ? [{ label: `Just this first: ${titleOf(parts[0])}`, message: cap(parts[0]) }] : []
}

/**
 * Rule 2 + 3: a refusal entry, as what the member reads and what they can press.
 * @param {object} p
 * @param {string|null} p.gate     the door's gate (`named:formula`, `unsupported:market-data`, `envelope:schema`, ...)
 * @param {string} [p.reason]      the door's reason, when it sent one
 * @param {string[]} [p.lines]     what the pipeline would have said
 * @param {string} [p.words]       the member's request
 * @param {string} [p.kind]        the entry kind (`refusal` | `unsupported` | `stopped`)
 * @param {number|null} [p.stoppedLeftS]  on a `rate:busy` answer: seconds a request given up here may still run (`stoppedTurn.js`)
 * @returns {{text: string, steps: {label: string, message?: string, action?: string}[], tone: 'cant'|'retry'|'quiet'}}
 *   ⛔ `steps` is never empty for a refusal: there is always a next step.
 */
export function friendlyRefusal({ gate = null, reason = '', lines = [], words = '', kind = 'refusal', stoppedLeftS = null } = {}) {
  const g = String(gate || '')
  const first = plainText((Array.isArray(lines) && lines[0]) || reason)
  if (kind === 'stopped') {
    return { tone: 'quiet', text: 'Stopped. Nothing on your chart changed.', steps: words ? [{ label: 'Try it again', message: words }] : [] }
  }
  // (2027-01-01, impossible_refuse-019) the door's own sentence only: the assistant's "... as a clearly named indicator" hid its reason
  if (g === 'named:formula' || /\bdid not build that named indicator\b/i.test(reason)) {
    const name = titleOf(namedIn(reason, words))
    const near = (NEAREST.find(([re]) => re.test(name) || re.test(words)) || [null, []])[1]
    return { tone: 'cant',
      text: `I can’t build ${name} the way UCT tests it yet, so nothing on your chart changed.`,
      steps: [...near.map(([label, message]) => ({ label: `Build ${/^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1)} instead`, message })),
        { label: 'Browse UCT’s built-in indicators', action: 'library' },
        { label: 'Describe what it should show', action: 'describe' }].slice(0, 3) }
  }
  if (g === 'unsupported:market-data' || /does not serve price bars/i.test(reason)) {
    const m = clean(reason).match(/price bars for ([^(:,]+?)(?:\s*\(|:|,| so)/i)
    const what = titleOf((m && m[1]) || words)
    const code = (what.match(/\b([A-Z]{2,6})\b/) || [])[1] || (TRACKED_NAMES.find(([re]) => re.test(what)) || [])[1] || ''
    const tracker = TRACKERS[code] || TRACKERS[code.replace(/USD$/, '')] || null
    const steps = []
    const fund = tracker && INDEX_FUNDS.includes(tracker[0]) && NIGHT.test(words) ? tracker[0] : null
    if (fund) {
      steps.push({ label: `Draw ${fund}’s own overnight high and low`,
        message: `On ${fund}, draw the high and the low of its extended hours, from 4:00 pm the day before to 9:30 am New York time, as two lines that run from 9:30 am to the close, labelled ${fund} overnight high and ${fund} overnight low` })
    }
    if (tracker) steps.push({ label: `Use ${tracker[0]}, ${tracker[1]}`, message: `${tracker[0]} on this chart` })
    if (/commitments of traders|cftc|cot\b/i.test(reason)) steps.push({ label: `${code || what} positioning (weekly COT report)`, message: `${code || what} commitments of traders net positioning` })
    steps.push({ label: 'Describe it a different way', action: 'describe' })
    return { tone: 'cant',
      text: `I can’t draw ${what}. UCT has price bars for US stocks and ETFs, not futures or currencies, so nothing on your chart changed.${fund ? ` ${fund} itself trades before the open and after the close, so I can mark the range of those hours instead.` : ''}`,
      steps: steps.slice(0, 3) }
  }
  if (g === 'cost:user') {
    return { tone: 'cant', text: FAILURE_WORDS.allowance,
      steps: [{ label: 'Browse UCT’s built-in indicators', action: 'library' }, { label: 'Write the formula yourself', action: 'formula' }] }
  }
  // ⭐⭐ (2026-12-12) EVERY FAILED BUILD CAN BE SENT AGAIN IN ONE PRESS, and one that ran out of time says so: a turn that worked
  // for 90 seconds was told as "briefly unavailable"
  const again = words ? [{ label: 'Try again', message: words }] : []
  // ⭐⭐ (2026-12-21, member-experience audit item 8) THE STATES THAT ARE NOT ABOUT THE BUILD (`failureWords.accessState`):
  // a lost connection is named (it read "The assistant is briefly unavailable") and can be sent again once it is back;
  // no plan, no access and a session that ended were given a "Try again" that could never work, and now offer what can.
  const access = accessState(g)
  if (access) {
    const text = FAILURE_WORDS[access.state]
    if (access.retry) return { tone: 'retry', text, steps: again }
    if (access.state === 'signedOut') return { tone: 'cant', text, steps: [{ label: 'Put my words back in the box', action: 'describe', words }] }
    return { tone: 'cant', text, steps: [{ label: 'Browse UCT’s built-in indicators', action: 'library' }] }
  }
  if (g === 'internal:timeout') return { tone: 'retry', text: withoutAskAgain(first) || 'I ran out of time on that one, so nothing changed.', steps: [...again, ...partsOf(words)] }
  if (g === 'model:transport' || g === 'model:unavailable' || /^http:(0|5\d\d)$/.test(g) || /^internal:/.test(g)) {
    return { tone: 'retry', text: FAILURE_WORDS.unavailable,
      steps: [...again, { label: 'Browse UCT’s built-in indicators', action: 'library' }] }
  }
  // ⭐⭐ (2026-12-22) ONE REQUEST AT A TIME, SAID AS WHAT IT IS (`busyWords.js`): it read "You're sending requests faster than
  // the UCT Agent can take them. Wait a minute, then" (the closing words cut), most often just after a Stop, when the
  // stopped request is still finishing on the door. The same words can be sent again in one press.
  if (g === 'rate:busy') {
    return { tone: 'retry', text: busyWords(stoppedLeftS),
      steps: again.length ? again : [{ label: 'Describe it a different way', action: 'describe', words }] }
  }
  if (g === 'http:429') {
    return { tone: 'retry', text: first || 'You’ve sent a lot of requests this hour. Try again in a few minutes.',
      steps: [{ label: 'Browse UCT’s built-in indicators', action: 'library' }] }
  }
  if (/^(envelope|model|schema|converse):/.test(g) || kind === 'refusal') {
    // a build that failed (the assistant's change did not hold, or this engine refused it): what to change, and asks to send
    // ⭐⭐ (2026-12-12) in the door's own words when it has them (`first`, always a member's sentence), never a canned "one part at
    // a time" over a request that has one part; a smaller ask is offered only where the request itself names parts
    // (a refusal with no gate is this window's own builder speaking of keys and columns: under "Details for support" only)
    // ⭐⭐ (2026-12-21) where the door itself says asking again will not help (the data is not being served), its sentence
    // is kept whole (`withoutAskAgain`) and no "Try again" is offered: it was cut off the reply and the button was shown under it
    const stuck = Boolean(g) && retryCannotHelp(first)
    return { tone: 'retry', text: (g && withoutAskAgain(first)) || 'I couldn’t build that this time, so nothing changed.',
      steps: [...(g === 'converse:too-large' || stuck ? [] : again), ...partsOf(words), { label: 'Describe it a different way', action: 'describe', words }].slice(0, 4) }
  }
  // unsupported (a symbol, a timeframe, data a formula cannot read): the door's own sentence, made plain
  // ⭐⭐ (2026-12-19, dev asks L028, L032, M011, M013, M016: nine grader notes) A DECLINE THAT OFFERS THE NEAREST BUILD LETS THE
  // MEMBER TAKE IT IN ONE PRESS: "Want a pane plotting the daily company news count instead?" stood over two generic buttons,
  // so the offer could only be accepted by typing it out
  const offer = offeredBuild(reason)
  return { tone: 'cant', text: first || 'I can’t build that here, so nothing on your chart changed.',
    steps: [...(offer ? [{ label: 'Yes, build that', message: offer }] : []),
      { label: 'Describe it a different way', action: 'describe' }, { label: 'Browse UCT’s built-in indicators', action: 'library' }].slice(0, 3) }
}

/**
 * The build a decline offers in its closing question, as the request that accepts it ("Want me to build that estimate?"
 * gives "Yes, build that estimate"; "Want a pane plotting the news count instead?" gives "Yes, build a pane plotting the
 * news count instead"). '' when the reply does not end on such an offer.
 * @param {string} reason the door's reply
 * @returns {string}
 */
export function offeredBuild(reason) {
  const m = String(reason || '').trim().match(/(?:^|[.!?:]\s+)(?:Want|Would you like|Should I|Shall I)\s+([^.!?]{8,240})\?\s*$/)
  if (!m) return ''
  const rest = m[1].trim().replace(/^(?:me\s+)?to\s+/i, '')
  const acts = /^(?:build|make|draw|plot|add|show|put|write|create|use|switch|set|mark|shade|colou?r)\b/i.test(rest)
  return `Yes, ${acts ? rest : `build ${rest}`}`
}

/**
 * Rule 4: the extra notes of a reply that does not build, minus any that repeat or contradict it.
 * ("UCT does not serve price bars for ES futures" and, under it, "“ES futures” is in UCT's screener data".)
 */
export function consolidatedNotes(reply, notes, { gate = null } = {}) {
  const r = clean(reply).toLowerCase()
  return plainLines(notes).filter((n) => {
    const quoted = (n.match(/[“"]([^”"]+)[”"]/) || [])[1]
    // the door's "no price bars for X" and a note that X is screener data say opposite things about X: the reply wins
    if (gate === 'unsupported:market-data' && quoted && r.includes(quoted.toLowerCase())) return false
    if (/^nothing (?:on the chart|was) changed/i.test(n)) return false
    return !r.includes(n.toLowerCase())
  })
}

/** ⭐⭐ (2026-12-22, shortfall themes "the same thing said twice": capability-M012, challenge-X044, challenge-X032,
 *  impossible_refuse-D002) ONE "Not included" LIST, EACH PART ONCE. The door can send the line twice in one reply: the
 *  writer's own short one ("Not included: an order book.") and UCT's, with its reason ("Not included: order book
 *  depth: UCT holds no order book."). The first was listed and the second stayed in the text under it, so the member
 *  read the same left-out part twice. Every such sentence is taken into the one list, and a
 *  part a LATER sentence says again is said once, in the words that say more (its reason).
 *  ⛔ Parts of ONE sentence are never merged: its author listed them as different things. */
const NOT_INCLUDED_MAX = 4
const SMALL_WORDS = new Set(['the', 'and', 'for', 'not', 'any', 'your', 'you', 'its', 'this', 'that', 'these', 'those', 'only', 'with', 'from', 'each', 'every', 'all', 'are', 'can', 'has', 'have'])
const partWords = (x) => new Set((x.toLowerCase().match(/[a-z0-9%&]{3,}/g) || []).map((w) => w.replace(/s$/, '')).filter((w) => !SMALL_WORDS.has(w)))
/** Does `longer` say what `shorter` says? Most of the shorter part's own words are in it. */
function saysAgain(shorter, longer) {
  const a = partWords(shorter)
  const b = partWords(longer)
  if (!a.size) return shorter.trim().toLowerCase() === longer.trim().toLowerCase()
  let shared = 0
  a.forEach((w) => { if (b.has(w)) shared += 1 })
  return shared / a.size >= 0.6
}
function oncePerPart(groups) {
  const all = groups.flatMap((items, group) => items.map((text) => ({ text, group })))
  // a part goes when a part of ANOTHER sentence says it again in more words (or in as many, earlier)
  return all.filter((x, i) => !all.some((y, j) => j !== i && y.group !== x.group
    && (y.text.length > x.text.length || (y.text.length === x.text.length && j < i)) && saysAgain(x.text, y.text)))
    .map((x) => x.text)
}

/** "Not included: a; b; c." (or the older "This does not: ...") at the end of an answer -> {lead, doesNot: [a, b, c]}.
 * ⭐⭐ (2026-12-09, communication audit D5) shown under "Not included:", so an item never opens with "No" (a double
 * negative: "Not included: No stop-loss price"). */
export function splitDoesNot(text) {
  let lead = plainParagraphs(text)
  const groups = []
  // ⭐⭐ (2026-12-12, 13 of 433 saved answers) the list is ONE sentence that OPENS with its label and a colon. "A total line is
  // not included yet. Want ...?" was read as a list, and whatever followed a real one (the question, UCT's check) went into it.
  // ⛔ It ends at its full stop, never at a capital: "the percent counted over S&P 500 members only" was torn in two at the S.
  for (let n = 0; n < NOT_INCLUDED_MAX; n += 1) {
    const m = lead.match(/^((?:[\s\S]*?[.!?]\s+)?)(?:This does not|Not included)(?:\s*\/\s*approximated)?:\s*([^\n]+?)(?:\.(?:\s+(?=[A-Z`"“])([\s\S]*))?)?$/)
    if (!m) break
    groups.push(m[2].replace(/[.]\s*$/, '').split(/\s*;\s*/).map((x) => x.replace(/^(?:no|not|without)\s+(?:any\s+)?/i, '').trim()).filter(Boolean)
      .map((x) => x.charAt(0).toUpperCase() + x.slice(1)))
    lead = `${m[1].trim()} ${(m[3] || '').trim()}`.trim()
  }
  return { lead, doesNot: groups.length > 1 ? oncePerPart(groups) : (groups[0] || []) }
}

/** A message that is a pasted script from another platform (Pine, thinkScript), not a description. */
export function looksLikeScript(text) {
  const t = String(text || '')
  if (t.length < 20) return false
  return /\/\/\s*@version\s*=\s*\d/.test(t) || /^\s*(?:indicator|study|strategy)\s*\(/m.test(t)
    || (/\bplot(?:shape|char)?\s*\(/.test(t) && /\n/.test(t) && /(=|ta\.)/.test(t))
}

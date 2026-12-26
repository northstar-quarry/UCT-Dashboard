// ASK, the pure half: which stock an answer is about, and which of the Terminal's own tools show the same thing.
import { resolveCashtags } from '../../../lib/tickerResolver'

export const ASK_EXAMPLES = Object.freeze([
  'What moved the market today?',
  'How much does NVDA usually move on earnings?',
  'Which stocks have the highest short interest?',
  'Which sectors are getting stronger this month?',
])

const plain = (s) => ` ${String(s || '').toLowerCase().replace(/[^a-z0-9$/&]+/g, ' ').trim()} `
const mentions = (text) => {
  const n = new Map()
  for (const m of String(text || '').match(/\$[A-Za-z]{1,5}(?:[.-][A-Za-z])?/g) || []) {
    const [sym] = resolveCashtags(m)
    if (sym) n.set(sym, (n.get(sym) || 0) + 1)
  }
  return n
}

/** The ONE stock an exchange is about, or null: named in the question ($NVDA, or NVDA when the answer marks it as a ticker too), else
 *  the name the answer keeps coming back to (at least half of every ticker it mentions). A list of stocks is about none of them. */
export function askedStock({ q = '', answer = '' } = {}) {
  const [said] = resolveCashtags(q)
  if (said) return said
  const seen = mentions(answer)
  const typed = (String(q).match(/\b[A-Z]{1,5}(?:[.-][A-Z])?\b/g) || []).map((t) => t.replace('.', '-')).find((t) => seen.has(t))
  if (typed) return typed
  let total = 0
  let best = null
  for (const [sym, n] of seen) { total += n; if (!best || n > best[1]) best = [sym, n] }
  return best && best[1] * 2 >= total ? best[0] : null
}

/** What a trader calls a thing, where the registry's own words do not say it that way. Longest words win. */
const SAID = Object.freeze({
  'move on earnings': ['ERX', 'EXMV'], 'moves on earnings': ['ERX', 'EXMV'], 'earnings move': ['ERX', 'EXMV'], 'report next': ['ERN', 'CAL'], 'next report': ['ERN'],
  'reports earnings': ['CAL', 'ERNS'], 'earnings this week': ['CAL', 'ERNS'], 'moved the market': ['FRONT', 'MOST'], 'market today': ['FRONT', 'BRD'],
  'why is': ['MOVE'], 'why did': ['MOVE'], 'moving today': ['MOVE', 'MOST'], 'highest short interest': ['SHRTS'], 'short interest': ['SHINT', 'SHRTS'],
  'market cap': ['CAP'], 'sectors are': ['SCTR', 'RRG'], sectors: ['SCTR', 'RRG'], sector: ['SCTR'], themes: ['TROT', 'THMS'], breadth: ['BRD'],
  insiders: ['INS', 'PPL'], insider: ['INS', 'PPL'], analysts: ['ANR', 'UPDG'], upgrades: ['UPDG'], 'price target': ['ANR'], 'options flow': ['FLWL', 'FLOW'],
  revenue: ['FA', 'EE'], margins: ['FA'], valuation: ['METR', 'FA'], 'p/e': ['METR'], competitors: ['PEER'], peers: ['PEER'], dividend: ['CACT', 'DVD'],
  'interest rates': ['RATES', 'FED'], inflation: ['ECON'], unemployment: ['ECON'], bitcoin: ['COINS'], 'dark pool': ['DP'], gamma: ['GEX'], seasonality: ['SEAS', 'SEASB'],
})

/**
 * Up to `limit` of the Terminal's own tools for a question: `[{ code, name, command }]`. Only tools this account can open (`groups`
 * is toolGroups()), a tool about one stock only when the exchange is about one, and nothing at all rather than a guess.
 */
export function toolsForQuestion(groups, entry, limit = 3) {
  const text = plain(entry?.q)
  const sym = askedStock(entry)
  const tools = new Map((groups || []).flatMap((g) => g.tools).filter((t) => t.code !== 'ASK').map((t) => [t.code, t]))
  const score = new Map()
  const add = (code, s) => { if (tools.has(code)) score.set(code, Math.max(score.get(code) || 0, s)) }
  for (const [words, codes] of Object.entries(SAID)) if (text.includes(` ${words} `)) codes.forEach((c, i) => add(c, 100 + words.length - i / 10))
  for (const t of tools.values()) {
    for (const w of t.words) if (w.length >= 4 && text.includes(` ${w.toLowerCase()} `)) add(t.code, w.length)
  }
  return [...score].sort((a, b) => b[1] - a[1])
    .map(([code]) => tools.get(code))
    .filter((t) => !t.stock || sym)
    .slice(0, limit)
    .map((t) => ({ code: t.code, name: t.name, command: sym && t.takesStock ? `${sym} ${t.code}` : t.code }))
}

// UCT Terminal: the box read in PLAIN WORDS. Pure; tests in plainWords.test.js.
//
// The box says "Search a ticker or a tool", but it was read only as codes, one word at a time: `earnings` was refused with the
// right tool listed under it, `chart` opened a stock called CHART, and "who reports this week" opened WHO (measured 2026-12-27 with
// twenty things a trader would type). This reads a line that is NOT a command and answers with one of:
//
//   { kind: 'tool', command, name, about, others, question }   Enter opens that tool (free, at once)
//   { kind: 'ask', question, others }                          Enter asks the assistant
//   { kind: 'do', question, others }                           Enter hands it to UCT Agent, which does it (`agent`: this account has it)
//   { kind: 'need', name, example }                            the tool is about one stock and no stock is known: say so
//   null                                                       a command, or nothing better to offer: the parser's own answer stands
//
// ⛔ A COMMAND IS NEVER REINTERPRETED. A line the parser accepts with no word left over is that command, exactly as before. Only a
// line it refuses, or one that opens with a question word or a phrase below and leaves words unused, is read here.
// ⛔ CASE DECIDES NOTHING ON ITS OWN: a phone's keyboard may type the whole line in capitals.
import parseCommand, { normalizeInput } from './parseCommand'
import { applyArgs } from './args'
import { BY_CODE } from './functions'
import { QUESTION_WORDS, RESERVED_WORDS, looksLikeQuestion } from './grammar'
import { matchTools } from './panels/toolsModel'
import { POPULAR_RESULTS } from '../../components/chart/symbolSearchModel'

/** What a trader calls a thing, and the tools that show it, best first. Longest phrase wins. The ONE list: ASK's "tools for the
 *  same question" (panels/askModel.js) reads it too. */
export const SAID = Object.freeze({
  // the market
  'moved the market': ['FRONT', 'MOST'], 'market today': ['FRONT', 'BRD'], 'moving today': ['MOST', 'FRONT'], movers: ['MOST'], gainers: ['MOST'], losers: ['MOST'],
  'market healthy': ['REGM', 'BRD'], 'market health': ['REGM', 'BRD'], 'healthy market': ['REGM', 'BRD'], 'market breadth': ['BRD'], breadth: ['BRD'],
  'strongest groups': ['GRPS', 'SCTR'], 'strongest sectors': ['SCTR', 'GRPS'], 'sectors are': ['SCTR', 'RRG'], sectors: ['SCTR', 'RRG'], sector: ['SCTR'], 'strongest themes': ['TROT', 'THMS'], themes: ['TROT', 'THMS'],
  headlines: ['NEWS'], 'market news': ['NEWS'],
  // finding stocks
  'best stocks': ['RSL', 'RSS', 'LEAD'], 'strongest stocks': ['RSL', 'RSS', 'LEAD'], 'strong stocks': ['RSL', 'RSS'], 'leading stocks': ['LEAD', 'RSL'], leaders: ['LEAD', 'RSL'],
  breakouts: ['BRKO'], breakout: ['BRKO'], 'breaking out': ['BRKO'], '52 week highs': ['H52'], 'new highs': ['H52', 'HILO'], 'unusual volume': ['UNVOL'],
  'short squeeze': ['SHRTS'], squeeze: ['SHRTS'], 'most shorted': ['SHRTS'], 'highest short interest': ['SHRTS'], 'short interest': ['SHINT', 'SHRTS'], 'stock screener': ['SCR', 'TABLE'], screener: ['SCR', 'TABLE'],
  // one stock
  'why is': ['MOVE'], 'why did': ['MOVE'], 'is moving': ['MOVE'], chart: ['GP'], charts: ['GP'], 'price chart': ['GP'], valuation: ['METR', 'FA'], 'p/e': ['METR'], competitors: ['PEER'], peers: ['PEER'],
  'market cap': ['CAP'], analysts: ['ANR', 'UPDG'], 'price target': ['ANR'], 'price targets': ['ANR'], upgrades: ['UPDG'], downgrades: ['UPDG'], revenue: ['FA', 'EE'], margins: ['FA'], financials: ['FA', 'FUND'],
  'who is buying': ['INS', 'OWN'], 'who owns': ['OWN'], 'insider buying': ['INS', 'PPL'], insiders: ['INS', 'PPL'], insider: ['INS', 'PPL'], dividend: ['CACT', 'DVD'], dividends: ['DVD', 'CACT'],
  // earnings
  earnings: ['ERNS', 'CAL'], 'who reports': ['ERNS', 'CAL'], 'reports earnings': ['ERNS', 'CAL'], 'reporting this week': ['ERNS', 'CAL'], 'earnings this week': ['ERNS', 'CAL'], 'earnings calendar': ['CAL', 'ERNS'], calendar: ['CAL'],
  'report next': ['ERN', 'CAL'], 'next report': ['ERN'], 'move on earnings': ['ERX', 'EXMV'], 'moves on earnings': ['ERX', 'EXMV'], 'earnings move': ['ERX', 'EXMV'], 'expected move': ['EXMV'],
  // options and big money
  'options flow': ['FLWL', 'FLOW'], 'unusual options': ['FLWL', 'FLOW'], options: ['FLWL', 'FLOW'], 'dark pool': ['DP'], gamma: ['GEX'],
  // my trading
  'position size': ['SIZE'], 'position be': ['SIZE'], 'how many shares': ['SIZE'], alerts: ['ALRT'], 'my watchlist': ['MON'], watchlist: ['MON'], watchlists: ['MON'], 'my positions': ['RISK', 'DROP'], 'changed on my names': ['SINCE'],
  // the economy
  'interest rates': ['RATES', 'FED'], inflation: ['ECON'], unemployment: ['ECON'], bitcoin: ['COINS'], crypto: ['COINS'], seasonality: ['SEAS', 'SEASB'],
})

const spaced = (s) => ` ${String(s || '').toLowerCase().replace(/['’]s\b/g, ' is').replace(/[^a-z0-9$/&.]+/g, ' ').replace(/\.(?=\s|$)/g, ' ').trim()} `

/** The phrases in a line, longest first: `[{ words, codes }]`. */
export function phrasesIn(text) {
  const t = spaced(text)
  return Object.entries(SAID).filter(([w]) => t.includes(` ${w} `)).sort((a, b) => b[0].length - a[0].length).map(([words, codes]) => ({ words, codes }))
}

// Words that carry nothing about WHICH tool: when nothing else is left beside the phrase, the tool answers the whole line.
const EMPTY = new Set(('a an the is are was be do does did i me my we you it its this that these those today now right week month year in on of for to at and or with by from'
  + ' what why how which who when where show find list tell see get open give please should can will would stock stocks market big much many going happening moving up down down?').split(' '))
// Common names whose first word is an everyday word are left to the ticker search.
const NOT_NAMES = new Set(['spdr', 'invesco', 'ishares', 'vanguard', 'direxion', 'proshares', 'bank', 'home', 'general', 'united', 'american', 'advanced', 'trade', 'block', 'the', 'united', 'texas', 'first', 'international', 'super', 'visa', 'arm', 'snap', 'dow', 'global'])
const NAMES = new Map(POPULAR_RESULTS.map((r) => [String(r.name).toLowerCase().split(/[\s.,]+/)[0], r.ticker]).filter(([n]) => n.length >= 4 && !NOT_NAMES.has(n)))
const POPULAR = new Set(POPULAR_RESULTS.map((r) => r.ticker))

// A line that opens like this asks for something to be DONE to the board, or for a list to be found. "Show me NVDA" is not one of
// them: a single tool answers it, at once and free.
const DO_WORDS = new Set('put add place move swap replace remove close clear arrange make build create set change turn hide sort find scan screen delete cancel undo open show'.split(' '))
const ONE_TOOL = new Set(['open', 'show', 'find', 'set'])
// How people start a request; what follows is what is asked for ("can you build me a table of ...").
const POLITE = /^(?:please|can you|could you|would you|will you|i want to|i want|i need to|i need|i(?:'|’)?d like to|i(?:'|’)?d like|i would like to|i would like|help me|let(?:'|’)?s|give me|get me)\s+/i
const A_NEW_LIST = /^(?:an? |the |my )?(?:new )?(?:table|board|list|screen|scan) (?:of|with|for|that)\b/i
// Stocks held to a number ("stocks under $50", "names up 5% today"): only a screen answers that, and a tool would drop the number.
const STOCKS = /\b(?:stocks?|names|tickers|companies|etfs)\b/i
const HELD_TO = /\b(?:under|over|above|below|beneath|at least|at most|more than|less than|greater than|between|up|down)\s+(?:by\s+)?\$?\d/i

/** The stocks a line names, in order: `$SYM`, a widely traded or recently viewed ticker, a well-known company's name, or a word in
 *  capitals inside a line that is not all capitals. */
export function symsIn(text, recent = []) {
  const seen = new Set(recent.map((s) => String(s || '').toUpperCase()))
  const raw = String(text || '').replace(/['’]s\b/gi, '')
  const mixed = /[a-z]/.test(raw)
  const out = []
  for (const w of raw.split(/[\s,/?!]+/)) {
    const tok = w.replace(/^[("]+|[)".]+$/g, '')
    const low = tok.toLowerCase()
    const up = tok.toUpperCase()
    let sym = null
    if (/^\$[A-Za-z][A-Za-z.-]{0,6}$/.test(tok)) sym = up.slice(1)
    else if (NAMES.has(low)) sym = NAMES.get(low)
    else if (EMPTY.has(low) || QUESTION_WORDS.has(low)) sym = null
    else if (POPULAR.has(up) || seen.has(up)) sym = up
    else if (mixed && /^[A-Z]{2,5}(?:[.-][A-Z])?$/.test(tok) && !BY_CODE[tok]) sym = tok
    if (sym && !out.includes(sym)) out.push(sym)
  }
  return out
}

const leftOver = (cmd) => {
  const fn = BY_CODE[cmd.code]
  return cmd.args?.length && cmd.code !== 'HELP' && cmd.code !== 'CMP' ? applyArgs(cmd.sym && fn?.ticker ? fn.ticker : fn?.market || fn?.ticker, cmd.args).ignored.length : 0
}

/** Is this line a command the parser should keep? */
function isCommand(raw, cmd, phrases) {
  const words = raw.split(' ')
  // `$` is a short name's blank (`ALIAS X = $1 GP`, a reserved word) or a lone `$NVDA`; in a sentence it is money or a stock.
  if ((raw.includes('$') && words.length < 3) || /^[@?]/.test(raw) || RESERVED_WORDS.includes(words[0].toUpperCase())) return true
  if (!cmd.ok) return !!(cmd.absent || cmd.retired || cmd.type === 'list')
  if (cmd.type === 'ask') return !cmd.fallback
  if (cmd.type !== 'function' || cmd.alias) return true
  // One word the parser read as an unknown stock: `chart`, `nvidia`.
  if (words.length === 1) return !(cmd.code === 'DES' && !POPULAR.has(cmd.sym) && (NAMES.has(raw.toLowerCase()) || phrases.some((p) => p.words === raw.toLowerCase())))
  const left = leftOver(cmd)
  if (!left) return !(words.length >= 3 && QUESTION_WORDS.has(words[0].toLowerCase()))
  return !(words.length >= 3 && (left >= 2 || QUESTION_WORDS.has(words[0].toLowerCase()) || phrases.length))
}

/**
 * Read `text` in plain words. `groups` = toolsModel.toolGroups() (what this account can open), `recent` = tickers viewed lately,
 * `linked` = the stock the board is on.
 */
export default function readPlain(text, { groups = [], aliases = {}, recent = [], linked = null, agent = false } = {}) {
  const raw = normalizeInput(text)
  if (!raw) return null
  const cmd = parseCommand(raw, { aliases })
  const phrases = phrasesIn(raw)
  if (isCommand(raw, cmd, phrases)) return null
  const words = spaced(raw).trim().split(' ')
  const syms = symsIn(raw, recent)
  const sym = syms[0] || null
  const question = String(text).trim()
  if (words.length === 1 && sym) return { kind: 'tool', command: sym, name: `Look up ${sym}`, about: '', others: [], question }
  const by = new Map(groups.flatMap((g) => g.tools).map((t) => [t.code, t]))
  const row = (code) => {
    const t = by.get(code)
    if (!t || code === 'ASK') return null
    const on = t.takesStock ? sym || (t.stock ? linked || (code === 'GP' ? 'SPY' : null) : null) : null
    const fn = BY_CODE[code]
    const away = (on && fn?.ticker ? fn.ticker : fn?.market)?.leavesTerminal ? 'Opens another page' : ''
    return t.stock && !on ? null : { code, command: on ? `${on} ${code}` : code, name: on ? `${t.name} (${on})` : t.name, about: away || t.about }
  }
  const tool = (first, rest = []) => ({ kind: 'tool', ...first, others: rest.filter((r) => r && r.command !== first.command).slice(0, 3), question })

  // Two whole sentences a phrase cannot carry, because the numbers and names in them are the command.
  if (sym && /\balerts?\b/i.test(raw) && by.has('ALRT')) {
    const m = raw.replace(/[()]/g, '').match(/(?:^|\s)(?:\$)?(\d{1,6}(?:\.\d{1,4})?)(?:\s|$)/)
    const side = /\b(above|over|breaks? out)\b/i.test(raw) ? '>' : /\b(below|under)\b/i.test(raw) ? '<' : ''
    if (m) return tool({ code: 'ALRT', command: `${sym} ALRT ${side}${m[1]}`, name: `Set a price alert on ${sym}${side ? (side === '>' ? ' above' : ' below') : ' at'} $${m[1]}`, about: '' }, [row('ALRT')])
  }
  if (syms.length === 2 && /\b(compare|vs|versus|against|or)\b/i.test(raw) && by.has('REL')) {
    return tool({ code: 'REL', command: `${syms[0]} REL ${syms[1]}`, name: `Compare ${syms[0]} with ${syms[1]}`, about: '' }, [by.has('CMP') && { ...row('CMP'), command: `${syms[0]} CMP ${syms[1]}` }])
  }

  let lead = raw
  while (POLITE.test(lead)) lead = lead.replace(POLITE, '')
  const verb = spaced(lead).trim().split(' ')[0]
  const screens = STOCKS.test(raw) && HELD_TO.test(raw) && !sym
  const doing = agent && words.length >= 3 && (screens || DO_WORDS.has(verb) || A_NEW_LIST.test(lead))
  const rows = []
  const add = (r) => { if (r && !rows.some((x) => x.command === r.command)) rows.push(r) }
  // With a stock named, the tools that can be about it come first.
  const ranked = (codes) => (sym ? [...codes].sort((a, b) => !!by.get(b)?.takesStock - !!by.get(a)?.takesStock) : codes)
  phrases.forEach((p) => ranked(p.codes).forEach((c) => add(row(c))))
  const asks = looksLikeQuestion(question) && (question.endsWith('?') || QUESTION_WORDS.has(words[0]))
  const first = phrases[0]?.codes.map((c) => by.get(c)).find(Boolean)
  if (first && !asks && !doing && !phrases[0].codes.some(row)) return { kind: 'need', name: first.name, example: `NVDA ${first.code}`, others: [], question }
  if (phrases.length && rows.length) {
    const said = new Set(phrases.flatMap((p) => p.words.split(' ')))
    const extra = words.filter((w) => !said.has(w) && !EMPTY.has(w) && !syms.includes(w.replace(/^\$/, '').toUpperCase()) && !NAMES.has(w))
    const several = /\b(and|with|beside|next to|panels?|side by side|board)\b/i.test(raw)
    if (screens ? false : doing ? ONE_TOOL.has(verb) && !several && extra.length <= 1 : !asks || !extra.length) return tool(rows[0], rows.slice(1))
  }
  const key = words.filter((w) => !EMPTY.has(w) && !syms.includes(w.toUpperCase()) && !NAMES.has(w))
  if (key.length) matchTools(groups, key.join(' ')).flatMap((g) => g.tools).slice(0, 4).forEach((t) => add(row(t.code)))
  if (!doing && !screens && !asks && rows.length && words.length < 4) return tool(rows[0], rows.slice(1))
  if (doing) return { kind: 'do', question, others: rows.slice(0, 4) }
  // A short line that starts with a stock is a mistyped code (`NVDA GPX`): the parser's own answer names it.
  if (words.length === 1 || (words.length === 2 && sym && words[0].toUpperCase() === sym)) return null
  return by.has('ASK') ? { kind: 'ask', question, others: rows.slice(0, 4) } : null
}

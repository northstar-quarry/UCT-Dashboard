// What a board does to a payload before a view draws it. The engine's answer is right; these say it the way a board reads:
// a loss with its minus, a row with nothing to show out of the way, and one sentence where every figure would only say
// "too few". Pure: each returns the payload it was given when it has nothing to change, and never changes that one.
import { measuresOf, splitWords, unitWord } from '../components/notebook/widgets/builtViews/builtModel'

const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const LISTS = ['rows', 'series', 'cells']
const everyRow = p => [p?.value, p?.compare, ...LISTS.flatMap(k => (Array.isArray(p?.[k]) ? p[k] : []))].filter(isRecord)

// ── how a figure is written ──
/** The engine keeps an average loss as a size ($844) and a spread as a plain number. A board colours a figure by its sign,
 *  so a loss is written with one, and a figure where up is not better is written without. */
const FMT = Object.freeze({ r_spread: { r: 'r_plain' }, avg_return_pct: { number: 'points' }, avg_adherence: { number: 'points_plain' } })
/** A streak in words ("3 losses", never "-3"), unless two periods stand side by side: the change between them is a number. */
const ALONE = Object.freeze({ current_streak: { signed_count: 'streak' } })
const MINUS = Object.freeze({ avg_loss: { money_plain: 'money', money_plain_whole: 'money_whole' } })
/** A ratio or a share that goes below zero on any row says which side of zero every row is on. */
const EITHER_SIDE = Object.freeze({ ratio: 'ratio_signed', pct: 'pct_signed' })
const own = (table, key, fmt) => (Object.hasOwn(table, key ?? '') && Object.hasOwn(table[key], fmt ?? '') ? table[key][fmt] : null)
/** Shorter names in a widget whose own name already says the rest: its figures sit side by side, and a name that wraps
 *  pushes the line under them out of the card. */
const SHORTER = Object.freeze([
  [/\b100 trades\b/i, { sim_loss_chance: 'Chance of a loss', sim_drawdown: 'Typical drawdown', sim_drawdown_bad: 'In a bad stretch' }],
  [/\bexpectancy range\b/i, { expectancy_low: 'Low end', expectancy_high: 'High end' }],
  [/\bdrawdown\b/i, { sim_drawdown_bad: 'In a bad stretch' }],
  [/\bstreaks\b/i, { current_streak: 'Current', max_win_streak: 'Longest win', max_loss_streak: 'Longest loss' }],
])
const shortLabel = (m, title) => SHORTER.find(([named, words]) => named.test(title || '') && Object.hasOwn(words, m.key ?? ''))?.[1][m.key] ?? null

export function boardFormats(p, title = null) {
  if (!Array.isArray(p?.measures)) return p
  const ms = measuresOf(p)
  const rows = everyRow(p)
  const flip = []
  let changed = false
  const measures = p.measures.map((m, k) => {
    const def = ms[k]
    if (!def || !isRecord(m)) return m
    const minus = own(MINUS, def.key, m.fmt)
    if (minus) flip.push(k + 1)
    const below = Object.hasOwn(EITHER_SIDE, m.fmt ?? '') && rows.some(r => r[`s${k + 1}`] !== 'hide' && r[`v${k + 1}`] < 0)
    const fmt = minus || own(FMT, def.key, m.fmt) || (!isRecord(p.compare) && own(ALONE, def.key, m.fmt)) || (below ? EITHER_SIDE[m.fmt] : m.fmt)
    const label = shortLabel(def, title) || m.label
    if (fmt === m.fmt && label === m.label) return m
    changed = true
    return { ...m, fmt, label }
  })
  if (!changed) return p
  const out = { ...p, measures }
  if (!flip.length) return out
  const turn = (r) => {
    if (!isRecord(r)) return r
    const next = { ...r }
    for (const i of flip) if (finite(next[`v${i}`]) && next[`v${i}`] !== 0) next[`v${i}`] = -Math.abs(next[`v${i}`])
    return next
  }
  for (const k of ['value', 'compare']) if (isRecord(p[k])) out[k] = turn(p[k])
  for (const k of LISTS) if (Array.isArray(p[k])) out[k] = p[k].map(turn)
  return out
}

// ── rows and figures with too little behind them ──
/** What one row of a split is called ("No setup has enough trades yet."). */
const ONE = Object.freeze({
  setup: 'setup', symbol: 'symbol', side: 'side', month: 'month', day: 'day', weekday: 'weekday', entry_hour_et: 'hour',
  hold_bucket: 'hold time', size_quartile: 'position size', regime: 'market regime', r_bucket: 'result size', account: 'account',
  mistake: 'mistake', emotion: 'feeling', mood: 'mood', strategy: 'strategy', underlying: 'symbol', folder: 'folder',
})
/** Splits with no order of their own: a row with nothing to say has no place to keep. (A weekday or an hour does.) */
const NAMES = new Set(['setup', 'symbol', 'account', 'mistake', 'emotion', 'strategy', 'underlying', 'folder', 'origin'])
/** Why no trade at all has the figure, by the measure's key: "not enough trades yet (63)" would be untrue. */
// (True of both kinds: only a share trade gets a price path, and only a share trade can be given a stop.)
const NO_PATH = 'None of these trades has a price path yet. A share trade gets its own overnight.'
const NO_R = 'None of these trades has an R. A share trade needs a stop for it.'
export const WHY_NONE = Object.freeze({
  avg_mfe_r: NO_PATH, avg_mae_r: NO_PATH, avg_exit_efficiency: NO_PATH,
  avg_adherence: 'None of these trades has had its rules checked yet.',
  expectancy_r: NO_R, total_r: NO_R, r_spread: NO_R, sqn: NO_R, avg_risk: 'None of these trades has a stop to measure the risk by.',
})
const NAMED = 3

/** `{ payload, note, empty, hint }`. `empty`: every figure this would draw has nothing behind it, in one sentence. `note`: two or
 *  more rows of a named split with too few trades, folded into one line under the view. One such row goes last. `hint`: the server's own door for what is missing ("Add stops ..."). */
export function setThinAside(p) {
  const same = { payload: p, note: null, empty: null, hint: null }
  const ms = measuresOf(p)
  const main = ms.map((m, k) => ({ m, i: k + 1 })).filter(x => x.m.kind !== 'count')
  if (!main.length || p?.tooLarge) return same
  // The simulated figures need a floor of trades and come back empty under it, not marked as too few. They are.
  const sims = main.filter(x => String(x.m.key).startsWith('sim_'))
  const under = r => isRecord(r) && sims.some(x => !finite(r[`v${x.i}`]) && r[`s${x.i}`] !== 'hide' && r[`n${x.i}`] > 0)
  if (sims.length && Array.isArray(p.rows) && p.rows.some(under)) {
    const mark = r => Object.fromEntries(sims.filter(x => !finite(r[`v${x.i}`])).map(x => [`s${x.i}`, 'hide']))
    return setThinAside({ ...p, rows: p.rows.map(r => (under(r) ? { ...r, ...mark(r) } : r)) })
  }
  const cover = x => (Array.isArray(p.coverage) ? p.coverage[x.i - 1] : null)
  const unit = unitWord(main[0].m.unit)
  if (main.every(x => cover(x)?.have === 0 && cover(x)?.total > 0)) {
    const hint = main.map(x => cover(x).hint).find(h => typeof h === 'string' && h) || null
    return { ...same, hint, empty: Object.hasOwn(WHY_NONE, main[0].m.key ?? '') ? WHY_NONE[main[0].m.key] : `None of these ${unit} has this yet.` }
  }
  const said = (r, x) => finite(r[`v${x.i}`]) && r[`s${x.i}`] !== 'hide'
  const thin = r => isRecord(r) && !main.some(x => said(r, x)) && main.some(x => r[`s${x.i}`] === 'hide')
  const list = LISTS.find(k => Array.isArray(p[k]) && p[k].length)
  if (!list) {
    if (!thin(p.value)) return same
    const n = p.value[`n${main[0].i}`]
    return { ...same, empty: finite(n) ? `Not enough ${unit} yet: ${n} so far.` : `Not enough ${unit} yet.` }
  }
  const rows = p[list]
  const few = rows.filter(thin)
  const by = p.def?.split?.by
  if (few.length === rows.length) return { ...same, empty: `No ${Object.hasOwn(ONE, by ?? '') ? ONE[by] : 'group'} has enough ${unit} yet.` }
  if (!few.length || list !== 'rows' || !NAMES.has(by) || rows.some(r => r?.label2)) return same
  const good = rows.filter(r => !few.includes(r))
  if (few.length === 1) return { ...same, payload: { ...p, rows: [...good, ...few] } }
  const names = few.map(r => splitWords(String(r.label), by))
  const more = names.length - NAMED
  const said3 = more > 1 ? `${names.slice(0, NAMED).join(', ')} and ${more} more` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return { ...same, payload: { ...p, rows: good }, note: `Too few ${unit} yet: ${said3}.` }
}

// ── the engine's sentences, as a board says them ──
const NO_VALUE = /^None of these (.+?) have a value for (.+) yet\.$/
const low = t => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t)
/** "None of these days have a value for Check-in mood yet." is "These days have no check-in mood yet."; a member with no
 *  notes is not told that none match. Anything else as it came. */
export function boardSentence(text) {
  if (typeof text !== 'string') return text
  const m = NO_VALUE.exec(text)
  if (m) return `These ${m[1]} have no ${low(m[2])} yet.`
  return text === 'No notes match.' ? 'No notes here yet.' : text
}
/** A rolling line that has started does not explain when it would start. */
export function boardNotes(p, figures = false) {
  const notes = Array.isArray(p?.footnotes) ? p.footnotes : []
  const cut = notes.map(f => (typeof f === 'string' ? f.replace(/^(Each point covers your last .+? up to that day\.) The line starts .+$/, '$1') : f))
    // which day a weekend's trade was counted on is told where days are listed, not under a single figure
    .filter(f => !(figures && typeof f === 'string' && / dated on a weekend or holiday /.test(f)))
  return cut.length < notes.length || cut.some((f, i) => f !== notes[i]) ? { ...p, footnotes: cut } : p
}

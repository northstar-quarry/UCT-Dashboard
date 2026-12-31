/** What a tool of Compass answered, as a person reads it: its figures, its rows, its words. Never the data itself. */
import { renderInline, renderMarkdown } from '../../lib/coachMarkdown'
import { Figure, Figures, StatTable } from '../analytics/parts'
import { plural } from '../analytics/partWords'
import w from '../CoachWriting.module.css'
import { fieldName, fieldText, inWords, isLeftOut, isMoney, plainKey, signOf } from './foundWords'

const ROWS = 8        // of a list; what is counted by hour or by weekday is shown whole
const COLUMNS = 6
const FIGURES = 2     // of a row, beside its words. With more, the figures are what it is about, and the words are left out
const SHORT = 28
// What names a row, then its figures and short words in the order they are read.
const NAMING = ['symbol', 'sym', 'ticker', 'setup', 'setup_name', 'band', 'pattern', 'pattern_name', 'name', 'title', 'role', 'day_or_week', 'day', 'key', 'rule', 'kind', 'label']
const ORDER = ['side', 'pattern_name', 'direction', 'setup', 'category', 'status', 'exit_date', 'date', 'detected_at', 'trade_count', 'total_trades', 'count', 'win_rate', 'win_rate_pct', 'avg_r',
  'r_multiple', 'profit_factor', 'net_pnl_dollar', 'pnl_dollar_net', 'pnl_dollar', 'shares', 'entry_price', 'entry', 'stop_price', 'stop', 'current_price', 'account_name', 'days_held', 'confidence', 'score', 'grade', 'rank', 'value', 'price', 'entry_date']
const WORDS = ['paragraph', 'summary', 'suggestion', 'lesson', 'text', 'snippet', 'excerpt', 'body', 'message', 'note', 'notes', 'description', 'content', 'sentence']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const HOUR = /^\d\d:00$/
const ASKED = /^(symbol|setup|tf|days|checked_days|period|range|query|count|questions_asked)$/      // what was asked for: no answer by itself

/** Words of the program as a sentence begins. */
const sentence = (v) => { const text = inWords(v); return text.charAt(0).toUpperCase() + text.slice(1) }
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isWords = (k, v) => typeof v === 'string' && (WORDS.includes(k) || v.length > SHORT * 2 || v.includes('\n'))
const isShort = (v) => String(v).length <= SHORT
const kept = (from, keys) => Object.fromEntries(keys.filter((k) => k in from).map((k) => [k, from[k]]))

const held = ({ count, ...days } = {}) => ({ trade_count: count, ...days })
// What a few of them answer is not made for a reader: what is of use to one is taken out here. `lead` stands above the rest.
const SETTINGS = ['accountSize', 'tradingMode', 'maxRiskPerTradePct', 'dailyLossLimitPct', 'coolingOffMinutesAfterLoss', 'defaultSizePct', 'defaultRMultipleTarget', 'aPlusRiskMultiplier', 'setups', 'aPlusSetups']
const FOR_READING = {
  get_account_settings: ({ settings: s }) => isObject(s) && {
    ...kept(s, SETTINGS), ...(s.accountSizeIsDefault && { accountSize: null, note: 'No account size is set.' }),
    mutedSetups: (s.mutedSetups || []).map((m) => `${m.setup_name} until ${m.until_date}`), paperOnlyDays: (s.paperOnlyDays || []).map((d) => d.date),
  },
  list_pending_profile_suggestions: ({ suggestions }) => (suggestions || []).map((s) => s.said || s.suggestion),
  pre_trade_verdict: ({ label, risk_pct, paragraph, factors, source }) => ({ ...(label !== 'ERROR' && { verdict: label }), risk_pct, paragraph, ...(source !== 'hard_check' && { factors }) }),
  analyze_correlation: ({ open_count }) => ({ open_count }),
  analyze_hold_duration: ({ winners, losers, ...more }) => ({ winners: held(winners), losers: held(losers), ...more }),
  analyze_sequence: ({ prior_outcome, n, ...made }) => ({ lead: `What the ${n === 1 ? 'next trade' : `next ${n} trades`} made after a ${String(prior_outcome).toLowerCase()}.`, ...made }),
  ask_the_brain: ({ passages }) => ({ passages }),
}

/** An average over some of the trades alone says so: an option trade that a broker imported has no R. */
const averageR = ({ avg_r: r, r_count: n, trade_count: all }) => (typeof r === 'number' && n > 0 && n < all ? `${fieldText('avg_r', r)} (${n} of ${all})` : r)

/** The answer without what only the program needs; null where nothing is left of it. */
function tidy(value) {
  if (Array.isArray(value)) { const all = value.map(tidy).filter((v) => v !== null); return all.length ? all : null }
  if (!isObject(value)) return value === undefined || value === '' ? null : value
  const all = Object.entries(value).map(([k, v]) => [plainKey(k), tidy(k === 'avg_r' ? averageR(value) : v)]).filter(([k, v]) => v !== null && !isLeftOut(k) && !(k === 'confidence' && typeof v === 'string'))
  return all.length ? Object.fromEntries(all) : null
}

const place = (k) => { const at = ORDER.indexOf(k); return at < 0 ? ORDER.length : at }
/** A row with what stands one level below it ("levels": { "entry": … }). */
const flat = (row) => Object.assign({}, ...Object.entries(row).filter(([, v]) => isObject(v)).map(([, v]) => v), row)
/** An option trade in a list of trades. Its kind stands where a share trade has its side: a put that was bought is "Long" and earns when the
 *  stock falls. Beside share trades its size stands in their column. */
function asListed({ option, expired, contracts, ...row }, besideShares) {
  if (!option) return row
  const size = contracts == null ? null : besideShares ? { shares: plural(contracts, 'contract', 'contracts') } : { contracts }
  return { ...row, side: expired ? `${option}, expired` : option, ...size }
}
/** Weekdays and hours as they follow one another, trades with the last one first. */
function inOrder(rows) {
  const keys = rows.map((r) => r.key)
  if (keys.every((k) => DAYS.includes(k))) return [...rows].sort((a, b) => DAYS.indexOf(a.key) - DAYS.indexOf(b.key))
  if (keys.every((k) => HOUR.test(k))) return [...rows].sort((a, b) => a.key.localeCompare(b.key))
  return rows.every((r) => r.exit_date) ? [...rows].sort((a, b) => Date.parse(b.exit_date) - Date.parse(a.exit_date)) : rows
}

/** What the first column holds, where its field does not say it. */
const heading = (naming, rows) => (naming !== 'key' ? fieldName(naming) : rows.every((r) => DAYS.includes(r.key)) ? 'Day' : rows.every((r) => HOUR.test(r.key)) ? 'Hour' : null)

function Rows({ name, rows: given }) {
  const all = given.map(flat), besideShares = all.some((r) => r.shares != null)
  const rows = inOrder(all.map((r) => asListed(r, besideShares)))
  const has = (k) => rows.some((r) => fieldText(k, r[k]) !== null)
  const keys = [...new Set(rows.flatMap(Object.keys))].filter(has)
  const naming = NAMING.find((k) => keys.includes(k)) || keys[0]
  if (!naming) return <p className={w.said}>It found nothing.</p>
  const shown = rows.slice(0, rows[0].key ? undefined : ROWS)
  const more = rows.length > shown.length && <p className={w.said}>And {plural(rows.length - shown.length, 'more', 'more')}.</p>
  const count = keys.filter((k) => k !== naming && rows.some((r) => typeof r[k] === 'number')).length
  if (count <= FIGURES && rows.some((r) => WORDS.some((k) => isWords(k, r[k])))) {
    return (
      <>
        {shown.map((r, i) => {
          const words = WORDS.find((k) => isWords(k, r[k]))
          return (
            <div key={i} className={w.body}>
              {naming !== words && fieldText(naming, r[naming]) && <p className={w.h3}>{fieldText(naming, r[naming])}</p>}
              {words && renderMarkdown(sentence(r[words]))}
            </div>
          )
        })}
        {more}
      </>
    )
  }
  const told = (k) => k !== 'key' && (k !== 'account_name' || new Set(rows.map((r) => r[k])).size > 1)
  const columns = [naming, ...keys.filter((k) => k !== naming && told(k) && rows.every((r) => typeof r[k] !== 'string' || isShort(r[k]))).sort((a, b) => place(a) - place(b)).slice(0, COLUMNS - 1)]
  return (
    <>
      <StatTable
        label={name} rows={shown} keyOf={(r) => rows.indexOf(r)}
        columns={columns.map((k, i) => ({ key: k, label: i ? fieldName(k) : heading(k, rows) || name, blank: !i && !heading(k, rows), cell: (r) => fieldText(k, r[k]) || '—', text: i > 0 && rows.every((r) => typeof r[k] !== 'number'), ...(i && { sign: (r) => signOf(k, r[k]), money: rows.some((r) => isMoney(k, r[k])) }) }))}
      />
      {more}
    </>
  )
}

/** Things that are only named: in a line where they are short, else one under the other. */
function Names({ of, all }) {
  const names = all.map((v) => fieldText(of, v)).filter(Boolean)
  if (names.every(isShort)) return <p className={w.said}>{of !== 'list' && `${fieldName(of)}: `}{names.join(', ')}</p>
  return <ul className={w.list}>{names.map((v, i) => <li key={i}>{renderInline(sentence(v))}</li>)}</ul>
}

/** Every part of an answer: `{ figures, tables, words, names, groups }`, each a list of [its field, what stands there]. */
function partsOf(value) {
  const parts = { figures: [], tables: [], words: [], names: [], groups: [] }
  for (const [k, v] of Object.entries(value)) {
    if (Array.isArray(v)) {
      const rows = v.filter(isObject), names = v.filter((x) => !isObject(x) && !Array.isArray(x))
      if (rows.length) parts.tables.push([k, rows])
      else if (names.length) parts.names.push([k, names])
    } else if (isObject(v)) {
      const all = Object.entries(v)
      if (all.every(([, x]) => isObject(x))) parts.tables.push([k, all.map(([key, x]) => ({ key, ...x }))])
      else parts.groups.push([k, v])
    } else if (isWords(k, v)) parts.words.push([k, v])
    else if (fieldText(k, v) !== null) parts.figures.push([k, v])
  }
  return parts
}
/** Do they say the same things ("winners" and "losers")? Then they are one table. */
const alike = (groups) => groups.length > 1 && groups.every(([, v]) => Object.keys(v).filter((k) => k in groups[0][1]).length * 2 > Object.keys(v).length)

function Parts({ value: { lead, ...value }, name, below = false }) {
  const { figures: all, tables, words, names, groups } = partsOf(value)
  if (alike(groups)) tables.push(['groups', groups.splice(0).map(([k, v]) => ({ key: fieldName(k), ...v }))])
  if (groups.length === 1) return <Parts value={{ ...kept(value, Object.keys(value).filter((k) => k !== groups[0][0])), ...groups[0][1] }} name={name} below={below} />
  const nothing = !tables.length && !names.length && !groups.length && all.every(([k, v]) => ASKED.test(k) || v === 0)
  const figures = nothing ? [] : tables.length ? all.filter(([k]) => k !== 'count') : all
  if (nothing && below) return null
  return (
    <>
      {nothing && (all.length > 0 || !words.length) && <p className={w.said}>It found nothing.</p>}
      {!nothing && lead && <p className={w.said}>{lead}</p>}
      {figures.length > 0 && <Figures>{figures.map(([k, v]) => <Figure key={k} label={fieldName(k)} value={fieldText(k, v)} sign={signOf(k, v)} money={isMoney(k, v)} />)}</Figures>}
      {tables.map(([k, rows]) => <Rows key={k} name={k === 'groups' ? name : fieldName(k)} rows={rows} />)}
      {words.map(([k, v]) => <div key={k} className={w.body}>{renderMarkdown(sentence(v))}</div>)}
      {names.map(([k, list]) => <Names key={k} of={k} all={list} />)}
      {groups.map(([k, v]) => <div key={k} className={w.body}><p className={w.h3}>{fieldName(k)}</p><Parts value={v} name={fieldName(k)} below /></div>)}
    </>
  )
}

/** `tool`: its name in the program, `name`: in words. */
export default function Found({ result, name, tool }) {
  if (result === undefined) return <p className={w.said}>No answer yet.</p>
  if (isObject(result) && (result.error || result.ok === false)) return <p className={w.said}>{typeof result.reason === 'string' && result.reason ? `${fieldText('key', result.reason)}.`.replace(/([.?!])\.$/, '$1') : 'This could not be read.'}</p>
  const read = Object.hasOwn(FOR_READING, tool || '') && isObject(result) ? FOR_READING[tool](result) : result
  const value = tidy(read || null)
  if (value === null) return <p className={w.said}>It found nothing.</p>
  return <Parts value={isObject(value) ? value : { [typeof value === 'string' ? 'text' : 'list']: value }} name={name} />
}

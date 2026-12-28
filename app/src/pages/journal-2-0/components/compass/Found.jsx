/** What a tool of Compass answered, as a person reads it: its figures, its rows, its words. Never the data itself. */
import { renderMarkdown } from '../../lib/coachMarkdown'
import { Figure, Figures, StatTable } from '../analytics/parts'
import { plural } from '../analytics/partWords'
import w from '../CoachWriting.module.css'
import { fieldName, fieldText, isLeftOut, isMoney, signOf } from './foundWords'

const ROWS = 8
const COLUMNS = 6
// What names a row, and the figures of a row in the order they are read.
const NAMING = ['symbol', 'ticker', 'setup', 'band', 'pattern', 'name', 'title', 'day_or_week', 'day', 'key', 'kind', 'label']
const FIGURES = ['side', 'exit_date', 'entry_date', 'date', 'trade_count', 'count', 'win_rate', 'avg_r', 'r_multiple', 'profit_factor', 'net_pnl_dollar',
  'pnl_dollar_net', 'pnl_dollar', 'shares', 'entry_price', 'stop_price', 'days_held', 'score', 'grade', 'rank', 'value', 'price']
const WORDS = ['summary', 'text', 'snippet', 'body', 'message', 'note', 'description', 'content']

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isLong = (v) => typeof v === 'string' && (v.length > 60 || v.includes('\n'))
const says = (row) => Object.keys(row).some((k) => !isLeftOut(k) && fieldText(k, row[k]) !== null)
/** A list of rows, also where they are kept by name ("buckets": { "09:00": {…} }); null where it is not one. */
function rowsOf(value) {
  if (Array.isArray(value)) return value.map((v) => (isObject(v) ? v : { name: v })).filter(says)
  const all = isObject(value) ? Object.entries(value) : []
  return all.length && all.every(([, v]) => isObject(v)) ? all.map(([key, v]) => ({ key, ...v })) : null
}

function Rows({ name, rows }) {
  const naming = NAMING.find((k) => rows.some((r) => fieldText(k, r[k]))) || Object.keys(rows[0]).find((k) => !isLeftOut(k) && fieldText(k, rows[0][k]) !== null)
  const words = WORDS.find((k) => rows.some((r) => isLong(r[k])))
  const shown = rows.slice(0, ROWS)
  const more = rows.length > ROWS && <p className={w.said}>And {plural(rows.length - ROWS, 'more', 'more')}.</p>
  if (words) {
    return (
      <>
        {shown.map((r, i) => (
          <div key={i} className={w.body}>
            {fieldText(naming, r[naming]) && <p className={w.h3}>{fieldText(naming, r[naming])}</p>}
            {renderMarkdown(r[words])}
          </div>
        ))}
        {more}
      </>
    )
  }
  const has = (k) => rows.some((r) => fieldText(k, r[k]) !== null)
  const figures = [...FIGURES.filter(has), ...Object.keys(rows[0]).filter((k) => !FIGURES.includes(k) && !NAMING.includes(k) && !isLeftOut(k) && typeof rows[0][k] === 'number')]
  const columns = [
    { key: naming, label: fieldName(naming), cell: (r) => fieldText(naming, r[naming]) || '—' },
    ...[...new Set(figures)].slice(0, COLUMNS - 1).map((k) => ({
      key: k, label: fieldName(k), cell: (r) => fieldText(k, r[k]) || '—', sign: (r) => signOf(k, r[k]), money: rows.some((r) => isMoney(k, r[k])),
    })),
  ]
  return <><StatTable label={name} columns={columns} rows={shown} keyOf={(r) => rows.indexOf(r)} />{more}</>
}

export default function Found({ result, name }) {
  if (result === undefined) return <p className={w.said}>No answer yet.</p>
  if (isObject(result) && result.error) return <p className={w.said}>This could not be read.</p>
  const fields = isObject(result) ? Object.entries(result).filter(([k, v]) => !isLeftOut(k) && v !== null && v !== '') : []
  const lists = [], figures = [], words = []
  for (const [k, v] of fields) {
    const rows = rowsOf(v)
    if (rows) { if (rows.length) lists.push([k, rows]) }
    else if (isObject(v)) lists.push([k, null, v])
    else if (isLong(v)) words.push([k, v])
    else if (fieldText(k, v) !== null) figures.push([k, v])
  }
  // Two or more groups with the same figures ("winners", "losers") are one table.
  const groups = lists.filter(([, rows]) => !rows)
  const tables = lists.filter(([, rows]) => rows)
  if (groups.length > 1) tables.push(['groups', groups.map(([k, , v]) => ({ key: v.setup || k, ...v }))])
  else if (groups.length) figures.unshift(...Object.entries(groups[0][2]).filter(([k, v]) => !isLeftOut(k) && fieldText(k, v) !== null))
  const counted = tables.length ? figures.filter(([k]) => k !== 'count') : figures
  if (!tables.length && !words.length && (!counted.length || (counted.length === 1 && counted[0][1] === 0))) return <p className={w.said}>It found nothing.</p>
  return (
    <>
      {counted.length > 0 && (
        <Figures>
          {counted.map(([k, v]) => <Figure key={k} label={fieldName(k)} value={fieldText(k, v)} sign={signOf(k, v)} money={isMoney(k, v)} />)}
        </Figures>
      )}
      {tables.map(([k, rows]) => <Rows key={k} name={k === 'groups' ? name : fieldName(k)} rows={rows} />)}
      {words.map(([k, v]) => <div key={k} className={w.body}>{renderMarkdown(v)}</div>)}
    </>
  )
}

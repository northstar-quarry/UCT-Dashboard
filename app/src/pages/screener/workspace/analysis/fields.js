// The fields a widget can measure or group by, from the server's own list of filters, and how a value of one reads.
import { MINUS } from '../../../../lib/presentation/quoteCore'
import { ABSENT, formatCompact, formatNumber, formatNumberMax, formatPercent } from '../../../../lib/presentation/presentationPrimitives'
import { codeWords, offeredWord } from '../../chipLabel'
import { COLUMN_DEFS } from '../../columnDefs'
import { bareName } from '../../focus/bareDef'
import { sessionCloseLabel } from '../../focus/dates'
import { plainColumnLabel, sentenceCase } from '../../focus/plainWords'

const KINDS = ['range', 'bool', 'enum']
const isDate = f => /_date$/.test(f.key) // a control with two ends, over words: there is no average of it
export const labelOf = f => plainColumnLabel(f.key) || plainColumnLabel(f.column) || sentenceCase(f.label) || bareName(f.key)
const NAMES = /^(Mansfield|Clenow|Weinstein|Quicksand|Grateful|Russell|Nasdaq|Dow)\b/
/** The same inside a sentence: "Average change today". */
export const midLabel = label => (/^[A-Z][a-z]/.test(label) && !NAMES.test(label) ? label[0].toLowerCase() + label.slice(1) : label)

/** { of(key) -> its entry or null, groups(type, chosen) -> [{ key, label, items: [{ key, label }] }] } */
export function readFields(meta) {
  const all = new Map((meta?.filters || []).filter(f => KINDS.includes(f?.type) && !isDate(f)).map(f => [f.key, f]))
  return {
    ready: all.size > 0,
    of: key => all.get(key) || null,
    groups: (type, chosen = []) => (meta?.categories || []).map(c => ({ key: c.key, label: c.label,
      items: [...all.values()].filter(f => f.type === type && f.category === c.key && (!f.picker_hidden || f.to_group_by || chosen.includes(f.key))).map(f => ({ key: f.key, label: labelOf(f), also: `${f.label} ${f.key}` })) }))
      .filter(g => g.items.length),
  }
}

/** Does zero mean something: a change, a distance. Those numbers are green above it and red below, as in the lists. */
export function isSigned(field) {
  const heat = COLUMN_DEFS[field?.key]?.heat
  return !!heat && field.unit !== '×' && heat(3) === 'g' && heat(-3) === 'r' && heat(0) !== 'g'
}

/** Can a stock have several of its values at once (two candles today)? Its cell is then a list: `,hammer,doji,`. */
export const isList = field => (field?.presets || []).some(p => p?.op === 'contains')

/** A heat map tile: `share` (0 to 1) of the way to its strongest. Its words stay readable at 1 (readable.test.js). */
export const tileColor = (ink, share) => `color-mix(in srgb, var(${ink}) ${Math.round(share * (ink === '--scr-text' ? 34 : 52))}%, var(--scr-raised))`

/** A stored word of a field in the registry's own words: a candle is kept as `hammer` and offered as `,hammer,`. */
export const wordOf = (field, value) => offeredWord(field, value) ?? offeredWord(field, `,${value},`) ?? codeWords(value)

const whole = v => /^[-+]?\$?\d+%?$/.test(v)
/** The minus the lists print, and none on a number that rounds to zero. */
const signed = said => (/^[-+]\D*[0.]+\D*$/.test(said) ? said.slice(1) : said.replace(/^-/, MINUS))
/** One value of a field, as its column prints it. An average between two whole numbers keeps a digit when it is small. */
export function sayValue(field, value, stat = null) {
  if (!Number.isFinite(value)) return ABSENT
  if (stat === 'share') return formatPercent(value, { decimals: value > 0 && value < 1 ? 1 : 0 })
  const print = COLUMN_DEFS[field?.key]?.fmt
  const bare = print ? String(print(value, {})) : formatNumberMax(value)
  const said = field?.unit === '%' && /\d$/.test(bare) ? `${bare}%` : bare // its column says it in the header; here nothing else does
  return signed((stat === 'avg' || stat === 'median') && !Number.isInteger(value) && Math.abs(value) < 10 && whole(said) ? `${formatNumber(value, { decimals: 1 })}${said.endsWith('%') ? '%' : ''}` : said)
}

const TIERS = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]
const places = n => (n >= 1 && Number.isInteger(Math.round(n * 1e6) / 1e6) ? 0 : Math.min(4, Math.max(0, Math.ceil(-Math.log10(n) - 1e-9)) || 1))
/** A value on an axis, with the digits its step needs: "$1.5B", "80", "−2.5%". */
export function sayTick(field, value, step = 1) {
  const unit = field?.unit
  const [pre, post] = [unit === '$' ? '$' : '', unit === '%' || unit === '×' ? unit : '']
  const big = Math.max(Math.abs(value), step)
  const tier = big >= 1e4 ? TIERS.find(([at]) => big >= at) : null
  if (tier) return `${value < 0 ? MINUS : ''}${formatCompact(Math.abs(value), { prefix: pre, fixedUnit: true, promote: false, tiers: [{ at: tier[0], suffix: value ? tier[1] : '', decimals: places(step / tier[0]) }] })}${post}`
  const n = formatNumber(Math.abs(value), { decimals: places(step) })
  return `${value < 0 && Number(n) !== 0 ? MINUS : ''}${pre}${n}${post}`
}
/** "Dec 23 close" when a field with "today" in its name is still the last session's: until the open the server has no
 *  other, while the list beside it shows the move since. Null once prices are live. */
export function lastClose(answer, fields, keys) {
  if (answer?.snapshot?.live?.state !== 'nightly') return null
  const key = keys.find(k => k && /\btoday\b/i.test(labelOf(fields.of(k) || { key: k })))
  const day = key && sessionCloseLabel(answer.snapshot_date)
  return day ? { day, text: `${labelOf(fields.of(key) || { key })} is as of the ${day}` } : null
}
export const stocks = n => `${formatNumber(n)} ${n === 1 ? 'stock' : 'stocks'}`

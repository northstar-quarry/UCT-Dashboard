// A widget split by mistake or by feeling answers one more row: the trades with none tagged. There are usually far
// more of those than of any one mistake, so drawn as a bar it flattens every bar the member came to compare. On a
// board that row is a sentence under the chart instead: nothing is dropped, and the chart compares like with like.
import { countNoun, fmtValue, measuresOf } from '../components/notebook/widgets/builtViews/builtModel'

/** split field -> the engine's own label for "none" (widget_engine/sources.py `none_label`; untagged.test.js reads it). */
export const NONE_LABEL = Object.freeze({ mistake: 'No mistake tagged', emotion: 'No emotion tagged' })
const WORD = Object.freeze({ mistake: 'mistake', emotion: 'feeling' })

/** `{ payload, note }`: the payload without its untagged row and the sentence for it, or the payload as it came. */
export function setUntaggedAside(payload) {
  const by = payload?.def?.split?.by
  const none = Object.hasOwn(NONE_LABEL, by ?? '') ? NONE_LABEL[by] : null
  const rows = Array.isArray(payload?.rows) ? payload.rows : null
  if (!none || !rows) return { payload, note: null }
  const row = rows.find(r => r?.label === none)
  if (!row || rows.length < 2) return { payload, note: null }
  const n = Number.isFinite(row.n) ? row.n : null
  const first = measuresOf(payload)[0]
  const money = (first?.fmt === 'money' || first?.fmt === 'money_whole') && Number.isFinite(row.v1) && row.s1 !== 'hide' ? `: ${fmtValue(row.v1, first.fmt)}` : ''
  return {
    payload: { ...payload, rows: rows.filter(r => r !== row) },
    note: `${n === null ? 'Trades' : `${n} ${countNoun('trades', n)}`} with no ${WORD[by]} tagged${money}.`,
  }
}

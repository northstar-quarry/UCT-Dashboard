// app/src/components/chart/builder/inspect/ExpectationsPanel.jsx
//
// ⭐⭐ H5 (2026-11-29) — THE MEMBER'S MARKED BARS, AND HOW THIS DRAFT ANSWERS EACH ONE.
// Rendered only when the draft carries marks. Every mark says one of three things: it passes, it fails
// (with the bar's date, what was expected, what the draft gives, and the condition's parts in H6's words),
// or it is not checked here (another symbol or timeframe, or a bar this chart does not hold), by name.
// ⛔ Never auto-fixes; a mark is only ever removed by the member.
import UIcon from '../../../ui/UIcon'
import { MARK_STATUS, resultLine } from './expectations'

const S = {
  box: { display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', background: '#1a1b1f', borderRadius: 9 },
  head: { fontSize: 12.5, fontWeight: 600, color: '#f8f7f3', margin: 0 },
  hint: { fontSize: 11.5, color: '#93939a', margin: 0 },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
  row: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0', borderTop: '1px solid #26282c', fontSize: 12, color: '#ededed' },
  status: { flex: '0 0 auto', fontWeight: 600, minWidth: 92 },
  body: { flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 2 },
  why: { margin: 0, paddingLeft: 0, listStyle: 'none', fontSize: 11.5, color: '#a9a59b', whiteSpace: 'pre' },
  remove: { flex: '0 0 auto', background: 'transparent', border: 0, color: '#a9a59b', cursor: 'pointer', padding: 2, borderRadius: 6 },
}
const STATUS_WORDS = { [MARK_STATUS.PASS]: 'Passes', [MARK_STATUS.FAIL]: 'Fails', [MARK_STATUS.NOT_CHECKED]: 'Not checked here' }
const STATUS_COLOR = { [MARK_STATUS.PASS]: '#3fbf9a', [MARK_STATUS.FAIL]: '#e8665a', [MARK_STATUS.NOT_CHECKED]: '#93939a' }

/**
 * @param {object} props
 * @param {{results: object[], failing: object[], passing: number, notChecked: number}|null} props.check
 * @param {(mark: object) => void} [props.onRemove]
 */
export default function ExpectationsPanel({ check, onRemove = null }) {
  if (!check || !check.results.length) return null
  const { results, failing, passing, notChecked } = check
  const summary = [
    `${passing} pass${passing === 1 ? 'es' : ''}`,
    `${failing.length} fail${failing.length === 1 ? 's' : ''}`,
    ...(notChecked ? [`${notChecked} not checked here`] : []),
  ].join(' · ')
  return (
    <section style={S.box} data-testid="marks-panel" aria-label="Your marked bars">
      <p style={S.head}>Your marked bars</p>
      <p style={S.hint} data-testid="marks-summary">{summary}. Re-checked on every change, on the bars this chart holds.</p>
      <ul style={S.list}>
        {results.map((r) => (
          <li key={`${r.mark.symbol}|${r.mark.tf}|${r.mark.t}|${r.mark.output}`} style={S.row}
            data-testid="mark-row" data-status={r.status}>
            <span style={{ ...S.status, color: STATUS_COLOR[r.status] }}>{STATUS_WORDS[r.status]}</span>
            <span style={S.body}>
              <span data-testid="mark-line">{resultLine(r)}</span>
              {r.status === MARK_STATUS.FAIL && r.lines.length ? (
                <ul style={S.why} data-testid="mark-why">{r.lines.map((l, k) => <li key={k}>{l}</li>)}</ul>
              ) : null}
            </span>
            {onRemove ? (
              <button type="button" style={S.remove} aria-label={`Remove the mark on ${r.date}`}
                data-testid="mark-remove" onClick={() => onRemove(r.mark)}><UIcon name="trash" size={14} /></button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

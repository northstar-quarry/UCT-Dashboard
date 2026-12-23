// SINCE: what changed on your names (or on one stock) since the last session, a week ago or a month ago. Model: sinceModel.js.
//
// ⛔ It compares two stored sessions (the Screener's daily record), so it says which two, and it is as of the last close, not live.
// WIDTH. Three columns; the changes column wraps, so the table never needs more than the panel gives.
import { useMemo, useState } from 'react'
import { PanelCommand, PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import useMyTickers from '../../../hooks/useMyTickers'
import { canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import { usePanelWriteBack } from './commandWriteBack'
import { dayText } from './ratesModel'
import { SINCE_MAX, SINCE_SPANS, readSince, sinceSpan, sinceUrl } from './sinceModel'
import styles from './marketPanels.module.css'
import own from './sincePanel.module.css'

const TONE = { up: styles.up, down: styles.down }
const pct = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`
const COLUMNS = [
  { key: 'sym', label: 'Stock', type: 'text', sort: (r) => r.sym, required: true },
  { key: 'move', label: 'Moved', sort: (r) => r.move, title: 'Its price change over the same time' },
  { key: 'changes', label: 'What changed', sort: (r) => r.changes.length, required: true, thClass: `${styles.wrapCell} ${own.words}` },
]

function Changes({ list }) {
  return <ul className={own.list}>{list.map((c) => <li key={c.text} className={TONE[c.tone]}>{c.text}</li>)}</ul>
}

function ChangeTable({ rows }) {
  const table = usePanelTable({ columns: COLUMNS, slot: 'since' })
  const shown = useMemo(() => table.apply(rows), [rows, table.apply]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={styles.tableBox}>
      <table className={styles.table} data-testid="terminal-since-table" aria-label="What changed on each stock">
        <PanelTableHead table={table} testId="terminal-since" />
        <tbody>
          {shown.map((r) => (
            <tr key={r.sym}>
              <td><PanelSymbol sym={r.sym} className={styles.sym} /></td>
              <td className={r.move === null ? undefined : r.move > 0 ? styles.up : r.move < 0 ? styles.down : undefined}>{r.move === null ? '—' : pct(r.move)}</td>
              <td className={`${styles.wrapCell} ${own.words}`}><Changes list={r.changes} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Answer({ syms, span, one, explainer }) {
  const q = useMarketRead(sinceUrl(syms, span))
  const [group, setGroup] = useState(null)
  const all = useMemo(() => readSince(q.body), [q.body])
  const picked = all.groups.some((g) => g.id === group) ? group : null
  const read = useMemo(() => (picked ? readSince(q.body, picked) : all), [q.body, picked, all])
  const ok = q.body?.status === 'ok'
  usePanelFreshness(ok ? panelAsOf("UCT's daily record of each stock", q.body.to) : null)
  if (!q.body && !q.error) return <PanelSkeleton label="Comparing the two days" testId="terminal-since-loading" />
  if (!ok) {
    return (
      <PanelState kind={q.error ? failureKind(q.error) : 'error'} testId="terminal-since-error" title={q.error ? failureText(q.error, 'What changed') : 'The daily record could not be read just now.'}
        action={q.error && !canRetry(q.error) ? null : <button type="button" className={styles.chip} onClick={q.retry}>Retry</button>} />
    )
  }
  const { from, to } = q.body
  const days = `from the close on ${dayText(from)} to the close on ${dayText(to)}`
  if (one) {
    const row = all.changed[0]
    if (all.absent.length) return <PanelState kind="empty" role="status" testId="terminal-since-empty" title={`${one} is not in the record for both days.`}>It holds US stocks and funds that traded on {dayText(from)} and {dayText(to)}.</PanelState>
    const move = q.body.rows[0]?.move
    return (
      <>
        <p className={styles.lede} role="status" data-testid="terminal-since-headline">{one}, {days}{typeof move === 'number' ? <>: <strong className={move > 0 ? styles.up : move < 0 ? styles.down : undefined}>{pct(move)}</strong></> : null}.</p>
        {row ? <Changes list={row.changes} /> : <p className={styles.muted}>Nothing worth telling: no line crossed, no grade or rating changed, no report.</p>}
      </>
    )
  }
  const total = q.body.rows.length
  return (
    <>
      <p className={styles.lede} style={{ color: 'var(--text-bright)' }} role="status" data-testid="terminal-since-headline">
        Something changed on {all.changed.length} of your {total} {total === 1 ? 'name' : 'names'}, {days}.
      </p>
      {all.groups.length > 1 ? (
        <div className={styles.group} role="group" aria-label="Kind of change">
          <button type="button" className={styles.chip} aria-pressed={!picked} onClick={() => setGroup(null)}>Everything</button>
          {all.groups.map((g) => <button key={g.id} type="button" className={styles.chip} aria-pressed={picked === g.id} onClick={() => setGroup(g.id)}>{g.label} {g.n}</button>)}
        </div>
      ) : null}
      {read.changed.length ? <ChangeTable rows={read.changed} /> : null}
      {all.quiet.length ? <p className={styles.muted} data-testid="terminal-since-quiet">Nothing new on {all.quiet.join(', ')}.</p> : null}
      {all.absent.length ? <p className={styles.muted} data-testid="terminal-since-absent">Not in the record for both days: {all.absent.join(', ')}.</p> : null}
      {syms.length > SINCE_MAX ? <p className={styles.muted}>The first {SINCE_MAX} of your names are read.</p> : null}
      <p className={styles.muted}>{explainer}</p>
    </>
  )
}

export default function SincePanel({ stock = null, span: spanProp = null }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const one = stock ? String(stock).toUpperCase() : null
  const mine = useMyTickers({ enabled: !one })
  const [span, setSpan] = useState(() => sinceSpan(spanProp))
  const choose = (s) => { setSpan(s.id); writeBack([one, s.id === 'day' ? null : s.word].filter(Boolean)) }
  const names = useMemo(() => (one ? [one] : mine.syms ? [...mine.syms].sort() : []), [one, mine.syms])
  let body
  if (!one && mine.state === 'loading') body = <PanelSkeleton label="Loading your names" testId="terminal-since-loading" />
  else if (!one && mine.state === 'error') body = <PanelState kind="error" testId="terminal-since-error" title="Your names could not be read just now." />
  else if (!names.length) {
    body = (
      <PanelState kind="empty" role="status" testId="terminal-since-empty" title="You have no names yet.">
        Add a stock to a <PanelCommand cmd="MON" label="Open your watchlists">watchlist (MON)</PanelCommand> or flag one, or type <code>SINCE NVDA</code> for any stock.
      </PanelState>
    )
  } else body = <Answer syms={names} span={span} one={one} explainer={mine.explainer} />
  return (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-since">
      <div className={styles.group} role="group" aria-label="Compare the last close with">
        {SINCE_SPANS.map((s) => <button key={s.id} type="button" className={styles.chip} aria-pressed={s.id === span} onClick={() => choose(s)}>{s.label}</button>)}
      </div>
      {body}
    </div>
  )
}

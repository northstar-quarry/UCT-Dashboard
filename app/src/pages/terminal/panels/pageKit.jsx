// The full pages' shared pieces (FRONT the market, PAGE one stock, TOOLS every tool; 2026-12-23, the redesign's pictures).
// A page is an ordinary panel that opens alone on its board, so tabs, saved boards, sharing, pop-out and the phone work as for any other.
//
// ⛔ ONE CARD, ONE READ. Each card asks for its own data and says in its own words when it has none, so one source that is down
// leaves the rest of the page standing, and a failed read is never drawn as "nothing happened".
import { useState } from 'react'
import { PanelCommand, WatchMark, usePanelRun } from '../../../components/terminal'
import { formatPercent } from '../../../lib/presentation/presentationPrimitives'
import { STOCK_BOARD_WORD } from '../stockBoards'
import { canRetry, failureText, useMarketRead } from './marketRead'
import styles from './pages.module.css'

export const tone = (v) => (v > 0 ? styles.up : v < 0 ? styles.down : undefined)
export const pct = (v, decimals = 2) => formatPercent(v, { decimals, signed: true, absent: 'n/a' })
export function Pct({ v, decimals = 2 }) { return <span className={tone(v)}>{pct(v, decimals)}</span> }

/** A stock's symbol: a click opens that stock's page in its own tab (the shell's `NVDA STOCK`). */
export function StockName({ sym, name = null }) {
  const run = usePanelRun()
  const s = String(sym || '').toUpperCase()
  const label = `Open the ${s} page`
  return (
    <span className={styles.stock}>
      {run ? <button type="button" className={styles.symBtn} onClick={() => run(`$${s} ${STOCK_BOARD_WORD}`)} title={label} aria-label={label} data-testid={`page-stock-${s}`}>{s}</button> : <b>{s}</b>}
      <WatchMark sym={s} />
      {name ? <span className={styles.stockName}>{name}</span> : null}
    </span>
  )
}

export function Card({ title, note = null, size = 'third', cmd = null, more = null, picks = null, children, testId }) {
  return (
    <section className={`${styles.card} ${styles[size]}`} aria-label={title} data-testid={testId}>
      <div className={styles.cardHead}>
        <h3>{title}</h3>
        {picks || (note ? <span className={styles.note}>{note}</span> : null)}
      </div>
      {picks && note ? <p className={styles.note}>{note}</p> : null}
      <div className={styles.cardBody}>{children}</div>
      {cmd ? <PanelCommand cmd={cmd} label={more} className={styles.more}>{more}</PanelCommand> : null}
    </section>
  )
}

export function Picks({ label, options, value, onPick }) {
  return (
    <div className={styles.picks} role="group" aria-label={label}>
      {options.map((o) => <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onPick(o.id)}>{o.label}</button>)}
    </div>
  )
}

export const Quiet = ({ children }) => <p className={styles.quiet} role="status">{children}</p>

/** What a card shows instead of its rows: loading, or the failure in words with Retry where a retry can help. Null = draw the rows. */
export function cardWait(read, what) {
  if (read.body) return null
  if (!read.error) return <div className={styles.wait} role="status" aria-label={`Loading ${what}`} />
  return (
    <p className={styles.quiet} role="status">
      {failureText(read.error, what)}{canRetry(read.error) ? <>{' '}<button type="button" className={styles.retry} onClick={read.retry}>Retry</button></> : null}
    </p>
  )
}

/** A read that asks again every few seconds while the server says it is still preparing its answer (`waiting(body)`). */
export function usePacedRead(url, every, waiting) {
  const [pace, setPace] = useState(every)
  const read = useMarketRead(url, { refreshInterval: pace })
  const want = read.body && waiting(read.body) ? 5000 : every
  if (want !== pace) setPace(want)
  return read
}

/** Rows of a signed number with a bar from the middle: right for a gain, left for a loss. `rows` is [{ id, name, v, text }]. */
export function Bars({ rows, label }) {
  const most = rows.reduce((m, r) => Math.max(m, Math.abs(r.v)), 0)
  return (
    <ul className={styles.bars} aria-label={label}>
      {rows.map((r) => (
        <li key={r.id}>
          <span className={styles.barName}>{r.name}</span>
          <span className={styles.track} aria-hidden="true">
            <i className={r.v >= 0 ? styles.barUp : styles.barDown} style={{ width: `${most > 0 ? Math.max(0.6, (Math.abs(r.v) / most) * 50) : 0}%` }} />
          </span>
          <span className={`${styles.barValue} ${tone(r.v) || ''}`}>{r.text}</span>
        </li>
      ))}
    </ul>
  )
}

export function Facts({ rows }) {
  return <dl className={styles.facts}>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
}

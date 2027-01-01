/**
 * Every trade the member made in this symbol, in this account: what is open first, then the closed ones, newest first, shares and
 * options alike.
 *
 * `positions`: the open shares as they were bought. A holding added to in three goes is three rows here, each with its own price and
 * day, and each changed or closed by itself (`choicesFor`, lib/positionChoices.js). `onOption`: opens a closed option trade, which has a
 * window and not a page of its own.
 *
 * ⛔ BY SYMBOL, never by position (Seam 11 Phase A, 2026-09-06): a broker's or a CSV's trades carry no link to the
 * position they came from (j2_trades.position_id is a random sentinel there, trades.py::bulk_insert_trades), and the
 * broker supplies none. So a holding that was closed and bought again shows both rounds here, and the card's name says
 * that much and no more: "Your trades in AAPL", not the trades that made this position.
 */
import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { money, moneySigned, dateWord, shares as fmtShares } from '../../../../lib/journal-2-0'
import { isFractional } from '../../lib/positionColumns'
import { closedLast, netOf, tradeDays } from '../../lib/tradeLog'
import RowMenu from '../RowMenu'
import { Signed } from '../pageParts'
import p from '../pageParts.module.css'
import styles from './PositionDetailPage.module.css'

const FIRST = 5

export default function HistorySection({ sym, trades, positions, choicesFor = null, onOption = null }) {
  const titleId = useId()
  const [all, setAll] = useState(false)
  const open = positions || []
  const closed = [...(trades || [])].sort(closedLast)
  if (!open.length && !closed.length) return null
  const room = Math.max(1, FIRST - open.length)
  const shown = all ? closed : closed.slice(0, room)
  return (
    <section className={p.card} aria-labelledby={titleId} data-testid="your-trades">
      <h2 id={titleId} className={p.title}>Your trades in {sym}</h2>
      <ul className={p.rows}>
        {open.map((o) => (
          <li key={`open-${o.id}`} data-book-row="">
            <div className={styles.trade} data-open="">
              <span className={styles.tradeWhat}>{o.side} <span data-private="short">{fmtShares(o.shares, isFractional(o))}</span> · {/* privacy: price; the share count is marked */ money(o.entryPrice)}</span>
              <span className={styles.tradeWhen}>{o.entryEstimated ? 'Day not known' : dateWord(o.entryDate)}</span>
              <span className={styles.open}>Open{choicesFor && <RowMenu name={`${o.side} ${sym}${o.entryEstimated ? '' : ` from ${dateWord(o.entryDate)}`}`} items={choicesFor(o)} rowKey={String(o.id)} />}</span>
            </div>
          </li>
        ))}
        {shown.map((t) => {
          const net = netOf(t)      // the figure the trade's own page and the trade log show
          const row = (
            <>
              <span className={styles.tradeWhat}>{t.isOption ? `${/^short/i.test(t.side) ? 'Short' : 'Long'} ${t.symbol}` : t.side} <span data-private="short">{t.isOption ? `×${t.shares ?? 1}` : fmtShares(t.shares, isFractional(t))}</span> · {/* privacy: price; the count is marked */ money(t.entryPrice)} → {money(t.exitPrice)}</span>
              <span className={styles.tradeWhen}>{[tradeDays(t), t.setup].filter(Boolean).join(' · ')}</span>
              <span className={styles.tradeEnd} data-private><Signed n={net}>{moneySigned(net)}</Signed></span>
            </>
          )
          return (
            <li key={t.id}>
              {t.isOption
                ? <button type="button" className={styles.trade} aria-haspopup="dialog" onClick={() => onOption?.(t)}>{row}</button>
                : <Link className={styles.trade} to={`/journal-2-0/trade/${t.id}`}>{row}</Link>}
            </li>
          )
        })}
      </ul>
      {closed.length > shown.length && <button type="button" className={`${p.btn} ${styles.more}`} onClick={() => setAll(true)}>Show {closed.length - shown.length} more</button>}
    </section>
  )
}

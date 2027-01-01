/* "Your context" on the stock page (top-tier audit ROUND-2 #9, Lane CTX): the member's OWN relationship to the symbol
 * and UCT's own layer on it, where Robinhood shows "your position" and TradingView "your alerts".
 *
 *   Your alerts   the armed alerts on it, each a row that opens ITS editor in the alert sheet (MobileAlertSheet)
 *   Position      the open journal position: side, shares, average cost, since when
 *   Last trades   the last closed trades: when, P&L
 *   Your lists    the member's own watchlists holding it
 *   UCT           on the UCT 20 · in today's Morning Wire · scanner setups · next earnings · RS rank (paid)
 *
 * Only a part with data renders; nothing at all = no section. TWO reads, both shared: the alert sheet's own list
 * (SHEET_ALERTS_KEY, so an edit in the sheet shows here with no second source) and ONE request for the rest
 * (`GET /api/me/ticker-context/{sym}`, api/services/member_ticker_context.py).
 *
 * ⛔ NO STAGED PAINT, NO SHIFT: StockSections asks `contextKnown(sym)` when it mounts. Already in the cache (a symbol
 * opened before) = this section renders WITH the page, near the top; not yet = it mounts LAST, under News, so its
 * arrival moves nothing above it (the stock page's CLS rule, TickerHubSheet.stableHeight). The place is decided once
 * per open and never moves.
 * ⛔ PRIVACY MODE (Lane A, lib/privacyMode.js): every money figure and share count carries `data-private`, which the
 * privacy mask hides as "••••" (styles/tokens.css). Before that lands the attribute is inert.
 * ⛔ Lives in the stock page's lazy chunk (StockPage.jsx); the alert sheet loads on the first tap only.
 * Desktop parity: the research page's Overview tab draws the same section as its LAST card (OverviewTab.jsx).
 */
import { lazy, Suspense, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import useMobileSWR from '../../hooks/useMobileSWR'
import jsonFetcher from '../../utils/jsonFetcher'
import { SHEET_ALERTS_KEY } from '../../pages/charts/mobile/alertSheetModel'
import { alertState, isMoveAlert, moveText, optionTags } from '../../lib/alertKinds'
import { quoteChange, quotePercent, quotePrice, quoteTone, quoteVolume } from '../../lib/presentation/quoteFormat'
import { calendarDate } from '../../lib/presentation/marketTime'
import haptics from './haptics'
import styles from './StockContext.module.css'

const MobileAlertSheet = lazy(() => import('../../pages/charts/mobile/MobileAlertSheet'))

export const contextKey = (sym) => `/api/me/ticker-context/${encodeURIComponent(String(sym || '').toUpperCase())}`
const CTX_OPTS = { refreshInterval: 0, dedupingInterval: 30000, revalidateOnFocus: false }
// The alert sheet's own fetcher shape (MobileAlertSheet: a failed read is an empty list, never a thrown page).
const fetchList = (url) => fetch(url).then((r) => (r.ok ? r.json() : [])).catch(() => [])
const TONE = { up: styles.up, down: styles.down, flat: styles.flat, none: styles.flat }
const TIMING = { bmo: 'before the open', amc: 'after the close' }

/** The member's armed alerts on `sym`, newest first, from the sheet's list. */
export function symAlerts(list, sym, now = new Date()) {
  const S = String(sym || '').toUpperCase()
  return (Array.isArray(list) ? list : [])
    .filter((a) => String(a?.sym || '').toUpperCase() === S && alertState(a, now) === 'armed')
}

/** "Above $190.00" / "+5% on the day". */
export function alertLine(a) {
  if (isMoveAlert(a)) return moveText(a)
  return `${a?.direction === 'below' ? 'Below' : 'Above'} ${quotePrice(a?.target_price, { dollar: true })}`
}

/** The parts with something to show, in page order. [] = nothing to show (no section at all). */
export function contextParts(ctx, alerts) {
  const parts = []
  if (alerts.length) parts.push('alerts')
  if (ctx?.position) parts.push('position')
  if (ctx?.trades?.length) parts.push('trades')
  if (ctx?.lists?.length) parts.push('lists')
  const u = ctx?.uct
  if (u && (u.uct20 || u.wire || u.scanner?.setups?.length || u.earnings?.date || u.rs != null)) parts.push('uct')
  return parts
}

/** Has this symbol's context already been read (it can paint with the page)? Reads the SWR cache only. */
export function useContextKnown(sym) {
  const { cache } = useSWRConfig()
  return cache.get(contextKey(sym))?.data !== undefined
}

export default function StockContext({ sym, placement = 'bottom', className = '' }) {
  const { data: ctx } = useMobileSWR(contextKey(sym), jsonFetcher, CTX_OPTS)
  const { data: alertList } = useSWR(SHEET_ALERTS_KEY, fetchList, { dedupingInterval: 10000 })
  const [editing, setEditing] = useState(null)   // { id } of the alert whose editor is open
  const alerts = symAlerts(alertList, sym)
  const parts = contextParts(ctx, alerts)
  if (!parts.length) return null
  const u = ctx?.uct
  const pos = ctx?.position
  return (
    <section className={`${styles.ctx} ${className}`} aria-labelledby="stock-context" data-testid="stock-context" data-placement={placement}>
      <h3 id="stock-context" className={styles.h}>Your context</h3>

      {parts.includes('alerts') && (
        <div className={styles.group} data-part="alerts">
          <div className={styles.label}>Your alerts</div>
          {alerts.map((a) => (
            <button key={a.id} type="button" className={styles.row} data-alert-id={a.id}
              aria-label={`Edit alert: ${alertLine(a)}`}
              onClick={() => { haptics.tap(); setEditing({ id: a.id }) }}>
              <span className={styles.rowMain}>{alertLine(a)}</span>
              <span className={styles.rowMeta}>Armed{optionTags(a)}</span>
            </button>
          ))}
        </div>
      )}

      {parts.includes('position') && (
        <div className={styles.group} data-part="position">
          <div className={styles.label}>Your position</div>
          <div className={styles.line}>
            <span>{pos.side === 'Short' ? 'Short' : 'Long'} <span data-private="short">{quoteVolume(pos.shares)}</span> shares</span>
            {pos.avg_cost != null && <span className={styles.rowMeta}>avg <span data-private="">{quotePrice(pos.avg_cost, { dollar: true })}</span></span>}
            {pos.opened && <span className={styles.rowMeta}>since {calendarDate(pos.opened)}</span>}
          </div>
        </div>
      )}

      {parts.includes('trades') && (
        <div className={styles.group} data-part="trades">
          <div className={styles.label}>Your last trades</div>
          {ctx.trades.map((t, i) => (
            <div key={`${t.exit_date}-${i}`} className={styles.line}>
              <span>{t.side === 'Short' ? 'Covered' : 'Sold'} {calendarDate(t.exit_date)}</span>
              <span className={TONE[quoteTone(t.pnl ?? t.pnl_pct)]} data-private="">
                {t.pnl != null ? quoteChange(t.pnl, { dollar: true }) : ''}
                {t.pnl_pct != null ? `${t.pnl != null ? ' (' : ''}${quotePercent(t.pnl_pct)}${t.pnl != null ? ')' : ''}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      {parts.includes('lists') && (
        <div className={styles.group} data-part="lists">
          <div className={styles.label}>In your lists</div>
          <div className={styles.chips}>
            {ctx.lists.map((l) => <span key={l.id} className={styles.chip}>{l.name}</span>)}
          </div>
        </div>
      )}

      {parts.includes('uct') && (
        <div className={styles.group} data-part="uct">
          <div className={styles.label}>UCT</div>
          <div className={styles.chips}>
            {u.uct20 && <span className={`${styles.chip} ${styles.chipGold}`}>On the UCT 20</span>}
            {u.wire && <span className={`${styles.chip} ${styles.chipGold}`}>In today's Morning Wire</span>}
            {(u.scanner?.setups || []).map((s) => <span key={s.key} className={styles.chip}>Scanner: {s.label}</span>)}
            {u.earnings?.date && (
              <span className={styles.chip}>Earnings {calendarDate(u.earnings.date)}{TIMING[u.earnings.timing] ? `, ${TIMING[u.earnings.timing]}` : ''}</span>
            )}
            {u.rs != null && <span className={styles.chip}>RS {u.rs}</span>}
          </div>
        </div>
      )}

      {editing && (
        <Suspense fallback={null}>
          <MobileAlertSheet open sym={sym} editId={editing.id} onClose={() => setEditing(null)} />
        </Suspense>
      )}
    </section>
  )
}

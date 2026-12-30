// app/src/components/chart/builder/studio/SaveReceipt.jsx
//
// ─── ⭐ BATCH 1 — THE SAVE RECEIPT, SHOWN AFTER THE PANEL CLOSES ───────────────
//
// The Create Indicator panel closes on Save; its receipt (`saveOutcomeReceipt.js`) is
// handed to the toolbar, which renders this card on the chart edge. A COMPLETE
// save fades after a few seconds; a PARTIAL one (the definition saved but adding
// it to the chart, a setting, a header value or an alert did not complete) stays
// until the member dismisses it — it is announced as an alert, never a toast that
// slides away before it is read.
//
// ⭐ (2026-12-09) AND WHAT TO DO NEXT WITH IT (`saveInsight.js`, on `receipt.insight`):
//   • "How has it done?" opens the retro study for THAT saved definition (`EvidenceTab`, loaded only when asked);
//   • "Use as a screener column" opens the Screener with its column added (`screenerColumnHref`).
// ⭐ (2026-12-21) • "Set an alert" opens the chart's own alert form on this indicator (`receiptAlert.js`), where the host
//   has one to open.
// ⛔ A RECEIPT THE MEMBER IS USING DOES NOT FADE: pointing at it, focusing in it or pressing one of these keeps it
// until it is dismissed.

import { withoutGuardIds } from '../../engine/ast/guardIdText'
import { Suspense, lazy, useEffect, useId, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { screenerColumnHref } from '../../../../pages/watchlist/indicatorColumns'
import styles from './SaveReceipt.module.css'
import { SET_ALERT_LABEL } from './receiptAlert'
import { SCREENER_COLUMN_LABEL } from './saveInsight'
import { pinSentence, PIN_LABEL, PIN_TABLE_LABEL, tableKeyOf } from '../../../../pages/charts/widgets/indicatorsWidgetModel'
import { useIndicatorTableCatalog } from '../../../../hooks/useIndicatorTables'

const EvidenceTab = lazy(() => import('../EvidenceTab'))
const SharePanel = lazy(() => import('../SharePanel'))

export const RECEIPT_COMPLETE_MS = 6000
export const EVIDENCE_LABEL = 'How has it done?'
export { SCREENER_COLUMN_LABEL }
// ⭐ (2026-12-28) "Show on my board": the saved indicator's value for the board's symbol, kept in the My Indicators
// widget (the host's `onShowOnBoard(columnKey)` answers what happened; the receipt says it and stays).
export const BOARD_LABEL = PIN_LABEL
// ⭐ (2026-12-21) the receipt stopped one step short: nothing said where the saved indicator lives or how to send it.
//   • "Share" opens the share window for THAT saved indicator, in the receipt (private until a link is made there);
//   • "Open Your indicators" goes to the list that holds it, where it is renamed, shared, changed and deleted.
export const SHARE_LABEL = 'Share'
export const OPEN_YOURS_LABEL = 'Open Your indicators'
export const WHERE_IT_IS_LINE = 'It is kept in Your indicators, where you can rename, share or delete it.'
const INSET = 8
const WIDTH = 320

/** Clear of the time axis under the chart. */
export const RECEIPT_AXIS_CLEAR = 36
/** Clear of the price axis on the chart's right. */
export const RECEIPT_SCALE_CLEAR = 72

/**
 * ⭐ (2026-12-01, audit: "the save receipt sits over the chart legend") — the BOTTOM-RIGHT of the chart, above the
 * time axis and left of the price axis, where the legend (top-left) and the toolbar never are. Placed by `bottom`, so
 * a receipt of any height grows upward from there.
 */
function place(anchorRef) {
  if (typeof window === 'undefined') return { bottom: INSET, left: INSET }
  const el = anchorRef && anchorRef.current
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (!el) return { bottom: INSET + RECEIPT_AXIS_CLEAR, left: Math.max(INSET, vw - WIDTH - INSET) }
  const r = el.getBoundingClientRect()
  return {
    bottom: Math.max(INSET, vh - r.bottom + RECEIPT_AXIS_CLEAR),
    left: Math.max(INSET, Math.min(r.right - WIDTH - RECEIPT_SCALE_CLEAR, vw - WIDTH - INSET)),
  }
}

/**
 * @param {{receipt: object, onDismiss: Function, anchorRef?: {current: Element|null}}} props
 */
export default function SaveReceipt({ receipt, onDismiss, anchorRef = null, onSetAlert = null, onOpenYours = null, onShowOnBoard = null }) {
  // measured once per receipt, against the chart it was saved from
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `receipt` re-places a new receipt
  const pos = useMemo(() => place(anchorRef), [anchorRef, receipt])
  const complete = receipt && receipt.status === 'complete'
  // the member is using this receipt: it stays until dismissed
  const [held, setHeld] = useState(false)
  const [evidenceOpen, setEvidenceOpen] = useState(false)
  const evidenceId = useId()
  const [shareOpen, setShareOpen] = useState(false)
  const shareId = useId()
  const [boardSaid, setBoardSaid] = useState('')
  // (2026-12-28) which of the member's indicators can draw a table: the server's list, read when a receipt shows on a board
  const tableDefs = useIndicatorTableCatalog(!!receipt && typeof onShowOnBoard === 'function', { fresh: true })
  useEffect(() => { setHeld(false); setEvidenceOpen(false); setShareOpen(false); setBoardSaid('') }, [receipt])
  useEffect(() => {
    if (!complete || held) return undefined
    const t = setTimeout(() => onDismiss?.(), RECEIPT_COMPLETE_MS)
    return () => clearTimeout(t)
  }, [complete, held, receipt, onDismiss])
  if (!receipt) return null
  const insight = receipt.insight || null
  const columnHref = insight ? screenerColumnHref(insight.column) : null
  // a formula has a result identity; a one-output program is asked without one (`EvidenceTab`'s `program`)
  const canEvidence = !!(insight && insight.defId && (insight.defHash || insight.program))
  const canAlert = !!(insight && insight.defId && typeof onSetAlert === 'function')
  // a stored indicator has the address the share routes take; a save that stored nothing has no receipt insight
  const canShare = !!(insight && typeof insight.defId === 'string' && insight.defId)
  const canOpenYours = canShare && typeof onOpenYours === 'function'
  // the output a column shows is the output the board widget shows; a save with no such output has no board step
  const canBoard = !!(insight && insight.column && typeof onShowOnBoard === 'function')
  // the table it draws, where its program can draw one: the board's same door, under the table's own key
  const tableKey = insight && typeof onShowOnBoard === 'function' && tableDefs.some((t) => t && t.def_id === insight.defId)
    ? tableKeyOf(insight.defId) : null

  const card = (
    <div
      className={`${styles.receipt} ${complete ? '' : styles.partial}`}
      style={{ bottom: pos.bottom, left: pos.left }}
      data-testid="save-receipt"
      data-status={receipt.status}
      data-held={held ? 'true' : 'false'}
      onPointerEnter={() => setHeld(true)}
      onFocus={() => setHeld(true)}
    >
      {/* the announcement is the receipt itself; the next steps below sit outside it, so an evidence panel filling in
          is not read out as part of the receipt */}
      <div role={complete ? 'status' : 'alert'} aria-live={complete ? 'polite' : 'assertive'} data-testid="save-receipt-said">
      <div className={styles.head}>
        <span className={styles.title} data-testid="save-receipt-title">{receipt.title}</span>
        <button type="button" className={styles.close} aria-label="Dismiss" data-testid="save-receipt-dismiss"
          onClick={() => onDismiss?.()}>✕</button>
      </div>
      <ul className={styles.items}>
        {receipt.items.map((it, i) => (
          <li key={i} className={`${styles.item} ${it.ok ? '' : styles.failed}`} data-ok={it.ok ? 'true' : 'false'} data-kind={it.kind}>
            <span className={styles.mark} aria-hidden="true">{it.ok ? '✓' : '!'}</span>
            <span>{it.ok ? '' : <span className="sr-only">Not completed: </span>}{withoutGuardIds(it.text)}</span>
          </li>
        ))}
      </ul>
      </div>
      {canOpenYours && <p className={styles.where} data-testid="save-receipt-where">{WHERE_IT_IS_LINE}</p>}
      {(canEvidence || columnHref || canAlert || canShare || canBoard) && (
        <div className={styles.next} data-testid="save-receipt-next">
          {canEvidence && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-evidence" aria-expanded={evidenceOpen}
              aria-controls={evidenceId} title="Forward returns after each signal, against the same stocks on any day"
              onClick={() => { setHeld(true); setEvidenceOpen((v) => !v) }}>{EVIDENCE_LABEL}</button>
          )}
          {columnHref && <ColumnLink href={columnHref} onUse={() => { setHeld(true); onDismiss?.() }} />}
          {canBoard && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-board"
              title="Keep its newest value for the board's symbol in the My Indicators widget"
              onClick={() => { setHeld(true); setBoardSaid(pinSentence(onShowOnBoard(insight.column))) }}>{BOARD_LABEL}</button>
          )}
          {tableKey && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-board-table"
              title="Show the table it draws for the board's symbol in the My Indicators widget"
              onClick={() => { setHeld(true); setBoardSaid(pinSentence(onShowOnBoard(tableKey))) }}>{PIN_TABLE_LABEL}</button>
          )}
          {/* ⭐ (2026-12-21) the same alert form the bell opens, started on this indicator; the receipt gives way to it */}
          {canAlert && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-alert"
              title="Be told when this indicator does something, on this symbol"
              onClick={() => { setHeld(true); onSetAlert(); onDismiss?.() }}>{SET_ALERT_LABEL}</button>
          )}
          {canShare && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-share" aria-expanded={shareOpen}
              aria-controls={shareId} title="Make a link someone else can install their own copy from"
              onClick={() => { setHeld(true); setShareOpen((v) => !v) }}>{SHARE_LABEL}</button>
          )}
          {canOpenYours && (
            <button type="button" className={styles.nextBtn} data-testid="save-receipt-open-yours"
              onClick={() => { setHeld(true); onOpenYours(); onDismiss?.() }}>{OPEN_YOURS_LABEL}</button>
          )}
        </div>
      )}
      {(canBoard || tableKey) && boardSaid && <p role="status" className={styles.where} data-testid="save-receipt-board-said">{boardSaid}</p>}
      {canShare && shareOpen && <ShareWindow id={shareId} defId={insight.defId} />}
      {canEvidence && evidenceOpen && (
        <div id={evidenceId} className={styles.evidence} data-testid="save-receipt-evidence-panel">
          <Suspense fallback={<p role="status" className={styles.item}>Loading…</p>}>
            <EvidenceTab defId={insight.defId} defHash={insight.defHash} {...(insight.program ? { program: true } : null)} tf="D" />
          </Suspense>
        </div>
      )}
    </div>
  )
  if (typeof document === 'undefined') return card
  return createPortal(card, document.body)
}

/** The share window for the saved indicator, loaded only when asked for. */
function ShareWindow({ id, defId }) {
  return (
    <div id={id} className={styles.evidence} data-testid="save-receipt-share-panel">
      <Suspense fallback={<p role="status" className={styles.item}>Loading…</p>}>
        <SharePanel defId={defId} noun="indicator" />
      </Suspense>
    </div>
  )
}

/** The Screener link: a route change inside the app (no reload), a plain link where there is no router. */
function ColumnLink({ href, onUse }) {
  const inRouter = useInRouterContext()
  return inRouter ? <RoutedColumnLink href={href} onUse={onUse} /> : <PlainColumnLink href={href} onUse={onUse} />
}
function RoutedColumnLink({ href, onUse }) {
  const navigate = useNavigate()
  return <PlainColumnLink href={href} onUse={onUse} navigate={navigate} />
}
function PlainColumnLink({ href, onUse, navigate = null }) {
  return (
    <a href={href} className={styles.nextBtn} data-testid="save-receipt-column"
      title="Open the Screener with this indicator added as a column"
      onClick={(e) => {
        if (navigate && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault()
          navigate(href)
        }
        onUse?.()
      }}>{SCREENER_COLUMN_LABEL}</a>
  )
}

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import Sheet from '../../../../../../components/mobile/Sheet'
import { useIsTouch } from '../../../../../../hooks/useBreakpoint'
import { money, moneySigned, rMultiple } from '../../../../../../lib/journal-2-0/format'
import usePrivacyOn from '../../../../../../components/a11y/usePrivacyOn'
import { drillBuilt, failureText } from '../../../../lib/builtWidgets'
import { countNoun, dayLabel } from './builtModel'
import { drillLines, onlySymbol } from './drillLine'
import DrillLines, { ToChart } from './DrillLines'
import InAppLink from '../../../../../../components/InAppLink'
import LoadFailed from '../../../LoadFailed'
import { floatPosition, floatWidth } from './drillFloat'
import UIcon from '../../../../../../components/ui/UIcon'
import { noteHref, openNoteInPlace } from '../../../../lib/noteHref'
import { closedHref, optionHref } from '../../../../lib/tradeLinks'
import styles from './builtViews.module.css'
import { snapshotStyles as s } from '../SnapshotFrame'
import { hideIfPrivate } from '../../../../../../lib/privacyMode'
import { watchSize } from '../../../../lib/watchers'

/**
 * Built widgets (wave 8, Task 8.14): the rows behind one number, bar, point, cell or row of a placed widget.
 *
 * It asks `POST /api/j2/widget-definitions/drill` ONCE, when it opens (never on mount of the widget), with the
 * widget's own settings, the cell and the snapshot's count and time, so the server can say when the live rows
 * differ from the snapshot ("Live data; the snapshot was taken on Oct 24"). It lists up to 40 rows plus "and N more",
 * each share trade linking to its own page (R-30) and each option trade to its window, a flagged trade labelled "Flagged",
 * and the server's note as given.
 *
 * Desktop: a NON-modal dialog ANCHORED beside the mark that opened it, positioned inside the widget (`container`),
 * clamped to it, no taller than the widget's visible area, scrolled into view, and re-anchored when the widget or
 * the window resizes. It closes ONLY on Escape or Close (focus back to the mark) or a click outside it (focus where
 * the member clicked); moving focus out with Tab leaves it open, as a non-modal dialog should. Touch: a Sheet (and a Sheet while the widget is
 * shared, `detached`: a shared widget's body is the archive image, so its trades never sit inside it).
 *
 * On a Journal board (`board`) it floats over the board instead: a card there can be two rows tall, and a list held
 * inside it was cut to its title. It is drawn in the board's page (`[data-jboard]`), beside the mark, clamped to the
 * window, and follows the mark while the page scrolls (`floatPosition`).
 *
 * `onClose(refocus)` — the host moves focus back to the mark AFTER this has unmounted, so a Sheet's own focus
 * restore (to whatever held focus when it opened, the editor perhaps) can never win.
 */
export const DRILL_MORE = (n) => `and ${n} more`
/** A drilled note opens in the note editor's own navigation (`lib/noteHref.js`, the one owner of the note link). */
export const drillNoteHref = noteHref
const TITLE = (what) => (what ? `Behind ${what}` : 'The rows behind this')
/** What a source's rows are counted in. On a board the panel is headed by what was pressed and how many are behind it
 *  ("Breakout  12 trades"); that they are what is behind it, it is read out as. */
const COUNTED = { closed_trades: 'trades', trading_days: 'days', open_positions: 'positions', options_strategies: 'strategies', notes: 'notes' }
const unitOf = (sourceKey) => (Object.hasOwn(COUNTED, sourceKey ?? '') ? COUNTED[sourceKey] : 'entries')
const PANEL_W = 360

function rowText(sourceKey, r) {
  if (sourceKey === 'options_strategies') {
    // be drill._option_row: `label` the underlying, `label2` the strategy; an open one has no net, R or result yet.
    return [
      r.label || 'A strategy', r.label2, r.day,
      typeof r.net === 'number' ? hideIfPrivate(moneySigned(r.net)) : null,
      typeof r.r === 'number' ? rMultiple(r.r) : null, r.result,
    ]
  }
  if (sourceKey === 'notes') return [r.label || 'Untitled note', r.day]     // be drill._note_row
  if (sourceKey === 'trading_days') {
    const n = Number(r.trades) || 0
    return [r.day, hideIfPrivate(moneySigned(r.net)), `${n} ${n === 1 ? 'trade' : 'trades'}`]
  }
  if (sourceKey === 'open_positions') {
    return [
      [r.symbol, r.side].filter(Boolean).join(' '), r.setup,
      typeof r.daysOpen === 'number' ? `${r.daysOpen} days open` : null,
      typeof r.unrealised === 'number' ? hideIfPrivate(moneySigned(r.unrealised)) : null,
      r.hasStop === false ? 'No stop set' : (typeof r.riskDollars === 'number' ? `${hideIfPrivate(money(r.riskDollars))} at risk` : null),
    ]
  }
  return [      // be drill._trade_row: an option trade says what it was ("Call debit spread") in place of its side
    [r.symbol, r.strategyId ? r.strategy || 'Option trade' : r.side].filter(Boolean).join(' '), r.day,
    typeof r.net === 'number' ? hideIfPrivate(moneySigned(r.net)) : 'no data',
    typeof r.r === 'number' ? rMultiple(r.r) : null, r.setup,
  ]
}

/** Where a drilled row goes, or null: a share trade to its page, an option trade to the options drawer (among closed trades
 *  too), a note to the note. Each row names its own id field (be drill `_SHAPE`). */
function rowLink(sourceKey, r) {
  const id = (k) => (typeof r[k] === 'string' && r[k] ? r[k] : null)
  // W10-R65: an OPEN strategy (the server's `open`) has no drawer that opens it (the Journal's drawer reads closed
  // strategies only, and no open-positions door takes a strategy id): it is plain text, never a link to nothing.
  if (sourceKey === 'options_strategies') {
    return id('strategyId') && r.open !== true ? { href: optionHref(r.strategyId), note: null } : null
  }
  if (sourceKey === 'notes') return id('noteId') ? { href: drillNoteHref(r.noteId), note: r.noteId } : null
  if (sourceKey === 'open_positions' || sourceKey === 'trading_days') return null
  if (sourceKey === 'routine_history' || sourceKey === 'tracker_history') return null
  return closedHref(r) ? { href: closedHref(r), note: null } : null
}

// A drilled trade or position names its symbol: it opens on Charts (/charts?sym=, the app's deep link into the chart).
// Only a plain ticker is linked; anything else (an options label, a blank) stays text.
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const chartHref = (sym) => `/charts?sym=${encodeURIComponent(sym)}`
const symbolOf = (sourceKey, r) => (
  (sourceKey === 'open_positions' || !['options_strategies', 'notes', 'trading_days', 'routine_history', 'tracker_history'].includes(sourceKey))
  && typeof r.symbol === 'string' && TICKER.test(r.symbol) ? r.symbol : null)

/** What a second try can mend; anything else is only said ("Try a shorter range"). */
const PASSING = new Set(['failed', 'busy', 'rate', 'offline'])
/** Why there are no rows, and a way to ask again where that can help. */
function NotRead({ state, unit, onRetry }) {
  if (!PASSING.has(state.code)) return <p className={s.message} role="status">{state.text}</p>
  return <LoadFailed what={`these ${countNoun(unit, 2)}`} error={state} onRetry={onRetry} sentence={state.text} compact />
}

function DrillBody({ params, state, unit, onLink, onRetry }) {
  usePrivacyOn()      // its rows are written as text (hideIfPrivate), so they are written again when the mode changes
  const sourceKey = params?.sourceKey
  // Every row opens inside the app (InAppLink); a note drawn outside a router opens in place.
  const inApp = !!useContext(UNSAFE_NavigationContext)?.navigator
  if (state.status === 'loading') return <p className={styles.caption} role="status">Loading the rows…</p>
  if (state.status === 'error') return <NotRead state={state} unit={unit} onRetry={onRetry} />
  const d = state.data
  const rows = Array.isArray(d.rows) ? d.rows.filter((r) => r && typeof r === 'object') : []
  const follow = (e, link) => { if (!inApp && link.note) openNoteInPlace(e, link.note); onLink() }
  // Every row one symbol (a table row split by symbol, drilled): one link at the top says where it goes; rows of
  // several symbols each carry their own.
  const syms = [...new Set(rows.map(r => symbolOf(sourceKey, r)).filter(Boolean))]
  const onlySym = syms.length === 1 && rows.every(r => symbolOf(sourceKey, r) === syms[0]) ? syms[0] : null
  return (
    <div className={styles.drillBody}>
      {onlySym && (
        <InAppLink className={`${s.link} ${styles.drillChartTop}`} href={chartHref(onlySym)} onClick={onLink} data-testid="drill-chart-link">{`Open ${onlySym} on Charts`}</InAppLink>
      )}
      {typeof d.notice === 'string' && d.notice && <p className={styles.caption}>{d.notice}</p>}
      {typeof d.note === 'string' && d.note && <p className={styles.caption} data-testid="built-drill-note">{d.note}</p>}
      {rows.length === 0 ? (
        <p className={styles.caption}>Nothing to list here.</p>
      ) : (
        <ul className={styles.drillList} data-testid="built-drill-rows">
          {rows.map((r, i) => {
            const parts = rowText(sourceKey, r).filter((x) => typeof x === 'string' && x)
            const head = parts[0] || 'A row'
            const link = rowLink(sourceKey, r)
            return (
              <li key={`d${i}`} className={styles.drillRowItem}>
                {link ? (
                  <InAppLink className={s.link} href={link.href} onClick={(e) => follow(e, link)}>{head}</InAppLink>
                ) : <span className={styles.drillHead}>{head}</span>}
                {parts.slice(1).map((t, k) => <span key={`p${k}`} className={styles.drillPart}>{t}</span>)}
                {!onlySym && symbolOf(sourceKey, r) && (
                  <InAppLink className={`${s.link} ${styles.drillChart}`} href={chartHref(r.symbol)} aria-label={`Open ${r.symbol} on Charts`} onClick={onLink}>Chart</InAppLink>
                )}
                {r.flagged === true && <span className={styles.flagged}>Flagged</span>}
              </li>
            )
          })}
        </ul>
      )}
      {Number(d.more) > 0 && <p className={styles.caption}>{DRILL_MORE(Number(d.more))}</p>}
    </div>
  )
}

/** The same on a Journal board: the lines, or why there are none. */
function BoardBody({ state, unit, lines, onLink, onRetry }) {
  if (state.status === 'loading') return <p className={styles.caption} role="status">Loading</p>
  if (state.status === 'error') return <NotRead state={state} unit={unit} onRetry={onRetry} />
  return <DrillLines lines={lines} more={Number(state.data.more) || 0} notes={[state.data.notice, state.data.note].filter((x) => typeof x === 'string' && x)} onGone={onLink} />
}

/** Below this much room under the mark the panel opens ABOVE it (if there is this much room there); and the most
 *  it is ever allowed to be. */
export const PANEL_MIN_H = 120
export const PANEL_MAX_H = 320
const GAP = 4
const MARGIN = 8
/** A short widget's frame keeps this much of its own height clear of a panel that cannot fit (8 px each side). */
const FRAME_INSET = 16

/** Where the anchored panel sits inside `box` (rects in the same coordinates). Its left edge is at the mark's,
 *  clamped so the whole panel stays inside the widget. It opens under the mark, no taller than min(PANEL_MAX_H,
 *  the room under the mark inside the visible `frame`, minus MARGIN); when that room is under PANEL_MIN_H and
 *  there is at least PANEL_MIN_H above, it opens ABOVE the mark instead (`bottom`, measured from the box's bottom
 *  edge). With no room above either (a short widget) it opens under the mark with a height FLOOR of
 *  min(PANEL_MIN_H, the frame's client height - FRAME_INSET): the frame scrolls to it, and it is never a sliver.
 *  With no frame the height is only capped at PANEL_MAX_H. Pure, so it is testable without layout. */
export function anchorPosition(box, mark, panelW, frame = null) {
  const w = Math.max(0, box.width || 0)
  const pw = Math.min(panelW, w || panelW)
  const left = Math.round(Math.max(0, Math.min((mark.left - box.left) || 0, Math.max(0, w - pw))))
  const top = Math.round(Math.max(0, (mark.bottom - box.top) || 0) + GAP)
  if (!frame || !(frame.bottom > frame.top)) return { left, top, width: Math.round(pw), maxHeight: PANEL_MAX_H }
  const below = Math.floor(frame.bottom - mark.bottom - GAP - MARGIN)
  const above = Math.floor(mark.top - frame.top - GAP - MARGIN)
  if (below < PANEL_MIN_H && above >= PANEL_MIN_H) {
    const boxBottom = typeof box.bottom === 'number' ? box.bottom : box.top + (box.height || 0)
    return { left, bottom: Math.round(boxBottom - mark.top + GAP), width: Math.round(pw),
      maxHeight: Math.max(0, Math.min(PANEL_MAX_H, above)), above: true }
  }
  const frameH = frame.clientHeight > 0 ? frame.clientHeight : frame.bottom - frame.top
  const floor = Math.max(0, Math.min(PANEL_MIN_H, Math.floor(frameH - FRAME_INSET)))
  return { left, top, width: Math.round(pw), maxHeight: Math.max(0, Math.min(PANEL_MAX_H, Math.max(below, floor))) }
}

export default function DrillPanel({ params, cell, what: pressed, opener, onClose, detached = false, container = null, board = false }) {
  const what = dayLabel(pressed, params?.asOf)          // a day or a month in words
  const isTouch = useIsTouch()
  const [state, setState] = useState({ status: 'loading' })
  const [pos, setPos] = useState(null)
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const closeCb = useRef(onClose)
  closeCb.current = onClose
  const sheet = isTouch || detached
  // The board's page, to float in; null in a note (and wherever a board view is drawn outside a board).
  const [page] = useState(() => (board && !sheet ? container?.current?.closest?.('[data-jboard]') || null : null))
  const doc = page?.ownerDocument || document, win = doc.defaultView || window      // a widget can stand in a window of its own
  // Asked once per opening (the panel is keyed on the cell, so another cell is another panel), and again by Try again.
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    const failed = (code, message) => setState({ status: 'error', code, text: failureText(code, message, { failed: '', offline: '' }) })
    drillBuilt(params, cell).then((got) => {
      if (!live) return
      if (got?.ok) setState({ status: 'ok', data: got.data })
      else failed(got?.code || 'failed', got?.message)
    }, () => { if (live) failed('failed') })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tries])

  const lines = board && state.status === 'ok' ? drillLines(params?.sourceKey, state.data.rows, params?.asOf) : []
  const floatW = floatWidth(lines)
  // Anchor beside the mark, inside the widget, before the first paint, and again whenever the widget or the
  // window resizes; then bring it into view. Its height is capped to the widget's visible area (the snapshot
  // frame is the scroller).
  useLayoutEffect(() => {
    if (sheet) return undefined
    const box = container?.current
    if (!box) return undefined
    if (page) {
      const float = () => {
        const mark = opener?.isConnected && opener.getBoundingClientRect ? opener.getBoundingClientRect() : box.getBoundingClientRect()
        const next = floatPosition(mark, win.innerWidth, win.innerHeight, floatW)
        setPos((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }
      float()
      const moved = (e) => { if (!panelRef.current?.contains(e.target)) float() }       // its own list scrolling moves nothing
      win.addEventListener('resize', float)
      win.addEventListener('scroll', moved, { capture: true, passive: true })
      return () => { win.removeEventListener('resize', float); win.removeEventListener('scroll', moved, { capture: true }) }
    }
    const place = () => {
      const b = box.getBoundingClientRect()
      const o = opener?.isConnected && opener.getBoundingClientRect ? opener.getBoundingClientRect() : b
      const frameEl = box.closest?.('[data-snapshot-frame]')
      const fr = frameEl ? frameEl.getBoundingClientRect() : null
      const f = fr ? { top: fr.top, bottom: fr.bottom, clientHeight: frameEl.clientHeight } : null
      const next = anchorPosition(b, o, PANEL_W, f)
      setPos((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    place()
    window.addEventListener('resize', place)
    const stop = watchSize(box, place)
    return () => { window.removeEventListener('resize', place); stop() }
  }, [sheet, container, opener, page, win, floatW])
  useEffect(() => {
    if (sheet) return undefined
    closeRef.current?.focus({ preventScroll: Boolean(page) })
    if (!page) panelRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    // A click outside closes it (focus goes where the member clicked); a click on the mark that opened it
    // is the mark's own business.
    const away = (e) => {
      const panel = panelRef.current
      if (!panel || panel.contains(e.target) || (opener && opener.contains?.(e.target))) return
      // ...nor a press on THIS widget's drill surface (the Line overlay), which picks its own period: closing here
      // would close and reopen the panel on the same click. Another widget's surface is outside: it closes.
      const surface = e.target?.closest?.('[data-drill-surface]')
      if (surface && container?.current?.contains(surface)) return
      closeCb.current?.(false)
    }
    doc.addEventListener('mousedown', away)
    return () => doc.removeEventListener('mousedown', away)
  }, [sheet, opener, container, page, doc])

  const n = state.status === 'ok' && Array.isArray(state.data?.rows) ? state.data.rows.length + (Number(state.data.more) || 0) : 0
  const unit = unitOf(params?.sourceKey)
  const name = board && what ? `${what}: the ${countNoun(unit, 2)} behind it` : TITLE(what)
  const gone = () => closeCb.current?.(false)
  const sym = onlySymbol(lines)
  const title = board && what ? <>{what}{n > 0 && <span className={styles.drillCount}>{`${n} ${countNoun(unit, n)}`}</span>}{sym && <ToChart sym={sym} onGone={gone} />}</> : name
  const again = () => { setState({ status: 'loading' }); setTries((k) => k + 1) }
  const body = board
    ? <BoardBody state={state} unit={unit} lines={lines} onLink={gone} onRetry={again} />
    : <DrillBody params={params} state={state} unit={unit} onLink={gone} onRetry={again} />
  if (sheet) {
    return (
      <Sheet open onClose={() => closeCb.current?.(true)} title={title} variant={isTouch ? 'bottom-sheet' : 'modal'}
        ariaLabel={title === name ? undefined : name} labelledByTitle>
        {body}
      </Sheet>
    )
  }
  const panel = (
    <div
      ref={panelRef}
      className={styles.drillPanel}
      data-float={page ? '' : undefined}
      role="dialog"
      aria-label={name}
      data-testid="built-drill-panel"
      data-above={pos?.above ? '' : undefined}
      style={pos ? { left: pos.left, width: pos.width, maxHeight: pos.maxHeight,
        ...(pos.above ? { bottom: pos.bottom, top: 'auto' } : { top: pos.top }) } : undefined}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeCb.current?.(true) } }}
    >
      <div className={styles.drillTop}>
        <span className={styles.drillTitle}>{title}</span>
        {board
          ? <button ref={closeRef} type="button" className={styles.drillX} aria-label="Close" onClick={() => closeCb.current?.(true)}><UIcon name="x" size={16} gold={false} /></button>
          : <button ref={closeRef} type="button" className={s.btn} onClick={() => closeCb.current?.(true)}>Close</button>}
      </div>
      {body}
    </div>
  )
  return page ? createPortal(panel, page) : panel
}

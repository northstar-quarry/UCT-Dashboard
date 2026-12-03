import { useLayoutEffect, useRef, useState } from 'react'
import IntradayPanel from './IntradayPanel'
import MetricMenu from './MetricMenu'
import LayoutMenu from './LayoutMenu'
import { PANEL_BY_ID, MAX_PANELS, feedUniverse } from './intradayPanels'
import styles from './IntradayGrid.module.css'

const MIN_ROW = 170   // four rows on a laptop screen beside the rail (was 200)
const GAP = 14

function scrollParentOf(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll') return p
  }
  return null
}

/**
 * The header's actions (owner 2026-12-01): the Layout menu (saved layouts, like the Monitor's Columns templates; its
 * Revert replaces "Reset to default") and "+ Add chart". (A "Removed · Undo" note was tried and dropped the same day.)
 * `hdr` = the Breadth top bar's button classes, so these match the Monitor's buttons exactly.
 */
export function PanelActions({ api, hdr = {} }) {
  return (
    <div className={styles.panelActions}>
      <LayoutMenu layouts={api.layouts} buttonClassName={`${hdr.btn ?? ''} ${hdr.primary ?? ''}`}
                  openClassName={hdr.open ?? ''} chevronClassName={hdr.chevron ?? ''} />
      {api.panels.length < MAX_PANELS && (
        <MetricMenu value={null} onChange={api.add} ariaLabel="Add a chart"
                    trigger={open => (
                      <button type="button" className={hdr.btn ? `${hdr.btn} ${open ? hdr.open ?? '' : ''}` : styles.addBtn}
                              aria-haspopup="listbox" aria-expanded={open}>
                        + Add chart
                      </button>
                    )} />
      )}
    </div>
  )
}

/**
 * Today's intraday cards: a grid (default six, 3 rows × 2 columns), every card drawing the same
 * session on the same 9:30 → 4:00 axis. The grid fills the viewport below the header (rows share the
 * height, at least MIN_ROW each); under 1100px it is one column.
 *
 * `session` comes from `useIntradaySession` (path at a point a minute, live-polled); `api` from
 * `useTodayPanels`; `feedsCtx` from `usePanelFeeds` (each panel's session and prior closes — shared
 * with the "Your charts" meter card). `highlightUid` / `onHighlight` tie a card to its meter row.
 */
export default function IntradayGrid({ session, api, feedsCtx, marketOpen = false, highlightUid = null, onHighlight, onCursor }) {
  const { panels } = api
  // The cursor shows only on the panel under the mouse (owner 2026-12-01), not on all six. `onCursor` hands its
  // minute (or null) to the rail's meters.
  const [hover, setHoverRaw] = useState(null)
  const setHover = h => { setHoverRaw(h); onCursor?.(h?.t ?? null) }
  const [fillH, setFillH] = useState(null)
  const gridRef = useRef(null)

  // Fill the viewport below the header, ending one gap above the bottom edge. Re-measured on resize
  // AND whenever anything above the grid changes height (the header wraps, a banner appears) —
  // measuring only at mount is how the bottom row ended up cut off.
  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return undefined
    const sp = scrollParentOf(el)
    const measure = () => {
      const top = el.getBoundingClientRect().top + (sp ? sp.scrollTop - sp.getBoundingClientRect().top : window.scrollY)
      const viewH = sp ? sp.clientHeight : window.innerHeight
      setFillH(Math.max(0, Math.floor(viewH - top - GAP)))
    }
    measure()
    window.addEventListener('resize', measure)
    let ro = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      // Everything laid out before the grid: its earlier siblings, and the earlier siblings of its wrapper.
      for (const host of [el, el.parentElement]) {
        for (let sib = host?.previousElementSibling; sib; sib = sib.previousElementSibling) ro.observe(sib)
      }
      if (sp) ro.observe(sp)
    }
    return () => { window.removeEventListener('resize', measure); ro?.disconnect() }
  }, [])

  const { openEpoch, nowT, sessionFor, priorsFor, emptyNoteFor } = feedsCtx

  const rowsCount = Math.ceil(panels.length / 2)
  const height = fillH != null ? Math.max(fillH, rowsCount * MIN_ROW + (rowsCount - 1) * GAP) : null

  return (
    <div className={styles.wrap} data-testid="intraday-grid">
      <div ref={gridRef} className={styles.grid} data-count={panels.length}
           style={height != null ? { '--grid-h': `${height}px`, '--grid-rows': rowsCount } : { '--grid-rows': rowsCount }}
           onPointerLeave={() => setHover(null)}>
        {session.pending && !session.date ? (
          panels.map(p => <div key={p.uid} className={`${styles.panel} ${styles.skeleton}`} aria-busy="true" />)
        ) : !session.date ? (
          <div className={styles.emptyGrid}>No intraday session recorded yet — the panels fill from the open.</div>
        ) : panels.map(p => {
          const u = feedUniverse(p)
          return (
            <IntradayPanel key={p.uid} panel={p} def={PANEL_BY_ID[p.id]} session={sessionFor(p)}
                           openEpoch={openEpoch} universe={p.universe ?? 'uct'} nowT={nowT}
                           emptyNote={u === 'uct' ? null : emptyNoteFor(u)} spyPath={session.path?.spy_close ?? null}
                           onChangeUniverse={id => api.changeUniverse(p.uid, id)}
                           priorCloses={priorsFor(p)} domId={`today-panel-${p.uid}`}
                           highlighted={highlightUid === p.uid}
                           onEnter={onHighlight ? () => onHighlight(p.uid) : undefined}
                           onLeave={onHighlight ? () => onHighlight(null) : undefined}
                           hoverT={hover?.uid === p.uid ? hover.t : null}
                           onHover={t => setHover(t == null ? null : { t, uid: p.uid })}
                           live={session.live && marketOpen}
                           onChangeMetric={id => api.change(p.uid, id)} onPatch={fn => api.patch(p.uid, fn)}
                           onRemove={() => api.remove(p.uid)}
                           canRemove={panels.length > 1} />
          )
        })}
      </div>
    </div>
  )
}

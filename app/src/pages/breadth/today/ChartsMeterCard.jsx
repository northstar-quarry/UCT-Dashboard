import { useMemo, useState } from 'react'
import { Card } from '../signature/sigKit'
import MetricMenu, { PopList, UniverseMenu } from './MetricMenu'
import { sortRows } from './todayRail'
import CardCapture from './CardCapture'
import { fmtDay } from '../signature/sigFormat'
import { PANEL_BY_ID, feedUniverse, universeShort, fmtPanel, fmtChange, pairNet, clockLabel } from './intradayPanels'

// A unit (a typical move) in the metric's own terms, unsigned.
const fmtUnit = (kind, v) => fmtChange(kind, Math.abs(v)).replace(/^\+/, '')
import { panelReading, meterRow, TICK_AT, TYPICAL_SESSIONS, CAP } from './todayMeters'
import InfoDot, { InfoRow } from './InfoDot'
import { PANEL_ABOUT } from './panelAbout'
import styles from './TodayCards.module.css'

/**
 * "Your charts vs prior close" (owner 2026-12-01): one meter row per card the member has up, in the
 * grid's order — swap a metric, change a universe, add or remove a card and this follows at once; the
 * values move with the live feed (the same `usePanelFeeds` reading the cards draw from).
 *
 * Each bar is today's change measured in THAT metric's typical daily moves (`todayMeters.js`), so a
 * % above a moving average and net advancers sit on one scale: the faint ticks mark ±1 typical day,
 * the bar stops at ±3. A pair reads its net (good side − other side). Hover a row to mark its card;
 * click to bring the card into view.
 */
/** The row's ⓘ (owner 2026-12-01: no gray line under the names, no delayed hover): what the bar measures, in numbers. */
function MeterInfo({ def, m, pair }) {
  if (!m) return null
  const base = `${pair ? `${fmtChange(def.kind, m.base) || '0'} net` : fmtPanel(def.kind, m.base)}`
  return (
    <InfoDot title={def.label}>
      {PANEL_ABOUT[def.id] && <p>{PANEL_ABOUT[def.id].what}</p>}
      <InfoRow k={m.baseIsPrior ? 'Prior close' : 'Open'}>{base}</InfoRow>
      {m.unit != null && <InfoRow k={m.basis === 'typical' ? 'Typical day' : "Today's range"}>±{fmtUnit(def.kind, m.unit)}</InfoRow>}
      {m.scale && <InfoRow k="Today's move">{Math.abs(m.scale.days) < 0.05 ? 'Flat' : `${Math.abs(m.scale.days).toFixed(1)}× a typical day`}</InfoRow>}
      <p className={styles.infoNote}>
        {m.basis === 'range' ? "The bar is today's change divided by today's own range (no daily history here)."
          : `The bar is today's change in typical daily moves (median of the last ${TYPICAL_SESSIONS} sessions); ticks at ±1, capped at ±${CAP}.`}
      </p>
    </InfoDot>
  )
}

/** The session's path up to the cursor's minute (each series' samples at or before `t`). */
function pathUpTo(path, keys, t) {
  if (t == null || !path) return path
  const out = {}
  for (const k of keys) out[k] = Array.isArray(path[k]) ? path[k].filter(pt => pt[0] <= t) : path[k]
  return out
}

const MenuDots = () => (
  <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden="true">
    <circle cx="2" cy="2" r="1.5" fill="currentColor" /><circle cx="8" cy="2" r="1.5" fill="currentColor" /><circle cx="14" cy="2" r="1.5" fill="currentColor" />
  </svg>
)

/** The card's ⋯: Rows (linked to the charts / custom), Sort (chart or list order / biggest move), and Edit rows. */
function RailMenu({ rail, onEdit }) {
  const sections = [
    { label: 'Rows', options: [
      { value: 'mode:linked', label: 'Linked to charts', note: 'One row per chart on the left' },
      { value: 'mode:custom', label: 'Custom', note: 'Your own measures, not tied to the charts' },
    ] },
    { label: 'Sort', options: [
      { value: 'sort:order', label: rail.mode === 'custom' ? 'List order' : 'Chart order' },
      { value: 'sort:move', label: 'Biggest move', note: 'Against a typical day' },
    ] },
    ...(rail.mode === 'custom' ? [{ options: [{ value: 'edit', label: 'Edit rows' }] }] : []),
  ]
  const pick = v => {
    if (v === 'edit') onEdit()
    else if (v.startsWith('mode:')) rail.setMode(v.slice(5))
    else if (v.startsWith('sort:')) rail.setSort(v.slice(5))
  }
  return (
    <PopList sections={sections} onChange={pick} ariaLabel="Today's moves settings" width={240}
             isOn={v => v === `mode:${rail.mode}` || v === `sort:${rail.sort}`}
             buttonClass={styles.railMenuBtn} buttonLabel="Today's moves settings" button={<MenuDots />} />
  )
}

/** A custom row's name: a menu that puts the measure on a chart ("Chart this"). */
function ChartThisMenu({ item, def, panels, canAddChart, onChartThis, children }) {
  const options = panels.map((p, i) => {
    const d = PANEL_BY_ID[p.id]
    const uni = p.universe && p.universe !== 'uct' ? ` · ${universeShort(p.universe)}` : ''
    return { value: p.uid, label: `Chart ${i + 1}: ${p.title || d?.label || p.id}${uni}` }
  })
  const sections = [
    { label: `Chart ${def.label} in place of`, options },
    ...(canAddChart ? [{ options: [{ value: '__new', label: '+ As a new chart' }] }] : []),
  ]
  return (
    <PopList sections={sections} onChange={v => onChartThis(v === '__new' ? null : v, item)} ariaLabel={`Chart ${def.label}`} width={280}
             trigger={open => (
               <button type="button" className={styles.meterLabel} aria-haspopup="listbox" aria-expanded={open}
                       aria-label={`${def.label}: chart this`}>{children}</button>
             )} />
  )
}

/**
 * `compact` (the rail, owner 2026-12-02): one line per row — name · bar · value · change. `cursorT` (epoch
 * seconds, the minute under the mouse on any card): every row reads that minute, and the header says so.
 *
 * `rail` (useTodayPanels().rail, owner 2026-12-02): LINKED rows follow the charts (hover marks the chart, a click
 * brings it into view); CUSTOM rows are the member's own list ("Scoreboard") — a click charts the measure, "Edit rows"
 * gives each row a universe chip and ×, and "+ Add measure". Either sorts by order or by the biggest move.
 */
export default function ChartsMeterCard({
  panels, feedsCtx, rows, live, highlightUid, onHighlight, compact = false, cursorT = null,
  rail = null, onChartThis = null, canAddChart = false,
}) {
  const custom = rail?.mode === 'custom'
  const [editing, setEditing] = useState(false)
  const isEditing = custom && editing
  const railItems = rail?.items
  const source = useMemo(() => (custom
    ? railItems.map((it, i) => ({ ...it, uid: `rail-${i}`, index: i }))
    : panels), [custom, railItems, panels])
  const sort = rail?.sort ?? 'order'

  const items = useMemo(() => sortRows(source.map(p => {
    const def = PANEL_BY_ID[p.id]
    const session = feedsCtx.sessionFor(p)
    const path = def ? pathUpTo(session?.path, def.series.map(s => s.key), cursorT) : session?.path
    const reading = panelReading(def, path, feedsCtx.priorsFor(p), feedsCtx.openEpoch)
    const daily = feedUniverse(p) === 'uct' ? rows : []
    return { p, def, m: meterRow(p, reading, daily) }
  }).filter(e => e.def), sort), [source, feedsCtx, rows, cursorT, sort])

  const meta = cursorT != null ? `At ${clockLabel(cursorT)}`
    : live?.row && live?.marketOpen ? `Live · ${live.clock}` : ''   // (owner 2026-12-02) no "As of the close": quiet when closed

  const reveal = uid => {
    const el = typeof document !== 'undefined' ? document.getElementById(`today-panel-${uid}`) : null
    el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }

  // (owner 2026-12-02) one name in both modes; a custom list says so, faintly, beside the time
  const title = "Today's moves"
  // (owner 2026-12-02) a capture names its universe — when every row reads the same one
  const unis = [...new Set(items.filter(e => !e.def.market).map(e => feedUniverse(e.p)))]
  const shotUniverse = unis.length === 1 ? universeShort(unis[0]) : null
  return (
    <Card className={`${styles.card} ${compact ? styles.compact : ''}`} data-testid="charts-meter" aria-labelledby="charts-meter-h"
          data-mode={custom ? 'custom' : 'linked'} data-capture-root="" headClassName={styles.railHead}
          title={(
            // (owner 2026-12-03) "Live · 10:09 AM" sits beside the name, not out at the right edge
            <span className={styles.titleRow}>
              <span id="charts-meter-h">{title}</span>
              <span className={styles.meta} data-cursor={cursorT != null || undefined} data-testid="charts-meter-meta">{meta}</span>
              {custom && <span className={styles.modeTag} data-testid="charts-meter-mode">Custom</span>}
            </span>
          )}
          right={(
            <span className={styles.metaRow}>
              {/* (owner 2026-12-02) the camera and ⋯ wait for the card to be hovered, centered like the chart cards' */}
              <span className={styles.railActions}>
              <CardCapture label="Today's moves" fit filename={`uct-breadth-todays-moves-${rows?.[0]?.date ?? 'today'}.png`}
                           footer={['UCT Intelligence', 'Breadth', "Today's moves", shotUniverse, rows?.[0]?.date ? fmtDay(rows[0].date) : null,
                             cursorT != null ? `At ${clockLabel(cursorT)} ET` : live?.row && live?.marketOpen ? `Live ${live.clock} ET` : 'At the close']
                             .filter(Boolean).join(' · ')} />
              {rail && <span data-snapshot-skip="" className={styles.railMenuWrap}><RailMenu rail={rail} onEdit={() => setEditing(true)} /></span>}
              </span>
            </span>
          )}>
      {custom && !items.length && !isEditing && (
        <p className={styles.quiet}>
          No measures yet. <button type="button" className={styles.moreBtn} onClick={() => setEditing(true)}>Add some</button>
        </p>
      )}
      <ul className={styles.rows}>
        {items.map(({ p, def, m }) => {
          const pair = def.series.length > 1
          const nonUct = feedUniverse(p) !== 'uct'
          const name = (
            <>
              {p.title && <b className={styles.meterTitle}>{p.title}</b>}
              <span>{def.label}</span>
              {nonUct && !isEditing && <span className={styles.uniChip}>{universeShort(p.universe)}</span>}
            </>
          )
          return (
            <li key={p.uid} className={styles.meterRow} data-testid={`meter-${def.id}`} data-info-host=""
                data-highlight={(!custom && highlightUid === p.uid) || undefined}
                onPointerEnter={custom ? undefined : () => onHighlight?.(p.uid)}
                onPointerLeave={custom ? undefined : () => onHighlight?.(null)}>
              <span className={styles.meterName}>
                {!custom ? (
                  <button type="button" className={styles.meterLabel} onClick={() => reveal(p.uid)} aria-label={`${def.label}: show its chart`}>
                    {name}
                  </button>
                ) : isEditing ? (
                  <span className={styles.meterLabel}>{name}</span>
                ) : (
                  <ChartThisMenu item={{ id: p.id, universe: p.universe }} def={def} panels={panels}
                                 canAddChart={canAddChart} onChartThis={onChartThis ?? (() => {})}>
                    {name}
                  </ChartThisMenu>
                )}
                {isEditing && !def.market && (
                  <UniverseMenu value={p.universe ?? 'uct'} def={def} onChange={u => rail.setItemUniverse(p.index, u)} />
                )}
                {!isEditing && <MeterInfo def={def} m={m} pair={pair} />}
              </span>
              <span className={styles.meterValue}>
                {!m ? '—' : pair ? pairNet(def.kind, m.up, m.down)?.label ?? '—' : fmtPanel(def.kind, m.now)}
              </span>
              {isEditing ? (
                <button type="button" className={styles.rowRemove} onClick={() => rail.removeRow(p.index)}
                        aria-label={`Remove ${def.label}`} data-testid="rail-remove">×</button>
              ) : (
                <span className={styles.meterChange} data-tone={m?.tone}>
                  {m ? fmtChange(def.kind, m.change) || '0' : ''}
                </span>
              )}
              <span className={styles.track} aria-hidden="true">
                <span className={styles.tick} style={{ left: `${50 - TICK_AT / 2}%` }} />
                <span className={styles.tick} style={{ left: `${50 + TICK_AT / 2}%` }} />
                <span className={styles.zero} />
                {m?.scale && m.scale.width > 0 && (
                  <span className={styles.bar} data-tone={m.tone} data-capped={m.scale.capped || undefined}
                        style={m.scale.clamped > 0
                          ? { left: '50%', width: `${m.scale.width / 2}%` }
                          : { right: '50%', width: `${m.scale.width / 2}%` }} />
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {isEditing && (
        <div className={styles.editFoot} data-snapshot-skip="">
          {rail.canAdd && (
            <MetricMenu value={null} onChange={id => rail.addItem(id)} ariaLabel="Add a measure"
                        trigger={open => (
                          <button type="button" className={styles.moreBtn} aria-haspopup="listbox" aria-expanded={open}
                                  data-testid="rail-add">+ Add measure</button>
                        )} />
          )}
          <button type="button" className={styles.doneBtn} onClick={() => setEditing(false)} data-testid="rail-done">Done</button>
        </div>
      )}
    </Card>
  )
}

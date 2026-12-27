import SymbolSearch from '../SymbolSearch'
import { StaticSymbolBadge } from '../SymbolLabel'
import ChartDayGain from '../../../pages/charts/widgets/ChartDayGain'
import FixedFigures, { SizerText } from '../../../pages/charts/widgets/FixedFigures'
import { rememberedShape, stickyShape } from '../../../pages/charts/widgets/fixedFiguresShape'
import ChartMarketClock from '../../../pages/charts/widgets/ChartMarketClock'

/** The chart's session switch (Regular / Extended hours). Rendered by the identity row,
 *  and — in the /charts integrated header — by the timeframe row instead, beside the
 *  timeframes, because it is a chart setting like the timeframe. */
export function SessionToggle({ session, styles }) {
  if (!session) return null
  return (
    <>
    {session?.mode === 'dwm' && (
      <div className={styles.sessionToggle} role="group" aria-label="Chart session view" data-guide="chart.session">
        <button
          type="button"
          className={`${styles.sessionBtn} ${session.view === 'regular' ? styles.sessionBtnActive : ''}`}
          onClick={() => session.onView('regular')}
          title="Regular trading hours only"
        >{session.abbrev ? 'RTH' : 'Regular Hours'}</button>
        <button
          type="button"
          className={`${styles.sessionBtn} ${session.view === 'extended' ? styles.sessionBtnActive : ''}`}
          onClick={() => { if (session.extEnabled) session.onView('extended') }}
          disabled={!session.extEnabled}
          title={session.extEnabled ? session.extLabel : 'Available during pre-market and post-market'}
        >{session.abbrev ? (/pre/i.test(session.extLabel) ? 'PRE' : 'PM') : session.extLabel}</button>
      </div>
    )}
    {session?.mode === 'intraday' && (
      <div className={styles.sessionToggle} role="group" aria-label="Chart extended hours" data-guide="chart.session">
        <button
          type="button"
          className={`${styles.sessionBtn} ${!session.extHoursOn ? styles.sessionBtnActive : ''}`}
          onClick={() => session.onExtHours(false)}
          title="Regular session only (9:30–4:00 ET), overnight gaps"
        >{session.abbrev ? 'RTH' : 'Regular Hours'}</button>
        <button
          type="button"
          className={`${styles.sessionBtn} ${session.extHoursOn && !session.overnightOn ? styles.sessionBtnActive : ''}`}
          onClick={() => session.onExtHours(true)}
          title="Include pre-market + post-market bars"
        >{session.abbrev ? 'EXT' : 'Extended Hours'}</button>
        {session.onOvernight && (
          <button
            type="button"
            className={`${styles.sessionBtn} ${session.overnightOn ? styles.sessionBtnActive : ''}`}
            onClick={() => session.onOvernight()}
            title="Include the overnight session too (8:00 PM to 4:00 AM ET; trades from 9:00 PM)"
          >{session.abbrev ? '24H' : '24 Hours'}</button>
        )}
      </div>
    )}
    </>
  )
}

// The chart's identity line: who am I, what did I do today, which session am I
// showing, and what time is it. Presentational — the host resolves every value.
// Omitting `onSymbolChange` renders a STATIC label (contextual surfaces such as
// a trade drawer must not let the user retarget the chart).
export default function ChartIdentityRow({
  searchRef,
  sym,
  displayLabel,
  // (2026-11-29) the company name's room is reserved for this symbol (its name was pending at the first render)
  reserveName = false,
  labelColor = null,
  defaultLabelColor = null,   // the built-in title ink when no colour is saved; never marks the label "custom"
  logoSym = null,
  brandLogo = false,
  boundsRef = null,
  themeVars = undefined,
  onSymbolChange = null,
  onTypedIntent = null,
  onTypedCandidates = null,
  onTypedLocal = null,
  onTypedExact = null,
  onTypedLegs = null,
  economic = false,
  showChange = true,
  dayGain = null,
  dayGainColors = {},
  delistedDate = null,
  // `{ text, title }`: whose numbers these are, in the header's quiet ink, after the day change. A currency pair's
  // (its price, the source and that source's own time) and a provisional breadth series'.
  sourceNote = null,
  session = null,
  showClock = true,
  rightSlot = null,
  // T3 integrated header (/charts board only). leftSlot renders before the symbol (the
  // widget's link dot); dragHandleClass makes the row the widget's drag handle, and then
  // marks the symbol + the right cluster no-drag so clicks there act instead of dragging.
  leftSlot = null,
  dragHandleClass = null,
  // Integrated header, one-row mode: the timeframe row rendered INSIDE this row,
  // between the day change and the right cluster.
  middleSlot = null,
  // /charts integrated header: render the day change / after-hours readout at the START
  // of the right cluster (left of the session switch) instead of after the symbol, so its
  // width changes (the after-hours number appearing) grow into empty space and never
  // shift the timeframes.
  changeInRight = false,
  // /charts chart widget: the symbol menu (▾ → leveraged ETFs / top holdings), right
  // after the company name.
  afterNameSlot = null,
  rootRef = null,
  // (owner 2026-12-19) the board chart header's look on a header OFF the board (a chart pane's own header scope, a multi
  // chart cell): the split ticker / name title and its logo, as the board's draggable header always has
  integratedHeaderLook = false,
  styles,
}) {
  const integratedLook = !!dragHandleClass || integratedHeaderLook
  // "2017-06-19" → "Jun 2017" for the delisted badge (best-effort; falls back to raw).
  const delistedLabel = (() => {
    if (!delistedDate) return null
    const m = /^(\d{4})-(\d{2})/.exec(String(delistedDate))
    if (!m) return String(delistedDate)
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    return `${MON[Math.max(0, Math.min(11, parseInt(m[2], 10) - 1))]} ${m[1]}`
  })()
  const gainDigits = dayGain?.digits ?? 2   // a coin's move is written in its price's own decimals
  // The day change / after-hours readout (or the Delisted badge in its place).
  // (its ink is ChartsWorkspace.module.css `[data-source-note]`: without one it took the page's text colour, white on a
  // light chart header)
  // With `href` it is a link (the credit CoinGecko's plan requires); a click on it never drags the widget.
  const NoteTag = sourceNote?.href ? 'a' : 'span'
  const noteEl = sourceNote ? (
    <NoteTag className={`${styles.chartDayGain}${sourceNote.href ? ' charts-no-drag' : ''}`} data-source-note=""
      {...(sourceNote.href ? { href: sourceNote.href, target: '_blank', rel: 'noopener noreferrer' } : {})} data-testid="chart-source-note"
      // Longer than a day change, so unlike it this may shrink and clip on a narrow
      // header (the text is whole for a screen reader, and the hover text has it too).
      style={{ display: 'block', flexShrink: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', textDecoration: 'none' }}
      title={sourceNote.title || sourceNote.text}>
      {sourceNote.text}
    </NoteTag>
  ) : null
  const gainEl = (
        delistedLabel ? (
          // Dead ticker: a static badge in place of the (nonexistent) live day-change.
          <span
            className={styles.chartDayGain}
            // Hook for an app-surface header (light /charts, popup, hub) to swap the inline
            // gold below for its own surface's gold (ChartsWorkspace.module.css).
            data-delisted=""
            style={{
              color: '#c9a84c',
              border: '1px solid rgba(201,168,76,0.45)',
              background: 'rgba(201,168,76,0.12)',
              borderRadius: 4,
              padding: '1px 7px',
              fontWeight: 600,
              letterSpacing: '0.02em',
            }}
            title={`This company is no longer publicly traded (delisted ${delistedDate}).`}
          >
            Delisted {delistedLabel}
          </span>
        ) : showChange && (dayGain?.pending ? (
          // the room its figures last took, held while the first quote is on its way, so nothing beside it moves when they land
          <span className={styles.chartDayGain} data-day-gain-pending="" aria-hidden="true">
            <FixedFigures sizer={<SizerText t={`+${rememberedShape(`${sym}|idxAbs`)} (+${rememberedShape(`${sym}|idxPct`)}%)`} />}>{null}</FixedFigures>
          </span>
        ) : dayGain ? (
          <span className={styles.chartDayGain} data-day-gain={dayGain.up ? 'up' : 'down'} title={dayGain.title} style={{ color: dayGain.up ? dayGainColors.up : dayGainColors.down }}>
            {/* (2026-11-29, zero shifts) in its reserved width, like ChartDayGain's (widgets/FixedFigures.jsx) */}
            <FixedFigures sizer={<SizerText t={`+${stickyShape(`${sym}|idxAbs`, dayGain.abs.toFixed(gainDigits))} (+${stickyShape(`${sym}|idxPct`, dayGain.pct)}%)`} />}>
              {dayGain.up ? '+' : ''}{dayGain.abs.toFixed(gainDigits)} ({dayGain.up ? '+' : ''}{dayGain.pct.toFixed(2)}%)
            </FixedFigures>
          </span>
        ) : (
          <ChartDayGain sym={sym} upOverride={dayGainColors.up || null} downOverride={dayGainColors.down || null} splitPct={!!dragHandleClass} />
        ))
  )
  const changeEl = noteEl ? <>{gainEl}{noteEl}</> : gainEl
  const hasRight = changeInRight || session?.mode === 'dwm' || session?.mode === 'intraday' || !!showClock
    || (rightSlot !== null && rightSlot !== undefined && rightSlot !== false)
  return (
    <div ref={rootRef} data-chrome="chart-head" className={`${styles.chartHeaderTop}${middleSlot ? ' ' + styles.chartHeaderTopOneRow : ''}${dragHandleClass ? ' ' + dragHandleClass : ''}`}>
      {leftSlot}
      {/* data-guide: a STABLE target for UCT Agent's product guide (agent/guide/registry.js) — no behaviour */}
      <div className={dragHandleClass ? `${styles.symbolSlot} charts-no-drag` : styles.symbolSlot} data-guide="chart.symbol">
        {onSymbolChange ? (
          <SymbolSearch
            ref={searchRef}
            sym={sym}
            onSymbolChange={onSymbolChange}
            onTypedIntent={onTypedIntent}
            onTypedCandidates={onTypedCandidates}
            onTypedLocal={onTypedLocal}
            onTypedExact={onTypedExact}
            onTypedLegs={onTypedLegs}
            hideIcon
            fullLabel
            splitLabel={integratedLook}
            reserveName={reserveName || false}
            logoSym={logoSym}
            brandLogo={brandLogo}
            displayLabel={displayLabel}
            // On the chart header's look (integratedLook) only a SAVED title colour is passed: the built-in one is the header
            // scope's title ink (CSS `--chart-title-ink`), which follows the header's canvas; passing the white default marked
            // the title custom and kept it white on a light header (12-20). Elsewhere the default is painted inline as before.
            labelColor={integratedLook ? labelColor : (labelColor || defaultLabelColor) /* SymbolSearch only paints it (Notebook first-open bytes: no second prop there) */}
            boundsRef={boundsRef}
            themeVars={themeVars}
            economic={economic}
          />
        ) : (
          // Same test id the SymbolSearch branch renders under, so one query
          // addresses the identity label whichever branch a surface is on.
          integratedLook ? (
            // (2026-12-19) the chart header's look: the search button's own badge, logo and split label, read-only
            <StaticSymbolBadge displayLabel={displayLabel} logoSym={logoSym} brandLogo={brandLogo} splitLabel
              reserveName={reserveName || false} labelColor={labelColor || null} />
          ) : (
            <span
              data-testid="sym-label"
              className={styles.symbolStatic}
              style={(labelColor || defaultLabelColor) ? { color: labelColor || defaultLabelColor } : undefined}
            >
              {displayLabel}
            </span>
          )
        )}
      </div>
      {afterNameSlot}
      {!changeInRight && changeEl}
      {/* The right cluster holds the session toggle, the clock and the host's slot. A compact
          pane (the Ticker Hub sheet) passes none of them, and the cluster is then NOT RENDERED:
          on a phone the row wraps and the cluster is `width: 100%`, so an empty one was a third
          (0px) line plus a row gap, which the hub's fixed identity-row height had to hide. */}
      {middleSlot}
      {hasRight && <div className={dragHandleClass ? `${styles.headerTopRight} charts-no-drag` : styles.headerTopRight}>
        {changeInRight && changeEl}
        <SessionToggle session={session} styles={styles} />
        {showClock && <ChartMarketClock />}
        {rightSlot}
      </div>}
    </div>
  )
}

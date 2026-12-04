import { useMemo, useState } from 'react'
import styles from './DailyOverview.module.css'
import DayPath from '../../components/breadth/DayPath'
import { drillTarget } from './liveDrill'
import useDailySession from './today/useDailySession'
import { Card, UnderlineTabs, sig } from './signature/sigKit'
import { fmtDay, fmtShort, AXIS_TEXT } from './signature/sigFormat'
import {
  HERO_METRICS, TILE_KEYS, BEAR_KEYS, TONE_HUE,
  fmtVal, fmtDelta, buildSession, buildTrend,
} from './today/sessionGeometry'

/**
 * The Daily overview: today's tape, readable in ten seconds — and the pieces
 * the Today tab (`today/TodayTab.jsx`) composes: `DailyHeader`, `SessionHero`
 * and `TapeTiles`. UCT Signature: cards from `signature/sigKit`, values white,
 * green/red only on signed changes.
 *
 * The hero is the session drawn as one line — the intraday path the live feed
 * records all day. While the day is provisional the path comes off the live
 * payload; after the 4:15 collector writes the row,
 * `/api/breadth-monitor/session-path/{date}` serves the finished shape (the
 * path is history, not an estimate). No path at all — a holiday, a store gap —
 * falls back to the last 30 sessions of Health, so the page never goes blank.
 */

const useColsByKey = cols =>
  useMemo(() => Object.fromEntries((cols ?? []).map(c => [c.key, c])), [cols])

/** Live / Provisional / Final — a closed market reads Final, never blank. */
function stateOf(live) {
  if (!live?.row) return { kind: 'final', text: 'Final' }
  return live.marketOpen
    ? { kind: 'live', text: `Live · ${live.clock} ET` }
    : { kind: 'provisional', text: `Provisional · ${live.clock} ET` }
}

const sentenceCase = s => {
  const t = String(s ?? '').trim()
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : t
}

const weekday = iso => {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { weekday: 'long' })
}

const deltaTone = (d, bear = false) => (d == null || d === 0 ? null : (d > 0) !== bear ? 'gain' : 'loss')

/** The header card: date, Live / Provisional / Final, the market phase, and
 *  Health / UCT Exposure with the change vs the prior session — shown once.
 *  The phase is a grey chip: it names the regime, it does not grade it.
 *  `children` (The read) sit under a hairline in the same card. */
export function DailyHeader({ rows, live, cols, children, slim = false }) {
  const colsByKey = useColsByKey(cols)
  const today = rows?.[0] ?? null
  const prev = rows?.[1] ?? null
  if (!today) return null
  const phase = today.webster_phase ?? today.market_phase
  const state = stateOf(live)
  const day = weekday(today.date)

  const readout = (key, label) => {
    const col = colsByKey[key]
    const v = today[key]
    const d = v != null && prev?.[key] != null ? v - prev[key] : null
    return (
      <div className={styles.readout} key={key}>
        <span className={styles.readoutLabel}>{label}</span>
        <span className={styles.readoutLine}>
          <span className={`${sig.mid} ${styles.readoutValue}`}>{fmtVal(col, v)}</span>
          {d != null && d !== 0 && (
            <span className={styles.delta} data-tone={deltaTone(d)}
                  title="Change vs the prior session">{fmtDelta(d)}</span>
          )}
        </span>
      </div>
    )
  }

  // Slim (the Today tab, 2026-12-01): ONE row — date · state · phase, the read on one line, then
  // Health and UCT Exposure inline — so the intraday panels below get the height.
  if (slim) {
    const inline = (key, label) => {
      const col = colsByKey[key]
      const v = today[key]
      const d = v != null && prev?.[key] != null ? v - prev[key] : null
      return (
        <span className={styles.slimScore} key={key}>
          <span className={styles.readoutLabel}>{label}</span>
          <span className={styles.slimValue}>{fmtVal(col, v)}</span>
          {d != null && d !== 0 && (
            <span className={styles.delta} data-tone={deltaTone(d)} title="Change vs the prior session">{fmtDelta(d)}</span>
          )}
        </span>
      )
    }
    return (
      <Card as="header" className={`${styles.toned} ${styles.slimCard}`} data-testid="today-header">
        <div className={styles.slimRow}>
          <h2 className={styles.slimDate}>{day ? `${day}, ` : ''}{fmtDay(today.date)}</h2>
          <span className={styles.stateText} data-kind={state.kind} data-testid="today-state">
            {state.kind === 'live' && <span className={styles.pulse} aria-hidden="true" />}
            {state.text}
          </span>
          {phase && <span className={sig.chip} data-testid="today-phase">{sentenceCase(phase)}</span>}
          <div className={styles.slimRead}>{children}</div>
          <div className={styles.slimScores}>
            {inline('breadth_score', 'Health')}
            {inline('uct_exposure', 'UCT Exposure')}
          </div>
        </div>
      </Card>
    )
  }

  return (
    <Card as="header" className={styles.toned} data-testid="today-header">
      <div className={styles.masthead}>
        <div className={styles.mastLeft}>
          <h2 className={styles.dateLine}>{day ? `${day}, ` : ''}{fmtDay(today.date)}</h2>
          <div className={styles.stateRow}>
            <span className={styles.stateText} data-kind={state.kind} data-testid="today-state">
              {state.kind === 'live' && <span className={styles.pulse} aria-hidden="true" />}
              {state.text}
            </span>
            {phase && (
              <span className={sig.chip} data-testid="today-phase">
                {sentenceCase(phase)}
              </span>
            )}
          </div>
        </div>
        <div className={styles.scores}>
          {readout('breadth_score', 'Health')}
          {readout('uct_exposure', 'UCT Exposure')}
        </div>
      </div>
      {children ? <div className={styles.mastBody}>{children}</div> : null}
    </Card>
  )
}

/** The session canvas with its metric switch. `session`/`sessionRow` come from
 *  `useDailySession`; `pending` shows a quiet placeholder while the finished
 *  path is still on its way, instead of flashing the 30-session fallback. */
export function SessionHero({ rows, live, cols, session, pending = false }) {
  const colsByKey = useColsByKey(cols)
  const today = rows?.[0] ?? null

  // Memoized so `active` is a value the compiler can see is never mutated.
  const heroChoices = useMemo(
    () => HERO_METRICS.filter(m => (session.path?.[m.key]?.length ?? 0) >= 2),
    [session.path],
  )
  const [heroKey, setHeroKey] = useState(HERO_METRICS[0].key)
  const active = useMemo(
    () => heroChoices.find(m => m.key === heroKey) ?? heroChoices[0] ?? null,
    [heroChoices, heroKey],
  )

  const storedRows = useMemo(() => rows?.filter(r => !r._live) ?? [], [rows])
  const geom = useMemo(() => {
    if (active) return buildSession(session.path[active.key], session.open?.[active.key])
    return buildTrend(storedRows.slice(0, 30).reverse())
  }, [active, session.path, session.open, storedRows])

  if (!today) return null
  if (pending && !active) {
    return (
      <Card title="The session" data-testid="session-pending" aria-busy="true">
        <div className={styles.canvasSkeleton} />
      </Card>
    )
  }
  if (!geom) return null

  const activeCol = active ? colsByKey[active.key] : null
  const sinceOpen = active ? geom.now - geom.openV : null
  // The line's color says the direction since the open (or across the 30
  // sessions in the fallback) — never the level's tier.
  const lineTone = active
    ? deltaTone(sinceOpen, !!active.bear)
    : deltaTone(geom.now - geom.openV)
  const heroHue = TONE_HUE[lineTone] ?? 'var(--text-muted)'
  const heroValue = active
    ? `${fmtVal(activeCol, geom.now)}${active.pct ? '%' : ''}`
    : fmtVal(colsByKey.breadth_score, geom.now)

  const heroTitle = active
    ? session.live
      ? 'The session'
      : session.date === today.date ? 'The session — final' : `Previous session · ${fmtShort(session.date)}`
    : 'Last 30 sessions · Health'

  const metricSwitch = heroChoices.length > 1 ? (
    <UnderlineTabs small tabs ariaLabel="Session metric" value={active?.key}
                   options={heroChoices.map(m => ({ value: m.key, label: m.label }))}
                   onChange={setHeroKey} className={styles.metricSwitch} />
  ) : null

  return (
    <Card title={heroTitle} right={metricSwitch} headClassName={styles.heroHead}
          className={styles.toned}
          style={{ '--hero-hue': heroHue, '--sig-grid': 'var(--border)', '--sig-axis': AXIS_TEXT }}>
      <div className={styles.heroReadout}>
        <span className={`${sig.big} ${styles.heroValue}`}>{heroValue}</span>
        {active && sinceOpen != null && (
          <span className={styles.sinceOpen} data-tone={deltaTone(sinceOpen, !!active.bear)}>
            {fmtDelta(sinceOpen) ?? '0'}{active.pct ? ' pts' : ''} since open
          </span>
        )}
      </div>
      <div className={styles.canvas}>
        {/* key remounts the canvas so the reveal replays on metric switch.
            The reveal clips line AND fill together; the line carries no dash
            (sessionGeometry.js says why a dash cut it short of the tip). */}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" key={active?.key ?? 'trend'}
             className={styles.heroSvg} data-testid="session-canvas">
          {geom.hours.map(h => (
            <line key={h.x} x1={h.x} y1="0" x2={h.x} y2="200" className={styles.hourLine} />
          ))}
          {geom.open && (
            <line x1="0" y1={geom.open.y} x2="1000" y2={geom.open.y} className={styles.openLine} />
          )}
          <path d={geom.area} className={styles.heroArea} data-testid="session-area" />
          <path d={geom.d} className={styles.heroLine} data-testid="session-line" />
        </svg>
        <span
          className={`${styles.tipDot} ${session.live && live?.marketOpen ? styles.tipLive : ''}`}
          style={{ left: `${geom.tip.x / 10}%`, top: `${geom.tip.y / 2}%` }}
          aria-hidden="true"
        />
        {geom.open && (
          <span className={styles.openLabel} style={{ top: `${geom.open.y / 2}%` }}>
            Open {fmtVal(activeCol, geom.open.v)}
          </span>
        )}
        {geom.hi && geom.hi.v !== geom.lo?.v && (
          <span className={styles.hiLabel} style={{ left: `${geom.hi.x / 10}%` }}>
            H {fmtVal(activeCol, geom.hi.v)}
          </span>
        )}
        {geom.lo && geom.hi?.v !== geom.lo.v && (
          <span className={styles.loLabel} style={{ left: `${geom.lo.x / 10}%` }}>
            L {fmtVal(activeCol, geom.lo.v)}
          </span>
        )}
      </div>
      {geom.hours.length > 0 && (
        <div className={styles.hourRow}>
          {geom.hours.map(h => (
            <span key={h.x} style={{ left: `${h.x / 10}%` }}>{h.label}</span>
          ))}
        </div>
      )}
    </Card>
  )
}

/** The ten tape readings: today's value (white), the change vs the prior
 *  session (colored), and the day's mini path when the hero is drawing TODAY's
 *  session. Cells inside one card, split by hairlines — not cards in a card. */
export function TapeTiles({ rows, live, cols, session, onDrill }) {
  const colsByKey = useColsByKey(cols)
  const today = rows?.[0] ?? null
  const prev = rows?.[1] ?? null
  if (!today) return null
  return (
    <div className={`${styles.toned} ${styles.tapeGrid}`} data-testid="tape-tiles">
      {TILE_KEYS.map(k => {
        const col = colsByKey[k]
        if (!col) return null
        const v = today[k]
        const pv = prev?.[k]
        const d = v != null && pv != null ? v - pv : null
        const bear = BEAR_KEYS.has(k)
        const target = onDrill ? drillTarget(today, col, live) : null
        // A mini path only belongs under TODAY's number — yesterday's
        // shape beside today's value would caption the wrong session.
        const pts = session?.date === today.date ? session.path?.[k] : null
        const drillProps = target ? {
          role: 'button', tabIndex: 0,
          title: 'Click to see stocks',
          onClick: () => onDrill(today, col, live),
          onKeyDown: e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDrill(today, col, live) }
          },
        } : {}
        return (
          <div key={k} className={`${styles.tile} ${target ? styles.tileDrill : ''}`} {...drillProps}>
            <div className={styles.tileLabel}>{col.label}</div>
            <div className={styles.tileMain}>
              <span className={styles.tileValue}>{fmtVal(col, v)}</span>
              {(pts?.length ?? 0) >= 2 && (
                <DayPath points={pts} width={56} height={16} showDelta={false}
                         polarity={bear ? 'bear' : 'bull'} />
              )}
            </div>
            <div className={styles.tileFoot}>
              {d != null && (
                <span className={styles.delta} data-tone={deltaTone(d, bear)}>
                  {fmtDelta(d) ?? '0'} vs prior day
                </span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default function DailyOverview({ rows, live, cols, phaseClassFn, onDrill }) {
  const { session, sessionRow } = useDailySession(rows, live)
  if (!rows?.[0]) {
    return (
      <div className={styles.empty}>
        No session recorded yet — the path starts at the open.
      </div>
    )
  }
  return (
    <div className={`${sig.stack} ${styles.wrap}`}>
      <DailyHeader rows={rows} live={live} cols={cols} phaseClassFn={phaseClassFn} />
      <SessionHero rows={rows} live={live} cols={cols} session={session} sessionRow={sessionRow} />
      <Card title="Today's tape">
        <TapeTiles rows={rows} live={live} cols={cols} session={session} onDrill={onDrill} />
      </Card>
    </div>
  )
}

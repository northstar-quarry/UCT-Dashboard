// NHNL (2026-11-28): new 52-week highs and new 52-week lows, counted through the session: `NHNL`.
//
// GET /api/breadth-monitor/session-path/{day} (paid), through the terminal's one reader (marketRead.js): today's
// samples, asked again every minute (SWR skips ticks while the app is hidden); before today's first sample, on a
// weekend or a holiday, the newest session held in the last five weekdays, said as such. The pure half is
// nhnlModel.js; the picture is the one LIQ and OIL draw (SeriesLineFigure), highs solid, lows dashed.
// HILO is the live LIST of names at a new high or low; H52 the 52-week drill lists; this is the COUNT over the day.
//
// ⛔ PROVISIONAL: a live count, not the finalized one (the collector writes that after the close). Said in the panel.
// ⛔ A MISSING SAMPLE IS A GAP, NEVER 0; lows missing from the answer are said.
//
// WIDTH. Three short figures that wrap, a line as wide as the panel. No table.
import { useMemo, useState } from 'react'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { useMarketRead } from './marketRead'
import {
  NHNL_CODE, NHNL_POLL_MS, NHNL_SOURCE, candidateDays, etClock, hasCounts, nhnlFailure, nhnlRead, nhnlUrl, walkDays,
} from './nhnlModel'
import { etDay } from './seriesLineModel'
import SeriesLineFigure from './SeriesLineFigure'
import styles from './marketPanels.module.css'
import own from './seriesLine.module.css'

const answeredEmpty = (r) => !!r.body && !hasCounts(r.body) && typeof r.body?.ok === 'boolean'

function useDayWalk(days) {
  // Five reads, always five hooks: read i goes out only once every read before it answered "no samples".
  const r0 = useMarketRead(nhnlUrl(days[0]), { refreshInterval: NHNL_POLL_MS })
  const r1 = useMarketRead(answeredEmpty(r0) ? nhnlUrl(days[1]) : null)
  const r2 = useMarketRead(answeredEmpty(r0) && answeredEmpty(r1) ? nhnlUrl(days[2]) : null)
  const r3 = useMarketRead(answeredEmpty(r0) && answeredEmpty(r1) && answeredEmpty(r2) ? nhnlUrl(days[3]) : null)
  const r4 = useMarketRead(answeredEmpty(r0) && answeredEmpty(r1) && answeredEmpty(r2) && answeredEmpty(r3) ? nhnlUrl(days[4]) : null)
  return [r0, r1, r2, r3, r4]
}

function Figure({ label, value, sub, testId }) {
  return (
    <li className={own.section} data-testid={testId}>
      <span className={own.sub}>{label}</span>
      <span className={own.big}>{value}</span>
      {sub ? <span className={own.sub}>{sub}</span> : null}
    </li>
  )
}

export default function NewHighsLowsPanel() {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || NHNL_CODE
  const [today] = useState(() => etDay(Date.now()))
  const days = useMemo(() => candidateDays(today), [today])
  const reads = useDayWalk(days)
  const walk = walkDays(reads)
  const view = useMemo(() => (walk.state === 'found' ? nhnlRead(walk.body, { today }) : null), [walk.state, walk.body, today])
  usePanelFreshness(view?.state === 'ok' ? panelAsOf(NHNL_SOURCE, view.asOf) : null)

  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-nhnl" data-state={state} data-day={view?.day || ''}>{body}</div>
  )
  if (walk.state === 'loading') return wrap('loading', <PanelSkeleton label="Loading the session's new highs and lows" testId="terminal-nhnl-loading" />)
  if (walk.state === 'failed') {
    const f = walk.error ? nhnlFailure(walk.error) : { kind: 'error', retry: true, title: 'The session counts came back in a shape this panel cannot read.', state: 'error' }
    return wrap(f.state, (
      <PanelState kind={f.kind} testId="terminal-nhnl-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={reads[walk.at].retry}>Retry</button> : null}>
        {f.retry ? `That is not the same as no new highs or lows. Retry, or run ${code} again.` : null}
      </PanelState>
    ))
  }
  if (walk.state === 'none' || !view || view.state !== 'ok') {
    return wrap('none', (
      <PanelState kind="empty" role="status" testId="terminal-nhnl-none" title="No session counts are held for the last five weekdays.">
        The breadth store samples the count about once a minute while the market is open and keeps a week. Before the first
        sample of a new week, or when sampling was paused, there is nothing to draw. That is not a failed read.
      </PanelState>
    ))
  }
  const { highs, lows } = view
  const stale = reads[0].error && walk.at === 0
  return wrap('ok', (
    <>
      {stale ? <p className={styles.note} role="status" data-testid="terminal-nhnl-stale-read">{nhnlFailure(reads[0].error).title} Showing the last read.</p> : null}
      <p className={styles.lede} data-testid="terminal-nhnl-day">
        {view.today
          ? `Today, ${view.dayText}: ${view.samples} samples so far, the newest at ${etClock(view.asOf)} ET. Asked again every minute.`
          : `${view.dayText}, the last session held${walk.at > 0 ? ` (no samples yet for ${days[0]})` : ''}: ${view.samples} samples, the last at ${etClock(view.asOf)} ET.`}
      </p>
      <ul className={own.legend} aria-label="Counts now" data-testid="terminal-nhnl-counts">
        <Figure label="New highs" value={highs ? highs.now : 'n/a'} sub={highs ? `first sample ${highs.open}, peak ${highs.peak} at ${etClock(highs.peakAt)}` : 'no value in this answer'} testId="terminal-nhnl-highs" />
        <Figure label="New lows" value={lows ? lows.now : 'n/a'} sub={lows ? `first sample ${lows.open}, peak ${lows.peak} at ${etClock(lows.peakAt)}` : 'not in this answer'} testId="terminal-nhnl-lows" />
        <Figure label="Highs minus lows" value={view.netText ?? 'n/a'} testId="terminal-nhnl-net" />
      </ul>
      {view.lowsMissing ? (
        <p className={styles.note} role="status" data-testid="terminal-nhnl-lows-missing">
          New lows are not in this server&apos;s answer yet, so only the highs are drawn. The line for the lows is never drawn as zero.
        </p>
      ) : null}
      <SeriesLineFigure chart={view.chart} testId="terminal-nhnl-line" title="New highs and new lows, through the session"
        words={view.words} fromText={view.fromText} rangeText={view.rangeText} toText={view.toText}
        legend={view.lowsMissing ? ['New highs'] : ['New highs', 'New lows']} />
      <div className={own.footer} data-testid="terminal-nhnl-footer">
        <p>{`Source: ${NHNL_SOURCE}, sampled about once a minute and thinned to 60 points (the first and the newest always kept). A stock counts at a new 52-week high or low exactly as the Breadth Monitor counts it. These are live, provisional counts: the finalized count for the day is written after the close and can differ by a few names. The live list of names: HILO.`}</p>
      </div>
    </>
  ))
}

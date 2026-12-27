// CAP (2026-11-28): one company's market cap over time, `NVDA CAP` (5 years), `NVDA CAP 10Y`, `NVDA CAP HISTORY`.
//
// Reads (all through the terminal's one reader, marketRead.js), the Market Cap V1 member API
// (api/routers/marketcap_pit.py), dark behind MCAP_PIT_ENABLED, chart-data gate:
//   GET /api/marketcap/pit-status        to tell "switched off for this server" from "this ticker is not held"
//   GET /api/marketcap/pit/{T}?start=    the daily company-level market cap, its reason-coded gaps, its share classes
//   GET /api/marketcap/pit/{T}/latest    the newest valued day
// The pure half is capModel.js; the picture is the one LIQ and OIL draw (SeriesLineFigure).
//
// ⛔ NO SHARE COUNT: the served answer has none, so the panel says so instead of inventing one from a price.
// ⛔ A MISSING DAY IS A GAP, NEVER 0. ⛔ THE SWITCHED-OFF SERVER IS SAID, never drawn as an empty panel.
//
// WIDTH. A headline, a line as wide as the panel, then short lists that wrap. No table.
import { useMemo, useState } from 'react'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { usePanelWriteBack } from './commandWriteBack'
import { useMarketRead } from './marketRead'
import {
  CAP_CODE, CAP_DEFAULT_SPAN, CAP_SOURCE, CAP_SPAN_WORDS, CAP_STATUS_URL, capCommandArgs, capFailure, capLatestUrl, capRead,
  capSeriesUrl, normCapSpan, usdText,
} from './capModel'
import { SPAN_LABELS, dayWords, etDay } from './seriesLineModel'
import SeriesLineFigure from './SeriesLineFigure'
import styles from './marketPanels.module.css'
import own from './seriesLine.module.css'

const POLL_MS = 15 * 60 * 1000

function SpanChips({ span, onPick }) {
  return (
    <div className={styles.toolbar} role="toolbar" aria-label="Market cap choices">
      <div className={styles.group} role="group" aria-label="How far back">
        {CAP_SPAN_WORDS.map((w) => (
          <button key={w} type="button" className={styles.chip} aria-pressed={span === w} data-testid={`terminal-cap-span-${w}`}
            onClick={() => (span === w ? null : onPick(w))}>{SPAN_LABELS[w]}</button>
        ))}
      </div>
    </div>
  )
}

function Cap({ sym, span, code, inPanel, onPick }) {
  const [today] = useState(() => etDay(Date.now()))
  const opts = { refreshInterval: POLL_MS }
  const status = useMarketRead(CAP_STATUS_URL, opts)
  const series = useMarketRead(capSeriesUrl(sym, span, today), opts)
  const latest = useMarketRead(capLatestUrl(sym), opts)
  const view = useMemo(() => (series.body ? capRead({ series: series.body, latest: latest.body, span }) : null), [series.body, latest.body, span])
  const ok = !!view && (view.state === 'ok' || view.state === 'no_value')
  usePanelFreshness(ok ? panelAsOf(CAP_SOURCE, view.asOf) : null)

  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-cap" data-state={state} data-sym={sym}>
      <SpanChips span={span} onPick={onPick} />
      {body}
    </div>
  )
  // The switched-off server answers 404 everywhere, before the gate: the status read says which 404 it is.
  if (status.error && !status.body) {
    const f = capFailure(status.error, { which: 'status' })
    if (f.state === 'off' || f.state === 'plan' || f.state === 'signed_out') {
      return wrap(f.state, (
        <PanelState kind={f.kind} testId="terminal-cap-error" title={f.title}
          action={f.retry ? <button type="button" className={styles.chip} onClick={status.retry}>Retry</button> : null}>
          {f.hint || null}
        </PanelState>
      ))
    }
  }
  if (series.loading || (status.loading && !series.body)) {
    return wrap('loading', <PanelSkeleton label={`Loading ${sym}'s market cap history`} testId="terminal-cap-loading" />)
  }
  if (!series.body) {
    const f = capFailure(series.error)
    if (f.state === 'not_held') {
      return wrap('not_held', (
        <PanelState kind="empty" role="status" testId="terminal-cap-none" title={`No market cap history is held for ${sym}.`}>
          The history covers US-listed companies with SEC filings. A fund, a foreign listing without one, or a symbol the
          build does not map has none. That is the build&apos;s list, not a failed read.
        </PanelState>
      ))
    }
    return wrap(f.state, (
      <PanelState kind={f.kind} testId="terminal-cap-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={series.retry}>Retry</button> : null}>
        {f.retry ? `That is not the same as no history. Retry, or run ${sym} ${code} again.` : null}
      </PanelState>
    ))
  }
  if (view.state === 'bad_shape') {
    return wrap('error', (
      <PanelState kind="error" testId="terminal-cap-error" title="The market cap history came back in a shape this panel cannot read."
        action={<button type="button" className={styles.chip} onClick={series.retry}>Retry</button>} />
    ))
  }

  const notes = (
    <>
      {series.error ? <p className={styles.note} role="status" data-testid="terminal-cap-stale-read">{capFailure(series.error).title} Showing the last read.</p> : null}
      {view.currentness?.words ? <p className={styles.note} role="status" data-testid="terminal-cap-currentness">{view.currentness.words}</p> : null}
      {view.heldAs ? (
        <p className={styles.note} role="status" data-testid="terminal-cap-held-as">
          {`${sym} is the new symbol of ${view.heldAs}. The history shown is held under ${view.heldAs}${view.asOf ? ` and stops on ${dayWords(view.asOf)}` : ''}; later days are still being checked.`}
        </p>
      ) : null}
      {view.listingEnd ? <p className={styles.note} data-testid="terminal-cap-listing-end">{`${sym} stopped trading under this symbol on ${dayWords(view.listingEnd)}.`}</p> : null}
    </>
  )
  const now = view.now ? (
    <p className={own.headline} data-testid="terminal-cap-now">
      <span className={own.big}>{usdText(view.now.value)}</span>
      <span className={own.when}>{`${dayWords(view.now.date)}, the Screener's figure. The history below ${view.head ? `stops on ${dayWords(view.head.date)}` : 'has no value yet'}.`}</span>
    </p>
  ) : null
  const gaps = view.gaps.length ? (
    <section className={own.section} data-testid="terminal-cap-gaps" aria-label="Days with no value">
      <h3 className={own.title}>Days with no value</h3>
      <ul className={own.list}>
        {view.gaps.map((g) => (
          <li key={g.reason} data-testid="terminal-cap-gap" data-reason={g.reason}>
            {`${g.days ? `${g.days} trading ${g.days === 1 ? 'day' : 'days'}` : `${g.runs} ${g.runs === 1 ? 'stretch' : 'stretches'}`}: ${g.words}`}
            <span className={own.sub}>{`Latest through ${dayWords(g.newest)}`}</span>
          </li>
        ))}
      </ul>
    </section>
  ) : null
  const structure = view.structure.length ? (
    <section className={own.section} data-testid="terminal-cap-structure" aria-label="What is counted">
      <h3 className={own.title}>What is counted</h3>
      <ul className={own.list}>
        {view.structure.map((r) => (
          <li key={`${r.start} ${r.kind}`} data-testid="terminal-cap-regime">
            {`${dayWords(r.start)} to ${r.end ? dayWords(r.end) : 'now'}: ${r.words}${r.tickers.length ? ` (${r.tickers.join(', ')})` : ''}`}
            {r.reasonWords ? <span className={own.sub}>{r.reasonWords}</span> : null}
          </li>
        ))}
      </ul>
      {view.structureCut ? <p className={styles.muted}>{`${view.structureCut} earlier ${view.structureCut === 1 ? 'period is' : 'periods are'} not listed.`}</p> : null}
    </section>
  ) : null
  const footer = (
    <div className={own.footer} data-testid="terminal-cap-footer">
      <p>
        {`Source: ${CAP_SOURCE}. The whole company's value: every economic share class, each at its own listed price, as of each day's filings (point in time). A day whose share count cannot be proven has no value, and the line breaks there.`}
      </p>
      <p data-testid="terminal-cap-no-shares">
        Shares outstanding over time (a buyback shows as a falling count) are not in this answer: the server serves the
        market cap, not the share count behind it.
      </p>
    </div>
  )
  if (view.state === 'no_value') {
    return wrap('no_value', (
      <>
        {notes}
        {now}
        <PanelState kind="empty" role="status" testId="terminal-cap-no-value" title={`${sym} has no proven market cap in the last ${view.spanLabel.toLowerCase()}.`}>
          {view.headReason ? `The newest day: ${view.headReason}.` : 'Every day in this span is held back; the reasons are below.'}
        </PanelState>
        {gaps}
        {structure}
        {footer}
      </>
    ))
  }
  return wrap('ok', (
    <>
      {notes}
      {now}
      {view.head && !now ? (
        <p className={own.headline} data-testid="terminal-cap-headline">
          <span className={own.big}>{usdText(view.head.value)}</span>
          <span className={own.when}>{dayWords(view.head.date)}</span>
          {view.change ? <span className={own.when} data-testid="terminal-cap-change">{`${view.change.text} over ${view.spanLabel === 'All history' ? 'the history held' : `${view.spanLabel}`}`}</span> : null}
        </p>
      ) : null}
      {view.head?.security != null && Math.abs(view.head.security - view.head.value) > 1 ? (
        <p className={styles.muted} data-testid="terminal-cap-security">{`${sym}'s own share class alone: ${usdText(view.head.security)}.`}</p>
      ) : null}
      {view.chart ? (
        <SeriesLineFigure chart={view.chart} testId="terminal-cap-line" title={`Market cap, ${view.spanLabel === 'All history' ? 'all history held' : view.spanLabel}, daily`}
          words={view.words} fromText={view.fromText} rangeText={view.rangeText} toText={view.toText} />
      ) : <p className={styles.muted} data-testid="terminal-cap-one-day">One valued day in this span: not enough for a line.</p>}
      {gaps}
      {structure}
      {footer}
    </>
  ))
}

export default function CapPanel({ sym, span: spanProp }) {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || CAP_CODE
  const writeBack = usePanelWriteBack()
  const s = String(sym || '').trim().toUpperCase()
  const [span, setSpan] = useState(() => normCapSpan(spanProp || CAP_DEFAULT_SPAN))
  const onPick = (next) => { if (!writeBack(capCommandArgs({ span: next }), s)) setSpan(normCapSpan(next)) }
  if (!s) {
    return (
      <PanelState kind="input" testId="terminal-cap-needs-ticker" title={`${code} needs a stock.`}>
        Type it first, like NVDA {code}.
      </PanelState>
    )
  }
  return <Cap key={`${s} ${span}`} sym={s} span={span} code={code} inPanel={inPanel} onPick={onPick} />
}

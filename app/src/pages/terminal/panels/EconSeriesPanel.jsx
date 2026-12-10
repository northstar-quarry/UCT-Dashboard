// ECOS (2026-11-28): any economic series the econ service publishes, charted. `ECOS` (CPI from a year earlier,
// 10 years), `ECOS USUNRATE`, `ECOS USUNRATE 20Y`, `ECOS USICSA HISTORY`.
//
// Reads, through the terminal's one reader (marketRead.js; SWR skips ticks while the app is hidden), asked again
// every two minutes (the econ service's cache lifetime):
//   GET /api/econ/catalog               the picker (every servable series, by category) and the agencies' notices
//   GET /api/econ/series/{SYM}?start=   the chosen series over the span
// Both behind ECON_ENABLED and the chart-data gate. ECON is the fixed board of last prints; LIQ and OIL chart their
// own few series; this charts any one of them. The pure half is econSeriesModel.js; the picture is the one LIQ and
// OIL draw (SeriesLineFigure).
//
// ⛔ THE SWITCHED-OFF SERVER IS SAID (the catalog's 404), never drawn as an empty chart. ⛔ A MISSING VALUE IS A
// BREAK, NEVER 0. ⛔ Each agency's notice is shown, marked `data-share-notice` (shareRead carries it whole).
//
// WIDTH. The picker and the span stack on a phone (panelForm); the line is as wide as the panel. No table.
import { useId, useMemo, useState } from 'react'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import Select from '../../../components/ui/Select'
import { usePanelWriteBack } from './commandWriteBack'
import { useMarketRead } from './marketRead'
import {
  ECOS_CATALOG_URL, ECOS_CODE, ECOS_POLL_MS, ECOS_SOURCE, ECOS_SPAN_WORDS, ecosCatalog, ecosCommandArgs, ecosFailure, ecosRead,
  ecosSeriesUrl, normEcosSpan, normEcosSymbol,
} from './econSeriesModel'
import { SPAN_LABELS, etDay } from './seriesLineModel'
import SeriesLineFigure from './SeriesLineFigure'
import styles from './marketPanels.module.css'
import form from './panelForm.module.css'
import own from './seriesLine.module.css'

function Picker({ catalog, symbol, span, onPick }) {
  const id = useId()
  const known = catalog.bySym.has(symbol)
  return (
    <form className={form.form} onSubmit={(e) => e.preventDefault()} aria-label="Pick a series" data-testid="terminal-ecos-picker">
      <label className={form.field} htmlFor={`${id}-s`}>Series</label>
      <Select id={`${id}-s`} className={`${form.input} ${form.grow}`} value={symbol} data-testid="terminal-ecos-series" data-reload-safe=""
        onChange={(e) => onPick({ symbol: e.target.value, span })}>
        {known ? null : <option value={symbol}>{symbol} (not in the list)</option>}
        {catalog.picker.map((g) => (
          <optgroup key={g.category} label={g.category}>
            {g.series.map((s) => <option key={s.symbol} value={s.symbol}>{s.name}</option>)}
          </optgroup>
        ))}
      </Select>
      <label className={form.field} htmlFor={`${id}-p`}>Span</label>
      <Select id={`${id}-p`} className={form.input} value={span} data-testid="terminal-ecos-span" data-reload-safe=""
        options={ECOS_SPAN_WORDS.map((w) => ({ value: w, label: SPAN_LABELS[w] }))}
        onChange={(e) => onPick({ symbol, span: e.target.value })} />
    </form>
  )
}

function Chart({ symbol, span, catalog, today, code }) {
  const read = useMarketRead(ecosSeriesUrl(symbol, span, today), { refreshInterval: ECOS_POLL_MS })
  const view = useMemo(() => (read.body ? ecosRead(read.body, { symbol, span, catalog, today }) : null), [read.body, symbol, span, catalog, today])
  const ok = view && (view.state === 'ok' || view.state === 'empty')
  usePanelFreshness(ok ? panelAsOf(ECOS_SOURCE, view.latest?.t ?? null) : null)
  if (read.loading) return <PanelSkeleton label={`Loading ${symbol}`} testId="terminal-ecos-loading" />
  if (!read.body || view.state === 'bad_shape') {
    const f = read.body ? { kind: 'error', retry: true, title: 'The series came back in a shape this panel cannot read.' } : ecosFailure(read.error, { which: 'series' })
    return (
      <PanelState kind={f.kind} role={f.kind === 'empty' ? 'status' : undefined} testId="terminal-ecos-series-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={read.retry}>Retry</button> : null}>
        {f.hint || (f.retry ? `That is not the same as no data. Retry, or run ${code} again.` : null)}
      </PanelState>
    )
  }
  const footer = (
    <div className={own.footer} data-testid="terminal-ecos-footer">
      <p>
        {view.derived
          ? `${view.name} is a UCT calculation from the agency's own figures, not the agency's published number.`
          : `${view.name}: the agency's own figure, as published.`}
        {view.officialUrl ? ' ' : ''}
        {view.officialUrl ? <a href={view.officialUrl} target="_blank" rel="noopener noreferrer" data-testid="terminal-ecos-official">The agency&apos;s page</a> : null}
      </p>
      {view.credits.map((c) => <p key={c.key} data-testid="terminal-ecos-credit" data-source={c.key} data-share-notice="">{c.text}</p>)}
    </div>
  )
  if (view.state === 'empty') {
    return (
      <>
        <PanelState kind="empty" role="status" testId="terminal-ecos-empty" title={`${view.name} has no value in the last ${view.spanLabel.toLowerCase()}.`}>
          {view.historyStart ? `Its history starts ${view.historyStart}. Pick a longer span.` : 'Pick a longer span.'}
        </PanelState>
        {footer}
      </>
    )
  }
  return (
    <>
      {read.error ? <p className={styles.note} role="status" data-testid="terminal-ecos-stale-read">{ecosFailure(read.error, { which: 'series' }).title} Showing the last read.</p> : null}
      <p className={own.headline} data-testid="terminal-ecos-headline">
        <span className={own.big}>{view.latest.text}</span>
        <span className={own.when}>{view.latest.period}</span>
      </p>
      <p className={styles.muted} data-testid="terminal-ecos-measure">{`${view.name}. ${view.measure}.`}</p>
      {view.chart ? (
        <SeriesLineFigure chart={view.chart} testId="terminal-ecos-line" title={`${view.name}, ${view.spanLabel === 'All history' ? 'all history held' : view.spanLabel}`}
          words={view.words} fromText={view.fromText} rangeText={view.rangeText} toText={view.toText} />
      ) : <p className={styles.muted} data-testid="terminal-ecos-one">One value in this span: not enough for a line.</p>}
      <p className={styles.muted} data-testid="terminal-ecos-next">
        {view.next?.state === 'ok' ? `Next release: ${view.next.text}.` : 'The next release date is not held here.'}
      </p>
      {footer}
    </>
  )
}

function Series({ symbol, span, code, inPanel, onPick }) {
  const [today] = useState(() => etDay(Date.now()))
  const cat = useMarketRead(ECOS_CATALOG_URL, { refreshInterval: ECOS_POLL_MS })
  const catalog = useMemo(() => (cat.body ? ecosCatalog(cat.body) : null), [cat.body])
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-ecos" data-state={state} data-symbol={symbol}>{body}</div>
  )
  if (cat.loading) return wrap('loading', <PanelSkeleton label="Loading the economic series list" testId="terminal-ecos-loading" />)
  if (!catalog) {
    const f = cat.body ? { kind: 'error', state: 'error', retry: true, title: 'The series list came back in a shape this panel cannot read.' } : ecosFailure(cat.error)
    return wrap(f.state, (
      <PanelState kind={f.kind} testId="terminal-ecos-error" title={f.title}
        action={f.retry ? <button type="button" className={styles.chip} onClick={cat.retry}>Retry</button> : null}>
        {f.hint || (f.retry ? `Retry, or run ${code} again.` : null)}
      </PanelState>
    ))
  }
  return wrap('ok', (
    <>
      <Picker catalog={catalog} symbol={symbol} span={span} onPick={onPick} />
      <p className={styles.lede} data-testid="terminal-ecos-count">{`${catalog.count} series published. Type one after the code, like ${code} USUNRATE 20Y.`}</p>
      <Chart key={`${symbol} ${span}`} symbol={symbol} span={span} catalog={catalog} today={today} code={code} />
    </>
  ))
}

export default function EconSeriesPanel({ symbol: symbolProp, span: spanProp }) {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || ECOS_CODE
  const writeBack = usePanelWriteBack()
  const [pick, setPick] = useState(() => ({ symbol: normEcosSymbol(symbolProp), span: normEcosSpan(spanProp) }))
  const onPick = (next) => {
    const n = { symbol: normEcosSymbol(next.symbol), span: normEcosSpan(next.span) }
    if (!writeBack(ecosCommandArgs(n))) setPick(n)
  }
  return <Series symbol={pick.symbol} span={pick.span} code={code} inPanel={inPanel} onPick={onPick} />
}

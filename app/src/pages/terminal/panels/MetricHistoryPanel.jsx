// METR (2026-12-23): any Screener metric over time, for a stock, up to four more, and the median of its industry or sector.
//
//   NVDA METR                       RS rank, 5 years
//   NVDA METR PE 10Y AMD INDUSTRY   P/E over ten years, with AMD and the industry's median
//
// The pure half is metricHistoryModel.js. The choice is written into the panel's own command, so a board keeps it.
//
// WIDTH. The controls wrap; the picture is as wide as the panel; the table scrolls sideways in its own box and
// leaves out the first value on a phone.
import { useId, useMemo, useState } from 'react'
import { PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import SidewaysScroll from '../../../components/research/fmpDepth/SidewaysScroll'
import FieldError from '../../../components/ui/FieldError'
import Input from '../../../components/ui/Input'
import Select from '../../../components/ui/Select'
import { usePanelWriteBack } from './commandWriteBack'
import { useMarketRead } from './marketRead'
import {
  METR_CATALOG_URL, METR_CODE, METR_SOURCE, dayAt, historyUrl, metrCommandArgs, metrFailure, metrView, normChoice, peerInput,
  readCatalog, shareOf, valueText,
} from './metricHistoryModel'
import { METR_MAX_PEERS, METR_SPANS, metricByKey } from './metricHistoryWords'
import { SPAN_LABELS, dayWords } from './seriesLineModel'
import styles from './marketPanels.module.css'
import form from './panelForm.module.css'
import own from './metricHistory.module.css'

const LINES = [own.line0, own.line1, own.line2, own.line3, own.line4]
const lineClass = (row, i) => `${own.line} ${row.symbol ? LINES[i] : own.median}`
const EMPTY = []

function Failed({ error, read, testId }) {
  const f = metrFailure(error)
  return (
    <PanelState kind={f.kind} testId={testId} title={f.title}
      action={f.retry ? <button type="button" className={styles.chip} onClick={read.retry}>Retry</button> : null}>
      {f.retry ? 'That is not the same as no history.' : null}
    </PanelState>
  )
}

function Peers({ sym, peers, onChange }) {
  const id = useId()
  const [text, setText] = useState('')
  const [error, setError] = useState(null)
  const add = (e) => {
    e.preventDefault()
    const r = peerInput(text, { sym, peers })
    setError(r.error || null)
    if (r.sym) { setText(''); onChange([...peers, r.sym]) }
  }
  return (
    <div className={own.peers} data-testid="terminal-metr-peers">
      {peers.map((p) => (
        <button key={p} type="button" className={styles.chip} onClick={() => onChange(peers.filter((x) => x !== p))} aria-label={`Stop comparing ${p}`}>{p} ×</button>
      ))}
      {peers.length < METR_MAX_PEERS ? (
        <form className={own.peers} onSubmit={add} aria-label="Add a stock to compare">
          <label className={form.field} htmlFor={id}>Compare with</label>
          <Input id={id} className={form.input} value={text} size={8} maxLength={11} autoComplete="off" spellCheck={false} error={error}
            onChange={(e) => { setText(e.target.value); setError(null) }} data-testid="terminal-metr-add" />
          <button type="submit" className={styles.chip}>Add</button>
          <FieldError forId={id} className={form.error}>{error}</FieldError>
        </form>
      ) : null}
    </div>
  )
}

function Picture({ view, metric, at, setAt }) {
  const { chart } = view
  const last = view.dates.length - 1
  const move = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (box.width) setAt(dayAt(view, (e.clientX - box.left) / box.width))
  }
  const keys = (e) => {
    const from = at ?? last
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[e.key]
    if (e.key === 'Escape' && at != null) { e.stopPropagation(); setAt(null); return }
    if (to == null) return
    e.preventDefault(); e.stopPropagation()
    setAt(Math.min(last, Math.max(0, to)))
  }
  const i = at ?? last
  const spoken = `${dayWords(view.dates[i])}: ${view.rows.map((r) => `${r.name} ${valueText(metric.key, r.values[i])}`).join(', ')}`
  return (
    <figure className={own.figure} data-testid="terminal-metr-picture">
      <div className={own.framed}>
        <div className={own.plot} role="slider" tabIndex={0} aria-label={`${metric.name} over time, day by day`} aria-valuemin={0} aria-valuemax={last}
          aria-valuenow={i} aria-valuetext={spoken} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
          onKeyDown={keys} data-testid="terminal-metr-plot">
          <svg className={own.chart} viewBox={`0 0 ${chart.w} ${chart.h}`} preserveAspectRatio="none" aria-hidden="true">
            {view.scale.map((s) => <line key={s.at} className={own.grid} x1="0" x2={chart.w} y1={s.at} y2={s.at} vectorEffect="non-scaling-stroke" />)}
            {view.zero != null ? <line className={own.zero} x1="0" x2={chart.w} y1={view.zero} y2={view.zero} vectorEffect="non-scaling-stroke" /> : null}
            {chart.series.map((s, k) => (s.path ? <path key={s.key} className={lineClass(view.rows[k], k)} d={s.path} vectorEffect="non-scaling-stroke" data-series={s.key} /> : null))}
          </svg>
          {at != null ? <span className={own.cursor} style={{ left: `${shareOf(view, at) * 100}%` }} /> : null}
        </div>
        <div className={own.scale} aria-hidden="true" data-testid="terminal-metr-scale">
          {view.scale.map((s) => <span key={s.at} style={{ top: `${(s.at / view.height) * 100}%` }}>{s.text}</span>)}
          {view.scale.map((s) => <span key={`w${s.at}`} className={own.sizer}>{s.text}</span>)}
        </div>
      </div>
      <div className={own.axis} aria-hidden="true">
        <span>{dayWords(view.dates[0])}</span>
        <span>{dayWords(view.dates[last])}</span>
      </div>
    </figure>
  )
}

function Numbers({ view, metric, at }) {
  const cell = (p, more = '') => <td className={`${own.num} ${more}`}>{p ? <>{p.text}<span className={own.day}>{p.day}</span></> : 'no value'}</td>
  return (
    <div className={styles.tableBox}>
      <SidewaysScroll label={`${metric.name}, scrolls sideways`}>
        <table className={styles.table} aria-label={`${metric.name}: now, at the start, and the highest and lowest`} data-testid="terminal-metr-table">
          <thead><tr><th scope="col">Stock</th><th scope="col" className={own.num}>{at == null ? 'Latest' : dayWords(view.dates[at])}</th>
            <th scope="col" className={`${own.num} ${styles.phoneHide}`}>First shown</th><th scope="col" className={own.num}>Highest</th><th scope="col" className={own.num}>Lowest</th></tr></thead>
          <tbody>
            {view.rows.map((r, k) => (
              <tr key={r.key} data-testid={`terminal-metr-row-${r.key}`}>
                <th scope="row">
                  <svg className={own.swatch} viewBox="0 0 24 8" aria-hidden="true"><line className={lineClass(r, k)} x1="0" y1="4" x2="24" y2="4" /></svg>
                  {r.symbol ? <PanelSymbol sym={r.symbol} /> : r.name}
                </th>
                {at == null ? cell(r.last) : <td className={own.num}>{valueText(metric.key, r.values[at])}</td>}
                {cell(r.first, styles.phoneHide)}{cell(r.high)}{cell(r.low)}
              </tr>
            ))}
          </tbody>
        </table>
      </SidewaysScroll>
    </div>
  )
}

function History({ sym, choice, metric }) {
  const read = useMarketRead(historyUrl(sym, choice))
  const view = useMemo(() => (read.body ? metrView(read.body, { key: metric.key }) : null), [read.body, metric.key])
  const [at, setAt] = useState(null)
  usePanelFreshness(view?.newest ? panelAsOf(METR_SOURCE, view.newest) : null)
  if (read.loading) return <PanelSkeleton label={`Loading ${metric.name}`} testId="terminal-metr-loading" />
  if (!view) return <Failed error={read.body ? null : read.error} read={read} testId="terminal-metr-error" />
  const g = view.groupInfo
  if (!view.chart) {
    return (
      <PanelState kind="empty" role="status" testId="terminal-metr-empty" title={`${metric.name} has no history to draw for ${[sym, ...choice.peers].join(', ')} in this span.`}>
        {[...(view.begins ? [`UCT's record of this metric starts ${dayWords(view.begins)}.`] : []), ...view.notes].join(' ') || null}
      </PanelState>
    )
  }
  const late = view.begins && view.begins >= view.dates[0]
  return (
    <>
      {read.error ? <p className={styles.note} role="status">{metrFailure(read.error).title} Showing the last read.</p> : null}
      <Picture view={view} metric={metric} at={at} setAt={setAt} />
      <Numbers view={view} metric={metric} at={at} />
      {view.silent.length ? <p className={styles.note} role="status">No history held for {view.silent.join(', ')}.</p> : null}
      {g && !g.values ? <p className={styles.note} role="status">{g.name ? `Too few companies in ${g.name} have this metric for a median.` : `${sym} has no ${g.kind} on record, so there is no median.`}</p> : null}
      <p className={styles.lede} data-testid="terminal-metr-words">
        {late ? `UCT's record of this metric starts ${dayWords(view.begins)}. ` : ''}
        {view.weekly ? "One value a week, on the week's last session. " : ''}
        {view.range ? 'A few extreme days run past the edge of the picture; the table has their real values. ' : ''}
        {g?.values ? `The median is of the ${g.companies.toLocaleString('en-US')} companies in ${g.name} today. ` : ''}
        {view.notes.join(' ')}
      </p>
    </>
  )
}

function Body({ sym, code, choice, onChoose, inPanel }) {
  const id = useId()
  const cat = useMarketRead(METR_CATALOG_URL)
  const catalog = useMemo(() => (cat.body ? readCatalog(cat.body) : null), [cat.body])
  const wrap = (state, body) => <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-metr" data-state={state}>{body}</div>
  if (cat.loading) return wrap('loading', <PanelSkeleton label="Loading the metrics" testId="terminal-metr-loading" />)
  if (!catalog) return wrap(metrFailure(cat.body ? null : cat.error).state, <Failed error={cat.body ? null : cat.error} read={cat} testId="terminal-metr-error" />)
  const metric = metricByKey(choice.metric)
  const set = (next) => onChoose({ ...choice, ...next })
  return wrap('ok', (
    <>
      <div className={own.controls} role="group" aria-label="What to chart">
        <div className={`${own.control} ${own.wide}`}>
          <label className={form.field} htmlFor={`${id}-m`}>Metric</label>
          <Select id={`${id}-m`} className={form.input} value={metric.key} onChange={(e) => set({ metric: e.target.value })} data-testid="terminal-metr-metric" data-reload-safe="">
            {catalog.begins.has(metric.key) ? null : <option value={metric.key}>{metric.name} (not ready yet)</option>}
            {catalog.groups.map((g) => <optgroup key={g.group} label={g.group}>{g.metrics.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}</optgroup>)}
          </Select>
        </div>
        <div className={own.control}>
          <label className={form.field} htmlFor={`${id}-s`}>Span</label>
          <Select id={`${id}-s`} className={form.input} value={choice.span} options={METR_SPANS.map((w) => ({ value: w, label: SPAN_LABELS[w] }))}
            onChange={(e) => set({ span: e.target.value })} data-testid="terminal-metr-span" data-reload-safe="" />
        </div>
        <div className={own.control}>
          <label className={form.field} htmlFor={`${id}-g`}>Against</label>
          <Select id={`${id}-g`} className={form.input} value={choice.group || ''} onChange={(e) => set({ group: e.target.value || null })} data-testid="terminal-metr-group" data-reload-safe=""
            options={[{ value: '', label: 'No group' }, { value: 'industry', label: 'Its industry' }, { value: 'sector', label: 'Its sector' }]} />
        </div>
      </div>
      <Peers sym={sym} peers={choice.peers} onChange={(peers) => set({ peers })} />
      {catalog.begins.has(metric.key)
        ? <History key={historyUrl(sym, choice)} sym={sym} choice={choice} metric={metric} />
        : (
          <PanelState kind="empty" role="status" testId="terminal-metr-not-ready" title={`The history of ${metric.name} is still being prepared.`}>
            {catalog.count ? `Pick another metric, or run ${sym} ${code} again later.` : `Run ${sym} ${code} again later.`}
          </PanelState>
        )}
    </>
  ))
}

export default function MetricHistoryPanel({ sym, metric, span, group, peers = EMPTY }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const [choice, setChoice] = useState(() => normChoice({ metric, span, group, peers }, sym))
  const onChoose = (next) => { if (!writeBack(metrCommandArgs(next), sym)) setChoice(next) }
  return <Body sym={sym} code={inPanel?.code || METR_CODE} choice={choice} onChoose={onChoose} inPanel={inPanel} />
}

// ── One renderer for every Agent answer view (see present.js) ─────────────────────────────────
// The smallest presentation that carries the result: a figure, a comparison, a few labelled
// figures, a period, rows, headlines or prose — with the full answer one tap away under "Details".
// Sized by the PANEL (container queries in AgentResult.module.css), never by the window: a narrow
// panel stacks a table into one card per row; nothing scrolls sideways.
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import styles from './AgentResult.module.css'
import { chartTarget } from './present'

function Prose({ text }) {
  return String(text || '').split(/\n{2,}/).map((p, i) => (
    <p key={i} className={styles.prose}>{p.split('\n').map((l, j) => (j ? [<br key={j} />, l] : l))}</p>
  ))
}

function Pairs({ items, variant }) {
  return (
    <dl className={`${styles.pairs} ${variant ? styles[variant] : ''}`}>
      {items.map((it, i) => (
        <div key={i} className={`${styles.pair} ${it.tone === 'up' ? styles.up : it.tone === 'down' ? styles.down : ''}`}>
          <dt>{it.label}</dt>
          <dd>{it.value}{it.note && <span className={styles.pairNote}>{it.note}</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

//: A result's rows show as a PREVIEW (no scroll box inside the transcript); "Show all" opens the rest
//: in place, and the answer's link (e.g. "Open in Screener") carries the full result.
export const ROWS_PREVIEW = 8

/** Rows: a compact table where the panel is wide enough; one stacked card per row where it is not. */
export function Rows({ table, testId = 'agent-result-table', preview = ROWS_PREVIEW, label = 'Results' }) {
  const [all, setAll] = useState(false)
  const cols = table.columns
  const cut = !all && preview && table.rows.length > preview + 2
  const rows = cut ? table.rows.slice(0, preview) : table.rows
  return (
    <div className={`${styles.rows} ${cols.length > 2 ? styles.many : ''}`} data-testid={testId}>
      <table className={styles.table} aria-label={label}>
        <thead><tr>{cols.map(c => <th key={c.key} scope="col">{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map(c => <td key={c.key} data-label={c.label}>{r[c.key] ?? '—'}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {cut && (
        <button type="button" className={styles.more} onClick={() => setAll(true)} data-testid="agent-rows-more">
          Show all {table.rows.length} rows
        </button>
      )}
    </div>
  )
}

function Headlines({ items }) {
  return (
    <ul className={styles.headlines}>
      {items.map((h, i) => <li key={i}><span className={styles.headline}>{h.title}</span>{h.meta && <span className={styles.meta}>{h.meta}</span>}</li>)}
    </ul>
  )
}

// RS-1 research: the three sections the contract names, then the dated sources. Facts first (UCT's own data,
// each sentence naming its source and time); web commentary is labelled as such and never mixed into the facts.
const RESEARCH_SECTIONS = [['facts', "What UCT's data shows"], ['interpretation', 'Interpretation (web commentary, not UCT data)'], ['unknown', 'Not known / not available']]
function Research({ view }) {
  return (
    <div className={styles.research} data-testid="agent-result-research">
      {RESEARCH_SECTIONS.map(([key, label]) => (view[key]?.length > 0 && (
        <section key={key} className={styles.section} data-testid={`agent-research-${key}`}>
          <h4 className={styles.sectionTitle}>{label}</h4>
          <ul className={styles.sectionList}>{view[key].map((s, i) => <li key={i}>{s}</li>)}</ul>
        </section>
      )))}
      {view.cited?.length > 0 && (
        <section className={styles.section} data-testid="agent-research-sources">
          <h4 className={styles.sectionTitle}>Sources</h4>
          <ul className={styles.cited}>
            {view.cited.map((c, i) => (
              <li key={i}>
                <span className={styles.meta}>{c.when}</span>
                {c.url ? <a href={c.url} target="_blank" rel="noreferrer noopener">{c.title}</a> : <span>{c.title}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function OpenLink({ link }) {
  const inRouter = useInRouterContext()
  return inRouter
    ? <Link className={styles.link} to={link.href} data-testid="agent-open-link">{link.label}</Link>
    : <a className={styles.link} href={link.href} data-testid="agent-open-link">{link.label}</a>
}

function Details({ details, sources }) {
  const has = details && (details.text || details.table || details.items?.length || details.headlines?.length || details.facts?.length)
  if (!has && !sources?.length) return null
  return (
    <details className={styles.details} data-testid="agent-result-details">
      <summary>{details?.headlines?.length ? `${details.headlines.length} more headline${details.headlines.length === 1 ? '' : 's'} · details` : 'Details'}</summary>
      <div className={styles.detailsBody}>
        {details?.headlines?.length > 0 && <Headlines items={details.headlines} />}
        {details?.items?.length > 0 && <Pairs items={details.items} variant="dense" />}
        {/* a study's facts past the card's bound, and the criteria lines the server moved here (never dropped) */}
        {details?.facts?.length > 0 && (
          <ul className={styles.sectionList} data-testid="agent-details-facts">{details.facts.map((s, i) => <li key={i}>{s}</li>)}</ul>
        )}
        {details?.text && <Prose text={details.text} />}
        {details?.table && <Rows table={details.table} testId="agent-details-table" label="Details" />}
        {details?.trimmed && <p className={styles.muted}>Some details were too long to keep with this conversation.</p>}
        {sources?.length > 0 && (
          <div className={styles.sources}>
            {sources.map((s, i) => (
              <a key={i} href={s} target="_blank" rel="noreferrer noopener">{(() => { try { return new URL(s).hostname.replace(/^www\./, '') } catch { return 'source' } })()}</a>
            ))}
          </div>
        )}
      </div>
    </details>
  )
}

/** OPEN CHART: shown only when the card carries a valid target AND the panel can open charts. */
function OpenChart({ target, onOpen, disabled }) {
  // "Opening…" while THIS card's click runs (the panel's busy state disables every card's button)
  const [opening, setOpening] = useState(false)
  // The open can outlive the card (the panel closes, the conversation changes, a test tears down): the
  // "Opening…" state is only cleared while the button still exists.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const click = () => {
    setOpening(true)
    Promise.resolve().then(() => onOpen(target)).finally(() => { if (alive.current) setOpening(false) })
  }
  return (
    <button type="button" className={styles.chartAction} onClick={click} disabled={disabled || opening}
      aria-busy={opening || undefined} data-testid="agent-open-chart" aria-label={`Open chart: ${target.label}`}
      title={`Show ${target.label} on a chart`}>
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M4.5 10.5l2.2-2.6 1.9 1.5 2.9-3.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {opening ? 'Opening…' : 'Open chart'}
    </button>
  )
}

// the metric views (one figure, figures side by side, a period): their footer — Details and Open chart —
// sits under a hairline divider; other views (prose, tables, headlines) keep their own layout
const METRIC = new Set(['value', 'comparison', 'metrics', 'range'])

// structured views use the column's width (so their figures sit side by side); a single figure and
// short prose stay as compact as their content
const FULL = new Set(['comparison', 'metrics', 'range', 'table', 'headlines', 'research', 'study'])

// A disclosure: a real button (aria-expanded, aria-controls) over a region that stays in the card while closed (hidden),
// so nothing is dropped and the card's copy handler can still copy it.
function Disclosure({ label, testId, children }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className={styles.disclosure} data-testid={testId}>
      <button type="button" className={styles.disclose} aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}>{label}</button>
      <div id={id} className={styles.disclosed} hidden={!open}>{children}</div>
    </div>
  )
}

// COPY: a selection over the card copies the disclosures' closed content too, in card order (a paragraph, a list item or
// a table row per line; a row's cells tab-separated)
function copyAll(e) {
  const root = e.currentTarget
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  if (!sel || !sel.rangeCount || !e.clipboardData) return
  const range = sel.getRangeAt(0)
  if (!root.querySelector('[hidden]')) return
  const opener = (el) => { const r = el.closest('[hidden]'); return r ? root.querySelector(`[aria-controls="${r.id}"]`) : null }
  const lines = []
  for (const el of root.querySelectorAll('[data-copy], p, li, tr')) {
    const btn = opener(el)
    if (!(btn ? range.intersectsNode(btn) : range.intersectsNode(el))) continue
    lines.push(el.tagName === 'TR' ? [...el.children].map(c => c.textContent.trim()).join('\t') : el.textContent.trim())
  }
  if (!lines.length) return
  e.clipboardData.setData('text/plain', lines.join('\n'))
  e.preventDefault()
}

// A UCT study (2026-12-03; COMPACT 2026-12-05): the takeaway's first line and the summary table, then the window, every
// proxy and the caveats, all visible. Under two disclosures, nothing dropped: "What this means" (the rest of the takeaway
// and the interpretation) and "How this was measured" (alignment rules, similarity criteria: facts from methodFrom). A
// study without a takeaway (an older stored view, too few thrusts) shows its interpretation as before.
function Study({ view }) {
  const take = view.takeaway || []
  const interp = view.interpretation?.length > 0 && (
    <section className={styles.section} data-testid="agent-study-interpretation">
      {view.interpretation.map((s, i) => <p key={i} className={styles.prose}>{s}</p>)}
    </section>
  )
  const facts = view.facts || []
  const cut = Number.isInteger(view.methodFrom) && view.methodFrom >= 0 && view.methodFrom < facts.length ? view.methodFrom : facts.length
  return (
    <div className={styles.research} data-testid="agent-result-study" onCopy={copyAll}>
      {view.title && <div className={styles.title} data-copy="">{view.title}</div>}
      {take.length > 0 && (
        <section className={styles.section} data-testid="agent-study-takeaway">
          <p className={styles.prose}>{take[0]}</p>
        </section>
      )}
      {take.length === 0 && interp}
      {view.summary && <Rows table={view.summary} testId="agent-study-summary" preview={12} label="Summary" />}
      {take.length > 0 && (take.length > 1 || interp) && (
        <Disclosure label="What this means" testId="agent-study-meaning">
          {take.length > 1 && <section className={styles.section}>{take.slice(1).map((s, i) => <p key={i} className={styles.prose}>{s}</p>)}</section>}
          {interp}
        </Disclosure>
      )}
      {cut > 0 && (
        <ul className={styles.sectionList} data-testid="agent-study-facts">{facts.slice(0, cut).map((s, i) => <li key={i}>{s}</li>)}</ul>
      )}
      {view.caveats?.length > 0 && (
        <ul className={`${styles.sectionList} ${styles.muted}`} data-testid="agent-study-caveats">{view.caveats.map((s, i) => <li key={i}>{s}</li>)}</ul>
      )}
      {cut < facts.length && (
        <Disclosure label="How this was measured" testId="agent-study-method">
          <ul className={styles.sectionList}>{facts.slice(cut).map((s, i) => <li key={i}>{s}</li>)}</ul>
        </Disclosure>
      )}
    </div>
  )
}

export default function AgentResult({ view, onOpenChart = null, busy = false }) {
  const body = (() => {
    switch (view.kind) {
      case 'value':
        return (
          <div className={styles.value} data-testid="agent-result-value">
            {view.label && <div className={styles.label}>{view.label}</div>}
            <div className={styles.figure}>{view.value}</div>
            {view.note && <div className={styles.note}>{view.note}</div>}
          </div>
        )
      case 'comparison':
        return <>{view.title && <div className={styles.title}>{view.title}</div>}<Pairs items={view.items} variant="compare" />{view.note && <div className={styles.note}>{view.note}</div>}</>
      case 'metrics':
      case 'range':
        return <>{view.title && <div className={styles.title}>{view.title}</div>}<Pairs items={view.items} />{view.note && <div className={styles.note}>{view.note}</div>}</>
      case 'table':
        return <>{view.text && <Prose text={view.text} />}{view.table && <Rows table={view.table} />}</>
      case 'headlines':
        return (
          <>
            {view.title && <div className={styles.title}>{view.title}</div>}
            <Headlines items={view.headlines} />
          </>
        )
      case 'study':
        return <Study view={view} />
      case 'research':
        return (
          <>
            {view.title && <div className={styles.title}>{view.title}</div>}
            <Research view={view} />
            {view.note && <div className={styles.note}>{view.note}</div>}
          </>
        )
      default:
        return <Prose text={view.text} />
    }
  })()
  const extraText = view.text && !['text', 'error', 'table'].includes(view.kind)
  return (
    <div className={`${styles.result} ${view.kind === 'error' ? styles.error : ''} ${FULL.has(view.kind) ? styles.full : ''}`} data-testid="agent-result" data-kind={view.kind}>
      {body}
      {extraText && <Prose text={view.text} />}
      {view.source && <div className={styles.source}>{view.source}</div>}
      {view.trimmed && <p className={styles.muted}>Showing the first rows that were kept with this conversation.</p>}
      {(() => {
        const target = onOpenChart && view.kind !== 'error' ? chartTarget(view.chart) : null
        const details = <Details details={view.details} sources={view.sources} />
        const hasDetails = !!(view.details && (view.details.text || view.details.table || view.details.items?.length || view.details.headlines?.length || view.details.facts?.length)) || view.sources?.length > 0
        if (!target && !(METRIC.has(view.kind) && hasDetails)) return details
        return (
          <div className={styles.foot} data-testid="agent-result-foot">
            {hasDetails ? details : <span />}
            {target && <OpenChart target={target} onOpen={onOpenChart} disabled={busy} />}
          </div>
        )
      })()}
      {view.link && <OpenLink link={view.link} />}
    </div>
  )
}

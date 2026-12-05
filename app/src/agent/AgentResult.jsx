// ── One renderer for every Agent answer view (see present.js) ─────────────────────────────────
// The smallest presentation that carries the result: a figure, a comparison, a few labelled
// figures, a period, rows, headlines or prose — with the full answer one tap away under "Details".
// Sized by the PANEL (container queries in AgentResult.module.css), never by the window. A table's figures,
// tickers and headings keep ONE line each; a wide table scrolls sideways in its own box with its first column
// pinned (Rows); the panel itself never scrolls sideways.
import { useEffect, useRef, useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import styles from './AgentResult.module.css'
import { chartTarget } from './present'
import SidewaysScroll from '../components/research/fmpDepth/SidewaysScroll'

// ⭐ A FIGURE NEVER BREAKS ACROSS LINES IN PROSE EITHER (real-UI check 2026-12-05: "Oct 23," / "2026" at 320-560px): a
// date ("Mar 9, 2020", "Mar 2020", "2026-11-24"), a sample size ("n = 1,234") and a figure with its unit ("+1.11 pp",
// "20 sessions") each holds together: the spaces INSIDE such a phrase render as U+00A0 (no-break space) and nothing
// else changes. No wrapping element (AUDIT-1 ruling 2026-12-05, option A): a span split the text node, so a getByText
// reader of an answer line ("NVDA next reports on 2026-11-19…") lost its match. A space-free phrase (an ISO date)
// already holds together (no break between a hyphen and a digit) and stays as it is. RENDER ONLY: the view, the
// transcript, the server and the ledger keep plain spaces, and a member's copy of an answer gets plain spaces back
// (plainCopy, below).
const MON = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
const NBSP = '\u00A0'
const KEEP = new RegExp([
  `\\b${MON} \\d{1,2}, \\d{4}\\b`, `\\b${MON} \\d{4}\\b`, '\\b\\d{4}-\\d{2}-\\d{2}\\b', '\\bn = [\\d,]+',
  '[-+−]?\\d[\\d,]*(?:\\.\\d+)? (?:pp|sessions?|days?|weeks?|months?|years?)\\b',
].join('|'), 'g')
export function unbroken(s) {
  if (typeof s !== 'string' || !s) return s
  return s.replace(KEEP, m => m.replace(/ /g, NBSP))
}
// The copy path: a selection inside an answer is copied with plain spaces (text and HTML), so a pasted date or figure
// never carries a U+00A0 into a journal note, a message or a spreadsheet. Left to the browser when nothing needs it.
function plainCopy(e) {
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
  const text = sel ? sel.toString() : ''
  if (!text.includes(NBSP) || !e.clipboardData) return
  e.clipboardData.setData('text/plain', text.replace(/\u00A0/g, ' '))
  const box = document.createElement('div')
  for (let i = 0; i < sel.rangeCount; i++) box.appendChild(sel.getRangeAt(i).cloneContents())
  e.clipboardData.setData('text/html', box.innerHTML.replace(/&nbsp;|\u00A0/g, ' '))
  e.preventDefault()
}

function Prose({ text }) {
  return String(text || '').split(/\n{2,}/).map((p, i) => (
    <p key={i} className={styles.prose}>{p.split('\n').map((l, j) => (j ? [<br key={j} />, unbroken(l)] : unbroken(l)))}</p>
  ))
}

function Pairs({ items, variant }) {
  return (
    <dl className={`${styles.pairs} ${variant ? styles[variant] : ''}`}>
      {items.map((it, i) => (
        <div key={i} className={`${styles.pair} ${it.tone === 'up' ? styles.up : it.tone === 'down' ? styles.down : ''}`}>
          {/* (a comparison tile may end its label / note in an ellipsis: the full words stay on hover) */}
          <dt title={it.label}>{it.label}</dt>
          <dd>{it.value}{it.note && <span className={styles.pairNote} title={it.note}>{it.note}</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

//: A result's rows show as a PREVIEW (no scroll box inside the transcript); "Show all" opens the rest
//: in place, and the answer's link (e.g. "Open in Screener") carries the full result.
export const ROWS_PREVIEW = 8

//: A table shows this many columns at first; the rest are one tap away ("+N columns"), never dropped (present.js COLS_HELD).
export const COLS_SHOWN = 8

// A column's cells, read from the values the capability formatted (never re-formatted here):
//   num   every value is a figure ("$1.23B", "-4.56%", "12.3M", "1.85x", "+0.40 pp") → right-aligned, one line;
//   text  free words (a measure, a metric's name: over 16 characters with a space) → may wrap, at word boundaries only;
//   else  a ticker, a date, a short word → one line.
const FIGURE = /^[-+−]?\$?[-+−]?\d[\d,]*(\.\d+)?\s?(%|[KMBT]|x|pp)?$/
const kindOf = (rows, key) => {
  let figures = 0
  let other = 0
  let text = false
  for (const r of rows) {
    const s = r[key] == null ? '' : String(r[key]).trim()
    if (!s || s === '—') continue
    if (FIGURE.test(s)) figures++
    else { other++; if (s.length > 16 && /\s/.test(s)) text = true }
  }
  return text ? 'text' : figures && !other ? 'num' : ''
}

/**
 * Rows: a compact table whose figures, tickers and headings keep ONE line each. A table wider than the card scrolls
 * sideways INSIDE ITS OWN BOX (SidewaysScroll: a named, keyboard-reachable region only while it is wider), with the
 * first, identifying column pinned (owner 2026-12-05: "horizontal scrolling within individual wide tables, with the
 * ticker or primary identifying column pinned … The entire Agent panel itself should not scroll horizontally"). The
 * panel, the transcript and the card never scroll sideways. Below the panel's true minimum (a container narrower than
 * a 320px panel gives) the table stacks into one card per row instead (CSS).
 */
export function Rows({ table, testId = 'agent-result-table', preview = ROWS_PREVIEW, label = 'Results' }) {
  const [all, setAll] = useState(false)
  const [allCols, setAllCols] = useState(false)
  const moreCols = table.columns.length - COLS_SHOWN
  const cols = allCols || moreCols <= 0 ? table.columns : table.columns.slice(0, COLS_SHOWN)
  const cut = !all && preview && table.rows.length > preview + 2
  const rows = cut ? table.rows.slice(0, preview) : table.rows
  const kinds = Object.fromEntries(cols.map(c => [c.key, kindOf(rows, c.key)]))
  return (
    <div className={`${styles.rows} ${cols.length > 2 ? styles.many : ''}`} data-testid={testId}>
      <SidewaysScroll label={label} className={styles.scroll}>
        <table className={styles.table} aria-label={label}>
          <thead><tr>{cols.map(c => <th key={c.key} scope="col" title={c.label} className={kinds[c.key] === 'num' ? styles.num : undefined}>{c.label}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{cols.map((c, j) => {
                // a free-text FIRST column (the pinned one) may be clamped in a narrow panel: its full text is the title
                const clamp = j === 0 && kinds[c.key] === 'text' && typeof r[c.key] === 'string'
                return (
                  <td key={c.key} data-label={c.label} className={kinds[c.key] ? styles[kinds[c.key]] : undefined} title={clamp ? r[c.key] : undefined}>
                    {clamp ? <span className={styles.clamp}>{r[c.key]}</span> : (r[c.key] ?? '—')}
                  </td>
                )
              })}</tr>
            ))}
          </tbody>
        </table>
      </SidewaysScroll>
      {moreCols > 0 && !allCols && (
        <button type="button" className={styles.more} onClick={() => setAllCols(true)} data-testid="agent-cols-more">
          +{moreCols} column{moreCols === 1 ? '' : 's'}
        </button>
      )}
      {cut && (
        <button type="button" className={styles.more} onClick={() => setAll(true)} data-testid="agent-rows-more">
          Show all {table.rows.length} rows
        </button>
      )}
      {table.omitted > 0 && (
        <p className={`${styles.muted} ${styles.omitted}`} data-testid="agent-cols-omitted">
          {table.omitted} more column{table.omitted === 1 ? ' is' : 's are'} not shown here; the full result has {table.omitted === 1 ? 'it' : 'them'}.
        </p>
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
          <ul className={styles.sectionList}>{view[key].map((s, i) => <li key={i}>{unbroken(s)}</li>)}</ul>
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
  const has = details && (details.text || details.table || details.items?.length || details.headlines?.length || details.facts?.length || details.clipped?.length)
  if (!has && !sources?.length) return null
  return (
    <details className={styles.details} data-testid="agent-result-details">
      <summary>{details?.headlines?.length ? `${details.headlines.length} more headline${details.headlines.length === 1 ? '' : 's'} · details` : 'Details'}</summary>
      <div className={styles.detailsBody}>
        {details?.headlines?.length > 0 && <Headlines items={details.headlines} />}
        {details?.items?.length > 0 && <Pairs items={details.items} variant="dense" />}
        {/* a study's facts past the card's bound, and the criteria lines the server moved here (never dropped) */}
        {details?.facts?.length > 0 && (
          <ul className={styles.sectionList} data-testid="agent-details-facts">{details.facts.map((s, i) => <li key={i}>{unbroken(s)}</li>)}</ul>
        )}
        {details?.text && <Prose text={details.text} />}
        {details?.table && <Rows table={details.table} testId="agent-details-table" label="Details" />}
        {/* every line the card shortened ("…"), in full (present.js clip) */}
        {details?.clipped?.length > 0 && (
          <section className={styles.section} data-testid="agent-details-clipped">
            <h4 className={styles.sectionTitle}>In full</h4>
            <ul className={styles.sectionList}>{details.clipped.map((s, i) => <li key={i}>{unbroken(s)}</li>)}</ul>
          </section>
        )}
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

// A UCT study (2026-12-03): the answer first (the interpretation of the computed summary), the summary table, then the
// window, proxies and caveats. Everything here is visible; the full table and the methodology sit under Details.
function Study({ view }) {
  return (
    <div className={styles.research} data-testid="agent-result-study">
      {view.title && <div className={styles.title}>{view.title}</div>}
      {view.interpretation?.length > 0 && (
        <section className={styles.section} data-testid="agent-study-interpretation">
          {view.interpretation.map((s, i) => <p key={i} className={styles.prose}>{unbroken(s)}</p>)}
        </section>
      )}
      {view.summary && <Rows table={view.summary} testId="agent-study-summary" preview={12} label="Summary" />}
      {view.facts?.length > 0 && (
        <ul className={styles.sectionList} data-testid="agent-study-facts">{view.facts.map((s, i) => <li key={i}>{unbroken(s)}</li>)}</ul>
      )}
      {view.caveats?.length > 0 && (
        <ul className={`${styles.sectionList} ${styles.muted}`} data-testid="agent-study-caveats">{view.caveats.map((s, i) => <li key={i}>{unbroken(s)}</li>)}</ul>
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
    <div className={`${styles.result} ${view.kind === 'error' ? styles.error : ''} ${FULL.has(view.kind) ? styles.full : ''}`} data-testid="agent-result" data-kind={view.kind} onCopy={plainCopy}>
      {body}
      {extraText && <Prose text={view.text} />}
      {view.source && <div className={styles.source}>{view.source}</div>}
      {view.trimmed && <p className={styles.muted}>Showing the first rows that were kept with this conversation.</p>}
      {(() => {
        const target = onOpenChart && view.kind !== 'error' ? chartTarget(view.chart) : null
        const details = <Details details={view.details} sources={view.sources} />
        const hasDetails = !!(view.details && (view.details.text || view.details.table || view.details.items?.length || view.details.headlines?.length || view.details.facts?.length || view.details.clipped?.length)) || view.sources?.length > 0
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

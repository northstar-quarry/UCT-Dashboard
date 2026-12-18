/**
 * DockEarnings — the Earnings tab of the Company Intelligence panel.
 *
 * A TRUE financial table, and the sibling of Financials rather than a separate
 * mini-app: one persistent header, one grid geometry shared by the header and
 * every row, one row per period.
 *
 *   Quarter   EPS   YoY   Sales   YoY  | Reaction
 *             +7.6% · $2.49 est.   (under every result: its surprise, then the estimate)
 *
 * Reaction is always in the document; the container query shows it from 470px, so widening the
 * dock never re-renders. The surprise and the estimate ride UNDER each result at every width
 * (owner, 2026-12-12: "we like to see estimates and surprises for each earnings"): as columns they
 * appeared only past 680px, so a phone and most docked panels showed neither.
 *
 * WHY A TABLE (what the previous version got wrong)
 * Each quarter used to be a small stacked block that re-emitted its own EPS and
 * REV labels inside a private grid. Those two tokens appeared 24 times down a
 * 12-quarter list, carrying no information after the first pair — and because
 * the grid's column count was chosen per row, from the panel width AND from
 * whether the row was an estimate, forward rows dropped three children into a
 * five-column grid and did not line up with the reported ones at all. Column
 * geometry now lives in ONE CSS custom property (`--et-cols`) that the header
 * and every row consume, so that class of misalignment is structurally
 * impossible rather than merely fixed.
 *
 * The latest result is the first row and history reads down from it; what is expected
 * follows under its own head. Estimates are IMPORTANT, not disabled: same geometry,
 * distinguished by the head and a restrained EST mark.
 *
 * RESPONSIVE without React width state: both period forms are rendered and the
 * container query picks one, so nothing re-renders on a drag frame.
 *
 * DATA — one normalized model, ungated (see api/services/earnings_intel.py):
 *   /api/earnings-intel/{sym}     quarters · estimates · annual · summary
 *   /api/filings/{sym}/primary    documents, lazily, only on row expansion
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import useEarningsIntel from '../../../hooks/useEarningsIntel'
import {
  barsModel, buildRows, headline, hiddenCount, qualityFacts, expansionModel, shortLabel, tableExport, reportViewEnd,
  EXTRA_COLUMNS, chosenColumns, extraTracks, halfYearNote, periodWord, reactionNamed, GOLD_THRESHOLD,
  fmtEps, fmtSales } from './earningsRows'
import Spark from './Spark'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import EarningsReaction from './EarningsReaction'
import styles from './dockPanels.module.css'
import { sectionFetcher } from '../../../components/research/sections/sectionFetch'

// TERM-033: a failed read THROWS (sectionFetcher). It used to resolve to `null`, which the
// table rendered as "No earnings history is available for {sym}": the NVDA-shaped lie, a
// claim about the company made out of a 502. The earnings read now has its own error state
// with a Retry. The filing links in a row's expansion are an optional enrichment: on a
// failure they are simply absent (no claim that none exist). A 402 stays an absent answer.
const jsonFetcher = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

const MODES = [
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'annual', label: 'Annual' },
]
const GROWTHS = [
  { value: 'yoy', label: 'YoY' },
  { value: 'qoq', label: 'QoQ' },
]
// A company that reports every six months (RIO): its periods are halves, and the menus say so.
const HALF_MODES = [{ value: 'quarterly', label: 'Half-yearly' }, MODES[1]]
const HALF_GROWTHS = [GROWTHS[0], { value: 'qoq', label: 'HoH' }]
const DEFAULT_LIMIT = 8      // two years of quarters — the trend read
const DEEP_LIMIT = 40        // as far as the record reaches

const TONE = { gold: styles.etGold, up: styles.pos, down: styles.neg, none: styles.muted }

// ── cells ───────────────────────────────────────────────────────────────────
function Growth({ cell, projected }) {
  if (!cell) return <span className={`${styles.etGrowth} ${styles.etEmpty}`}>—</span>
  return (
    <span
      className={`${styles.etGrowth} ${TONE[cell.tone] || ''}${cell.semantic ? ' ' + styles.etSemantic : ''}${cell.strong ? ' ' + styles.etStrong : ''}`}
      title={projected
        ? 'Compares one consensus estimate with another — there is no reported figure underneath this growth rate.'
        : undefined}
    >
      {cell.text}
    </span>
  )
}

/** A figure in one of the wider columns. `at` is the class that decides the width it appears from. */
/** Under a result: how far it beat or missed, then what was expected. Wraps to two lines when narrow. */
function Expected({ surprise, est }) {
  if (!surprise && !est) return null
  return (
    <span className={styles.etSub}>
      {surprise && <span className={TONE[surprise.tone] || ''}>{surprise.text}</span>}
      {est && <span className={styles.etSubEst}>{est} est.</span>}
    </span>
  )
}

function Move({ cell, at }) {
  return (
    <span className={`${styles.etGrowth} ${styles.etMove} ${at} ${cell ? TONE[cell.tone] || '' : styles.etEmpty}`}>
      {cell ? cell.text : '—'}
    </span>
  )
}

// ── the column chooser ──────────────────────────────────────────────────────
const COLUMNS_KEY = 'uct.earnings.columns'

function readColumns() {
  try { return JSON.parse(localStorage.getItem(COLUMNS_KEY) || '[]') } catch { return [] }
}

/** "Columns": a checklist of the optional columns. Kept on this device, for every symbol. */
function ColumnsMenu({ chosen, onChange }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  const on = new Set(chosen.map(c => c.key))
  return (
    // Escape is the menu's own key (focus is on its button or a box), not a page-wide listener.
    <span className={styles.etCols} ref={box}
      onKeyDown={(e) => { if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }}>
      <button type="button" className={styles.etExportBtn} aria-expanded={open} aria-haspopup="true"
        onClick={() => setOpen(o => !o)}>
        {chosen.length ? `Columns (${chosen.length})` : 'Columns'}
      </button>
      {open && (
        <div className={styles.etColsList} role="group" aria-label="Optional columns">
          {EXTRA_COLUMNS.map(c => (
            <label key={c.key} className={styles.etColsItem} title={c.title}>
              <input type="checkbox" checked={on.has(c.key)}
                onChange={() => onChange(on.has(c.key) ? [...on].filter(k => k !== c.key) : [...on, c.key])} />
              {c.name}
            </label>
          ))}
        </div>
      )}
    </span>
  )
}

function Extra({ cell }) {
  return (
    <span className={`${styles.etGrowth} ${styles.etMove} ${cell ? TONE[cell.tone] || '' : styles.etEmpty}`}>
      {cell ? cell.text : '—'}
    </span>
  )
}

function Row({ row, open, onToggle, sym, annual, onGoToDate, extras = [] }) {
  const expandable = row.expandable
  return (
    <>
      <div
        className={`${styles.etRow}${row.estimate ? ' ' + styles.etRowEst : ''}`
          + `${open ? ' ' + styles.etRowOpen : ''}${expandable ? '' : ' ' + styles.etRowStatic}`
          + (row.accelerating ? ' ' + styles.etAccel : '')}
        onClick={expandable ? onToggle : undefined}
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        onKeyDown={expandable ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() }
        } : undefined}
      >
        <span className={styles.etPeriod}
          title={row.accelerating ? 'EPS growth has sped up two quarters in a row.' : undefined}>
          {/* Both forms ship; the container query shows one. Dropping the
              century ("FY26 Q3") is what buys the five columns their room
              below 340px, and it costs no JS width measurement. */}
          <span className={styles.etPeriodFull}>{row.label}</span>
          <span className={styles.etPeriodShort}>{shortLabel(row.label)}</span>
          {row.estimate && <span className={styles.etEst}>EST</span>}
          {row.preliminary && <span className={styles.etNew}
            title={row.preliminarySource === 'sec'
              ? 'From the company\'s release filed with the SEC. The verified figures replace it as they arrive.'
              : 'From the newswire, moments after the release. The verified figures replace it as they arrive.'}>NEW</span>}
          {row.reportedOn && !row.preliminary && <span className={styles.etOn}>{row.reportedOn}</span>}
        </span>
        <span className={`${styles.etVal}${row.epsNegative ? ' ' + styles.neg : ''}`}>
          {row.eps}<Expected surprise={row.epsSurprise} est={row.epsEst} />
        </span>
        <Growth cell={row.epsGrowth} projected={row.projectedGrowth} />
        <span className={styles.etVal} title={row.salesFlag || undefined}>
          {row.sales}{row.salesFlag && <span className={styles.etFlag} aria-label={row.salesFlag}>*</span>}
          <Expected surprise={row.salesSurprise} est={row.salesEst} />
        </span>
        <Growth cell={row.salesGrowth} projected={row.projectedGrowth} />
        {!annual && (row.estimate ? <span className={styles.etMid} /> : <Move cell={row.reaction} at={styles.etMid} />)}
        {extras.map(c => <Extra key={c.key} cell={c.cell(row)} />)}
      </div>
      {open && <Detail q={row.source} ccy={row.ccy} sym={sym} onGoToDate={annual ? null : onGoToDate} />}
    </>
  )
}

// ── row expansion ───────────────────────────────────────────────────────────
function Detail({ q, ccy, sym, onGoToDate }) {
  const model = useMemo(() => expansionModel(q, ccy), [q, ccy])
  // Filings are fetched only when a row is actually opened, so the vast majority
  // of Earnings views cost nothing extra.
  // ...and only for a result: no document exists yet for an estimate, and a whole year is several.
  // With the quarter's end, the 10-Q or annual report is THIS quarter's (the route matches its period).
  const period = String(q?.period_end || '').slice(0, 10)
  const { data: docs } = useSWR(sym && q?.reported === true
    ? `/api/filings/${encodeURIComponent(sym)}/primary${period.length === 10 ? `?period=${period}` : ''}` : null,
    jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 6 * 3600000 })
  if (!model) return null
  const filings = (docs?.filings || []).filter(f => f.direct !== false)
  const release = filings.find(f => (f.form || '').startsWith('8-K'))
  const others = filings.filter(f => f !== release)
  // This quarter's own results release, found by its report date (earnings_press.py).
  const own = typeof q?.press_release_url === 'string' && q.press_release_url.startsWith('https://www.sec.gov/')
    ? q.press_release_url : null

  return (
    <div className={styles.etDetail}>
      {model.groups.map(g => (
        <div key={g.key} className={styles.etCompare}>
          <span className={styles.etCompareTitle}>{g.title}</span>
          <div className={styles.etCompareBody}>
            {g.actual && (
              <span className={styles.etCompareCell}>
                <span className={styles.etCompareK}>Actual</span>
                <span className={styles.etCompareV}>{g.actual}</span>
              </span>
            )}
            {g.estimate && (
              <span className={styles.etCompareCell}>
                <span className={styles.etCompareK}>Estimate</span>
                <span className={styles.etCompareV}>{g.estimate}</span>
              </span>
            )}
            {g.range && (
              <span className={styles.etCompareCell}>
                <span className={styles.etCompareK}>Range</span>
                <span className={styles.etCompareV}>{g.range}</span>
              </span>
            )}
            {g.analysts && (
              <span className={styles.etCompareCell}>
                <span className={styles.etCompareK}>Analysts</span>
                <span className={styles.etCompareV}>{g.analysts}</span>
              </span>
            )}
            {g.surprise && (
              <span className={`${styles.etSurprise} ${TONE[g.surprise.tone] || ''}`}>
                {g.surprise.text}
              </span>
            )}
          </div>
        </div>
      ))}

      {model.facts.length > 0 && (
        <div className={styles.etFacts}>
          {model.facts.map(f => (
            <span key={f.k} className={styles.etFact}>
              <span className={styles.etFactK}>{f.k}</span>
              <span className={styles.etFactV}>{f.v}</span>
            </span>
          ))}
        </div>
      )}

      {model.notes.map((n, i) => <p key={i} className={styles.etNote}>{n}</p>)}

      {onGoToDate && q?.reported === true && reportViewEnd(q.report_date) != null && (
        <button type="button" className={`${styles.etPrimaryDoc} ${styles.etGoChart}`}
          onClick={() => onGoToDate(reportViewEnd(q.report_date))}>
          Show this report on the chart
        </button>
      )}
      {own && (
        <a className={styles.etPrimaryDoc} href={own} target="_blank" rel="noreferrer">
          Open this quarter&apos;s press release →
        </a>
      )}
      {filings.length > 0 && (
        <>
          {release && !own && (
            <a className={styles.etPrimaryDoc} href={release.url} target="_blank" rel="noreferrer">
              Open earnings report →
            </a>
          )}
          <div className={styles.finDocs}>
            {others.map(f => (
              <a key={f.form} className={styles.finDoc} href={f.url} target="_blank" rel="noreferrer" title={f.blurb}>
                <span className={styles.finDocForm}>{f.form}</span>
                <span className={styles.finDocLabel}>{f.label}</span>
                <span className={styles.finDocDate}>{f.filed || ''}</span>
              </a>
            ))}
          </div>
          {/* Honest about what each link is: a 10-Q or annual report the route matched to this
              quarter's period says so; anything else is the company's latest of its kind. */}
          <p className={styles.etNote}>{filingsNote(others)}</p>
        </>
      )}
    </div>
  )
}

/* Eight results and two estimates at a glance. The gold bar is the latest result. */
function Bars({ title, bars }) {
  if (!bars) return null
  return (
    <div className={styles.etBarsBox}>
      <span className={styles.etBarsTitle}>{title}</span>
      <div className={styles.etBars} role="img"
        aria-label={`${title}: ${bars.map(b => b.label).join(', ')}`}>
        {bars.map(b => (
          <span key={b.label} title={b.label} style={{ height: `${Math.abs(b.h) * 100}%` }}
            className={b.estimate ? styles.etBarEst : b.h < 0 ? styles.etBarLoss : b.latest ? styles.etBarNow : undefined} />
        ))}
      </div>
    </div>
  )
}

/* A section head, optionally with a caveat beneath (estimate-over-estimate growth). */
function SectionHead({ row }) {
  return (
    <div className={styles.etSection}>
      <span className={styles.etSectionTitle}>{row.title}</span>
      {row.note && <span className={styles.etSectionNote}>{row.note}</span>}
    </div>
  )
}

/* Earnings Quality — a label/value list, not a card grid. Two columns where
   there is room, one where there is not; the container query does the switch. */
/** What the filings under an opened quarter are, in words. */
export function filingsNote(list) {
  const mine = list.filter(f => f.matched)
  const latest = list.filter(f => !f.matched)
  if (!mine.length) return 'No quarterly or annual report filed for this quarter was found: these are the company\'s latest of each type.'
  if (!latest.length) return 'Filed for this quarter.'
  return `${mine.map(f => f.form).join(' and ')} filed for this quarter; the ${latest.map(f => f.label.toLowerCase()).join(' and ')} is the company's latest.`
}

/** What the release proves, in words: sales against the estimate, and GAAP EPS (the release's
 *  income statement prints GAAP; the table's EPS column is the adjusted figure analysts forecast). */
export function filedFigures(filed) {
  const out = []
  if (filed?.revenue_actual != null) {
    const est = filed.revenue_estimate
    out.push({ k: `${filed.quarter?.label ? filed.quarter.label + ' ' : ''}sales`, v: fmtSales(filed.revenue_actual),
      after: est ? `vs ${fmtSales(est)} est.` : '' })
  }
  if (filed?.eps_gaap != null) out.push({ k: 'GAAP EPS', v: fmtEps(filed.eps_gaap) })
  return out
}

/** "4:36 PM ET" for a filing's acceptance (epoch seconds), on that day if it was not today. */
export function filedClock(at, now = Date.now()) {
  const opts = { timeZone: 'America/New_York' }
  const d = new Date(at * 1000)
  const time = d.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit' })
  const day = (x) => x.toLocaleDateString('en-US', { ...opts, month: 'short', day: 'numeric' })
  return day(d) === day(new Date(now)) ? `${time} ET` : `${time} ET ${day(d)}`
}

function Quality({ facts }) {
  if (!facts.length) return null
  return (
    <>
      {/* Same head component as the table's sections — a bare text child would
          miss .etSectionTitle and render at body size, which is exactly what it
          did until this was caught on screen. */}
      <SectionHead row={{ title: 'Earnings quality' }} />
      <div className={styles.etQuality}>
        {facts.map(f => (
          <div key={f.key} className={styles.etQRow} title={f.hint || undefined}>
            <span className={styles.etQKey}>{f.label}</span>
            {f.series && (
              <span className={styles.etQSpark}>
                <Spark series={f.series} width={38} height={13} />
              </span>
            )}
            <span className={`${styles.etQVal} ${TONE[f.tone] || ''}`}>
              {f.value}
              {f.arrow && <span className={styles.etQArrow}>{f.arrow}</span>}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

// ── panel ───────────────────────────────────────────────────────────────────
export default function DockEarnings({ sym, onGoToDate = null }) {
  const [mode, setMode] = useState('quarterly')
  const [growth, setGrowth] = useState('yoy')
  const [limit, setLimit] = useState(DEFAULT_LIMIT)
  const [openKey, setOpenKey] = useState(null)
  const [methodOpen, setMethodOpen] = useState(false)
  const [copied, setCopied] = useState(null)
  const [columnKeys, setColumnKeys] = useState(readColumns)
  const pickColumns = useCallback((keys) => {
    setColumnKeys(keys)
    try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(keys)) } catch { /* a full or blocked store keeps the choice for this view */ }
  }, [])
  const bodyRef = useRef(null)
  const moreRef = useRef(null)

  // Held on this device (lib/earningsPack.js): the table is in the same render as the symbol.
  const { data: intel, isLoading, error: intelError, mutate: retryIntel } = useEarningsIntel(
    sym, { fetcher: jsonFetcher })

  // A symbol change arrives from OUTSIDE this component (the chart), so it has
  // no handler to hang the reset on — the legitimate effect case.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenKey(null); setLimit(DEFAULT_LIMIT); setMethodOpen(false); setCopied(null)
  }, [sym])

  // Every period on record, not only the rows on screen.
  const copyTable = useCallback(() => {
    const { tsv } = tableExport(intel, mode, growth)
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(tsv))
      .then(() => setCopied('ok'), () => setCopied('fail'))
  }, [intel, mode, growth])
  const downloadCsv = useCallback(() => {
    const { csv } = tableExport(intel, mode, growth)
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${sym}-earnings-${mode}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }, [intel, mode, growth, sym])

  const selectMode = useCallback((key) => {
    setMode(key)
    setCopied(null)
    setOpenKey(null)
    setLimit(DEFAULT_LIMIT)
  }, [])

  const annual = mode === 'annual'
  const extras = useMemo(() => (annual ? [] : chosenColumns(columnKeys)), [annual, columnKeys])
  const extraGrid = extraTracks(extras)
  const rows = useMemo(() => buildRows(intel, mode, limit, growth), [intel, mode, limit, growth])
  const facts = useMemo(() => headline(intel), [intel])
  const halfNote = useMemo(() => halfYearNote(intel), [intel])
  // What the two marks on screen mean, said in words: a hover tip never reaches a phone.
  const marks = useMemo(() => {
    const shown = rows.filter(r => r.kind === 'row')
    return {
      gold: shown.some(r => r.epsGrowth?.tone === 'gold' || r.salesGrowth?.tone === 'gold'),
      faster: shown.some(r => r.accelerating),
      expected: shown.some(r => r.epsEst || r.salesEst || r.epsSurprise || r.salesSurprise),
    }
  }, [rows])
  const bars = useMemo(() => [barsModel(intel, 'eps'), barsModel(intel, 'sales')], [intel])
  // Every fact in Earnings Quality is derived from QUARTERS — an acceleration
  // run, a beat rate, a margin against the year-ago quarter. Rendering
  // "2 quarters" under a table of fiscal years asks the reader to change unit
  // mid-page, so the block belongs to the quarterly view only.
  const quality = useMemo(
    () => (mode === 'quarterly' ? qualityFacts(intel) : []), [intel, mode])
  const hidden = hiddenCount(intel, mode, limit)
  const expanded = limit > DEFAULT_LIMIT

  /* Deeper history is a TOGGLE, not a one-way door. Collapsing also has to tidy
     up after itself: a quarter opened among the extra four would otherwise stay
     open invisibly, and four rows vanishing under the reader's scroll position
     is a jump we can simply cancel out. */
  const toggleHistory = useCallback(() => {
    const body = bodyRef.current
    const before = moreRef.current && body
      ? moreRef.current.getBoundingClientRect().top - body.getBoundingClientRect().top
      : null
    setLimit(prev => {
      const next = prev > DEFAULT_LIMIT ? DEFAULT_LIMIT : DEEP_LIMIT
      if (next < prev) {
        const kept = new Set(buildRows(intel, mode, next)
          .filter(r => r.kind === 'row').map(r => r.key))
        setOpenKey(k => (k && kept.has(k) ? k : null))
      }
      return next
    })
    if (before != null) {
      requestAnimationFrame(() => {
        const after = moreRef.current && bodyRef.current
          ? moreRef.current.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top
          : null
        if (after != null) bodyRef.current.scrollTop += after - before
      })
    }
  }, [intel, mode])
  const meta = intel?.meta || {}
  const cal = meta.fiscal_calendar || {}

  if (!sym) return <div className={styles.emptyState}>No symbol.</div>

  // A failed read with no earlier answer. SWR keeps a good answer through a failed refresh.
  const failed = Boolean(intelError) && !intel
  const empty = !isLoading && !failed && rows.length === 0
  // A fund or an index: the server says so in words. No table to fill, so none is drawn.
  if (intel?.not_applicable && rows.length === 0) {
    return (
      <div className={styles.earn}>
        <div className={styles.emptyState} data-testid="earnings-not-applicable">
          {intel.reason || `${sym} does not report company earnings.`}
          {intel.release?.url && (
            <> <a href={intel.release.url} target="_blank" rel="noreferrer"
              data-testid="earnings-release-link">Read the results</a></>
          )}
        </div>
      </div>
    )
  }

  const halves = periodWord(intel) === 'Half'
  // a company that reports once a year: the period before IS the year before
  const yearly = periodWord(intel) === 'Year'
  const growthLabel = growth === 'qoq' && !annual && !yearly ? (halves ? 'HoH' : 'QoQ') : 'YoY'
  const growthTitle = growth === 'qoq' && !annual && !yearly ? `Change against the ${halves ? 'half' : 'quarter'} before.`
    : 'Change against the same fiscal period one year earlier.'
  const row = r => r.kind === 'section'
    ? <SectionHead key={r.key} row={r} />
    : <Row key={r.key} row={r} sym={sym} annual={annual} onGoToDate={onGoToDate} extras={extras}
        open={openKey === r.key}
        onToggle={() => setOpenKey(openKey === r.key ? null : r.key)} />

  return (
    <div className={styles.earn}>
      {intel?.filed && (
        <p className={styles.etFiled} data-testid="earnings-filed">
          <span className={styles.etFiledDot} aria-hidden="true" />
          <span>Earnings release filed with the SEC at <b>{filedClock(intel.filed.at)}</b></span>
          {filedFigures(intel.filed).map(f => (
            <span key={f.k} className={styles.etFiledFig}>{f.k} <b>{f.v}</b>{f.after ? ` ${f.after}` : ''}</span>
          ))}
          {intel.filed.url && (
            <a href={intel.filed.url} target="_blank" rel="noreferrer">Read the release</a>
          )}
        </p>
      )}
      {/* A company that stopped reporting (a Form 15, most often a buyout): the history stays, and
          the page says why it ends instead of promising a next report (api/services/earnings_gone.py). */}
      {intel?.not_applicable && intel.reason && rows.length > 0 && (
        <p className={styles.etStopped} data-testid="earnings-stopped">{intel.reason}</p>
      )}
      {intel && rows.length > 0 && (
        <div className={styles.etTop}>
          <p className={styles.etFactsLine}>
            {facts.map(f => (
              <span key={f.label}>{f.label} <b>{f.value}</b>{f.after ? ` ${f.after}` : ''}</span>
            ))}
          </p>
          <Bars title="EPS" bars={bars[0]} />
          <Bars title="Sales" bars={bars[1]} />
        </div>
      )}
      <div className={styles.etControls}>
        <ChoiceMenu value={mode} options={halves ? HALF_MODES : MODES} onChange={selectMode} ariaLabel="Periods"
          btnClassName={styles.etPick} />
        {!annual && (
          <ChoiceMenu value={growth} options={halves ? HALF_GROWTHS : GROWTHS} onChange={setGrowth} ariaLabel="Growth"
            btnClassName={styles.etPick} />
        )}
        {intel && rows.length > 0 && (
          <span className={styles.etExport}>
            {!annual && <ColumnsMenu chosen={extras} onChange={pickColumns} />}
            <button type="button" className={styles.etExportBtn} onClick={copyTable}
              title="Copy every period as a table, to paste into a spreadsheet or a note.">
              {copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Copy failed' : 'Copy'}
            </button>
            <button type="button" className={styles.etExportBtn} onClick={downloadCsv}
              title="Download every period as a CSV file, with plain numbers.">CSV</button>
          </span>
        )}
      </div>

      <div className={`${styles.etTable}${annual ? ' ' + styles.etAnnual : ''}${extras.length ? ' ' + styles.etHasExtra : ''}`}
        style={extras.length ? { '--et-extra': extraGrid.tracks, '--et-extra-w': `${extraGrid.px}px`, '--et-extra-n': extraGrid.n } : undefined}>
        <div className={styles.etHead}>
          <span>{annual ? 'Year' : periodWord(intel)}</span>
          <span className={styles.etHeadR} title="Under each result: how far it beat or missed the consensus, then the consensus.">EPS</span>
          <span className={styles.etHeadR} title={growthTitle}>{growthLabel}</span>
          <span className={styles.etHeadR} title="Under each result: how far it beat or missed the consensus, then the consensus.">Sales</span>
          <span className={styles.etHeadR} title={growthTitle}>{growthLabel}</span>
          {!annual && <>
            <span className={`${styles.etHeadR} ${styles.etMid}`} title="The stock's move, close to close, in the session that reacted to the report.">Reaction</span>
          </>}
          {extras.map(c => <span key={c.key} className={styles.etHeadR} title={c.title}>{c.label}</span>)}
        </div>

        <div className={styles.etBody} ref={bodyRef}>
          {isLoading && !intel ? (
            <div className={styles.finSkeleton} aria-label="Loading earnings">
              {Array.from({ length: 10 }).map((_, i) => <div key={i} className={styles.finSkelRow} />)}
            </div>
          ) : failed ? (
            <div className={styles.emptyState} role="alert">
              Earnings could not be loaded for {sym}.
              <button type="button" className={styles.nwRetry}
                      onClick={() => retryIntel()}>Retry</button>
            </div>
          ) : empty ? (
            <div className={styles.emptyState}>
              {cal.known === false
                ? <>No earnings history is available for {sym}. If this is a fund or a
                    non-US listing, it does not publish company earnings.</>
                : <>No earnings history is available for {sym}.</>}
            </div>
          ) : (
            <>
              {rows.filter(r => r.kind === 'row' && !r.estimate).map(row)}

              {!annual && halfNote && (
                <p className={styles.etHalfNote}>
                  {halfNote.text}
                  {halfNote.url && <> <a href={halfNote.url} target="_blank" rel="noopener noreferrer">Read the release</a></>}
                </p>
              )}

              {(hidden > 0 || expanded) && (
                <button type="button" className={styles.etMore} ref={moreRef}
                  onClick={toggleHistory}>
                  {expanded ? 'Show less' : `Show ${Math.min(hidden, DEEP_LIMIT - DEFAULT_LIMIT)} more`}
                </button>
              )}

              {rows.filter(r => r.kind === 'section' || r.estimate).map(row)}

              {(marks.gold || marks.faster || marks.expected) && (
                <p className={styles.etKey} data-testid="earnings-key">
                  {marks.expected && <span className={styles.etKeyItem}>
                    Under each result: the surprise, then the estimate
                  </span>}
                  {marks.faster && <span className={styles.etKeyItem}>
                    <span className={styles.etKeyBar} aria-hidden="true" />EPS growth sped up two quarters in a row
                  </span>}
                  {marks.gold && <span className={styles.etKeyItem}>
                    <span className={styles.etGold}>Gold</span> growth of {GOLD_THRESHOLD}% or more
                  </span>}
                </p>
              )}

              {/* Results, then how the market answered, then the
                  quality of the run. Reaction sits BEFORE Quality because it
                  belongs to the events in the table above it. */}
              {mode === 'quarterly' && <EarningsReaction reaction={reactionNamed(intel)} />}

              <Quality facts={quality} />

              <button type="button" className={styles.finMethodBtn} onClick={() => setMethodOpen(o => !o)}>
                {methodOpen ? 'Hide data & methodology' : 'Data & methodology'}
              </button>
              {methodOpen && (
                <div className={styles.finMethod}>
                  <div className={styles.finProvGrid}>
                    <span className={styles.finProvK}>Actuals</span>
                    <span className={styles.finProvV}>{meta.actuals_source || '—'}</span>
                    <span className={styles.finProvK}>EPS basis</span>
                    <span className={styles.finProvV}>{meta.eps_basis || '—'}</span>
                    <span className={styles.finProvK}>Consensus</span>
                    <span className={styles.finProvV}>
                      {meta.estimates_available
                        ? 'Available — surprise calculated where the accounting basis matches'
                        : 'Not available for this security, so no surprise is shown'}
                    </span>
                    {meta.eps_checked > 0 && <>
                      <span className={styles.finProvK}>Releases</span>
                      <span className={styles.finProvV}>
                        {`EPS matches the company's own press release in ${meta.eps_checked} of the last ${Math.min(intel.quarters.length, 12)} quarters`}
                      </span>
                    </>}
                    {meta.eps_filed_checked > 0 && <>
                      <span className={styles.finProvK}>Filed</span>
                      <span className={styles.finProvV}>
                        {`GAAP EPS matches the company's SEC filings in ${meta.eps_filed_checked} of the last ${Math.min(intel.quarters.length, 12)} quarters`}
                      </span>
                    </>}
                    {meta.sales_checked > 0 && <>
                      <span className={styles.finProvK}>Checked</span>
                      <span className={styles.finProvV}>
                        {`Sales match the company's SEC filings in ${meta.sales_checked} of the last ${Math.min(intel.quarters.length, 12)} quarters`}
                      </span>
                    </>}
                    <span className={styles.finProvK}>Fiscal calendar</span>
                    <span className={styles.finProvV}>
                      {cal.known
                        ? `Year ends ${cal.fiscal_year_end} — periods are the company's own fiscal quarters, placed on ${cal.anchors_observed} filed year-end ${cal.anchors_observed === 1 ? 'date' : 'dates'}`
                        : 'Not established for this security'}
                    </span>
                  </div>
                  {meta.fiscal_method && <p className={styles.finMethodP}>{meta.fiscal_method}</p>}
                  {meta.yoy_method && <p className={styles.finMethodP}>{meta.yoy_method}</p>}
                  {meta.surprise_method && <p className={styles.finMethodP}>{meta.surprise_method}</p>}
                  <p className={styles.finMethodP}>
                    Growth of 100% or more is shown in gold and 25% or more in bright green. That
                    describes growth only (a small base can produce it), so it is not a quality rating.
                    A green bar beside a quarter means EPS growth has sped up two quarters in a row.
                  </p>
                  <p className={styles.finMethodP}>
                    How the figures are checked: every night each company's sales and GAAP EPS are
                    compared with what it filed with the SEC, and each report with its own press
                    release. A figure the data feed rounded, or a GAAP EPS a few cents off the filing,
                    shows the filed figure. Sales the feed repeated from a neighbouring quarter, or
                    placed in the wrong units, are left blank, never shown wrong. A figure that
                    changes after it was first shown says what it was. Companies that report twice a
                    year are shown in halves (H1, H2), not quarters.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

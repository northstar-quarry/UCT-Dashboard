/**
 * Wave 13 lane 13E-2 — the Entry-context card on a position's and a trade's detail page: the
 * market as it stood at the fill, frozen once by `api/services/journal_two/entry_context.py`
 * (lane 13E-1). This component only reads and words it; every number, source and as-of is the
 * server's (contract: `docs/notebook/wave13-13e1.md`).
 *
 * `kind` is `'position' | 'trade'`; `id` is that item's own id. The backend resolves BOTH to the
 * same (symbol, entry day) key, so passing the trade's id after a position closes reads the
 * SAME frozen row the position page showed — nothing here re-derives that: the card stays after
 * the trade closes because the key does.
 *
 * ⛔ A past day (or a carried-in broker holding with no entry day) answers `status !== 'captured'`
 * and this renders the server's OWN sentence for it — never field rows, never a fabricated value.
 * Dark behind `notebook_entry_context_enabled`; a free plan's 402 renders nothing (same as off).
 */
import { useId, useRef } from 'react'
import { SkipLinkPortal } from '../../../components/skipLinks'
import { useEntryContextFor, useEntryContextMeta } from '../hooks/useEntryContext'
import WhyPrompt from './WhyPrompt'
import { regimeWord } from '../lib/blocks/regimeWords'
import { dateWord } from '../../../lib/journal-2-0'
import p from './pageParts.module.css'
import styles from './EntryContextCard.module.css'

const REGIME_DOT = {
  green: styles.dotGreen, amber: styles.dotAmber, orange: styles.dotOrange, red: styles.dotRed,
}

function humanizeScan(name) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

// What the card shows, in order: the field, its name and how its value reads.
const ROWS = [
  ['regime', 'Regime', ({ value }) => <><span className={`${styles.dot} ${REGIME_DOT[value] || ''}`} aria-hidden="true" />{regimeWord(value) ?? 'Unknown'}</>],
  ['exposure', 'Exposure', ({ value }) => `${Math.round(value)} / 150`],
  ['breadth_pct_above_50', '% above the 50-day', ({ value }) => `${Number(value).toFixed(1)}%`],
  ['rs_rank', 'RS rank', ({ value }) => `${value}`],
  ['days_to_earnings', 'Days to earnings', ({ value }) => (value === 0 ? 'Reports today' : `${value} day${value === 1 ? '' : 's'}`)],
  ['uct_scans', 'UCT scans', ({ value }) => ((value || []).length ? value.map(humanizeScan).join(', ') : 'None')],
]

const asOfDay = (field) => (field && !field.missing && field.asOf ? String(field.asOf).slice(0, 10) : null)

/** One field row. Missing is rendered as a muted "Not available" with the server's own missing
 *  reason as the title — never a guessed or blank-defaulted value. `dayIsSaid`: the card's name
 *  already carries the one day every value is from. */
function FieldRow({ fieldKey, label, field, format, missingReasons, dayIsSaid }) {
  if (!field) return null
  const asOf = dayIsSaid ? null : asOfDay(field)
  return (
    <div className={styles.row} data-field={fieldKey}>
      <span className={styles.label}>{label}</span>
      {field.missing ? (
        // The reason is TEXT beside the value (FIN-A11Y, review R4 M-8): as a title it could
        // only be read with a mouse.
        <span className={styles.quiet}>
          Not available
          <span className={styles.reason}> ({missingReasons?.[field.missing] || field.missing})</span>
        </span>
      ) : (
        <span className={styles.value}>{format(field)}</span>
      )}
      {asOf && <span className={styles.asOf}>as of {dateWord(asOf)}</span>}
    </div>
  )
}

const LANDING = {
  position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, border: 0,
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', outline: 'none',
}

// `skipLink` (lane KEYS): the page asks for a "Skip to why you took it" link in the shell's
// skip-link slot. A position page passes it: there the field sits below a chart whose header
// is 22 Tab stops. Off by default, so every other caller is unchanged.
// `onlyKept`: draw the card for a kept context only (a position page has one card per lot).
export default function EntryContextCard({ kind, id, skipLink = false, onlyKept = false }) {
  const whyLandingRef = useRef(null)
  const { meta } = useEntryContextMeta()
  const { enabled, status, context, reason, error, isLoading, paidOut, retry } =
    useEntryContextFor(kind, id)
  const titleId = useId()     // one per card: a position page shows a card per lot

  if (!enabled || paidOut) return null
  if (onlyKept && !error && (isLoading || status !== 'captured') && !context) return null

  if (isLoading && !context) {
    return (
      <section className={`${p.card} ${p.line}`} aria-labelledby={titleId} data-testid="entry-context-loading">
        <h2 id={titleId} className={p.title}>Market at entry</h2>
        <p className={p.quiet}>Reading the market context…</p>
      </section>
    )
  }

  if (error) {
    return (
      <section className={`${p.card} ${p.line}`} aria-labelledby={titleId}>
        <h2 id={titleId} className={p.title}>Market at entry</h2>
        <p className={p.quiet} role="alert">
          Couldn’t load the market context.{' '}
          <button type="button" className={p.link} onClick={retry}>Try again</button>
        </p>
      </section>
    )
  }

  // ⛔ A past day, or a carried-in holding with no entry day, is NEVER reconstructed: the
  // server's own sentence is the whole body, and the fields grid below is unreachable from here.
  if (status !== 'captured' || !context) {
    return (
      <SettledCard titleId={titleId} testId="entry-context-not-captured" className={p.line}>
        <h2 id={titleId} className={p.title}>Market at entry</h2>
        <p className={p.quiet}>{reason || 'No market context was captured for this entry.'}</p>
      </SettledCard>
    )
  }

  const f = context.fields || {}
  const missingReasons = meta?.missingReasons || {}
  const days = [...new Set(ROWS.map(([key]) => asOfDay(f[key])).filter(Boolean))]

  return (
    <SettledCard titleId={titleId} testId="entry-context-card">
      <h2 id={titleId} className={`${p.title} ${styles.title}`}>
        Market at entry
        {days.length === 1 && <span className={styles.lateWhen}>as of {dateWord(days[0])}</span>}
        {context.capturedLate && <span className={styles.late} data-testid="entry-context-late">captured late</span>}
        {/* When, as text beside the badge (FIN-A11Y, review R4 M-8): it was a mouse-only title. */}
        {context.capturedLate && context.captureDay && (
          <span className={styles.lateWhen} data-testid="entry-context-late-when">
            on {dateWord(context.captureDay)}, after the entry
          </span>
        )}
      </h2>
      <div className={styles.grid} data-tour="entry-context-fields">
        {ROWS.map(([key, label, format]) => (
          <FieldRow key={key} fieldKey={key} label={label} field={f[key]} format={format} missingReasons={missingReasons} dayIsSaid={days.length === 1} />
        ))}
      </div>
      {skipLink && (
        <>
          <SkipLinkPortal>
            <a href="#why-you-took-it" className={styles.skipLink}
              onClick={(e) => { e.preventDefault(); whyLandingRef.current?.focus() }}>
              Skip to why you took it
            </a>
          </SkipLinkPortal>
          <span id="why-you-took-it" ref={whyLandingRef} tabIndex={-1} style={LANDING}>Why did you take it?</span>
        </>
      )}
      <WhyPrompt
        symbol={context.symbol}
        entryDay={context.entryDay}
        why={context.why}
        whyMaxChars={meta?.whyMaxChars}
        onSaved={() => retry()}
      />
    </SettledCard>
  )
}

/** The card's frame once the read has settled, captured or not. It carries the
 *  entry-context walkthrough's first anchor in BOTH states (W14-Q2, measured in a browser):
 *  on the captured card only, the tour never opened for a member whose newest trade has no
 *  saved context -- every past-day entry -- and closed quietly. Its first step's sentence is
 *  true of either card; the steps after it skip on the not-captured one. */
function SettledCard({ testId, titleId, className = '', children }) {
  return (
    <section className={`${p.card} ${className}`} aria-labelledby={titleId} data-testid={testId} data-tour="entry-context-card">
      {children}
    </section>
  )
}

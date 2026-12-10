/**
 * Analogues tab — today's breadth (live when there is a live reading) matched
 * against every session since 2008, what SPY did next, and how the Event Ledger's
 * named signals have played out over the same span.
 *
 * The search, the summary and the base rate are the server's
 * (`api/services/breadth_analogues.py::find_deep_analogues`); the event studies
 * are `breadth_event_studies.py`. This file only reads them.
 *
 * Layout (UCT Signature kit, ../signature): toolbar (subject · horizon) → summary card →
 * closest matches + event studies (side by side on wide screens).
 *
 * ⛔ BARE `useSWR` WITHOUT `refreshInterval`, deliberately: both answers are
 * server-cached (6h for the close, 5 min for live) and the polling-sites rail
 * (`hooks/pollingSites.rail.test.js`) refuses a new bare polling site. A remount
 * or a key change (live → close) is what refetches.
 */
import { Fragment, useMemo, useState } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { TabBody, Toolbar, Card, Chevron, sig } from '../signature/sigKit'
import { fmtDay } from '../signature/sigFormat'
import styles from './AnaloguesTab.module.css'
import {
  HORIZONS, EVENT_STUDIES_KEY, analoguesTabKey, fmtSigned, fmtShare, yearOf,
  toneOf, METRIC_LABELS, fmtMetric, headlineFor,
} from './analoguesFormat'

// eslint-disable-next-line react-refresh/only-export-components -- shared with the Lab
export const SWR_OPTS = { revalidateOnFocus: false, dedupingInterval: 60_000 }
const ROWS_FIRST = 10

function errorText(error, what) {
  if (error?.status === 402) return `${what} requires a paid plan.`
  return `${what} could not be read right now. That is a gap in what we could read, not a market reading.`
}

// eslint-disable-next-line react-refresh/only-export-components -- shared with the Lab
export const closestOf = (data) => (data?.closest?.length ? data.closest : (data?.analogues ?? []))

export default function AnaloguesTab({ live = null }) {
  const isLive = !!live?.row
  const { data, error, isLoading } = useSWR(analoguesTabKey(isLive), jsonFetcher, SWR_OPTS)
  const events = useSWR(EVENT_STUDIES_KEY, jsonFetcher, SWR_OPTS)
  const [hKey, setHKey] = useState('fwd_20d')
  const horizon = HORIZONS.find(h => h.key === hKey) ?? HORIZONS[2]
  const closest = closestOf(data)

  return (
    <TabBody data-testid="analogues-tab">
      <Toolbar
        left={closest.length ? <Subject data={data} /> : null}
        right={<HorizonTabs value={horizon.key} onChange={setHKey} />}
      />
      <div className={sig.stack}>
        <SummaryCard data={data} error={error} isLoading={isLoading} closest={closest} horizon={horizon} />
        <div className={`${styles.pair} ${closest.length ? '' : styles.pairSingle}`}>
          {closest.length > 0 && (
            <MatchesCard closest={closest} horizon={horizon} refMetrics={data.reference_metrics ?? {}} />
          )}
          <EventStudies data={events.data} error={events.error} isLoading={events.isLoading} />
        </div>
      </div>
    </TabBody>
  )
}

function Subject({ data }) {
  const since = data.history_start ? fmtDay(data.history_start) : 'the start of the history'
  const subject = data.reference_kind === 'live'
    ? 'Matching today (live)'
    : `Matching the ${fmtDay(data.reference_date)} close`
  return (
    <span className={styles.subject} data-testid="analogues-subject">
      {subject} against every session since {since}
    </span>
  )
}

/** Horizon switch: the kit's underline tabs, with this tab's own test ids. */
function HorizonTabs({ value, onChange }) {
  return (
    <div className={sig.seg} role="tablist" aria-label="Forward horizon">
      {HORIZONS.map(x => {
        const on = x.key === value
        return (
          <button key={x.key} type="button" role="tab" aria-selected={on}
            className={`${sig.segBtn} ${on ? sig.segOn : ''}`}
            onClick={() => { if (!on) onChange(x.key) }} data-testid={`analogues-chip-${x.label}`}>
            {x.label}
          </button>
        )
      })}
    </div>
  )
}

export function SummaryCard({ data, error, isLoading, closest, horizon, title = 'Historical analogues' }) {
  const [how, setHow] = useState(false)
  if (isLoading && !data) {
    return (
      <Card title={title} aria-busy="true">
        <p className={styles.state} data-testid="analogues-loading">Finding the closest sessions since 2008…</p>
      </Card>
    )
  }
  if (error && !data) {
    return (
      <Card title={title}>
        <p className={styles.state} role="alert" data-testid="analogues-error">{errorText(error, 'Breadth analogues')}</p>
      </Card>
    )
  }
  if (!closest.length) {
    return (
      <Card title={title}>
        <p className={styles.state} data-testid="analogues-empty">Not enough breadth history to find matching sessions yet.</p>
      </Card>
    )
  }

  const h = data.summary?.horizons?.[horizon.key]
  const base = data.base_rate?.[horizon.key] ?? h?.base
  const headline = headlineFor(data.summary, horizon)
  const hasHow = data.features_used?.length > 0

  return (
    <Card
      title={title}
      aria-label={title}
      right={hasHow ? (
        <button type="button" className={sig.linkBtn} aria-expanded={how}
          onClick={() => setHow(v => !v)} data-testid="analogues-how">
          {how ? 'Hide how this works' : 'How this works'}
        </button>
      ) : null}
    >
      {how && hasHow && <HowItWorks data={data} />}
      {headline && (
        <div className={styles.headline}>
          <p className={styles.lead} data-testid="analogues-headline">{headline}</p>
          <p className={styles.stats} data-testid="analogues-stats">
            Median <Signed v={h.median} /> · worst <Signed v={h.worst} /> · best <Signed v={h.best} />
            {base?.n > 0 && (
              <> · all days since {yearOf(data.history_start)}: {fmtShare(base.share_higher)} higher, median <Signed v={base.median} /></>
            )}
          </p>
        </div>
      )}
      <DotStrip closest={closest} horizon={horizon} />
    </Card>
  )
}

function Signed({ v }) {
  return <span className={sig[toneOf(v)]}>{fmtSigned(v)}</span>
}

/** Forward returns of the closest matches on a symmetric ± axis. */
function DotStrip({ closest, horizon }) {
  const pts = closest
    .map(c => ({ date: c.date, sim: c.similarity, v: c.forward_returns?.[horizon.key] }))
    .filter(p => p.v != null && Number.isFinite(Number(p.v)))
  if (!pts.length) {
    return <p className={styles.stripEmpty} data-testid="analogues-strip-empty">No {horizon.label} returns yet for these matches.</p>
  }
  const span = Math.max(0.5, ...pts.map(p => Math.abs(Number(p.v))))
  const pct = v => 2 + ((Number(v) + span) / (2 * span)) * 96
  // Light stacking so equal returns don't hide each other.
  const placed = []
  const dots = pts.map(p => {
    const left = pct(p.v)
    const lane = placed.filter(q => Math.abs(q - left) < 1.6).length
    placed.push(left)
    const off = (lane % 2 ? 1 : -1) * Math.ceil(lane / 2) * 13
    const tip = `${fmtDay(p.date)} · ${Number.isFinite(Number(p.sim)) ? `${Number(p.sim).toFixed(0)}% match` : 'match'} · ${fmtSigned(p.v)}`
    return { ...p, left, off, tip, tone: toneOf(p.v) }
  })
  return (
    <figure className={styles.strip} data-testid="analogues-strip"
      aria-label={`${horizon.label} forward returns of the ${pts.length} closest matches`}>
      <div className={styles.track}>
        <span className={styles.axis} />
        <span className={styles.zero} style={{ left: `${pct(0)}%` }} />
        {dots.map(d => (
          <span key={d.date} role="img" tabIndex={0} aria-label={d.tip} title={d.tip} data-tip={d.tip}
            className={`${styles.dot} ${d.tone === 'up' ? styles.dotUp : d.tone === 'down' ? styles.dotDown : styles.dotFlat} ${d.left > 80 ? styles.tipLeft : d.left < 20 ? styles.tipRight : ''}`}
            style={{ left: `${d.left}%`, top: `calc(50% + ${d.off}px)` }}
            data-testid={`analogues-dot-${d.date}`} />
        ))}
      </div>
      <figcaption className={styles.axisLabels}>
        <span className={styles.axisEnd} style={{ left: '2%' }}>{fmtSigned(-span)}</span>
        <span className={styles.axisZero} style={{ left: `${pct(0)}%` }}>0% · {horizon.label} return</span>
        <span className={styles.axisEnd} style={{ right: '2%' }}>{fmtSigned(span)}</span>
      </figcaption>
    </figure>
  )
}

export function MatchesCard({ closest, horizon, refMetrics, right = null }) {
  const [open, setOpen] = useState(null)
  const [all, setAll] = useState(false)
  const shown = all ? closest : closest.slice(0, ROWS_FIRST)
  const toggle = (date) => setOpen(o => (o === date ? null : date))
  return (
    <Card title="Closest matches" meta="Click a day to compare it with now" right={right}>
      <div className={styles.tableScroll}>
        <table className={`${sig.table} ${styles.matches}`} aria-label="Closest matches" data-testid="analogues-matches">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col" className={sig.num}>Match</th>
              <th scope="col" className={sig.num}>{horizon.label} return</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(c => {
              const v = c.forward_returns?.[horizon.key]
              const isOpen = open === c.date
              return (
                <Fragment key={c.date}>
                  <tr className={`${styles.matchRow} ${isOpen ? styles.matchOpen : ''}`} onClick={() => toggle(c.date)}>
                    <th scope="row">
                      <button type="button" className={styles.rowBtn} aria-expanded={isOpen}
                        onClick={(e) => { e.stopPropagation(); toggle(c.date) }} data-testid={`analogues-card-${c.date}`}>
                        <span className={`${styles.rowChev} ${isOpen ? styles.rowChevOpen : ''}`}><Chevron /></span>
                        {fmtDay(c.date)}
                      </button>
                    </th>
                    <td className={sig.num}>{Number(c.similarity).toFixed(0)}%</td>
                    <td className={sig.num}>{v == null ? <span className={sig.faint}>not yet</span> : <Signed v={v} />}</td>
                  </tr>
                  {isOpen && (
                    <tr className={styles.detailRow}>
                      <td colSpan={3}>
                        <ThenVsNow then={c.metrics_then ?? {}} now={refMetrics} date={c.date} forward={c.forward_returns ?? {}} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {closest.length > ROWS_FIRST && (
        <button type="button" className={`${sig.linkBtn} ${styles.more}`} onClick={() => setAll(a => !a)}>
          {all ? 'Show fewer' : `Show all ${closest.length}`}
        </button>
      )}
    </Card>
  )
}

function ThenVsNow({ then, now, date, forward }) {
  const rows = METRIC_LABELS.filter(([k]) => then[k] != null || now[k] != null)
  return (
    <div className={styles.compare} data-testid={`analogues-compare-${date}`}>
      <div className={styles.fwdRow}>
        <span className={sig.faint}>SPY after</span>
        {HORIZONS.map(h => (
          <span key={h.key} className={styles.fwdCell}>
            <span className={sig.faint}>{h.label}</span>{' '}
            {forward[h.key] == null ? <span className={sig.faint}>—</span> : <Signed v={forward[h.key]} />}
          </span>
        ))}
      </div>
      <table className={`${sig.table} ${styles.compareTable}`} aria-label="Then and now">
        <thead>
          <tr><th scope="col">Measure</th><th scope="col" className={sig.num}>Then</th><th scope="col" className={sig.num}>Now</th></tr>
        </thead>
        <tbody>
          {rows.map(([k, label]) => (
            <tr key={k}>
              <th scope="row">{label}</th>
              <td className={sig.num}>{fmtMetric(k, then[k])}</td>
              <td className={sig.num}>{fmtMetric(k, now[k])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function EventStudies({ data, error, isLoading, onPick = null, title = 'Event studies', picked = null }) {
  const events = useMemo(() => {
    const list = data?.events ?? []
    // Measured events first, most occurrences first; never-measurable ones last.
    return [...list].sort((a, b) =>
      (b.measurable_sessions > 0) - (a.measurable_sessions > 0) || (b.occurrences ?? 0) - (a.occurrences ?? 0))
  }, [data])
  let body
  if (isLoading && !data) {
    body = <p className={styles.state} data-testid="events-loading">Reading every signal since 2008…</p>
  } else if (error && !data) {
    body = <p className={styles.state} role="alert" data-testid="events-error">{errorText(error, 'Event studies')}</p>
  } else if (!events.length) {
    body = <p className={styles.state} data-testid="events-empty">No event history to study yet.</p>
  } else {
    const base = data.base_rate ?? {}
    body = (
      <div className={styles.tableScroll}>
        <table className={`${sig.table} ${styles.events}`} aria-label="Event studies" data-testid="events-table">
          <thead>
            <tr>
              <th scope="col">Signal</th>
              <th scope="col" className={sig.num}>Times</th>
              <th scope="col" className={sig.num}>Higher 20D</th>
              <th scope="col" className={sig.num}>Median 20D</th>
              <th scope="col" className={sig.num}>Median 60D</th>
              <th scope="col" className={sig.num}>Last fired</th>
            </tr>
          </thead>
          <tbody>
            {events.map(e => {
              const f20 = e.forward?.fwd_20d ?? {}, f60 = e.forward?.fwd_60d ?? {}
              const never = !e.measurable_sessions
              return (
                <tr key={e.key} className={never ? styles.dimRow : ''} data-testid={`event-row-${e.key}`}
                  title={e.study_note ?? undefined}>
                  <th scope="row">{onPick && !never && e.dates?.length
                    ? <button type="button" className={styles.rowBtn} aria-pressed={picked === e.key}
                        onClick={() => onPick(e)} data-testid={`event-pick-${e.key}`}>{e.label}</button>
                    : e.label}</th>
                  <td className={sig.num}>{never ? 'Not in history' : e.occurrences}</td>
                  <td className={sig.num}>{f20.n ? fmtShare(f20.share_higher) : '—'}</td>
                  <td className={sig.num}>{f20.n ? <Signed v={f20.median} /> : '—'}</td>
                  <td className={sig.num}>{f60.n ? <Signed v={f60.median} /> : '—'}</td>
                  <td className={sig.num}>{e.last_date ? fmtDay(e.last_date) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className={styles.baseRow} data-testid="event-row-base">
              <th scope="row">All sessions</th>
              <td className={sig.num}>{data.sessions ?? '—'}</td>
              <td className={sig.num}>{fmtShare(base.fwd_20d?.share_higher)}</td>
              <td className={sig.num}><Signed v={base.fwd_20d?.median} /></td>
              <td className={sig.num}><Signed v={base.fwd_60d?.median} /></td>
              <td className={sig.num}>—</td>
            </tr>
          </tfoot>
        </table>
      </div>
    )
  }
  return (
    <Card title={title} aria-label="Event studies">
      <p className={`${sig.hint} ${styles.cardHint}`} data-testid="events-hint">
        Every time a ledger signal fired{data?.history_start ? ` since ${fmtDay(data.history_start)}` : ''}, and what SPY did next.{onPick ? ' Click a signal to study every firing.' : ''}
        {data?.cooldown ? ` Firings within ${data.cooldown} sessions of the last one count once.` : ''}
        {data?.forward_rule ? ` ${data.forward_rule}` : ''}
      </p>
      {body}
    </Card>
  )
}

function HowItWorks({ data }) {
  const names = data.features_used.map(f => f.label).join(', ')
  return (
    <div className={styles.how} data-testid="analogues-footnote">
      <p className={sig.hint}>
        Similarity uses {data.features_used.length} measures: {names}.
      </p>
      <p className={sig.hint}>
        Sessions before 2026 are rebuilt from price history, so only measures that cover the whole span are
        compared; counts are used as shares. Forward returns are {data.forward_basis ?? 'SPY daily closes'}.
        {data.forward_rule ? ` ${data.forward_rule}` : ''} Past results do not predict future ones.
      </p>
    </div>
  )
}

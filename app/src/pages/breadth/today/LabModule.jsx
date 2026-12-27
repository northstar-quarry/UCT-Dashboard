/**
 * Breadth Lab (owner 2026-12-04), the last section of the full-height rail panel: build your own breadth metric.
 *
 *   ✦ Create your own breadth metric   plain English → POST /api/breadth-monitor/custom/ask (one call)
 *   the answer                         the count now, the change in the last 30 min, a line from 9:30 and the stocks
 *                                      behind it (biggest volume first; a ticker opens its chart). "Keep as card"
 *                                      saves it and charts it.
 *   Your metrics                       a plain list (owner 2026-12-04): the name, what it counts, when it was made;
 *                                      on hover ✎ edit (same id, so its chart stays) and × delete. A row charts it.
 *
 * Changes read "in the last 30 min", never "since the open": at 9:30 nearly every stock is at its high of the day, so
 * an open-relative change is meaningless for the intraday metrics (owner 2026-12-04, the "−2,182").
 */
import { useCallback, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Input from '../../../components/ui/Input'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { PopList } from './MetricMenu'
import CardCapture from './CardCapture'
import { shortTotal } from '../customColumns'
import CustomMetricBuilder from './CustomMetricBuilder'
import useCustomMetrics, { askBreadth, useCustomSources, sourceParts } from './useCustomMetrics'
import { UNIVERSE_CHOICES, universeShort } from './intradayPanels'
import styles from './LabModule.module.css'
import cardStyles from './TodayCards.module.css'

const SHOW_TICKERS = 18
const WINDOW_S = 30 * 60

const fmtValue = (v, measure) => {
  if (typeof v === 'string' && v) return v                  // a name answer: "the top theme"
  if (v == null || !Number.isFinite(Number(v))) return '—'
  if (measure === 'pct') return `${Number(v).toFixed(1)}%`
  if (measure === 'net') return `${v > 0 ? '+' : ''}${Number(v).toLocaleString()}`
  if (measure === 'ratio') return Number(v).toFixed(2)
  if (measure === 'sum') return shortTotal(Number(v))
  if (measure === 'median' || measure === 'mean') return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Number(v)).toFixed(2)}`
  return Number(v).toLocaleString()
}
const fmtChange = (d, measure) => {
  if (d == null || !Number.isFinite(d)) return null
  const n = measure === 'pct' ? Math.abs(d).toFixed(1)
    : measure === 'sum' ? shortTotal(Math.abs(d))
    : measure === 'ratio' || measure === 'median' || measure === 'mean' ? Math.abs(d).toFixed(2)
      : Math.round(Math.abs(d)).toLocaleString()
  return `${d > 0 ? '+' : d < 0 ? '−' : ''}${n}`
}
const toneOf = d => (d > 0 ? 'gain' : d < 0 ? 'loss' : undefined)

/** The change over the last 30 minutes of a [[t, v], …] line; null until the line is 30 minutes long. */
export function change30(points) {
  const pts = (points ?? []).filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))
  if (pts.length < 2) return null
  const last = pts[pts.length - 1]
  let then = null
  for (const p of pts) { if (p[0] <= last[0] - WINDOW_S) then = p; else break }
  return then ? last[1] - then[1] : null
}

/** A line with no axes, the width of its box. */
function Spark({ points, height = 20, tone, label }) {
  const W = 200
  const d = useMemo(() => {
    const pts = (points ?? []).filter(p => Number.isFinite(p?.[1]))
    if (pts.length < 2) return null
    const ts = pts.map(p => p[0])
    const vs = pts.map(p => p[1])
    const t0 = Math.min(...ts), t1 = Math.max(...ts)
    const lo = Math.min(...vs), hi = Math.max(...vs)
    const x = t => (t1 > t0 ? ((t - t0) / (t1 - t0)) * (W - 2) + 1 : 1)
    const y = v => (hi > lo ? height - 2 - ((v - lo) / (hi - lo)) * (height - 4) : height / 2)
    return pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ')
  }, [points, height])
  if (!d) return <span className={styles.sparkEmpty} style={{ height }} aria-hidden="true" />
  return (
    <svg className={styles.spark} data-tone={tone} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none"
         style={{ height }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"
            strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/** What a metric counts, briefly: its read-back without "Each minute, the number of". (owner 2026-12-06) The read-back
 *  may name a universe ("U.S. stocks") and narrow first ("among Nasdaq stocks where its sector is …, the % where"). */
export function describe(readback) {
  return String(readback || '')
    .replace(/^Each minute, among (.+?), the number where /, 'Among $1: stocks where ')
    .replace(/^Each minute, among (.+?), the % where /, 'Among $1: % where ')
    .replace(/^Each minute, the number of ((?:[A-Z][\w.]* )?stocks) where /, (_, who) => `${who[0].toUpperCase()}${who.slice(1)} where `)
    .replace(/^Each minute, the % of ((?:[A-Z][\w.]* )?stocks) where /, '% of $1 where ')
    .replace(/, minus the number where /, ', minus those where ')
    .replace(/\.$/, '')
}
const fmtCreated = at => {
  const d = new Date(Number(at) * 1000)
  return Number.isFinite(d.getTime())
    ? `Created ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : null
}

/** One of the member's metrics: name, what it counts, when it was made; ✎ / × on hover; the row charts it. */
function MetricRow({ m, onChart, onEdit, onDelete }) {
  const [confirm, setConfirm] = useState(false)
  return (
    <li className={styles.mrow} data-testid={`lab-mine-${m.id}`}>
      <button type="button" className={styles.mmain} onClick={() => onChart?.(m.key)} aria-label={`${m.name}: chart it`}>
        <span className={styles.mname}>{m.name}</span>
        <span className={styles.mdesc}>{describe(m.readback)}</span>
        <span className={styles.mdate}>{fmtCreated(m.created_at)}</span>
      </button>
      {confirm ? (
        <span className={styles.mconfirm}>
          <button type="button" className={styles.mdanger} onClick={() => onDelete(m)}>Delete</button>
          <button type="button" className={styles.link} onClick={() => setConfirm(false)}>Cancel</button>
        </span>
      ) : (
        <span className={styles.mactions}>
          <button type="button" className={styles.icon} aria-label={`Edit ${m.name}`} onClick={() => onEdit(m)}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                 strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
          </button>
          <button type="button" className={styles.icon} aria-label={`Delete ${m.name}`} onClick={() => setConfirm(true)}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
                 strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </span>
      )}
    </li>
  )
}

const MenuDots = () => (
  <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden="true">
    <circle cx="2" cy="2" r="1.5" fill="currentColor" /><circle cx="8" cy="2" r="1.5" fill="currentColor" /><circle cx="14" cy="2" r="1.5" fill="currentColor" />
  </svg>
)
const Mark = () => (
  <svg className={styles.mark} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z" fill="currentColor" />
  </svg>
)

function LabMenu({ onNew, onCapture }) {
  const sections = [{ options: [
    { value: 'new', label: 'New metric…', note: 'The full builder' },
    { value: 'manage', label: 'Your metrics…', note: 'See or delete them' },
    { value: 'capture', label: 'Capture image' },
  ] }]
  return (
    <PopList sections={sections} onChange={v => (v === 'capture' ? onCapture() : onNew())} ariaLabel="Breadth Lab options"
             width={240} isOn={() => false} buttonClass={cardStyles.railMenuBtn} buttonLabel="Breadth Lab options"
             button={<MenuDots />} />
  )
}

export default function LabModule({ head, open, onChart, canAddChart = true }) {
  const { metrics, create, remove } = useCustomMetrics()
  const [editing, setEditing] = useState(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState(null)
  const [err, setErr] = useState(null)
  const [kept, setKept] = useState(null)
  const [building, setBuilding] = useState(false)
  const [shot, setShot] = useState(false)
  const [allTickers, setAllTickers] = useState(false)
  // (owner 2026-12-06) the stocks a question counts: a universe, or one of the member's own lists / saved scans
  const [source, setSource] = useState('uct')
  const { lists, scans } = useCustomSources()
  const sourceSections = useMemo(() => [
    { options: UNIVERSE_CHOICES },
    ...(lists.length ? [{ label: 'Your lists', options: lists.map(l => ({ value: `list:${l.id}`, label: l.name })) }] : []),
    ...(scans.length ? [{ label: 'Your scans', options: scans.map(x => ({ value: `scan:${x.id}`, label: x.name })) }] : []),
  ], [lists, scans])
  const sourceLabel = sourceSections.flatMap(sec => sec.options).find(o => o.value === source)?.label ?? universeShort(source)
  const askId = useId()
  const errId = useId()
  const topRef = useRef(null)

  const run = useCallback(async (call, text) => {
    if (busy) return
    setBusy(true)
    setErr(null)
    setKept(null)
    setAllTickers(false)
    try {
      const out = await call()
      if (!out?.ok) { setAnswer(null); setErr(out?.reason || 'That one could not be built. Try wording it differently.'); return }
      setAnswer({ ...out, text: text ?? out.name })
      topRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    } catch (e) {
      setErr(e.message || 'The Breadth Lab is unavailable right now.')
    } finally {
      setBusy(false)
    }
  }, [busy])
  const ask = useCallback(() => {
    const text = q.trim()
    const { universe, within } = sourceParts(source)
    if (text) run(() => askBreadth(text, universe, within), text)
  }, [q, run, source])

  const keep = useCallback(async () => {
    if (!answer || busy) return
    setBusy(true)
    setErr(null)
    try {
      const m = await create({ name: answer.name, rule: answer.rule, text: answer.text })
      setKept(m.key)
      if (canAddChart) onChart?.(m.key)
    } catch (e) {
      setErr(e.message || 'It could not be saved.')
    } finally {
      setBusy(false)
    }
  }, [answer, busy, create, canAddChart, onChart])

  const measure = answer?.rule?.measure
  const answerUni = answer?.rule?.universe || 'uct'
  const answerWho = answer?.rule?.within?.name ? `stocks on “${answer.rule.within.name}”`
    : answerUni === 'uct' ? 'stocks' : `${universeShort(answerUni)} stocks`
  const d30 = change30(answer?.points)
  const tickers = answer?.members?.tickers ?? []
  const shown = allTickers ? tickers : tickers.slice(0, SHOW_TICKERS)
  const moreCount = (answer?.members?.total ?? 0) - shown.length

  const actions = (
    <span className={styles.actions} data-snapshot-skip="">
      <CardCapture label="Breadth Lab" fit open={shot} onOpenChange={setShot}
                   footer="UCT Intelligence · Breadth · Breadth Lab" filename="uct-breadth-lab.png" />
      <span className={cardStyles.railMenuWrap}>
        <LabMenu onNew={() => setBuilding(true)} onCapture={() => setShot(true)} />
      </span>
    </span>
  )

  return (
    <div data-testid="lab">
      {head(null, actions)}
      {open && (
        <div className={styles.body} ref={topRef}>
          <form className={styles.askRow} onSubmit={e => { e.preventDefault(); ask() }} role="search">
            <Mark />
            <Input id={askId} className={styles.askInput} value={q} maxLength={300} aria-label="Create your own breadth metric"
                   placeholder="Create your own breadth metric" onChange={e => setQ(e.target.value)} disabled={busy}
                   error={err ? true : undefined} aria-describedby={err ? errId : undefined} data-testid="lab-ask" />
            <span className={styles.hint} aria-hidden="true">{busy ? 'Reading…' : 'Enter'}</span>
            <PopList sections={sourceSections} value={source} onChange={setSource} width={220}
                     ariaLabel="Count across" buttonClass={styles.uni} buttonLabel={`Count across: ${sourceLabel}`}
                     button={<><span className={styles.uniText}>{sourceLabel}</span><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                       strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></>} />
          </form>
          {err && <p id={errId} className={styles.error} role="alert">{err}</p>}

          {answer && (
            <div className={styles.answer} data-testid="lab-answer">
              <div className={styles.answerTop}>
                <span className={styles.answerName}>{answer.name}</span>
                <b className={styles.answerValue}>{fmtValue(answer.now?.value, measure)}</b>
                <span className={styles.answerSub}>
                  {measure === 'pct' ? `of ${answerWho}` : measure === 'net' ? 'net' : measure === 'ratio' ? 'ratio'
                    : measure === 'median' || measure === 'mean' || measure === 'sum' ? `${measure === 'sum' ? 'total' : measure} across ${answerWho}` : answerWho}
                  {d30 != null && <> · <b data-tone={toneOf(d30)}>{fmtChange(d30, measure)}</b> in the last 30 min</>}
                </span>
                {kept ? (
                  <span className={styles.kept} data-testid="lab-kept">{canAddChart ? 'Added to your charts' : 'Saved'}</span>
                ) : (
                  <button type="button" className={styles.btn} onClick={keep} disabled={busy} data-testid="lab-keep">Keep as card</button>
                )}
                <button type="button" className={styles.close} aria-label="Close the preview" onClick={() => setAnswer(null)}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
                       strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </div>
              <p className={styles.readback}>{answer.readback}</p>
              {answer.points?.length > 1 && (
                <Spark points={answer.points} height={56} tone={toneOf(d30)} label={`${answer.name} from the open to now`} />
              )}
              {!answer.date && <p className={styles.note}>No minute recorded yet this session. Try again after the open.</p>}
              {tickers.length > 0 && (
                <div className={styles.members}>
                  <span className={styles.note}>The stocks behind it, biggest volume first</span>
                  <ul className={styles.tickers} aria-label={`Stocks: ${answer.name}`}>
                    {shown.map(t => (
                      <li key={t}><Link className={styles.tk} to={chartsLinkPath({ symbol: t })}>{t}</Link></li>
                    ))}
                    {moreCount > 0 && (
                      <li>
                        {tickers.length > shown.length ? (
                          <button type="button" className={styles.more} onClick={() => setAllTickers(true)}>
                            + {Math.min(moreCount, tickers.length - shown.length).toLocaleString()} more
                          </button>
                        ) : (
                          <span className={styles.note}>and {moreCount.toLocaleString()} more</span>
                        )}
                      </li>
                    )}
                  </ul>
                </div>
              )}
            </div>
          )}

          {metrics.length > 0 && (
            <section className={styles.section} aria-label="Your metrics">
              <div className={styles.sectionHead}><span>Your metrics</span></div>
              <ul className={styles.rows}>
                {metrics.map(m => (
                  <MetricRow key={m.id} m={m} onChart={onChart} onEdit={setEditing}
                             onDelete={x => remove(x.id).catch(e => setErr(e.message))} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {building && (
        <CustomMetricBuilder onClose={() => setBuilding(false)}
                             onCreated={key => { setBuilding(false); if (canAddChart) onChart?.(key) }} />
      )}
      {editing && (
        <CustomMetricBuilder editing={editing} onClose={() => setEditing(null)} onCreated={() => setEditing(null)} />
      )}
    </div>
  )
}

/**
 * Breadth Lab (owner 2026-12-04), the last section of the full-height rail panel: build your own breadth metric.
 *
 *   ✦ Create your own breadth metric   plain English → POST /api/breadth-monitor/custom/ask (one call)
 *   the answer                         the count now, the change in the last 30 min, a line from 9:30 and the stocks
 *                                      behind it (biggest volume first; a ticker opens its chart). "Keep as card"
 *                                      saves it and charts it.
 *   Your metrics                       the member's metrics as mini charts (two across); a tile charts it
 *   Ideas                              live starters fill the rest of the panel; a tile previews it, "Keep as card"
 *                                      keeps it. Saved metrics take their places, so the panel is never empty.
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
import CustomMetricBuilder from './CustomMetricBuilder'
import useCustomMetrics, { askBreadth, askStarter, useCustomPaths, useStarters } from './useCustomMetrics'
import styles from './LabModule.module.css'
import cardStyles from './TodayCards.module.css'

/** Tiles in the panel: the member's metrics first, then starters up to this many. */
export const LAB_TILES = 8
const SHOW_TICKERS = 18
const WINDOW_S = 30 * 60

const fmtValue = (v, measure) => {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  if (measure === 'pct') return `${Number(v).toFixed(1)}%`
  if (measure === 'net') return `${v > 0 ? '+' : ''}${Number(v).toLocaleString()}`
  return Number(v).toLocaleString()
}
const fmtChange = (d, measure) => {
  if (d == null || !Number.isFinite(d)) return null
  const n = measure === 'pct' ? Math.abs(d).toFixed(1) : Math.round(Math.abs(d)).toLocaleString()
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

/** One list row (owner 2026-12-04: rows, not cards): name · the line from 9:30 · value now · last 30 min. */
function Tile({ name, measure, points, value, idea, onClick, label, testid }) {
  const d = change30(points)
  const now = value ?? (points?.length ? points[points.length - 1][1] : null)
  return (
    <li>
      <button type="button" className={styles.row} data-idea={idea || undefined} onClick={onClick} aria-label={label}
              data-testid={testid} title={d != null ? `${fmtChange(d, measure)} in the last 30 min` : undefined}>
        <span className={styles.rowName}>{name}</span>
        <Spark points={points} height={18} tone={toneOf(d)} />
        <b className={styles.rowValue}>{fmtValue(now, measure)}</b>
        <span className={styles.rowChange} data-tone={toneOf(d)}>{d != null ? fmtChange(d, measure) : ''}</span>
      </button>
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

export default function LabModule({ head, open, onChart, canAddChart = true, data }) {
  const { metrics, create } = useCustomMetrics()
  const live = !!data?.live
  const starters = useStarters(live)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState(null)
  const [err, setErr] = useState(null)
  const [kept, setKept] = useState(null)
  const [building, setBuilding] = useState(false)
  const [shot, setShot] = useState(false)
  const [allTickers, setAllTickers] = useState(false)
  const askId = useId()
  const errId = useId()
  const topRef = useRef(null)

  const ids = useMemo(() => metrics.map(m => m.key), [metrics])
  const feeds = useCustomPaths(ids, live)
  const byKey = useMemo(() => {
    const out = {}
    for (const f of feeds) if (f?.ok && f.key) out[f.key] = f
    return out
  }, [feeds])
  // starters the member has not already kept (same rule), filling what their own metrics leave of LAB_TILES
  const ideas = useMemo(() => {
    const mine = new Set(metrics.map(m => JSON.stringify(m.rule)))
    return starters.filter(s => !mine.has(JSON.stringify(s.rule))).slice(0, Math.max(2, LAB_TILES - metrics.length))
  }, [starters, metrics])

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
    if (text) run(() => askBreadth(text), text)
  }, [q, run])
  const preview = useCallback(s => run(() => askStarter(s.id), s.name), [run])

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
    <div data-testid="lab" className={styles.root}>
      {head(null, actions)}
      {open && (
        <div className={styles.body} ref={topRef}>
          <form className={styles.askRow} onSubmit={e => { e.preventDefault(); ask() }} role="search">
            <Mark />
            <Input id={askId} className={styles.askInput} value={q} maxLength={300} aria-label="Create your own breadth metric"
                   placeholder="Create your own breadth metric" onChange={e => setQ(e.target.value)} disabled={busy}
                   error={err ? true : undefined} aria-describedby={err ? errId : undefined} data-testid="lab-ask" />
            <span className={styles.hint} aria-hidden="true">{busy ? 'Reading…' : 'Enter'}</span>
          </form>
          {err && <p id={errId} className={styles.error} role="alert">{err}</p>}

          {answer && (
            <div className={styles.answer} data-testid="lab-answer">
              <div className={styles.answerTop}>
                <span className={styles.answerName}>{answer.name}</span>
                <b className={styles.answerValue}>{fmtValue(answer.now?.value, measure)}</b>
                <span className={styles.answerSub}>
                  {measure === 'pct' ? 'of stocks' : measure === 'net' ? 'net' : 'stocks'}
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
              <div className={styles.sectionHead}>
                <span>Your metrics</span>
                <span className={styles.colHead} aria-hidden="true">Last 30 min</span>
              </div>
              <ul className={styles.rows}>
                {metrics.map(m => {
                  const pts = byKey[m.key]?.path?.[m.key] ?? []
                  return (
                    <Tile key={m.id} name={m.name} measure={m.measure} points={pts} onClick={() => onChart?.(m.key)}
                          label={`${m.name}: chart it`} testid={`lab-mine-${m.id}`} />
                  )
                })}
              </ul>
            </section>
          )}

          {ideas.length > 0 && (
            <section className={styles.section} aria-label="Ideas">
              <div className={styles.sectionHead}>
                <span>{metrics.length ? 'More ideas, live now' : 'Start from one, live now'}</span>
                {!metrics.length && <span className={styles.colHead} aria-hidden="true">Last 30 min</span>}
              </div>
              <ul className={styles.rows}>
                {ideas.map(s => (
                  <Tile key={s.id} name={s.name} measure={s.measure} points={s.points} value={s.value} idea
                        onClick={() => preview(s)} label={`${s.name}: preview`} testid={`lab-idea-${s.id}`} />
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
    </div>
  )
}

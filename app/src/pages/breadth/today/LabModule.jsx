/**
 * Breadth Lab (owner 2026-12-04), under the Breadth summary: ask anything about today's breadth in plain English.
 *
 *   ✦ Ask box                 a question → POST /api/breadth-monitor/custom/ask (one call)
 *   the answer                the count now, the change since the open, a line from 9:30, and the stocks behind it
 *                             (biggest volume first; a ticker opens its chart). "Keep as card" saves it as a custom
 *                             metric and puts it on a chart.
 *   Your metrics              the member's custom metrics as live rows (now, a mini line, since the open); a row
 *                             charts it
 *   Try: …                    a suggestion while the member has none
 *
 * The real engine (api/services/breadth_custom.py) does the counting; the read-back comes from the rule.
 */
import { useCallback, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Input from '../../../components/ui/Input'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { PopList } from './MetricMenu'
import CardCapture from './CardCapture'
import CustomMetricBuilder from './CustomMetricBuilder'
import useCustomMetrics, { askBreadth, useCustomPaths } from './useCustomMetrics'
import styles from './LabModule.module.css'
import cardStyles from './TodayCards.module.css'

export const TRY_ASKS = [
  'Stocks up 3% from the open',
  'How many stocks are at the high of the day?',
  "% of stocks down 2% from yesterday's close",
  'Stocks above the 50-day',
]
const SHOW_TICKERS = 18

const fmtValue = (v, measure) => {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  if (measure === 'pct') return `${Number(v).toFixed(1)}%`
  if (measure === 'net') return `${v > 0 ? '+' : ''}${Number(v).toLocaleString()}`
  return Number(v).toLocaleString()
}
const fmtChange = (d, measure) => {
  if (d == null || !Number.isFinite(d)) return null
  const n = measure === 'pct' ? d.toFixed(1) : Math.round(d).toLocaleString()
  return `${d > 0 ? '+' : d < 0 ? '−' : ''}${String(n).replace('-', '')}`
}
const toneOf = d => (d > 0 ? 'gain' : d < 0 ? 'loss' : undefined)

/** A small line, no axes: the shape of the session so far. */
function Spark({ points, width = 96, height = 20, tone, label }) {
  const d = useMemo(() => {
    const pts = (points ?? []).filter(p => Number.isFinite(p?.[1]))
    if (pts.length < 2) return null
    const ts = pts.map(p => p[0])
    const vs = pts.map(p => p[1])
    const t0 = Math.min(...ts), t1 = Math.max(...ts)
    const lo = Math.min(...vs), hi = Math.max(...vs)
    const x = t => (t1 > t0 ? ((t - t0) / (t1 - t0)) * (width - 2) + 1 : 1)
    const y = v => (hi > lo ? height - 2 - ((v - lo) / (hi - lo)) * (height - 4) : height / 2)
    return pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ')
  }, [points, width, height])
  if (!d) return <span className={styles.sparkEmpty} style={{ width, height }} aria-hidden="true" />
  return (
    <svg className={styles.spark} data-tone={tone} width={width} height={height} viewBox={`0 0 ${width} ${height}`}
         role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

const MenuDots = () => (
  <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden="true">
    <circle cx="2" cy="2" r="1.5" fill="currentColor" /><circle cx="8" cy="2" r="1.5" fill="currentColor" /><circle cx="14" cy="2" r="1.5" fill="currentColor" />
  </svg>
)
const Spark4 = () => (
  <svg className={styles.ask4} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z" fill="currentColor" />
  </svg>
)

function LabMenu({ onNew, onCapture }) {
  const sections = [{ options: [
    { value: 'new', label: 'New metric…', note: 'Build one with the full builder' },
    { value: 'manage', label: 'Your metrics…', note: 'Rename by rebuilding, or delete' },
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

  const live = !!data?.live
  const ids = useMemo(() => metrics.map(m => m.key), [metrics])
  const feeds = useCustomPaths(ids, live)
  const byKey = useMemo(() => {
    const out = {}
    for (const f of feeds) if (f?.ok && f.key) out[f.key] = f
    return out
  }, [feeds])

  const ask = useCallback(async given => {
    const text = (given ?? q).trim()
    if (!text || busy) return
    if (given) setQ(given)
    setBusy(true)
    setErr(null)
    setKept(null)
    setAllTickers(false)
    try {
      const out = await askBreadth(text)
      if (!out?.ok) { setAnswer(null); setErr(out?.reason || 'That one could not be answered. Try wording it differently.'); return }
      setAnswer({ ...out, text })
    } catch (e) {
      setErr(e.message || 'The Breadth Lab is unavailable right now.')
    } finally {
      setBusy(false)
    }
  }, [q, busy])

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
  const change = answer && answer.now?.value != null && answer.open != null ? answer.now.value - answer.open : null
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
        <div className={styles.body}>
          <form className={styles.askRow} onSubmit={e => { e.preventDefault(); ask() }} role="search">
            <Spark4 />
            <Input id={askId} className={styles.askInput} value={q} maxLength={300} aria-label="Ask about today's breadth"
                   placeholder="Ask anything about today's breadth" onChange={e => setQ(e.target.value)} disabled={busy}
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
                  {change != null && <> · <b data-tone={toneOf(change)}>{fmtChange(change, measure)}</b> since the open</>}
                </span>
                {kept ? (
                  <span className={styles.kept} data-testid="lab-kept">{canAddChart ? 'Added to your charts' : 'Saved'}</span>
                ) : (
                  <button type="button" className={styles.btn} onClick={keep} disabled={busy} data-testid="lab-keep">Keep as card</button>
                )}
              </div>
              <p className={styles.readback}>{answer.readback}</p>
              {answer.points?.length > 1 && (
                <Spark points={answer.points} width={420} height={56} tone={toneOf(change)}
                       label={`${answer.name} from the open to now`} />
              )}
              {!answer.date && <p className={styles.note}>No minute recorded yet this session. Ask again after the open.</p>}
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

          <div className={styles.mine}>
            <div className={styles.mineHead}>
              <span>Your metrics</span>
              <button type="button" className={styles.link} onClick={() => setBuilding(true)}>+ New</button>
            </div>
            {metrics.length === 0 ? (
              <p className={styles.note}>
                Try:{' '}
                {TRY_ASKS.slice(0, 2).map((t, i) => (
                  <span key={t}>{i > 0 && ' · '}<button type="button" className={styles.tryBtn} onClick={() => ask(t)}>{t}</button></span>
                ))}
              </p>
            ) : (
              <ul className={styles.rows}>
                {metrics.map(m => {
                  const f = byKey[m.key]
                  const pts = f?.path?.[m.key] ?? []
                  const now = pts.length ? pts[pts.length - 1][1] : null
                  const d = now != null && f?.open?.[m.key] != null ? now - f.open[m.key] : null
                  return (
                    <li key={m.id}>
                      <button type="button" className={styles.row} title={m.readback} disabled={!canAddChart}
                              onClick={() => onChart?.(m.key)} aria-label={`${m.name}: chart it`}>
                        <span className={styles.rowName}>{m.name}</span>
                        <Spark points={pts} tone={toneOf(d)} />
                        <b className={styles.rowValue}>{fmtValue(now, m.measure)}</b>
                        <span className={styles.rowChange} data-tone={toneOf(d)}>{fmtChange(d, m.measure) ?? ''}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
      {building && (
        <CustomMetricBuilder onClose={() => setBuilding(false)}
                             onCreated={key => { setBuilding(false); if (canAddChart) onChart?.(key) }} />
      )}
    </div>
  )
}

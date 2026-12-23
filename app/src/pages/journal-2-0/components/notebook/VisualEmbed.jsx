import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import useChartSurfaceSettings from '../../../../components/chart/pane/useChartSurfaceSettings'
import { chartLookTheme } from '../../../charts/matchChartLook'
import { basicLookStyle } from '../../../charts/density/basicLookStyle'
import { AXIS_MARKS, SESSION_OPEN_MIN, SESSION_CLOSE_MIN, fmtAxis, fmtPanel, monotonePath, niceTicks, yDomain } from '../../../breadth/today/intradayPanels'
import { signedPremium } from '../../../optionsAnalytics/optionsFormat'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import styles from './VisualEmbed.module.css'

/** The picture cards (charts/widgets/captures/visualCapture.js builds them): one frame, one drawing per view, on the
 *  canvas of the member's main chart. Every figure is as captured; nothing here asks for data. */

const dayText = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', opts)
}
const clock12 = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''))
  return m ? `${((+m[1] + 11) % 12) + 1}:${m[2]} ${+m[1] < 12 ? 'AM' : 'PM'}` : String(t || '')
}
const toneClass = (t) => (t === 'gain' ? styles.gain : t === 'loss' ? styles.loss : '')

function useSize() {
  const ref = useRef(null)
  const [size, setSize] = useState({ w: 320, h: 120 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const read = () => setSize((s) => {
      const w = Math.round(el.clientWidth) || s.w, h = Math.round(el.clientHeight) || s.h
      return s.w === w && s.h === h ? s : { w, h }
    })
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size]
}

// ── Breadth heat ribbon ──
function Ribbon({ data }) {
  const dates = data.dates || []
  // A month's name under its first session, unless the one before it is too close to read.
  const months = dates.map((d, i) => ({ d, i })).filter(({ d, i }) => i && d.slice(0, 7) !== dates[i - 1].slice(0, 7))
  return (
    <div className={styles.ribbon}>
      {(data.rows || []).map((r) => (
        <div key={r.label} className={styles.band} role="img" aria-label={`${r.label}: ${r.values[r.values.length - 1]} at the end of ${dates.length} sessions`}>
          <span className={styles.bandName}>{r.label}</span>
          <span className={styles.cells} style={{ gridTemplateColumns: `repeat(${dates.length}, minmax(0, 1fr))` }}>
            {r.tiers.map((t, i) => <i key={dates[i]} data-tier={t} title={`${dayText(dates[i])} · ${r.label} ${r.values[i]}`} />)}
          </span>
          <span className={styles.bandNow} data-held={r.held ? '' : undefined} title={r.held ? 'Last reading; today\'s is not out yet' : undefined}>{r.held || r.values[r.values.length - 1]}</span>
        </div>
      ))}
      <div className={styles.months} aria-hidden="true">
        <span className={styles.monthTrack}>
          {months.map(({ d, i }) => <span key={d} style={{ left: `${(i / dates.length) * 100}%` }}>{dayText(d, { month: 'short' })}</span>)}
        </span>
      </div>
    </div>
  )
}

// ── Breadth today ──
function TodayCard({ c, id }) {
  const [ref, { w, h }] = useSize()
  const g = useMemo(() => {
    const dom = yDomain([...c.pts.map((p) => p[1]), ...(c.prior != null ? [c.prior] : [])])
    const pw = Math.max(40, w - 46), ph = Math.max(20, h - 18)
    const y = (v) => 4 + (ph - 4) * (1 - (v - dom.lo) / (dom.hi - dom.lo))
    const px = c.pts.map(([f, v]) => [f * pw, y(v)])
    const base = y(c.prior ?? c.pts[0][1])
    const d = monotonePath(px)
    const tip = px[px.length - 1]
    return { pw, ph, y, d, base, tip, band: `${d}L${tip[0].toFixed(1)},${base.toFixed(1)}L${px[0][0].toFixed(1)},${base.toFixed(1)}Z`,
      ticks: niceTicks(dom.lo, dom.hi, 3).filter((v) => v >= dom.lo && v <= dom.hi && y(v) > 8 && Math.abs(y(v) - tip[1]) > 13) }
  }, [c, w, h])
  const [above, below] = c.lower ? ['loss', 'gain'] : ['gain', 'loss']
  const side = c.pts[c.pts.length - 1][1] >= (c.prior ?? c.pts[0][1]) ? above : below
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={styles.name}>{c.label}</span>
        <b>{c.value}</b>
        <span className={toneClass(c.tone)}>{c.tone === 'gain' ? '▲' : c.tone === 'loss' ? '▼' : '•'} {c.change.replace(/^[+−-]/, '')}</span>
        <span className={styles.detail}>{c.detail}</span>
      </div>
      <div className={styles.plot} ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${c.label} through the session: ${c.value}`}>
          <clipPath id={`${id}a`}><rect x="0" y="-5" width={w} height={Math.max(0, g.base + 5)} /></clipPath>
          <clipPath id={`${id}b`}><rect x="0" y={g.base} width={w} height={h} /></clipPath>
          {g.ticks.map((v) => <text key={v} x={g.pw + 12} y={g.y(v)} dy="0.35em" className={styles.axis}>{fmtAxis(c.kind, v)}</text>)}
          <line x1="0" x2={g.pw} y1={g.base} y2={g.base} className={styles.base} />
          {[[above, 'a'], [below, 'b']].map(([tone, k]) => (
            <g key={k} clipPath={`url(#${id}${k})`} data-tone={tone}><path d={g.band} className={styles.fill} /><path d={g.d} className={styles.line} /></g>
          ))}
          <g data-tone={side}><circle cx={g.tip[0]} cy={g.tip[1]} r="3" className={styles.dot} />
            <text x={g.pw + 12} y={g.tip[1]} dy="0.35em" className={styles.now}>{fmtPanel(c.kind, c.pts[c.pts.length - 1][1]).replace('%', '')}</text></g>
          {AXIS_MARKS.filter((_, i) => w > 260 || i % (w > 170 ? 2 : 4) === 0).map(([m, label], i, all) => (
            <text key={m} x={((m - SESSION_OPEN_MIN) / (SESSION_CLOSE_MIN - SESSION_OPEN_MIN)) * g.pw} y={h - 3} className={styles.axis}
              textAnchor={i === 0 ? 'start' : i === all.length - 1 ? 'end' : 'middle'}>{label}</text>
          ))}
        </svg>
      </div>
    </div>
  )
}
const Today = ({ data, id }) => <div className={styles.today}>{(data.cards || []).map((c, i) => <TodayCard key={c.label} c={c} id={`${id}${i}`} />)}</div>

// ── Market Tide ──
const minuteOf = (t) => { const [h, m] = String(t).split(':'); return +h * 60 + +m }
/** Which points carry a time label: round clock times, the finest step that fits `max` of them. */
export function clockMarks(times, max) {
  const ms = times.map(minuteOf)
  const lo = ms[0], hi = ms[ms.length - 1]
  for (const step of [5, 10, 15, 30, 60, 120, 180]) {
    const at = []
    for (let m = Math.ceil(lo / step) * step; m <= hi; m += step) at.push(m)
    if (at.length <= max) return [...new Set(at.map((m) => ms.reduce((best, v, i) => (Math.abs(v - m) < Math.abs(ms[best] - m) ? i : best), 0)))]
  }
  return [0, ms.length - 1]
}
function Tide({ data }) {
  const [ref, { w, h }] = useSize()
  const pts = data.pts || []
  const g = useMemo(() => {
    const vals = pts.flatMap((p) => [p[1], p[2]])
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1
    const pw = Math.max(40, w - 66), ph = Math.max(20, h - 24)
    const x = (i) => (i / Math.max(1, pts.length - 1)) * pw
    const y = (v) => 8 + (ph - 8) * (1 - (v - lo) / span)
    const path = (k) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('')
    const marks = clockMarks(pts.map((p) => p[0]), w > 420 ? 6 : 3)
    return { pw, y, x, call: path(1), put: path(2), marks, ticks: [...new Set([0, ...niceTicks(lo, hi, 4)])].filter((v) => v >= lo && v <= hi) }
  }, [pts, w, h])
  const last = pts[pts.length - 1]
  return (
    <div className={styles.tide}>
      <div className={styles.figures}>
        {data.figures.map((f, i) => (
          <span key={f.label} className={styles.figure}><span className={styles.key} data-line={['call', 'put'][i]}>{f.label}</span><b className={toneClass(f.tone)}>{f.value}</b></span>
        ))}
      </div>
      <div className={styles.plot} ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`Net call and net put premium by minute: ${data.figures.map((f) => `${f.label} ${f.value}`).join(', ')}`}>
          {g.ticks.map((v) => (
            <g key={v}><line x1="0" x2={g.pw} y1={g.y(v)} y2={g.y(v)} className={v === 0 ? styles.base : styles.grid} />
              <text x={g.pw + 8} y={g.y(v)} dy="0.35em" className={styles.axis}>{v === 0 ? '$0' : signedPremium(v)}</text></g>
          ))}
          <g data-tone="gain"><path d={g.call} className={styles.line} />{last && <circle cx={g.x(pts.length - 1)} cy={g.y(last[1])} r="3" className={styles.dot} />}</g>
          <g data-tone="loss"><path d={g.put} className={styles.line} />{last && <circle cx={g.x(pts.length - 1)} cy={g.y(last[2])} r="3" className={styles.dot} />}</g>
          {g.marks.map((i) => (
            <text key={i} x={g.x(i)} y={h - 4} className={styles.axis} textAnchor={g.x(i) < 24 ? 'start' : g.x(i) > g.pw - 24 ? 'end' : 'middle'}>{w > 420 ? clock12(pts[i][0]) : clock12(pts[i][0]).slice(0, -3)}</text>
          ))}
        </svg>
      </div>
      <p className={styles.note}>{data.note}{data.partial ? ' Part of the tape was missing when this was saved.' : ''}</p>
    </div>
  )
}

// ── The week ahead ──
function Week({ data }) {
  return (
    <div className={styles.week}>
      {(data.days || []).map((d) => (
        <section key={d.date} className={styles.day} aria-label={dayText(d.date, { weekday: 'long', month: 'long', day: 'numeric' })}>
          <h4>{dayText(d.date, { weekday: 'short' })} <span>{dayText(d.date, { month: 'short', day: 'numeric' })}</span></h4>
          {d.names.length > 0 && (
            <ul className={styles.names}>
              {d.names.map((n) => (
                <li key={n.sym}><img src={`/api/ticker-logo/${n.sym}?v=2`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />
                  <b>{n.sym}</b><span>{n.when}</span></li>
              ))}
            </ul>
          )}
          {d.moreNames > 0 && <p className={styles.more}>+{d.moreNames} more reporting</p>}
          {d.events.length > 0 && (
            <ul className={styles.events}>
              {d.events.map((e, i) => <li key={`${e.name}${i}`} data-key={e.key || undefined}><span>{e.time}</span><b>{e.name}</b>{e.figures && <span>{e.figures}</span>}</li>)}
            </ul>
          )}
          {d.moreEvents > 0 && <p className={styles.more}>+{d.moreEvents} more events</p>}
          {!d.names.length && !d.events.length && <p className={styles.more}>Nothing scheduled</p>}
        </section>
      ))}
    </div>
  )
}

const VIEWS = { ribbon: Ribbon, today: Today, tide: Tide, week: Week }

export default function VisualEmbed({ attrs, height = 320 }) {
  const p = attrs?.params || {}
  const { cs } = useChartSurfaceSettings()
  const style = useMemo(() => {
    const t = chartLookTheme(cs)
    return basicLookStyle({ bgMode: t.bgGradient ? 'gradient' : 'solid', bg: t.bg, ...(t.bgGradient ? { bgGradient: t.bgGradient } : {}) })
  }, [cs])
  const View = VIEWS[p.view]
  const day = p.view === 'week' ? `Week of ${dayText(p.day)}` : dayText(p.day)
  return (
    // The outer box is what the narrow layouts measure. A height the member dragged is kept; otherwise the week is as
    // tall as its days, and a phone gives the six Breadth charts the room they need (VisualEmbed.module.css).
    <div className={styles.box} role="figure" aria-label={embedAutoCaption(attrs)}>
    <div className={styles.root} style={{ '--h': `${height}px`, ...style }} data-visual={p.view} data-sized={attrs?.layout?.height === height || undefined}>
      <div className={styles.head}>
        <span className={styles.title}>{p.title}</span>
        <span className={styles.when}>{day}{p.clock ? ` · ${/^\d{1,2}:\d{2}$/.test(p.clock) ? clock12(p.clock) : p.clock} ET` : ''}</span>
        <span className={styles.brand}>UCT</span>
      </div>
      {View && p.data ? <View data={p.data} id={String(attrs?.embedId || p.view).replace(/\W/g, '')} /> : <p className={styles.note}>This picture could not be drawn.</p>}
    </div>
    </div>
  )
}

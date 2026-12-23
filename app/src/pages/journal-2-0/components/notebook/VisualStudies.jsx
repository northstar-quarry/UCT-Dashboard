import { useMemo } from 'react'
import { fmtAxis, monotonePath, niceTicks, yDomain } from '../../../breadth/today/intradayPanels'
import { fmtSigned } from '../../../breadth/analogues/analoguesFormat'
import { sparkGeometry } from '../../../positioning/positioningComposite'
import CoinGeckoCredit, { chgWithSpan } from '../../../../components/attribution/CoinGeckoCredit'
import { unpackDots } from '../../../charts/widgets/captures/visualDots'
import styles from './VisualEmbed.module.css'
import { useSize, dayText, toneClass } from './visualParts'

/** Five of the notebook's picture cards (charts/widgets/captures/visualStudies.js builds them). VisualEmbed.jsx frames them. */

// ── COT heat map ──
const SIDES = [['Comm.', 'Commercials'], ['Large', 'Large specs'], ['Small', 'Small specs']]
export function CotMap({ data }) {
  return (
    <>
      <div className={styles.cot}>
        {(data.sectors || []).map((s) => (
          <table key={s.name} className={styles.cotSector} aria-label={`COT index, ${s.name}`}>
            <thead><tr><th scope="col">{s.name}</th>{SIDES.map(([short, full]) => <th key={short} scope="col" title={full}>{short}</th>)}</tr></thead>
            <tbody>
              {s.rows.map(([name, sym, ...cells]) => (
                <tr key={sym}>
                  <th scope="row"><span>{name}</span> <i>{sym}</i></th>
                  {cells.map((c, i) => <td key={SIDES[i][0]}><b data-cot={c?.[1]}>{c ? c[0] : '—'}</b></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
      <p className={styles.foot}>
        <span className={styles.scale} aria-hidden="true">{['d3', 'd2', 'd1', 'mid', 'u1', 'u2', 'u3'].map((t) => <b key={t} data-cot={t} />)}</span>
        <span>Most net short in 3 years ← → most net long</span><span>{data.note}</span>
      </p>
    </>
  )
}

// ── Who is crowded ──
export function Crowded({ data }) {
  return (
    <>
      <div className={styles.crowd}>
        {(data.rows || []).map((r) => {
          const g = sparkGeometry(r.spark, r.band && { lo: r.band[0], hi: r.band[1] })
          return (
            <div key={r.label} className={styles.crowdRow}>
              <div className={styles.crowdName}><b>{r.label}</b><span>{r.note}</span></div>
              <div className={styles.crowdTrack} role="img" aria-label={`${r.label}: ${r.lean}`}>
                <div className={styles.track}>{r.at != null && <i style={{ left: `${r.at}%` }} />}</div>
                <div className={styles.ends}><span>Fear<i> / short</i></span><b>{r.lean}</b><span>Greed<i> / long</i></span></div>
              </div>
              <div className={styles.spark}>
                {g && <>
                  <svg viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
                    {g.band && <rect x="0" width="120" y={g.band.y} height={g.band.h} />}<path d={g.d} vectorEffect="non-scaling-stroke" />
                  </svg>
                  <i data-tone={r.tone || undefined} style={{ left: `${g.last.x / 1.2}%`, top: `${g.last.y / 0.28}%` }} />
                </>}
              </div>
              <div className={styles.crowdNow}><b>{r.value}</b><span>{r.rank}</span></div>
              <span className={styles.crowdDate} data-old={r.old || undefined}>{r.date}</span>
            </div>
          )
        })}
      </div>
      <p className={styles.note}>{data.note}</p>
    </>
  )
}

// ── Every session since 2008 ──
const STEPS = 16, LAYERS = 6
export function HistoryMap({ data, day }) {
  const [ref, { w, h }] = useSize()
  const dots = useMemo(() => unpackDots(data.dots), [data.dots])
  const left = 40, pw = Math.max(40, w - left - 8), ph = Math.max(40, h - 40)
  const X = (u) => left + u * pw, Y = (u) => 6 + (1 - u) * ph
  // One path per color and slice of time: the page's painter's order, without thousands of elements.
  const paths = useMemo(() => {
    const out = Array.from({ length: LAYERS * STEPS }, () => '')
    dots.forEach(([x, y, c], i) => { out[Math.floor((i / dots.length) * LAYERS) * STEPS + c] += `M${(left + x * pw).toFixed(1)},${(6 + (1 - y) * ph).toFixed(1)}h0` })
    return out
  }, [dots, pw, ph])
  const unit = (v, a) => (v - a.lo) / (a.hi - a.lo)
  const ticks = (a, n) => niceTicks(a.lo, a.hi, n).filter((v) => v >= a.lo && v <= a.hi)
  const trail = (data.trail || []).map(([x, y]) => [X(x), Y(y)])
  const now = trail[trail.length - 1]
  const name = dayText(day, { month: 'short', day: 'numeric' })
  return (
    <>
      <div className={`${styles.plot} ${styles.map}`} ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${data.count} sessions: ${data.x.label} against ${data.y.label}, colored by the S&P over the next ${data.next}, ${name} marked`}>
          {ticks(data.y, 5).map((v) => <g key={v}><line x1={left} x2={left + pw} y1={Y(unit(v, data.y))} y2={Y(unit(v, data.y))} className={styles.grid} />
            <text x={left - 6} y={Y(unit(v, data.y))} dy="0.35em" textAnchor="end" className={styles.axis}>{fmtAxis('pct', v)}%</text></g>)}
          {ticks(data.x, w > 420 ? 6 : 4).map((v) => <g key={v}><line y1="6" y2={6 + ph} x1={X(unit(v, data.x))} x2={X(unit(v, data.x))} className={styles.grid} />
            <text x={X(unit(v, data.x))} y={ph + 20} textAnchor="middle" className={styles.axis}>{fmtAxis('pct', v)}%</text></g>)}
          <g className={styles.dots} strokeWidth={w > 560 ? 4 : 2.6}>{paths.map((d, i) => d && <path key={i} d={d} data-side={i % STEPS < STEPS / 2 ? 'lo' : 'hi'} style={{ '--p': `${Math.round((Math.abs((i % STEPS) - 7.5) / 7.5) * 100)}%` }} />)}</g>
          <text x={left + pw / 2} y={h - 4} textAnchor="middle" className={styles.axis}>{data.x.label}</text>
          {trail.length > 1 && [styles.halo, styles.trail].map((c) => <path key={c} className={c} d={trail.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')} />)}
          {now && <><circle cx={now[0]} cy={now[1]} r="6" className={styles.here} />
            <text x={now[0] + (now[0] > left + 70 ? -11 : 11)} y={now[1]} dy="0.35em" textAnchor={now[0] > left + 70 ? 'end' : 'start'} className={styles.hereText}>{name}</text></>}
        </svg>
      </div>
      <p className={styles.foot}><span>Up: {data.y.label}</span><span>S&amp;P next {data.next}: lower <i className={styles.ramp} aria-hidden="true" /> higher (±10%)</span><span>Dashed line: the last {data.sessions} sessions</span></p>
    </>
  )
}

// ── Most similar to today ──
export function Similar({ data }) {
  const span = Math.max(0.5, ...data.dots.map(([, v]) => Math.abs(v)))
  const placed = []
  return (
    <>
      <p className={styles.lead}>{data.head}</p>
      <div className={styles.figures}>
        {data.figures.map((f) => <span key={f.label} className={styles.figure}><span className={styles.key}>{f.label}</span><b className={toneClass(f.tone)}>{f.value}</b>{f.more && <span className={styles.key}>{f.more}</span>}</span>)}
      </div>
      <div className={styles.strip} role="img" aria-label={`${data.axis} of the ${data.dots.length} closest days, from ${fmtSigned(-span)} to ${fmtSigned(span)}`}>
        <span />
        {data.dots.map(([date, v]) => {
          const at = 2 + ((v + span) / (2 * span)) * 96
          const lane = placed.filter((p) => Math.abs(p - at) < 2).length
          placed.push(at)
          return <i key={date} data-tone={v > 0 ? 'gain' : v < 0 ? 'loss' : undefined} title={`${dayText(date)} · ${fmtSigned(v)}`}
            style={{ left: `${at}%`, top: `calc(50% + ${(lane % 2 ? 1 : -1) * Math.ceil(lane / 2) * 15}px)` }} />
        })}
      </div>
      <div className={styles.stripEnds}><span>{fmtSigned(-span)}</span><span>0% · {data.axis}</span><span>{fmtSigned(span)}</span></div>
      <p className={styles.note}>{data.note}</p>
    </>
  )
}

// ── Index tiles ──
function TileLine({ t }) {
  const g = useMemo(() => {
    const { lo, hi } = yDomain([...t.pts.map((p) => p[1]), ...(t.base ? [t.base] : [])])
    const y = (v) => 40 * (1 - (v - lo) / (hi - lo))
    const px = t.pts.map(([f, v]) => [f * 100, y(v)])
    const d = monotonePath(px)
    return { d, base: t.base && y(t.base), fill: `${d}L${px[px.length - 1][0].toFixed(1)},40L${px[0][0].toFixed(1)},40Z` }
  }, [t])
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      {g.base != null && <line x1="0" x2="100" y1={g.base} y2={g.base} className={styles.base} vectorEffect="non-scaling-stroke" />}
      <path d={g.fill} className={styles.fill} /><path d={g.d} className={styles.line} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
export function IndexTiles({ data }) {
  return (
    <div className={styles.tiles}>
      {(data.tiles || []).map((t) => (
        <div key={t.sym} className={styles.tile} data-tone={t.tone || undefined}>
          <div className={styles.tileHead}><b>{t.sym}</b><span>{t.label}</span></div>
          <div className={styles.tileNow}><b>{t.price}</b><span className={toneClass(t.tone)}>{chgWithSpan(t.chg, t.source)}</span></div>
          <div className={styles.tileLine}>{t.pts.length > 1 && <TileLine t={t} />}</div>
          <CoinGeckoCredit source={t.source} />
        </div>
      ))}
    </div>
  )
}

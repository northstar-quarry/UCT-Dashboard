import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Input from '../../../components/ui/Input'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { createPortal } from 'react-dom'
import ColorPanel from '../../../components/chart/ColorPanel'
import { PORTAL_POPUP_ATTR } from '../../../components/chart/ColorPicker'
import useSavedColors from '../../../hooks/useSavedColors'
import { CheckRow, sig } from '../signature/sigKit'
import { AXIS_TEXT, PRICE_LINE, fmtDay } from '../signature/sigFormat'
import CardCapture from './CardCapture'
import MetricMenu, { UniverseMenu } from './MetricMenu'
import InfoDot, { InfoRow } from './InfoDot'
import { PANEL_ABOUT } from './panelAbout'
import {
  SESSION_SECONDS, OPT_LABELS, TITLE_MAX,
  clipToSession, axisTicks, clockLabel, seriesStats, niceTicks, yDomain, indexAt, spreadTags,
  fmtPanel, fmtChange, fmtAxis, changeTone, changeToneOf, panelOpts, panelColor, smoothForDisplay, lightSmooth, monotonePath, linearPath,
  pairNet, NET_KEY, netPath, UP_KEY, DOWN_KEY, toneVars, universeShort, startClock,
} from './intradayPanels'
import styles from './IntradayGrid.module.css'
import SectorBars from './SectorBars'

// (owner 2026-12-02) the axis column starts COL_X past the plot, so the end dot (r 5.5) never touches the value chip
const COL_X = 14
const AXIS_W = 34     // the least right gutter when the y-axis labels are on (it grows to fit them)
const EDGE_W = 10     // right gutter otherwise: room for the glowing dot at 4:00
const X_AXIS_H = 18   // the time axis under the plot
const TOP = 6


function useBoxSize(ref) {
  const [size, setSize] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const read = () => {
      const w = Math.round(el.clientWidth), h = Math.round(el.clientHeight)
      setSize(prev => (prev && prev.w === w && prev.h === h ? prev : w > 0 && h > 0 ? { w, h } : prev))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

/**
 * One intraday card (direction A, "calm cards", owner 2026-12-01). Header: the metric as a quiet text
 * button with its universe chip, then the big value, a change pill and the faint day range. Chart:
 * 9:30 → 4:00 ET, three faint gridlines, the prior close dashed and labeled, a faint "now" line, the
 * latest point as a glowing dot.
 *
 *   single line, default color  → split at the prior close: the line and a soft fill are up-colored
 *                                  above it and down-colored below it
 *   single line, member's color → that color, with a faint fill
 *   paired panel                → two lines (up / down), no fill, a legend top-right, "18 : 61" and
 *                                  the net in a neutral pill colored by which side leads
 *
 * The cursor (this panel only, `hoverT`) reads raw samples, never the smoothed line.
 */
function IntradayPanel({
  panel, def, session, openEpoch, priorCloses, hoverT, onHover, onChangeMetric, onChangeUniverse, onPatch,
  onRemove, canRemove, live, universe = 'uct', emptyNote = null, spyPath = null, nowT = null,
  domId, highlighted = false, onEnter, onLeave,
}) {
  const boxRef = useRef(null)
  // the camera's panel: opened by the camera or by "Capture image" in ⋯ (owner 2026-12-02)
  const [shotOpen, setShotOpen] = useState(false)
  const size = useBoxSize(boxRef)
  const gid = useId().replace(/:/g, '')
  const opts = useMemo(() => panelOpts(panel), [panel])
  const pairDef = def.series.length > 1 ? def : null
  // (owner 2026-12-01) a paired card draws its NET (up − down) as one line against the prior net, like every other
  // card; "Both lines" in its settings brings the two raw lines back.
  const asNet = !!pairDef && !opts.both
  const vdef = useMemo(() => (asNet ? { ...def, kind: 'net', zero: true, series: [{ key: NET_KEY, label: 'Net' }] } : def), [def, asNet])
  const vpath = useMemo(() => {
    if (!asNet) return session.path
    const [u, d] = def.series
    return { ...session.path, [NET_KEY]: netPath(session.path?.[u.key], session.path?.[d.key]) }
  }, [asNet, def, session.path])
  const vpriors = useMemo(() => {
    if (!asNet) return priorCloses
    const [u, d] = def.series
    const pu = priorCloses[u.key], pd = priorCloses[d.key]
    return { ...priorCloses, [NET_KEY]: pu != null && pd != null ? pu - pd : null }
  }, [asNet, def, priorCloses])
  const single = vdef.series.length === 1
  // the raw up / down readings of a netted pair, for its header line
  const rawPair = useMemo(() => (asNet ? def.series.map(s => {
    const pts = clipToSession(session.path?.[s.key], openEpoch)
    return { ...s, pts, now: pts.length ? pts[pts.length - 1][1] : null }
  }) : null), [asNet, def, session.path, openEpoch])

  const series = useMemo(() => vdef.series.map((s, i) => {
    const pts = clipToSession(vpath?.[s.key], openEpoch)
    const prior = vpriors[s.key] ?? null
    const stats = seriesStats(pts, prior)
    return {
      ...s, color: panelColor(panel, s, i, stats?.change ?? null), custom: !!panel.colors?.[s.key], pts, prior,
      line: opts.smooth ? lightSmooth(smoothForDisplay(pts)) : pts,
      stats,
    }
  }), [vdef, panel, vpath, openEpoch, vpriors, opts.smooth])
  const drawn = useMemo(() => series.filter(s => s.pts.length > 0), [series])

  const geom = useMemo(() => {
    if (!size || openEpoch == null || !drawn.length) return null
    const showPrior = single && opts.prior
    const vals = []
    for (const s of drawn) { for (const p of s.pts) vals.push(p[1]); if (showPrior && s.prior != null) vals.push(s.prior) }
    const dom = yDomain(vals, { zero: !!vdef.zero })
    // the y-axis gutter fits its widest label ("−1,300" was clipped in a fixed 42 px, owner 2026-12-01)
    const tickVals = niceTicks(dom.lo, dom.hi, 3).filter(v => v >= dom.lo && v <= dom.hi)
    const priorTexts = showPrior ? drawn.filter(s => s.prior != null).map(s => fmtPanel(vdef.kind, s.prior)) : []
    const axisW = opts.yaxis
      ? Math.max(AXIS_W, Math.ceil(Math.max(0, ...tickVals.map(v => fmtAxis(vdef.kind, v).length), ...priorTexts.map(t => t.length), ...drawn.map(s => fmtPanel(vdef.kind, s.stats.now).length)) * 6.6) + 16 + (COL_X - 8))
      : EDGE_W
    const plotW = Math.max(40, size.w - axisW)
    const plotH = Math.max(30, size.h - X_AXIS_H - TOP)
    const X = t => ((t - openEpoch) / SESSION_SECONDS) * plotW
    const Y = v => TOP + plotH - ((v - dom.lo) / (dom.hi - dom.lo)) * plotH
    const bottom = TOP + plotH
    const lines = drawn.map(s => {
      const px = s.line.map(([t, v]) => [X(t), Y(v)])
      const d = opts.smooth ? monotonePath(px) : linearPath(px)
      const last = s.pts[s.pts.length - 1]
      const baseY = Y(s.stats.base)
      const x0 = px[0][0].toFixed(1), x1 = px[px.length - 1][0].toFixed(1)
      return {
        ...s, d,
        // the band between the line and the baseline (the prior close, else the open) — for the split
        band: px.length > 1 ? `${d}L${x1},${baseY.toFixed(1)}L${x0},${baseY.toFixed(1)}Z` : '',
        area: px.length > 1 ? `${d}L${x1},${bottom}L${x0},${bottom}Z` : '',
        baseY,
        split: single && !s.custom,
        tipX: X(last[0]), tipY: Y(last[1]),
        priorY: showPrior && s.prior != null ? Y(s.prior) : null,
        hi: { x: X(s.stats.hiT), y: Y(s.stats.hi), v: s.stats.hi },
        lo: { x: X(s.stats.loT), y: Y(s.stats.lo), v: s.stats.lo },
        tagText: fmtPanel(vdef.kind, s.stats.now),
      }
    })
    // (owner 2026-12-02) the CURRENT value is the chip on the axis, at the line's end and in its color, like the last
    // price on a price chart; the prior close is faint text at its dotted line, stepping aside from a chip. Two lines'
    // chips are spread so they never overlap. A y-axis number under either one is hidden.
    const CHIP_H = 16
    const chipYs = opts.yaxis ? spreadTags(lines.map(l => l.tipY), CHIP_H + 2, TOP + CHIP_H / 2, bottom - CHIP_H / 2) : []
    lines.forEach((l, i) => {
      l.chipY = opts.yaxis ? chipYs[i] : null
      if (l.priorY == null || !opts.yaxis) return
      const near = chipYs.find(cy => Math.abs(cy - l.priorY) < CHIP_H)
      const y = near == null ? l.priorY : near + (l.priorY >= near ? CHIP_H : -CHIP_H)
      l.priorTextY = Math.min(bottom - 4, Math.max(TOP + 6, y))
    })
    const marks = [...chipYs, ...lines.filter(l => l.priorTextY != null).map(l => l.priorTextY)]
    const ticks = tickVals.map(v => ({ v, y: Y(v), hidden: marks.some(cy => Math.abs(cy - Y(v)) < 14) }))
    // SPY beneath (a settings switch): the session's SPY on its own scale, faint, behind the data.
    let spy = null
    if (opts.spy && !def.market && spyPath?.length > 1) {
      const sp = clipToSession(spyPath, openEpoch)
      if (sp.length > 1) {
        let lo = Infinity, hi = -Infinity
        for (const [, v] of sp) { if (v < lo) lo = v; if (v > hi) hi = v }
        if (hi === lo) { hi += 1; lo -= 1 }
        const SY = v => TOP + plotH * 0.08 + (1 - (v - lo) / (hi - lo)) * plotH * 0.84
        const px = sp.map(([t, v]) => [X(t), SY(v)])
        spy = { d: monotonePath(px), x: px[px.length - 1][0], y: px[px.length - 1][1] }
      }
    }
    const nowX = nowT != null ? X(nowT) : null
    return {
      plotW, plotH, X, Y, lines, ticks, bottom, spy,
      axis: axisTicks(openEpoch).map(h => ({ ...h, x: X(h.t) })),
      zeroY: vdef.zero && dom.lo < 0 && dom.hi > 0 ? Y(0) : null,
      nowX: nowX != null && nowX > 0 && nowX < plotW ? nowX : null,
    }
  }, [size, openEpoch, drawn, def, vdef, opts, spyPath, single, nowT])

  const hover = useMemo(() => {
    if (!geom || hoverT == null) return null
    const x = geom.X(hoverT)
    if (x < 0 || x > geom.plotW) return null
    // Raw samples: the cursor reads what was recorded, never the smoothed line.
    const at = geom.lines.map(l => {
      const i = indexAt(l.pts, hoverT)
      if (i == null) return null
      const v = l.pts[i][1]
      // a split line is up-colored above its baseline and down-colored below: so is its cursor dot (owner 2026-12-01)
      const color = l.split ? (v >= l.stats.base ? 'var(--br-up)' : 'var(--br-down)') : l.color
      return { key: l.key, t: l.pts[i][0], v, x: geom.X(l.pts[i][0]), y: geom.Y(v), color }
    })
    return { x, at, label: clockLabel(hoverT) }
  }, [geom, hoverT])
  const hoverFor = key => hover?.at?.find(a => a?.key === key) ?? null

  const onMove = e => {
    if (!geom || openEpoch == null) return
    const r = boxRef.current.getBoundingClientRect()
    const x = Math.min(Math.max(e.clientX - r.left, 0), geom.plotW)
    onHover(openEpoch + Math.round((x / geom.plotW) * SESSION_SECONDS))
  }

  const shownOf = s => { const hv = hoverFor(s.key); return hv ? hv.v : s.stats?.now }
  const hoverRaw = r => {
    if (hoverT == null || !r.pts.length) return null
    const i = indexAt(r.pts, hoverT)
    return i == null ? null : r.pts[i][1]
  }
  // ── the header (owner 2026-12-02, "easier to tell what the reading is"): two lines —
  //   name ▾                         VALUE
  //   detail (range / counts / time)  ▲ change today
  // the reading always in the same top-right corner, the detail under the name with the card's width to itself.
  let value = null
  let change = null
  let detail = null
  const changeEl = (amount, tone, unit, title) => (
    <span className={styles.change} data-tone={tone ?? undefined} data-testid="panel-change" title={title}>
      <span className={styles.arrow} aria-hidden="true">{tone === 'gain' ? '▲' : tone === 'loss' ? '▼' : '•'}</span>
      {amount}{unit && <span className={styles.changeUnit}> {unit}</span>}
    </span>
  )
  const unsigned = s => (s || '0').replace(/^[+−-]/, '')
  if (single) {
    const s = series[0]
    if (!s.stats) {
      detail = <span className={styles.faint}>No samples yet</span>
    } else {
      const hv = hoverFor(s.key)
      const shown = shownOf(s)
      const chg = shown - s.stats.base
      const tone = changeTone(chg, changeToneOf(s))
      value = <span className={styles.bigValue} data-testid="panel-now">{fmtPanel(vdef.kind, shown)}</span>
      const at = startClock(vdef.startMin)
      const since = vdef.lateStart ? `since ${at}` : 'since open'
      change = changeEl(unsigned(fmtChange(vdef.kind, chg)), tone, s.stats.baseIsPrior ? null : since,
        s.stats.baseIsPrior ? 'Change vs the prior close'
          : vdef.lateStart ? `Change since ${at} (the line starts once the day has a range)` : 'Change since the open')
      detail = hv ? (
        <span className={styles.faint}>at {clockLabel(hv.t)}</span>
      ) : asNet ? (
        <span className={styles.faint} data-testid="panel-pair">
          {rawPair.map((r, i) => (
            <span key={r.key}>{i ? ' · ' : ''}{fmtPanel(def.kind, hoverRaw(r) ?? r.now)} {r.label.toLowerCase()}</span>
          ))}
        </span>
      ) : (
        <span className={styles.faint} data-testid="panel-range" title="Day low – high">
          {!opts.prior && s.stats.baseIsPrior ? `Prior ${fmtPanel(vdef.kind, s.stats.base)} · ` : ''}
          Day {fmtPanel(vdef.kind, s.stats.lo)} – {fmtPanel(vdef.kind, s.stats.hi)}
        </span>
      )
    }
  } else {
    // a pair drawn as both lines reads like its net card: the net on the right, the two counts under the name
    const [a, b] = series
    if (!a.stats || !b.stats) {
      detail = <span className={styles.faint}>No samples yet</span>
    } else {
      const ua = shownOf(a), ub = shownOf(b)
      const net = pairNet(def.kind, ua, ub)
      value = <span className={styles.bigValue} data-testid="panel-now">{net?.label ?? '—'}</span>
      const pa = a.prior, pb = b.prior
      if (pa != null && pb != null) {
        const chg = (ua - ub) - (pa - pb)
        change = changeEl(unsigned(fmtChange('net', chg)), changeTone(chg), null, `Net vs the prior close's net (${a.label} minus ${b.label})`)
      }
      detail = (
        <span className={styles.faint} data-testid="panel-pair">
          {fmtPanel(def.kind, ua)} {a.label.toLowerCase()} · {fmtPanel(def.kind, ub)} {b.label.toLowerCase()}
          {hover?.at?.some(Boolean) ? ` · at ${hover.label}` : ''}
        </span>
      )
    }
  }

  return (
    <section className={styles.panel} data-testid="intraday-panel" data-metric={def.id} id={domId} data-info-host="" data-capture-root=""
             data-highlight={highlighted || undefined} onPointerEnter={onEnter} onPointerLeave={onLeave}
             style={{ '--sig-grid': 'var(--border)', '--sig-axis': AXIS_TEXT, ...toneVars(panel) }}>
      <div className={styles.head}>
        <div className={styles.headMain}>
          <div className={styles.titleRow}>
            {panel.title && <span className={styles.customTitle} data-testid="panel-title">{panel.title}</span>}
            <MetricMenu value={def.id} universe={universe} onChange={onChangeMetric} />
            {/* (owner 2026-12-02, experiment) the reading sits right after the name, not floating at the far right */}
            {(value || change) && (
              <span className={styles.reading} data-testid="panel-reading">
                {value}
                {change}
              </span>
            )}
            {PANEL_ABOUT[def.id] && (
              <InfoDot title={def.label}>
                <p>{PANEL_ABOUT[def.id].what}</p>
                <InfoRow k="How to read">{PANEL_ABOUT[def.id].read}</InfoRow>
                {single && <InfoRow k="The chart">{asNet ? 'The net (first minus second) through the session; the dashed line is the prior close’s net.' : 'The session from 9:30 to 4:00 ET; the dashed line is the prior close. Green above it, red below.'}</InfoRow>}
              </InfoDot>
            )}
            {def.custom && def.about && (
              <InfoDot title={def.label}>
                <p>{def.about}</p>
                <InfoRow k="Your metric">Built from your description and counted across {(def.universe ?? 'uct') === 'us' ? 'U.S. stocks' : `${universeShort(def.universe ?? 'uct')} stocks`} every 2 seconds{def.by ? `, split by ${def.by}` : ''}.</InfoRow>
              </InfoDot>
            )}
            {/* (owner 2026-12-01) the default universe's chip is quiet until the card is hovered: on all six it was noise */}
            {!def.market && (
              <span className={styles.uniWrap} data-default={universe === 'uct' || undefined}>
                <UniverseMenu value={universe} def={def} onChange={onChangeUniverse} />
              </span>
            )}
          </div>
          <div className={styles.detailRow}>{detail}</div>
        </div>
        <div className={styles.actions} data-snapshot-skip="">
          <CardCapture label={`${panel.title || def.label} chart`} open={shotOpen} onOpenChange={setShotOpen}
                       footer={['UCT Intelligence', 'Breadth', def.market ? null : universeShort(universe),
                         session.date ? fmtDay(session.date) : null, live && nowT ? `Live ${clockLabel(nowT)} ET` : 'At the close']
                         .filter(Boolean).join(' · ')}
                       filename={`uct-breadth-${def.id}${universe !== 'uct' ? `-${universe}` : ''}-${session.date ?? 'today'}.png`} />
          <PanelSettings panel={panel} def={def} series={series} opts={opts} onPatch={onPatch}
                         lineIsSingle={single} onRemove={canRemove ? onRemove : null} onCapture={() => setShotOpen(true)} />
          {/* (owner 2026-12-01) one click to remove, shown on hover beside ⋯ (also in the ⋯ menu); the header offers Undo */}
          {canRemove && (
            <button type="button" className={styles.iconAction} onClick={onRemove} aria-label={`Remove ${def.label} chart`}
                    data-testid="panel-remove">
              <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
                <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>
      </div>
      {def.by ? <SectorBars def={def} live={live} /> : (
      <div className={styles.plot} ref={boxRef} onPointerMove={onMove} onPointerLeave={() => onHover(null)}
           data-testid="panel-plot">
        {size && geom && (
          <svg width={size.w} height={size.h} className={styles.svg} role="img"
               aria-label={`${panel.title || def.label}, ${session.date ?? ''} session`}>
            <defs>
              {geom.lines.map((l, i) => (
                <g key={l.key}>
                  <linearGradient id={`${gid}a${i}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: l.color, stopOpacity: 0.14 }} />
                    <stop offset="100%" style={{ stopColor: l.color, stopOpacity: 0 }} />
                  </linearGradient>
                  {/* (owner 2026-12-02) the split fill fades: strongest at the line's extreme, nearly gone at the prior close */}
                  <linearGradient id={`${gid}u${i}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={Math.min(l.hi.y, l.baseY - 1)} y2={l.baseY}>
                    <stop offset="0%" style={{ stopColor: 'var(--br-up)', stopOpacity: 0.26 }} />
                    <stop offset="100%" style={{ stopColor: 'var(--br-up)', stopOpacity: 0.02 }} />
                  </linearGradient>
                  <linearGradient id={`${gid}d${i}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={l.baseY} y2={Math.max(l.lo.y, l.baseY + 1)}>
                    <stop offset="0%" style={{ stopColor: 'var(--br-down)', stopOpacity: 0.02 }} />
                    <stop offset="100%" style={{ stopColor: 'var(--br-down)', stopOpacity: 0.24 }} />
                  </linearGradient>
                  <clipPath id={`${gid}hi${i}`}><rect x="-10" y="-10" width={size.w + 20} height={Math.max(0, l.baseY + 10)} /></clipPath>
                  <clipPath id={`${gid}lo${i}`}><rect x="-10" y={l.baseY} width={size.w + 20} height={Math.max(0, size.h - l.baseY + 10)} /></clipPath>
                </g>
              ))}
            </defs>
            {opts.grid && geom.ticks.map(t => (
              <line key={`y${t.v}`} x1="0" x2={geom.plotW} y1={t.y} y2={t.y} className={styles.gridLine} />
            ))}
            {opts.yaxis && geom.ticks.map(t => !t.hidden && (
              <text key={`yl${t.v}`} x={geom.plotW + COL_X} y={t.y} dy="0.35em" className={styles.axisY}>{fmtAxis(vdef.kind, t.v)}</text>
            ))}
            {geom.axis.map((h, i) => (hover && Math.abs(h.x - hover.x) < 38 ? null :
              <text key={`hl${h.t}`} x={h.x} y={geom.bottom + 14}
                    textAnchor={i === 0 ? 'start' : i === geom.axis.length - 1 ? 'end' : 'middle'}
                    className={styles.axisX}>{h.label}</text>
            ))}
            {/* (owner 2026-12-03) no vertical line at the latest reading: the dot and the axis chip mark it */}
            {geom.zeroY != null && (
              <line x1="0" x2={geom.plotW} y1={geom.zeroY} y2={geom.zeroY} className={styles.zero} data-testid="panel-zero" />
            )}
            {geom.spy && (
              <g data-testid="panel-spy" aria-hidden="true">
                <path d={geom.spy.d} className={styles.spyLine} style={{ stroke: PRICE_LINE }} />
                <text x={geom.spy.x + 5} y={geom.spy.y} dy="0.35em" className={styles.spyLabel}>SPY</text>
              </g>
            )}
            {single && opts.area && geom.lines.map((l, i) => (l.split ? (
              <g key={`a${l.key}`} data-testid="panel-area" data-split="">
                <path d={l.band} fill={`url(#${gid}u${i})`} clipPath={`url(#${gid}hi${i})`} />
                <path d={l.band} fill={`url(#${gid}d${i})`} clipPath={`url(#${gid}lo${i})`} />
              </g>
            ) : (
              <path key={`a${l.key}`} d={l.area} fill={`url(#${gid}a${i})`} stroke="none" data-testid="panel-area" />
            )))}
            {geom.lines.map(l => l.priorY != null && (
              <g key={`p${l.key}`} data-testid="panel-prior">
                <line x1="0" x2={geom.plotW} y1={l.priorY} y2={l.priorY} className={styles.prior} />
                {opts.yaxis ? (
                  // the prior close: quiet text in the axis column at its dotted line (the current value has the chip)
                  <>
                    <text x={geom.plotW + COL_X} y={l.priorTextY} dy="0.35em" className={styles.priorAxisText} data-testid="panel-prior-label">
                      <title>Prior close {fmtPanel(vdef.kind, l.prior)}</title>
                      {fmtPanel(vdef.kind, l.prior)}
                    </text>
                    {/* (owner 2026-12-02) a shared picture says what the number is; on the page the dotted line does */}
                    <text x={geom.plotW + COL_X} y={l.priorTextY - 12} dy="0.35em" className={`${styles.priorAxisText} ${styles.priorCaption}`}
                          data-capture-only="" data-testid="panel-prior-caption">Prior</text>
                  </>
                ) : (
                  <text x={geom.plotW} y={l.stats.now >= l.prior ? l.priorY + 13 : l.priorY - 5} textAnchor="end" className={styles.priorLabel}>
                    Prior {fmtPanel(vdef.kind, l.prior)}
                  </text>
                )}
              </g>
            ))}
            {geom.lines.map((l, i) => (l.split ? (
              <g key={`l${l.key}`} data-testid="panel-line" data-split="">
                <path d={l.d} className={styles.line} style={{ stroke: 'var(--br-up)' }} clipPath={`url(#${gid}hi${i})`} />
                <path d={l.d} className={styles.line} style={{ stroke: 'var(--br-down)' }} clipPath={`url(#${gid}lo${i})`} />
              </g>
            ) : (
              <path key={`l${l.key}`} d={l.d} className={styles.line} style={{ stroke: l.color }} data-testid="panel-line" />
            )))}
            {opts.hilo && geom.lines.map(l => l.hi.v !== l.lo.v && (
              <g key={`m${l.key}`} className={styles.hilo} data-testid="panel-hilo">
                <line x1={l.hi.x - 4} x2={l.hi.x + 4} y1={l.hi.y} y2={l.hi.y} style={{ stroke: l.color }} />
                <text x={l.hi.x} y={l.hi.y - 5} textAnchor="middle">H {fmtPanel(vdef.kind, l.hi.v)}</text>
                <line x1={l.lo.x - 4} x2={l.lo.x + 4} y1={l.lo.y} y2={l.lo.y} style={{ stroke: l.color }} />
                <text x={l.lo.x} y={l.lo.y + 13} textAnchor="middle">L {fmtPanel(vdef.kind, l.lo.v)}</text>
              </g>
            ))}
            {hover && (
              <g data-testid="panel-cursor">
                <line x1={hover.x} x2={hover.x} y1={TOP} y2={geom.bottom} className={styles.cursorLine} />
                {hover.at.map((a, i) => a && (
                  <circle key={i} cx={a.x} cy={a.y} r="3.5" className={styles.cursorDot} style={{ fill: a.color }} />
                ))}
              </g>
            )}
            {geom.lines.map(l => (
              <g key={`t${l.key}`} data-testid="panel-tip">
                {/* ⭐ (owner 2026-12-04) the dot beats once per live reading: keyed to the newest reading's time, so each
                    tick (every 2 s) remounts it and replays ONE beat. Live = beating; a stalled feed or the close = still.
                    Never an endless animation (styles/endlessAnimations.test.js). */}
                <circle cx={l.tipX} cy={l.tipY} r="5.5" className={styles.tipHalo} />
                {live && <circle key={nowT ?? 0} cx={l.tipX} cy={l.tipY} r="4" className={styles.pulse} data-testid="panel-tip-beat" style={{ stroke: l.color }} />}
                <circle cx={l.tipX} cy={l.tipY} r="3" style={{ fill: l.color }} />
              </g>
            ))}
            {geom.lines.map(l => l.chipY != null && (
              <g key={`c${l.key}`} data-testid="panel-now-chip">
                <rect x={geom.plotW + COL_X - 5} y={l.chipY - 8.5} width={Math.max(10, size.w - geom.plotW - COL_X + 4)} height="17" rx="5"
                      className={styles.nowChip}
                      style={{ fill: `color-mix(in srgb, ${l.color} 16%, var(--bg-surface))`, stroke: `color-mix(in srgb, ${l.color} 55%, transparent)` }} />
                <text x={geom.plotW + COL_X} y={l.chipY} dy="0.35em" className={styles.nowChipText} style={{ fill: l.color }}>{l.tagText}</text>
              </g>
            ))}
            {hover && (
              <g aria-hidden="true">
                <rect x={Math.min(Math.max(hover.x - 20, 0), geom.plotW - 40)} y={geom.bottom + 3} width="40" height="15" rx="4"
                      className={styles.timePill} />
                <text x={Math.min(Math.max(hover.x, 20), geom.plotW - 20)} y={geom.bottom + 14} textAnchor="middle"
                      className={styles.timePillText}>{hover.label}</text>
              </g>
            )}
          </svg>
        )}
        {!single && geom && (
          <div className={styles.legend} data-testid="panel-legend">
            {series.map(s => s.stats && (
              <span key={s.key} className={styles.legendItem}>
                <span className={styles.legendDash} style={{ background: s.color }} aria-hidden="true" />
                {s.label}<b>{fmtPanel(def.kind, shownOf(s))}</b>
              </span>
            ))}
          </div>
        )}
        {size && !geom && (
          <div className={styles.noData} data-testid="panel-empty">{emptyNote ?? 'No intraday samples for this metric'}</div>
        )}
      </div>
      )}
    </section>
  )
}

/** The panel's settings: title, a color per line, and what the chart draws. Signature popover. */
function PanelSettings({ panel, def, series, opts, onPatch, lineIsSingle, onRemove = null, onCapture = null }) {
  const [open, setOpen] = useState(false)
  // the line whose color the full UCT ColorPanel is editing: { key, left, top }
  const [picking, setPicking] = useState(null)
  const { savedColors, saveColor, deleteColor } = useSavedColors()
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = e => {
      if (ref.current?.contains(e.target)) return
      // the ColorPanel is portaled: it is logically inside this menu (ColorPicker's PORTAL_POPUP_ATTR contract)
      if (e.target?.closest?.(`[${PORTAL_POPUP_ATTR}]`)) return
      setOpen(false)
      setPicking(null)
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open, picking])
  // Escape steps back out of the color picker first, then closes the menu (through the shortcut registry, TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try {
      return registerShortcuts({ 'breadth.popoverEscape': guardEscape(() => { if (picking) setPicking(null); else setOpen(false) }) })
    } catch { return undefined }
  }, [open, picking])

  const PANEL_W = 254
  const pick = (key, e) => {
    if (picking?.key === key) { setPicking(null); return }
    const menu = ref.current?.querySelector('[data-testid="panel-settings"]')?.getBoundingClientRect()
    const chip = e.currentTarget.getBoundingClientRect()
    const r = menu ?? chip
    const left = r.left - PANEL_W - 8 >= 8 ? r.left - PANEL_W - 8 : Math.min(r.right + 8, window.innerWidth - PANEL_W - 8)
    const top = Math.max(8, Math.min(chip.top - 40, window.innerHeight - 440))
    setPicking({ key, left: Math.round(left), top: Math.round(top) })
  }

  const single = lineIsSingle
  const isPair = def.series.length > 1
  const setColor = (key, c) => onPatch(p => ({ ...p, colors: { ...(p.colors ?? {}), [key]: c } }))
  const clearColor = key => onPatch(p => {
    const colors = { ...(p.colors ?? {}) }
    delete colors[key]
    const next = { ...p, colors }
    if (!Object.keys(colors).length) delete next.colors
    return next
  })
  const setOpt = (k, on) => onPatch(p => ({ ...p, opts: { ...(p.opts ?? {}), [k]: on } }))
  // The color rows (owner 2026-12-02): a one-line card (a single metric, or a pair's net) colors ABOVE and BELOW the
  // prior close — its own up / down; an older one-color choice still shows, with "Use default" back to up / down. A
  // pair drawn as both lines colors each line (their defaults are the card's up / down).
  const own = key => panel.colors?.[key] ?? null
  const solid = single && series[0]?.custom
  const colorRows = single && !solid
    ? [
      { key: UP_KEY, label: 'Above the prior close', color: own(UP_KEY) ?? 'var(--br-up)', custom: !!own(UP_KEY), fallback: '#4ade80' },
      { key: DOWN_KEY, label: 'Below the prior close', color: own(DOWN_KEY) ?? 'var(--br-down)', custom: !!own(DOWN_KEY), fallback: '#f87171' },
    ]
    : series.map(s => ({
      key: s.key, label: series.length > 1 ? s.label : 'One color', color: s.color, custom: s.custom,
      fallback: s.tone === 'down' ? '#f87171' : '#4ade80',
    }))
  const pickingRow = picking ? colorRows.find(r => r.key === picking.key) ?? null : null
  // A paired panel has no fill and no prior-close line (calm cards); a price panel has no SPY beneath.
  const optKeys = Object.keys(OPT_LABELS)
    .filter(k => (k !== 'area' && k !== 'prior') || single)
    .filter(k => k !== 'spy' || !def.market)
    .filter(k => k !== 'both' || isPair)

  return (
    <div className={sig.popWrap} ref={ref}>
      <button type="button" className={styles.iconAction} aria-haspopup="menu" aria-expanded={open}
              aria-label={`${def.label} chart settings`} title="Chart settings" onClick={() => setOpen(v => !v)}
              data-open={open || undefined}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="3" cy="8" r="1.4" fill="currentColor" /><circle cx="8" cy="8" r="1.4" fill="currentColor" />
          <circle cx="13" cy="8" r="1.4" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div className={`${sig.pop} ${styles.settings}`} role="menu" aria-label="Chart settings" data-testid="panel-settings">
          <label className={sig.popLabel} htmlFor={`${def.id}-title`}>Title</label>
          <Input id={`${def.id}-title`} className={styles.titleInput} type="text" maxLength={TITLE_MAX}
                 placeholder="Optional, shown before the metric" value={panel.title ?? ''}
                 onChange={e => onPatch(p => ({ ...p, title: e.target.value }))} />
          {colorRows.length > 0 && <div className={sig.popLabel}>Line color</div>}
          {colorRows.map(r => (
            <div key={r.key} className={styles.colorRow}>
              {/* the chip opens the chart section's full ColorPanel (palette, saved colors, custom), owner 2026-12-01 */}
              <button type="button" className={styles.colorChip}
                      data-open={picking?.key === r.key || undefined} style={{ background: r.color }}
                      aria-label={`${r.label} color`} aria-haspopup="dialog" data-testid={`color-${r.key}`}
                      aria-expanded={picking?.key === r.key} onClick={e => pick(r.key, e)} />
              <span className={styles.colorName}>{r.label}</span>
              {r.custom && (
                <button type="button" className={sig.linkBtn} onClick={() => { clearColor(r.key); setPicking(null) }}>Use default</button>
              )}
            </div>
          ))}
          {picking && pickingRow && createPortal(
            <div {...{ [PORTAL_POPUP_ATTR]: 'today-line-color' }} data-color-panel=""
                 style={{ position: 'fixed', zIndex: 6010, left: picking.left, top: picking.top }}>
              <ColorPanel title={`${def.label} · ${pickingRow.label.toLowerCase()}`}
                          value={pickingRow.color?.startsWith('#') ? pickingRow.color : pickingRow.fallback}
                          onChange={c => setColor(picking.key, c)} onClose={() => setPicking(null)}
                          savedColors={savedColors} onSaveColor={saveColor} onDeleteColor={deleteColor} />
            </div>,
            document.body,
          )}
          <div className={sig.popLabel}>Show</div>
          {optKeys.map(k => (
            <CheckRow key={k} on={opts[k]} label={OPT_LABELS[k]} onToggle={on => setOpt(k, on)} />
          ))}
          {onCapture && (
            <button type="button" className={styles.menuAction} role="menuitem" data-testid="panel-capture"
                    onClick={() => { setOpen(false); setPicking(null); onCapture() }}>
              Capture image <span className={styles.menuActionHint}>PNG to copy or save</span>
            </button>
          )}
          <div className={styles.settingsFoot}>
            <button type="button" className={sig.linkBtn}
                    onClick={() => onPatch(p => ({ id: p.id, ...(p.universe ? { universe: p.universe } : {}) }))}>Reset this chart</button>
            {onRemove && (
              <button type="button" className={`${sig.linkBtn} ${styles.removeBtn}`} onClick={() => { setOpen(false); onRemove() }}
                      aria-label={`Remove ${def.label} chart`}>Remove chart</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default memo(IntradayPanel)

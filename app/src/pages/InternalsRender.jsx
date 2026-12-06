// app/src/pages/InternalsRender.jsx — headless, token-gated Market-Internals export.
//
// Renders the app's REAL breadth visuals for the Morning Wire → Substack newsletter,
// so the internals block can use dashboard widgets instead of (or alongside) the
// matplotlib panel. Variants (?variant=):
//   exposure  — the UCT Exposure Rating tile (MarketBreadth + MA relationship)
//   treemap   — the breadth heatmap (TreemapView)
//   combo     — exposure tile above the treemap
//
// Public route (no AuthGuard). ?token= is forwarded to the API, which checks it.
//
// ⛔ Reads /api/r/breadth + /api/r/breadth-monitor, NOT the bare paths. Both bare
// endpoints went behind `require_paid` in 9ff74f69 (2026-08-09) and this page renders
// logged-OUT. ⚠️ Note both fetches below fall back to `{}` / `{rows: []}` on a
// non-ok response — that is what turned a 401 into a silently BLANK panel rather than
// an error, for a week. Keep the soft fallback (a half-rendered panel beats none) but
// remember it means THIS PAGE CANNOT REPORT ITS OWN AUTH FAILURE: verify a change
// here by looking at the rendered image, never by the absence of an exception.
// Since 2026-11-19 a 401 or 403 answer is the one failure the page does report: it
// shows "unauthorized" and never sets the ready flag. Every other failed read keeps
// the soft fallback.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import MarketBreadth from '../components/tiles/MarketBreadth'
import TreemapView from './breadth/views/TreemapView'
import { TREEMAP_DEF } from './breadth/heatmapMetrics'
import uctLogo from '../components/intro/assets/compass-mark.webp'
import './RenderSignature.css'

import { renderRefused } from '../lib/renderToken'
// Newsletter export: drop treemap tiles that DUPLICATE the live exposure card
// directly above it (score/exposure/index closes). The treemap reads yesterday's
// breadth-collector snapshot, so those tiles can contradict the live card inside
// one image (hero "38" vs tile "43", QQQ 688 vs 691) — the rest of the metrics
// have no live twin and stay. The real /breadth page is untouched.
const NEWSLETTER_DUP_KEYS = new Set(['breadth_score', 'uct_exposure', 'sp500_close', 'qqq_close'])
const VISIBLE_KEYS = new Set(
  (TREEMAP_DEF?.[0]?.items || []).map((i) => i.metricKey).filter((k) => !NEWSLETTER_DUP_KEYS.has(k)),
)

// ?spy=765.30&qqq=739.28&label=pre-market — the letter's own SPY/QQQ prints
// (owner ruling 2026-09-29: the internals panel showed the live snapshot, which
// disagreed with the pre-market numbers the letter quotes). Either symbol may be
// given alone; a missing/invalid one keeps its live price. The label defaults to
// "pre-market" and is capped so a URL cannot write a paragraph into the image.
// No param at all = null = exactly the old behaviour.
//
// ?spy_ema9=&spy_ema20=&spy_sma50=&spy_sma200= (and the same four qqq_*) — the
// caller's own % distance of price from each moving average (signed percent,
// e.g. -2.64). The MA chips otherwise come from the morning wire's `ma_data`,
// which is one session stale on a weekend: the W49 Sunday Scan printed QQQ +1.90%
// above its 9EMA from Thursday's close while Friday closed 2.64% BELOW it. Each
// chip is independent: an invalid / non-finite / absent value keeps the wire's
// number for that chip only. An MA override alone (no price) still applies.
const MA_OVERRIDE_KEYS = { ema9: 'ema9_pct', ema20: 'ema20_pct', sma50: 'sma50_pct', sma200: 'sma200_pct' }

export function parsePriceOverride(sp) {
  const num = (k) => {
    const raw = sp.get(k)
    if (raw == null || raw === '') return null
    const v = Number(raw)
    return Number.isFinite(v) && v > 0 ? v : null
  }
  const pct = (k) => {
    const raw = sp.get(k)
    if (raw == null || String(raw).trim() === '') return null
    const v = Number(raw)
    return Number.isFinite(v) ? v : null
  }
  const maFor = (sym) => {
    const ma = {}
    for (const [param, key] of Object.entries(MA_OVERRIDE_KEYS)) {
      const v = pct(`${sym}_${param}`)
      if (v != null) ma[key] = v
    }
    return Object.keys(ma).length ? ma : null
  }
  const spy = num('spy')
  const qqq = num('qqq')
  const spyMa = maFor('spy')
  const qqqMa = maFor('qqq')
  if (spy == null && qqq == null && !spyMa && !qqqMa) return null
  const label = String(sp.get('label') ?? 'pre-market').replace(/[^\w .\-:/]/g, '').trim().slice(0, 24)
  const out = {}
  const entry = (price, ma) => ({ ...(price != null ? { price } : {}), label, ...(ma ? { ma } : {}) })
  if (spy != null || spyMa) out.SPY = entry(spy, spyMa)
  if (qqq != null || qqqMa) out.QQQ = entry(qqq, qqqMa)
  return out
}

// The Signature treemap: sentence-case labels, card-coloured gutters (#1a1b1f).
const SIG_TREEMAP = { weightBy: 'curated', valFontSize: 22, sentenceLabels: true, gutter: '#1a1b1f' }

const SIG_TITLE = {
  'MARKET INTERNALS — BREADTH HEATMAP': 'Market internals · breadth heatmap',
  'MARKET INTERNALS — UCT EXPOSURE': 'Market internals · UCT Exposure',
  'MARKET INTERNALS': 'Market internals',
}

// What a treemap tile's colour encodes in THIS render, read off TreemapView +
// heatmapMetrics (not assumed): each tile's tier comes from that metric's OWN
// getTier thresholds (so ">100 SMA 42.2%" can be red while ">200 SMA 45.6%" is
// green: pctColor(35,50,65) vs pctColor(30,45,60)); g1-g3 / r1-r3 deepen with
// strength, 'a' is the amber Caution tier, '' (no signal) is the plain surface;
// paired up/down counts BOTH take the dominant side's colour (pairedUp/DnColor).
// No percentile enters the colour (pctileByKey={} only feeds weights/tooltips).
function HeatLegend() {
  const sw = (bg) => <i className="uts-sw" style={{ background: bg }} />
  return (
    <div className="uts-legend" data-testid="heat-legend">
      <span>Colour vs each metric's own thresholds:</span>
      <span>{sw('var(--heat-g2, rgba(47, 175, 104, 0.36))')}bullish</span>
      <span>{sw('var(--heat-a, rgba(220, 187, 94, 0.22))')}caution</span>
      <span>{sw('var(--heat-r2, rgba(223, 70, 70, 0.36))')}bearish</span>
      <span>{sw('var(--bg-surface, #1c1d21)')}no signal</span>
      <span>· deeper = stronger · an up/down pair takes the leading side's colour</span>
    </div>
  )
}

function Panel({ title, w, children, footer, signature, legend = false }) {
  if (signature) {
    return (
      <div id="panel-export" className="uts-skin uts-internals" style={{ width: w, minWidth: 0 }}>
        <div className="uts-head">
          <span className="uts-title">{SIG_TITLE[title] || title}</span>
          <span className="uts-brand"><img src={uctLogo} alt="" /><span>UCT Intelligence</span></span>
        </div>
        <div className="uts-card uts-body">{children}</div>
        {legend && <HeatLegend />}
        <div className="uts-foot"><span>{footer}</span><span>uctintelligence.com</span></div>
      </div>
    )
  }
  return (
    <div id="panel-export" style={{ width: w, background: '#0a0a0a', color: '#fff', fontFamily: "'Instrument Sans',-apple-system,'Segoe UI',sans-serif" }}>
      <div style={{ height: 44, background: '#161616', display: 'flex', alignItems: 'center', padding: '0 18px', position: 'relative' }}>
        <span style={{ color: '#e8e8e8', fontWeight: 800, fontSize: 15, letterSpacing: '0.6px' }}>{title}</span>
        <span style={{ position: 'absolute', right: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
          <img src={uctLogo} alt="" style={{ height: 18, opacity: 0.95 }} />
          <span style={{ color: '#c9a84c', fontWeight: 700, fontSize: 12, letterSpacing: '0.6px' }}>UCT INTELLIGENCE</span>
        </span>
      </div>
      <div style={{ padding: '16px 18px' }}>{children}</div>
      <div style={{ height: 22, background: '#161616', display: 'flex', alignItems: 'center', padding: '0 18px', color: '#666', fontSize: 10 }}>
        <span>{footer}</span>
        <span style={{ marginLeft: 'auto', color: '#c9a84c' }}>uctintelligence.com</span>
      </div>
    </div>
  )
}

export default function InternalsRender() {
  const [sp] = useSearchParams()
  const token = sp.get('token') || ''
  const variant = (sp.get('variant') || 'exposure').toLowerCase()
  const w = Math.min(1200, Math.max(560, parseInt(sp.get('w') || '860', 10)))
  const priceOverride = parsePriceOverride(sp)
  // ?skin=signature -> the UCT Signature restyle (newsletter). Absent = unchanged.
  const signature = sp.get('skin') === 'signature'
  const [breadth, setBreadth] = useState(null)
  const [row, setRow] = useState(null)
  const [err, setErr] = useState('')

  const needBreadth = variant === 'exposure' || variant === 'combo'
  const needRow = variant === 'treemap' || variant === 'combo'

  useEffect(() => {
    window.__panelReady = false
    // The server checks ?token= on both reads; a refused read (401/403) shows "unauthorized".
    const answered = (r, fallback) => {
      if (renderRefused(r.status)) setErr('unauthorized')
      return r.ok ? r.json() : fallback
    }
    const jobs = []
    if (needBreadth) {
      jobs.push(fetch(`/api/r/breadth?token=${encodeURIComponent(token)}`).then((r) => answered(r, {})).then(setBreadth).catch(() => setBreadth({})))
    } else setBreadth({})
    if (needRow) {
      jobs.push(
        fetch(`/api/r/breadth-monitor?days=10&token=${encodeURIComponent(token)}`)
          .then((r) => answered(r, { rows: [] }))
          .then((d) => {
            const rows = (d.rows || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))
            setRow(rows[rows.length - 1] || null)
          })
          .catch(() => setRow(null)),
      )
    } else setRow(null)
    Promise.allSettled(jobs)
  }, [variant]) // eslint-disable-line react-hooks/exhaustive-deps

  const ready = (!needBreadth || breadth != null) && (!needRow || row !== undefined)
  useEffect(() => {
    if (!ready || err) return
    const t = setTimeout(() => { window.__panelReady = true }, 2600) // ECharts + fonts settle
    return () => clearTimeout(t)
  }, [ready, err])

  if (err) return <div style={{ color: '#e74c3c', padding: 20 }}>{err}</div>
  if (!ready) return <div style={{ color: '#888', padding: 20 }}>Loading…</div>

  const exposureBlock = (
    <div style={{ maxWidth: signature ? w - 72 : w - 36 }}>
      <MarketBreadth data={breadth || {}} priceOverride={priceOverride} showExposureLabel={!signature} />
    </div>
  )
  const treemapBlock = (
    <div style={{ width: signature ? w - 72 : w - 36, height: 460 }}>
      {row ? (
        <TreemapView currentRow={row} pctileByKey={{}} visibleKeys={VISIBLE_KEYS} options={signature ? SIG_TREEMAP : { weightBy: 'curated', valFontSize: 22 }} />
      ) : (
        <div style={{ color: '#888', padding: 12 }}>No breadth-monitor data.</div>
      )}
    </div>
  )

  return (
    <div className={signature ? 'uts-page' : undefined} style={signature ? undefined : { background: '#0a0a0a', minHeight: '100vh' }}>
      {/* Neutralize the app grid/margins so the tile renders full-width in the shot. */}
      <style>{`#panel-export [class*="tileCard" i]{margin:0 !important;width:100% !important}`}</style>
      {variant === 'treemap' && (
        <Panel title="MARKET INTERNALS — BREADTH HEATMAP" w={w} footer="Breadth heatmap" signature={signature} legend>{treemapBlock}</Panel>
      )}
      {variant === 'exposure' && (
        <Panel title="MARKET INTERNALS — UCT EXPOSURE" w={w} footer="UCT Exposure Rating" signature={signature}>{exposureBlock}</Panel>
      )}
      {variant === 'combo' && (
        <Panel title="MARKET INTERNALS" w={w} footer="UCT Exposure + breadth heatmap" signature={signature} legend>
          {exposureBlock}
          <div style={{ height: 14 }} />
          {treemapBlock}
        </Panel>
      )}
    </div>
  )
}

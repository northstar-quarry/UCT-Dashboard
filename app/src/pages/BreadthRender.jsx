// app/src/pages/BreadthRender.jsx — headless, token-gated 10-day Breadth Monitor export.
//
// Renders the real Breadth Monitor table (last 10 sessions) with the exact columns +
// 8-tier heat coloring the dashboard uses (reuses COLS from Breadth.jsx, so it never
// drifts). Screenshotted into the Morning Wire → Substack "Market Internals" section.
//
// Public route (no AuthGuard). ?token= is forwarded to the API, which checks it; a
// refused read shows "unauthorized".
//
// ⛔ Data comes from /api/r/breadth-monitor, NOT /api/breadth-monitor. The plain
// endpoint went behind `require_paid` in 9ff74f69 (2026-08-09) and this page renders
// logged-OUT, so it fetched a 401 and shipped a blank panel for a week with nothing
// reporting it. Any endpoint this page reads must be one of the token-gated /api/r/*
// doors — a paid endpoint is unreachable from here by construction.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { COLS, monitorCellClass, monitorCellText } from './Breadth'
import { DEFAULT_COLUMNS } from './breadth/defaultColumns'
import monitorStyles from './Breadth.module.css'
import uctLogo from '../components/intro/assets/compass-mark.webp'
import './RenderSignature.css'


import { renderReadError } from '../lib/renderToken'
// tier → cell background (matches Breadth.module.css .bgG3..bgR3)
const TIER_BG = {
  g3: 'rgba(10,50,22,0.97)', g2: 'rgba(22,100,48,0.80)', g1: 'rgba(74,222,128,0.16)',
  a: 'rgba(180,130,20,0.32)', r1: 'rgba(248,113,113,0.16)', r2: 'rgba(160,25,25,0.80)',
  r3: 'rgba(55,6,6,0.97)', '': 'transparent',
}

// A 19-column table is illegible scaled to a newsletter column, so it's split into
// two readable images: part 1 = Primary Breadth, part 2 = MA + Regime + Highs/Lows.
// ?part=1|2 selects; anything else renders all columns (backward compatible).
const PART_KEYS = {
  1: ['up_4pct_today', 'down_4pct_today', 'ratio_5day', 'up_20pct_5d', 'down_20pct_5d',
      'up_25pct_quarter', 'down_25pct_quarter', 'up_25pct_month', 'down_25pct_month'],
  2: ['pct_above_5sma', 'pct_above_20sma', 'pct_above_40sma', 'pct_above_50sma', 'pct_above_200sma',
      'sp500_close', 'qqq_close', 'vix', 'hvc_52w', 'atr_ext_7'],
}
const ALL_KEYS = [...PART_KEYS[1], ...PART_KEYS[2]]
const PART_TITLE = { 1: 'PRIMARY BREADTH', 2: 'MA · REGIME · HIGHS/LOWS' }
const BY_KEY = Object.fromEntries(COLS.map((c) => [c.key, c]))

function columnsFor(part) {
  const keys = PART_KEYS[part] || ALL_KEYS
  return keys.map((k) => BY_KEY[k]).filter(Boolean)
}
function groupsFor(columns) {
  const g = []
  columns.forEach((c) => {
    const last = g[g.length - 1]
    if (last && last.name === c.group) last.span += 1
    else g.push({ name: c.group, span: 1 })
  })
  return g
}

function tierOf(col, row) {
  const t = col.rowColorFn ? col.rowColorFn(row) : col.colorFn ? col.colorFn(row[col.key]) : ''
  return t || ''
}
function valOf(col, row) {
  const v = row[col.key]
  if (col.fmt) return col.fmt(v)
  return v == null ? '—' : v
}

// Signature skin: the SAME tiers decide bullish / bearish / neutral (tierOf, unchanged);
// only the drawing differs. Each value sits on a soft rounded tint inset in its cell,
// alpha by strength (1 = weak .07, 2 = .14, 3 = .24); the strongest tier's text takes
// the tone colour. Neutral readings ('' and the amber caution tier 'a') are plain
// text, no tint. Blank cells stay an en dash in faint grey; nothing is invented.
const SIG_TIER = {
  g3: 'uts-v uts-up uts-s3', g2: 'uts-v uts-up uts-s2', g1: 'uts-v uts-up uts-s1', a: 'uts-v',
  r1: 'uts-v uts-dn uts-s1', r2: 'uts-v uts-dn uts-s2', r3: 'uts-v uts-dn uts-s3', '': 'uts-v',
}
// Sentence-case column names for the newsletter (the app's own short labels
// "Dn20%/5d", ">5SMA" stay on the app's tiles and the default skin).
const SIG_LABEL = {
  up_4pct_today: 'Up 4%+', down_4pct_today: 'Down 4%+', ratio_5day: '5-day ratio',
  up_20pct_5d: 'Up 20% in 5d', down_20pct_5d: 'Down 20% in 5d',
  up_25pct_quarter: 'Up 25% qtr', down_25pct_quarter: 'Down 25% qtr',
  up_25pct_month: 'Up 25% mo', down_25pct_month: 'Down 25% mo',
  pct_above_5sma: 'Above 5d', pct_above_20sma: 'Above 20d', pct_above_40sma: 'Above 40d',
  pct_above_50sma: 'Above 50d', pct_above_200sma: 'Above 200d',
  sp500_close: 'S&P 500', qqq_close: 'QQQ', vix: 'VIX', hvc_52w: 'HVC', atr_ext_7: '7× ATR ext',
}
const SIG_GROUP = { 'MA Breadth': 'MA breadth · % above SMA', 'Highs / Lows': 'Highs / lows' }

// One number style per kind, so a column never mixes "7,404.2" with "7,297.07":
// index prices 2 decimals grouped, percentages 1 decimal, ratios 2 decimals,
// counts whole and grouped. Anything else falls back to the column's own fmt.
const SIG_PRICE = new Set(['sp500_close', 'qqq_close'])
const SIG_RATIO = new Set(['ratio_5day', 'ratio_10day', 'vix'])
const fixed = (v, d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v)
export function formatSignatureValue(key, v) {
  if (v == null || v === '') return '–'
  const n = Number(v)
  if (!Number.isFinite(n)) return '–'
  if (SIG_PRICE.has(key)) return fixed(n, 2)
  if (SIG_RATIO.has(key)) return fixed(n, 2)
  if (/^pct_above_/.test(key)) return fixed(n, 1)
  const col = BY_KEY[key]
  if (col?.fmt) return col.fmt(v)
  return Number.isInteger(n) ? fixed(n, 0) : fixed(n, 2)
}
const SIG_PART_TITLE = { 1: 'Primary breadth', 2: 'MA, regime and highs/lows' }
const sentence = (t) => {
  const l = String(t || '').toLowerCase()
  return (l.charAt(0).toUpperCase() + l.slice(1)).replace(/\bma\b/gi, 'MA')
}
// "2026-12-04" -> "Fri 12/04". Built from the y/m/d parts as a LOCAL calendar date
// (never `new Date('2026-12-04')`, which is UTC midnight and reads as Thursday
// anywhere west of Greenwich). The weekday makes a holiday gap visible (Wed 11/25
// -> Fri 11/27). Anything that is not a plain ISO date is shown as given.
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export function sessionLabel(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim())
  if (!m) return iso
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (dt.getFullYear() !== Number(m[1]) || dt.getMonth() !== Number(m[2]) - 1 || dt.getDate() !== Number(m[3])) return iso
  return `${WD[dt.getDay()]} ${m[2]}/${m[3]}`
}
// A part with ONE column group whose name only repeats the panel title
// ("Primary breadth" over "Primary breadth · last 10 sessions") gets no group row.
export function showGroupRow(groups, title) {
  if (groups.length !== 1) return true
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  return norm(groups[0].name) !== norm(title)
}

function isBlank(col, row) {
  const v = row[col.key]
  return v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v))
}

// ?look=app (owner 2026-12-18): the Breadth Monitor exactly as the app sheet draws it -
// the member's own column order via ?cols=key,key,... (unknown keys dropped, so a
// renamed metric can never print a blank column), the app's shading (shadeFor via
// monitorCellClass) and formatting, the app stylesheet, no title or footer bars.
// The owner's Sunday Scans used a screenshot of this sheet; this renders the same thing.
const SIMPLE = (c) => c && !c.type && !c.custom
export function appLookColumns(colsParam) {
  const asked = String(colsParam || '').split(',').map((k) => k.trim()).filter(Boolean)
  const keys = asked.length ? asked : DEFAULT_COLUMNS
  const out = keys.map((k) => BY_KEY[k]).filter(SIMPLE)
  return out.length ? out : DEFAULT_COLUMNS.map((k) => BY_KEY[k]).filter(SIMPLE)
}

function AppLookBreadth({ rows, columns }) {
  const s = monitorStyles
  return (
    // /r/* pages load no app theme, so --bg-surface fell to #0a0a0a; pin the app's dark
    // surface (#17181b, the colour of the owner's own Monitor screenshot).
    <div className={s.page} style={{ minHeight: '100vh', '--bg-surface': '#17181b', background: '#17181b', padding: 0 }}>
      <div id="panel-export" style={{ display: 'inline-block', width: 'fit-content', background: '#17181b' }}>
        {/* Owner 2026-12-18: "give the breadth screenshot a little header like this" - the SAME
            40px strip the UCTA5 / UCTA40 charts carry under it (ChartRender's #chart-export head):
            gold name left, grey qualifier, white latest session, logo + UCT INTELLIGENCE centred.
            Mixed case on purpose: the scan refuses a capture reading "BREADTH MONITOR" (the old
            default page), so this header must never spell it in capitals. */}
        <div data-testid="applook-head" style={{ height: 40, background: '#161616', display: 'flex', alignItems: 'center', padding: '0 16px', color: '#888', fontSize: 14, position: 'relative', fontFamily: "'Instrument Sans',-apple-system,Segoe UI,sans-serif" }}>
          <span style={{ color: '#c9a84c', fontWeight: 700, fontSize: 18 }}>Breadth Monitor</span>
          <span style={{ marginLeft: 12 }}>{rows.length} sessions</span>
          {rows[0]?.date && <span style={{ marginLeft: 12, color: '#ddd', fontWeight: 600 }}>thru {rows[0].date}</span>}
          <span style={{ position: 'absolute', left: 0, right: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, pointerEvents: 'none' }}>
            <img src={uctLogo} alt="" style={{ height: 18, opacity: 0.95 }} />
            <span style={{ color: '#c9a84c', fontWeight: 700, fontSize: 13, letterSpacing: '0.6px' }}>UCT INTELLIGENCE</span>
          </span>
        </div>
        <table className={s.table} style={{ minWidth: 0, width: 'auto' }}>
          <thead>
            <tr>
              <th className={`${s.th} ${s.dateCol}`}>Date</th>
              {columns.map((c) => <th key={c.key} className={s.th}><span className={s.colLabel}>{c.label}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri}>
                <td className={`${s.td} ${s.dateCell}`} style={{ fontWeight: 700 }}>{row.date}</td>
                {columns.map((c) => (
                  <td key={c.key} className={`${s.td} ${monitorCellClass(c, row) || ''}`}>{monitorCellText(c, row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function SignatureBreadth({ rows, columns, groups, part, days }) {
  const title = SIG_PART_TITLE[part] || 'Breadth monitor'
  return (
    <div className="uts-page">
      <div id="panel-export" className="uts-skin uts-panel uts-breadth">
        <div className="uts-head">
          <span className="uts-title">{title} <span className="uts-sub">· last {days} sessions</span></span>
          <span className="uts-brand"><img src={uctLogo} alt="" /><span>UCT Intelligence</span></span>
        </div>
        <div className="uts-card">
          <table className="uts-table">
            <thead>
              {showGroupRow(groups, title) && (
                <tr className="uts-grp">
                  <th></th>
                  {groups.map((g, i) => (
                    <th key={i} colSpan={g.span}><span>{SIG_GROUP[g.name] || sentence(g.name)}</span></th>
                  ))}
                </tr>
              )}
              <tr className="uts-cols">
                <th className="uts-date">Date</th>
                {columns.map((c) => <th key={c.key}>{SIG_LABEL[c.key] || c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className={ri === 0 ? 'uts-newest' : ''}>
                  <td className="uts-date">{sessionLabel(row.date)}</td>
                  {columns.map((c) => {
                    const blank = isBlank(c, row)
                    return (
                      <td key={c.key} className={blank ? 'uts-blank' : undefined}>
                        {blank ? '–' : <span className={SIG_TIER[tierOf(c, row)] || 'uts-v'}>{formatSignatureValue(c.key, row[c.key])}</span>}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="uts-foot"><span>Market breadth · UCT Intelligence</span><span>uctintelligence.com</span></div>
      </div>
    </div>
  )
}

export default function BreadthRender() {
  const [sp] = useSearchParams()
  const token = sp.get('token') || ''
  const days = Math.min(20, Math.max(3, parseInt(sp.get('days') || '10', 10)))
  const part = sp.get('part') || ''
  // ?skin=signature -> the UCT Signature restyle (newsletter). Absent = unchanged.
  const signature = sp.get('skin') === 'signature'
  const COLUMNS = columnsFor(part)
  const GROUPS = groupsFor(COLUMNS)
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    window.__panelReady = false
    // The server checks ?token= on this read; a refused read (401/403) shows "unauthorized".
    fetch(`/api/r/breadth-monitor?days=${days + 4}&token=${encodeURIComponent(token)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        const rs = (Array.isArray(d.rows) ? d.rows : [])
          .slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, days)
        setRows(rs)
      })
      .catch((e) => setErr(renderReadError(e)))
  }, [token, days])

  useEffect(() => {
    if (rows == null) return
    const t = setTimeout(() => { window.__panelReady = true }, 1000)
    return () => clearTimeout(t)
  }, [rows])

  if (err) return <div style={{ color: '#e74c3c', padding: 20 }}>{err}</div>
  if (rows == null) return <div style={{ color: '#888', padding: 20 }}>Loading…</div>

  if (sp.get('look') === 'app') return <AppLookBreadth rows={rows} columns={appLookColumns(sp.get('cols'))} />
  if (signature) return <SignatureBreadth rows={rows} columns={COLUMNS} groups={GROUPS} part={part} days={days} />

  // bigger type when split (fewer columns → room to breathe → readable when scaled)
  const big = !!PART_KEYS[part]
  const th = { padding: big ? '8px 12px' : '5px 8px', fontSize: big ? 14 : 10.5, fontWeight: 700, color: '#8b96a3', textAlign: 'center', whiteSpace: 'nowrap', borderBottom: '1px solid #262626' }
  const grpTh = { ...th, color: '#c9a84c', letterSpacing: '0.5px', textTransform: 'uppercase', fontSize: big ? 13 : 10, borderBottom: '1px solid #333' }
  const td = { padding: big ? '10px 12px' : '6px 8px', fontSize: big ? 17 : 12, textAlign: 'center', fontFamily: "'IBM Plex Mono',monospace", whiteSpace: 'nowrap' }
  const title = PART_TITLE[part] ? `BREADTH — ${PART_TITLE[part]}` : 'BREADTH MONITOR'

  return (
    <div style={{ background: '#0a0a0a', minHeight: '100vh', fontFamily: "'Instrument Sans',-apple-system,'Segoe UI',sans-serif" }}>
      <div id="panel-export" style={{ background: '#0a0a0a', color: '#e8e8e8', display: 'inline-block', minWidth: 700 }}>
        <div style={{ height: 46, background: '#161616', display: 'flex', alignItems: 'center', padding: '0 20px', justifyContent: 'space-between' }}>
          <span style={{ color: '#e8e8e8', fontWeight: 800, fontSize: 16, letterSpacing: '0.6px' }}>{title} · LAST {days} SESSIONS</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <img src={uctLogo} alt="" style={{ height: 18, opacity: 0.95 }} />
            <span style={{ color: '#c9a84c', fontWeight: 700, fontSize: 12, letterSpacing: '0.6px' }}>UCT INTELLIGENCE</span>
          </span>
        </div>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ ...grpTh, textAlign: 'left', paddingLeft: 14 }}></th>
              {GROUPS.map((g, i) => <th key={i} colSpan={g.span} style={grpTh}>{g.name}</th>)}
            </tr>
            <tr>
              <th style={{ ...th, textAlign: 'left', paddingLeft: 14 }}>Date</th>
              {COLUMNS.map((c) => <th key={c.key} style={th}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} style={{ borderBottom: '1px solid #1a1a1a' }}>
                <td style={{ ...td, textAlign: 'left', paddingLeft: 14, color: '#9aa7b4', fontWeight: 600 }}>{row.date}</td>
                {COLUMNS.map((c) => (
                  <td key={c.key} style={{ ...td, background: TIER_BG[tierOf(c, row)] }}>{valOf(c, row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ height: 20, background: '#161616', display: 'flex', alignItems: 'center', padding: '0 18px', color: '#666', fontSize: 10, justifyContent: 'space-between' }}>
          <span>Market breadth · UCT Intelligence</span><span style={{ color: '#c9a84c' }}>uctintelligence.com</span>
        </div>
      </div>
    </div>
  )
}

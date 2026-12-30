// THROWAWAY (frame builder, 2026-12-29): the Charts board's one list beside one double-buffered chart, no sign-in, made-up data.
import '../../index.css'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createChart, CandlestickSeries, HistogramSeries } from 'lightweight-charts'
import ws from '../../pages/charts/ChartsWorkspace.module.css'
import wl from '../../pages/Watchlists.module.css'
import db from '../../components/chart/doubleBuffer.module.css'
import { boardLayerProps, swapLayerDom, useLayerRest, useLayerFocusFixup } from '../../components/chart/boardLayer'
import { LabWatchRow } from '../../pages/Watchlists'
import CompanyLogo from '../../components/CompanyLogo'
import { watchlistDefaultsForTheme, watchlistStyleVars } from '../../pages/watchlist/watchlistSettings'

const q = new URLSearchParams(location.search)
const theme = q.get('theme') || 'dark', mode = q.get('mode') || 'board', kinds = q.get('kinds') || 'loaded', N = Number(q.get('n') || 110)
document.documentElement.setAttribute('data-theme', theme)
document.body.style.background = theme === 'light' ? '#f4f5f6' : '#07090c'
const L = (n) => String.fromCharCode(65 + (n % 26))
const kindOf = (i) => (kinds === 'loaded' ? 'L' : i % 7 === 3 ? 'M' : i % 7 === 5 ? 'F' : i % 7 === 6 ? 'T' : 'L')
const symAt = (i) => L(i * 7) + L(i * 3 + Math.floor(i / 26)) + L(Math.floor(i / 26)) + kindOf(i)
const noop = () => {}
const DRESS = q.get('dress') === '1' || q.get('dress') === '2', REAL = q.get('dress') === '2'
/** what a real chart layer carries beside its canvases (slot A's census: about 440 elements, 100 clips, 16 half-clear ones) */
function Dress() {
  if (REAL) return <>
    {/* (dress=2) as counted on the live page: 468 elements a layer, 102 with a clip of their own (58 of them svg icons), 16 half-clear, 7 with a blur behind */}
    <div data-dress="bar" style={{ position: 'absolute', left: 4, top: 2, width: 440, display: 'flex', flexWrap: 'wrap', zIndex: 5 }}>{Array.from({ length: 58 }, (_, i) => (
      <button key={i} type="button" style={{ width: 20, height: 20, padding: 3, border: 0, background: 'none', color: '#cfcabd', opacity: i % 7 === 0 ? 0.7 : undefined }}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><path d={`M4 ${20 - (i % 5)}L20 ${4 + (i % 7)}`} /><circle cx="6" cy="6" r={2 + (i % 3)} /></svg>
      </button>))}</div>
    {Array.from({ length: 7 }, (_, g) => (
      <div key={g} data-dress="legend" style={{ position: 'absolute', left: 8, top: 66 + g * 50, width: 250, padding: 2, zIndex: 3, background: 'rgba(14,15,13,.55)', backdropFilter: 'blur(4px)', borderRadius: 4 }}>{Array.from({ length: g === 6 ? 8 : 6 }, (_, i) => (
        <div key={i} data-dress="line" style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontSize: 6, lineHeight: '7px', color: '#d7d3c8', opacity: i === 3 ? 0.7 : undefined }}><span>MA {g}{i}</span> <span><b>{(i * 37 + g) % 97}.{i % 10}</b></span></div>))}</div>))}
  </>
  return <div style={{ position: 'absolute', left: 8, top: 40, width: 260, zIndex: 3 }}>{Array.from({ length: 98 }, (_, i) => (
    <div key={i} style={{ position: 'relative', height: 5, overflow: 'hidden', whiteSpace: 'nowrap', fontSize: 5, lineHeight: '5px', opacity: i % 6 === 0 ? 0.7 : undefined }}><span>MA {i}</span> <span><b>{(i * 37) % 97}.{i % 10}</b></span></div>))}</div>
}
const KEYS = ['sym', 'price', 'vol', 'chg']

function ChartLayer({ seed }) {
  const ref = useRef(null)
  useEffect(() => {
    const c = createChart(ref.current, { autoSize: true, layout: { background: { color: theme === 'light' ? '#ffffff' : '#0e0f0d' }, textColor: theme === 'light' ? '#1f2328' : '#d7d3c8', attributionLogo: false } })
    const s = c.addSeries(CandlestickSeries), v = c.addSeries(HistogramSeries, {}, 1)
    const bars = [], vols = []; let p = 100 + seed, x = seed + 1
    for (let i = 0; i < 260; i++) { x = (x * 16807) % 2147483647; const d = (x / 2147483647 - 0.5) * 4; const o = p, cl = p + d; bars.push({ time: 1700000000 + i * 86400, open: o, high: Math.max(o, cl) + 1, low: Math.min(o, cl) - 1, close: cl }); vols.push({ time: 1700000000 + i * 86400, value: 1000 + Math.abs(d) * 900 }); p = cl }
    s.setData(bars); v.setData(vols)
    return () => c.remove()
  }, [seed])
  return <div ref={ref} style={{ position: 'absolute', inset: 0 }} />
}
function ChartCard({ style }) {
  const a = useRef(null), b = useRef(null)
  useEffect(() => { let front = a.current, back = b.current; window.__flip = () => { swapLayerDom(front, back); const t = front; front = back; back = t } }, [])
  return (
    <div className="react-grid-item" data-card="chart" style={{ position: 'absolute', ...style }}>
      <div className={`${ws.widget} ${ws.widgetIntegrated} uct-chart-frame`}><div className={ws.widgetBody}>
        <div className={db.slot} style={{ height: '100%' }}>
          <div ref={a} {...boardLayerProps(false, db.layer, { keepLayout: true })} data-db-layer="front"><ChartLayer seed={1} />{DRESS && <Dress />}</div>
          <div ref={b} {...boardLayerProps(true, db.layer, { keepLayout: true })} data-db-layer="shadow"><ChartLayer seed={9} />{DRESS && <Dress />}</div>
        </div>
      </div></div>
    </div>
  )
}
/** (the rest) the same slot through the real hooks: React's front, and `__flip` as the board swaps it (the DOM first, React after the frame) */
function RestCard({ style }) {
  const els = useRef([null, null]), [front, setFront] = useState(0), now = useRef(0)
  const [fns] = useState(() => [0, 1].map((i) => (el) => { els.current[i] = el }))
  const [layerEls] = useState(() => () => els.current)
  const [focusFront] = useState(() => () => els.current[now.current]?.querySelector('[data-pane]')?.focus())
  useLayerFocusFixup(front, layerEls, focusFront)
  useLayerRest(front, layerEls)
  useEffect(() => { window.__flip = () => { const f = now.current, h = 1 - f; swapLayerDom(els.current[f], els.current[h]); now.current = h; requestAnimationFrame(() => setTimeout(() => setFront(h), 0)) } }, [])
  return (
    <div className="react-grid-item" data-card="chart" style={{ position: 'absolute', ...style }}>
      <div className={`${ws.widget} ${ws.widgetIntegrated} uct-chart-frame`}><div className={ws.widgetBody}>
        <div className={db.slot} style={{ height: '100%' }}>
          {[0, 1].map((i) => (
            <div key={i} ref={fns[i]} {...boardLayerProps(i !== front, db.layer, { keepLayout: true })} data-db-layer={i === front ? 'front' : 'shadow'}>
              <div data-pane={i} tabIndex={0} role="region" style={{ position: 'absolute', inset: 0 }}><ChartLayer seed={1 + 8 * i} />{DRESS && <Dress />}
                <div style={{ position: 'absolute', right: 80, top: 4, zIndex: 4 }}><button type="button">Tools</button><button type="button" id={i === front ? 'front-last' : undefined}>More</button></div></div>
            </div>
          ))}
        </div>
      </div></div>
    </div>
  )
}
function ListCard({ style }) {
  const rows = []
  for (let i = 0; i < N; i++) {
    const chg = ((i * 37) % 900) / 100 - 4.5
    rows.push(<LabWatchRow key={i} sym={symAt(i)} name={`Name ${i}`} price={20 + ((i * 7919) % 40000) / 100} volume={100000 + ((i * 104729) % 9000000)} changePct={chg} flagged={i % 9 === 0} selected={i === 2}
      orderedKeys={KEYS} inlineFlag showLogos logoSize={16} tintEnabled wlId="lab" isOwner={false} onSelect={noop} onToggleFlag={noop} onIntent={noop} onCtx={noop} onAttention={noop} />)
  }
  return (
    <div className="react-grid-item" data-card="list" data-uct-frame="" style={{ position: 'absolute', ...style }}>
      <div className={`${ws.widget} ${ws.widgetUct} uct-frame`}>
        <div style={{ height: 36, flex: '0 0 auto', padding: '9px 12px', boxSizing: 'border-box', font: '700 13px var(--font-sans)', color: 'var(--text-bright)' }}>Lab list</div>
        <div className={ws.widgetBody}>
          <div className={`${wl.page} ${wl.pageEmbedded}`} style={watchlistStyleVars(watchlistDefaultsForTheme(theme))}>
            <div className={wl.leftPanel}>
              <div data-scan-scroller="" className={`${wl.listBody} ${wl.pickMode}`} style={{ '--wl-grid': '96px 62px 56px 68px minmax(0, 1fr)' }}>
                <div className={wl.gridHead}><span>Symbol</span><span>Price</span><span>Vol</span><span>% Chg</span></div>
                <div className={wl.wlGroup}><div className={wl.wlItems}>{rows}</div></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
/** the small widgets under the charts, painted AFTER the list (slot A: news 589 elements with 112 clips and 127 z-indexes, themes 664, two of 90) */
function Extra({ style, n, chips }) {
  return (
    <div className="react-grid-item" data-card="extra" style={{ position: 'absolute', ...style }}>
      <div className={`${ws.widget} ${ws.widgetUct} uct-frame`}>
        <div style={{ height: 36, flex: '0 0 auto', padding: '9px 12px', boxSizing: 'border-box', font: '700 13px var(--font-sans)', color: 'var(--text-bright)' }}>Extra</div>
        <div className={ws.widgetBody}><div style={{ height: '100%', overflowY: 'auto' }}>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} style={{ position: 'relative', zIndex: 1, overflow: 'hidden', height: 26, padding: '4px 10px', boxSizing: 'border-box', font: '500 11px var(--font-sans)', color: 'var(--text-bright)', whiteSpace: 'nowrap', borderBottom: '1px solid rgba(128,128,128,.2)' }}>
              {chips && <b style={{ background: 'hsl(210 40% 30%)', padding: '1px 5px', borderRadius: 4, marginRight: 6 }}>TAG</b>}<span>Line {i} of the small widget</span> <span style={{ opacity: 0.7 }}>{i} min</span>
            </div>))}
        </div></div>
      </div>
    </div>
  )
}
const EXTRA = q.get('extra') === '1'
/** many logos at every size the app uses, held until released, then swapped */
function Logos() {
  const [held, setHeld] = useState(true), [shift, setShift] = useState(0)
  useEffect(() => { window.__lab.release = () => setHeld(false); window.__lab.swap = () => setShift((x) => x + 40) }, [])
  const sizes = [13, 15, 16, 18, 20, 22, 26, 28, 30, 34, 46, 52]
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: 20, width: 900 }}>
      {Array.from({ length: 48 }, (_, i) => <CompanyLogo key={i} sym={symAt(i + shift)} size={sizes[i % sizes.length]} round={i % 3 !== 2} tile={i % 3 === 2} holdSrc={held} />)}
    </div>
  )
}
window.__lab = {
  state() {
    const o = { n: 0, covered: 0, letters: 0, done: 0, hidden: 0, anims: document.getAnimations().length, fonts: document.fonts.status }
    for (const w of document.querySelectorAll('[data-company-logo]')) {
      const img = w.querySelector('img'), b = w.querySelector('span'); if (!img || !b) continue
      o.n++; const cs = getComputedStyle(b)
      if (img.complete && img.naturalWidth > 2 && cs.opacity === '0') { o.covered++; if (cs.visibility === 'hidden') o.hidden++ }
      else if (/_r=2/.test(img.src) && img.complete) { o.done++; if (cs.visibility === 'visible' && cs.opacity === '1') o.letters++ }
    }
    return o
  },
}
createRoot(document.getElementById('root')).render(mode === 'logos' ? <Logos /> : (
  <div style={{ position: 'relative', width: 1484, height: 911, overflow: 'hidden' }}>
    {mode === 'rest' ? <RestCard style={{ left: 658, top: 46, width: 523, height: 641 }} /> : <ChartCard style={{ left: 658, top: 46, width: 523, height: 641 }} />}
    {mode === 'rest' && <button type="button" id="after-slot" style={{ position: 'absolute', left: 300, top: 60 }}>After</button>}
    <ListCard style={{ left: 1189, top: 46, width: 287, height: 641 }} />
    {EXTRA && <><Extra n={90} style={{ left: 68, top: 695, width: 346, height: 210 }} /><Extra n={110} chips style={{ left: 422, top: 695, width: 346, height: 210 }} /><Extra n={16} style={{ left: 776, top: 695, width: 347, height: 210 }} /><Extra n={16} chips style={{ left: 1131, top: 695, width: 345, height: 210 }} /></>}
  </div>
))

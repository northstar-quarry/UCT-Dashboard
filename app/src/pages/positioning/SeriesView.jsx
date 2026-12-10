// app/src/pages/positioning/SeriesView.jsx — the Sentiment and Volatility views:
// range (1Y / 5Y / Max) and a Display menu (typical-range band, S&P 500 strip) on the tab
// toolbar, over a balanced grid of SeriesPanel cards whose rows share the tab's height. One
// /api/positioning/series read per range; SPY is asked for after it lands, so a cold price
// build never sits in front of the indicators.
import { useEffect, useState } from 'react'
import styles from './Positioning.module.css'
import SeriesPanel from './SeriesPanel'
import { ToolbarControls } from './toolbarSlot'
import { UnderlineTabs, DisplayMenu, CheckRow, sig } from '../breadth/signature/sigKit'
import { RANGES, priceUrlFor } from './positioningFormat'
import { cachedJson, cachedValue, subscribeFresh } from '../cot/cotCache'

// Per-viewer convenience only (exact key; a missing or blocked store just means the defaults).
const DISPLAY_KEY = 'positioning.series.display'
const DISPLAY_DEFAULT = { band: true, price: true }

function readDisplay() {
  try {
    const v = JSON.parse(localStorage.getItem(DISPLAY_KEY) || 'null')
    return v && typeof v === 'object' ? { ...DISPLAY_DEFAULT, ...v } : DISPLAY_DEFAULT
  } catch { return DISPLAY_DEFAULT }
}

// Column spans on a 6-column grid so no card sits alone: 5 → 3 + 2 (the 2 wider).
function spansFor(n) {
  if (n === 5) return [2, 2, 2, 3, 3]
  if (n === 4 || n === 2) return Array(n).fill(3)
  if (n === 1) return [6]
  return Array(n).fill(2)
}

function keysOf(panels) {
  return [...new Set(panels.flatMap(p => p.lines.map(l => l.key)))]
}

export default function SeriesView({ panels, label }) {
  const [range, setRange] = useState('5y')
  const [display, setDisplay] = useState(readDisplay)
  const toggle = k => setDisplay(d => {
    const next = { ...d, [k]: !d[k] }
    try { localStorage.setItem(DISPLAY_KEY, JSON.stringify(next)) } catch { /* private mode */ }
    return next
  })
  const keys = keysOf(panels)
  const spans = spansFor(panels.length)
  const seriesUrl = `/api/positioning/series?keys=${keys.join(',')}&range=${range}`
  const priceUrl = priceUrlFor(range)
  // Answers keyed by URL: a cached URL renders on the first pass, a new one fills
  // in when its fetch settles (no synchronous setState inside an effect).
  const [answers, setAnswers] = useState({})
  // a kept answer painted first: the fresh one replaces it when it lands (cotCache.subscribeFresh)
  useEffect(() => subscribeFresh((u, v) => { if (u === seriesUrl || u === priceUrl) setAnswers(a => ({ ...a, [u]: v })) }),
    [seriesUrl, priceUrl])
  const answerOf = url => answers[url] ?? cachedValue(url) ?? null
  const seriesAns = answerOf(seriesUrl)
  const series = seriesAns?.body ? (seriesAns.body.series || {}) : null
  const error = seriesAns?.error || null
  const priceAns = answerOf(priceUrl)
  const price = priceAns ? (Array.isArray(priceAns.body?.bars) ? priceAns.body.bars : []) : null

  const seriesKnown = !!seriesAns
  useEffect(() => {
    if (seriesKnown) return undefined
    let cancelled = false
    cachedJson(seriesUrl)
      .then(v => { if (!cancelled) setAnswers(a => ({ ...a, [seriesUrl]: v })) })
      .catch(e => { if (!cancelled) setAnswers(a => ({ ...a, [seriesUrl]: { error: e.message, body: { series: {} } } })) })
    return () => { cancelled = true }
  }, [seriesUrl, seriesKnown])

  // SPY only after the indicators have landed (and only while it is shown).
  const seriesReady = series != null
  const priceKnown = !!priceAns
  const wantPrice = display.price
  useEffect(() => {
    if (!seriesReady || priceKnown || !wantPrice) return undefined
    let cancelled = false
    cachedJson(priceUrl)
      .then(v => { if (!cancelled) setAnswers(a => ({ ...a, [priceUrl]: v })) })
      .catch(() => { if (!cancelled) setAnswers(a => ({ ...a, [priceUrl]: { body: { bars: [] } } })) })
    return () => { cancelled = true }
  }, [seriesReady, priceKnown, priceUrl, wantPrice])

  return (
    <div aria-label={label} className={styles.seriesView}>
      <ToolbarControls>
        <UnderlineTabs
          ariaLabel="Range"
          value={range}
          options={RANGES.map(r => ({ value: r.key, label: r.label }))}
          onChange={setRange}
        />
        <span className={sig.toolbarDivider} aria-hidden="true" />
        <DisplayMenu ariaLabel="Display options">
          <div className={sig.popLabel}>On every chart</div>
          <CheckRow on={display.band} label="Typical range" hint="The middle 80% of readings, last 3 years" onToggle={() => toggle('band')} />
          <CheckRow on={display.price} label="S&P 500 beneath" hint="SPY on the same dates" onToggle={() => toggle('price')} />
        </DisplayMenu>
      </ToolbarControls>
      {!seriesReady && <div className={styles.loading}>Loading…</div>}
      {error && <div className={styles.error}>Could not load these series ({error}).</div>}
      {seriesReady && !error && (
        <div className={styles.panels}>
          {panels.map((p, i) => (
            <SeriesPanel
              key={p.title}
              title={p.title}
              hint={p.hint}
              lines={p.lines}
              refLine={p.refLine ?? null}
              fmt={p.fmt}
              seriesByKey={series}
              priceBars={display.price ? price : null}
              showBand={display.band}
              showPrice={display.price}
              className={styles.panel}
              style={{ '--span': spans[i] }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

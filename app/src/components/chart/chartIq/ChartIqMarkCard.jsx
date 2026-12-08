// app/src/components/chart/chartIq/ChartIqMarkCard.jsx — the click-to-pin mark card (roadmap Next: "Shows why / numbers /
// Alert / This is wrong"; items 8 and 9). Clicking (or tapping) a Chart IQ mark pins this card at the mark: what it is (the
// engine's hover title), why (its hover text, unclamped), its numbers, "Set alert" for the marks a price alert can follow, and
// "This is wrong" with an optional reason. It is also the phone's explanation path: a tap has no hover.
//
// Escape and a pointer-down anywhere outside close it. Escape goes through the shortcut registry (chartIq.markCardEscape),
// bound only while a card is pinned, and only ever closes the card (modalOpen.test.js MODAL_OWNED); a modal layer above the
// chart owns the key first.
import { useEffect, useRef, useState } from 'react'
import { mutate } from 'swr'
import { STYLE } from './chartIqPlan'
import { alertBody, alertTargets, markFacts, wrongBody, WRONG_REASONS } from './chartIqMarkAlert'
import { chartIqKey, getChartIqEngine } from '../../../hooks/useChartIq'
import { modalLayerOpen } from '../../../lib/topLayer'
import { registerShortcuts } from '../../../pages/command/shortcutRegistry'

const TH = STYLE.theme
const FAMILY = `${TH.font}, system-ui, sans-serif`
const CARD_W = 280

function useTouchTier() {
  const read = () => { try { return !!(window.matchMedia && window.matchMedia('(max-width: 1024px)').matches) } catch { return false } }
  const [on] = useState(read)
  return on
}

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) })
  let data = null
  try { data = await r.json() } catch { data = null }
  return { ok: r.ok, status: r.status, data }
}

export default function ChartIqMarkCard({ pin, refMark, width, height, source, lastClose = null, lastT = null, weekly = false,
  onClose }) {
  const ref = useRef(null)
  const touch = useTouchTier()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [wrongOpen, setWrongOpen] = useState(false)
  const [reason, setReason] = useState('')
  const id = refMark && refMark.m ? refMark.m.id : null

  useEffect(() => { setStatus(''); setWrongOpen(false); setReason('') }, [id])

  useEffect(() => {
    if (!id) return undefined
    const onDown = (e) => {
      const t = e.target
      if (ref.current && t && ref.current.contains(t)) return
      // a pointer-down on a mark is the mark's own click: it re-pins (another mark) or closes (this one)
      if (t && typeof t.closest === 'function' && t.closest('[data-ciq-hit]')) return
      onClose()
    }
    // Escape through the shortcut registry (chartIq.markCardEscape: window capture, bound only while a card is pinned)
    const offKeys = registerShortcuts({ 'chartIq.markCardEscape': (e) => {
      if (modalLayerOpen()) return                     // a dialog above the chart owns Escape
      e?.stopPropagation?.()
      onClose()
    } })
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      offKeys()
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [id, onClose])

  if (!pin || !refMark) return null
  const m = refMark.m
  const hover = m.hover || {}
  const facts = markFacts(refMark)
  const targets = alertTargets(refMark)
  const sym = source && source.ticker
  const btnH = touch ? 44 : 26

  const setAlert = async (target) => {
    const body = alertBody(target, { sym, tf: weekly ? 'W' : 'D', lastClose, lastT })
    if (!body) { setStatus('This mark cannot carry an alert.'); return }
    setBusy(true); setStatus('Setting the alert...')
    try {
      const r = await postJson('/api/watchlist-alerts', body)
      if (!r.ok) throw new Error(r.status === 429 ? 'alert limit reached' : `HTTP ${r.status}`)
      if (r.data && r.data.id) {
        mutate('/api/watchlist-alerts?active_only=false', (cur) => (Array.isArray(cur) ? [r.data, ...cur] : cur), { revalidate: true })
      }
      mutate((k) => typeof k === 'string' && k.startsWith('/api/watchlist-alerts'))
      setStatus(body.alert_type === 'trendline'
        ? `Alert set: ${body.sym} crosses ${body.direction} this line. It keeps today's line if Chart IQ redraws.`
        : `Alert set: ${body.sym} crosses ${body.direction} ${Number(body.target_price).toFixed(2)}. It stays there if Chart IQ redraws.`)
    } catch (e) {
      setStatus(`Alert not set: ${e.message}`)
    } finally {
      setBusy(false)
    }
  }

  const sendWrong = async () => {
    const body = wrongBody(m.id, reason, source)
    if (!body || !sym) { setStatus('Not saved: this read has no date.'); return }
    setBusy(true); setStatus('Saving...')
    try {
      const r = await postJson(`/api/chart-iq/${encodeURIComponent(sym)}/feedback`, body)
      if (!r.ok) throw new Error(r.status === 429 ? 'daily limit reached' : `HTTP ${r.status}`)
      const saved = r.data || { vote: body.vote, note: body.note }
      mutate(chartIqKey(sym, 'D', true, getChartIqEngine()), (d) => (d ? { ...d, my_feedback: { vote: saved.vote, note: saved.note } } : d),
        { revalidate: false })
      setWrongOpen(false)
      setStatus('Noted, thank you. It goes to the review queue.')
    } catch (e) {
      setStatus(`Not saved: ${e.message}`)
    } finally {
      setBusy(false)
    }
  }

  const left = Math.max(4, Math.min(pin.x + 12, width - CARD_W - 4))
  const place = pin.y < height / 2 ? { top: Math.max(4, pin.y + 12) } : { bottom: Math.max(4, height - pin.y + 12) }
  const btn = (extra = {}) => ({ minHeight: btnH, padding: '2px 10px', borderRadius: 4, cursor: busy ? 'default' : 'pointer', fontSize: 12,
    fontFamily: FAMILY, background: 'none', color: TH.text, border: `1px solid ${TH.axis_line}`, ...extra })

  return (
    <div ref={ref} role="group" aria-label={`Chart IQ mark: ${hover.title || ''}`} data-testid="chart-iq-mark-card" data-mark-id={m.id}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
      style={{ position: 'absolute', left, ...place, width: CARD_W, maxWidth: `calc(100% - 8px)`, boxSizing: 'border-box', zIndex: 8,
        pointerEvents: 'auto', background: TH.chip_bg, border: `1px solid ${TH.axis_line}`, borderRadius: 6, padding: '8px 10px',
        color: TH.text, fontSize: 12, fontFamily: FAMILY, lineHeight: 1.4, boxShadow: '0 6px 20px rgba(0,0,0,0.5)' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
        <div style={{ flex: 1, fontWeight: 600, color: m.color || TH.text }}>{hover.title}</div>
        <button type="button" aria-label="Close" onClick={onClose}
          style={{ ...btn({ border: 0, padding: '0 4px', fontSize: 15, minWidth: btnH }) }}>×</button>
      </div>
      {hover.text ? <div data-testid="chart-iq-mark-why" style={{ marginTop: 2 }}>{hover.text}</div> : null}
      {facts.length ? (
        <dl data-testid="chart-iq-mark-facts" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '1px 10px', margin: '6px 0 0' }}>
          {facts.map((f) => [
            <dt key={`k${f.k}`} style={{ color: TH.muted }}>{f.k}</dt>,
            <dd key={`v${f.k}`} style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>{f.v}</dd>,
          ])}
        </dl>
      ) : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {sym ? targets.map((t) => (
          <button key={t.key} type="button" disabled={busy} data-alert-target={t.key} onClick={() => setAlert(t)}
            style={btn({ borderColor: m.color || TH.axis_line })}>{t.label}</button>
        )) : null}
        <button type="button" disabled={busy} aria-expanded={wrongOpen} onClick={() => setWrongOpen((v) => !v)} style={btn()}>
          This is wrong
        </button>
      </div>
      {wrongOpen ? (
        <div data-testid="chart-iq-mark-wrong" style={{ marginTop: 6 }}>
          <div role="radiogroup" aria-label="What is wrong (optional)" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {WRONG_REASONS.map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={reason === k} onClick={() => setReason(reason === k ? '' : k)}
                style={btn({ fontSize: 11, fontWeight: reason === k ? 700 : 400, borderColor: reason === k ? TH.text : TH.axis_line })}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" disabled={busy} onClick={sendWrong} style={btn({ marginTop: 6 })}>Send</button>
        </div>
      ) : null}
      {status ? <div role="status" style={{ marginTop: 6, fontSize: 11, color: TH.muted }}>{status}</div> : null}
    </div>
  )
}

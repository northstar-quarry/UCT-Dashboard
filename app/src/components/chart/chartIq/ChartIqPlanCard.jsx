// app/src/components/chart/chartIq/ChartIqPlanCard.jsx — "The chart's levels" card, the now chip and the Focus | Full view.
//
// Owner rulings 12/08: D1 the plan card is a SEPARATE card labelled "The chart's levels": trigger / fails below / stop
// distance / size at the member's own risk % / room to the first resistance, "no trigger" when there is none, no win
// rates, "Education only". It never writes into mark text. D2 Focus is a selectable view; the default stays Full.
// Roadmap item 13: the now chip is one line of facts (base anatomy, Kell cycle now, today's candle).
//
// The engine owns the numbers (payload.plan, v6/plan.py); chartIqPlan.planRows turns them into rows at the member's
// risk %, which lives on the member's device (uct.chartIq.riskPct, 1% default, 2% max). Nothing here is sent anywhere.
import { useEffect, useId, useState } from 'react'
import ChoiceMenu from '../ChoiceMenu'
import { useWidgetChoice } from '../widgetChoices'
import css from './ChartIqSwitches.module.css'
import { planRows, loadRisk, saveRisk, clampRisk, RISK_MAX, saveView, viewOf } from './chartIqPlan'
import { markFieldsSaved } from '../../../lib/reloadHolds'

const sub = { color: '#93939a', fontSize: 11 }
export const CARD_OPEN_KEY = 'uct.chartIq.planCardOpen'

// Owner 12/10 ("far too much going on"): the card starts FOLDED to its one-line header (title + trigger); a member who
// opens it keeps it open (CARD_OPEN_KEY). Open by default it covered a third of the chart.
function loadOpen() {
  try { return window.localStorage.getItem(CARD_OPEN_KEY) === '1' } catch { return false }
}

/** The member's account risk %, kept on this device. Returns [risk, setRisk]. */
export function useMemberRisk() {
  const [risk, setRisk] = useWidgetChoice('chartIq.risk', loadRisk)
  const set = (x) => { const r = clampRisk(x); setRisk(r); saveRisk(r) }
  return [risk, set]
}

/** "The chart's levels": a small collapsible card. `plan` = payload.plan; nothing renders without one. */
export function ChartIqPlanCard({ plan, phone = false, style = null }) {
  const [open, setOpen] = useWidgetChoice('chartIq.cardOpen', loadOpen)
  const [risk, setRisk] = useMemberRisk()
  const [draft, setDraft] = useState(String(risk))
  const uid = useId()
  useEffect(() => { setDraft(String(risk)) }, [risk])
  if (!plan) return null
  const card = planRows(plan, risk)
  const toggle = () => {
    const next = !open
    setOpen(next)
    try { window.localStorage.setItem(CARD_OPEN_KEY, next ? '1' : '0') } catch { /* does not stick */ }
  }
  // committed (blur or Enter) = saved on this device: the field stops holding the quiet reload (lib/reloadHolds.js);
  // a typed value NOT yet committed still holds it, so it is never lost
  const commit = (e) => { setRisk(draft); markFieldsSaved(e?.currentTarget) }
  return (
    <section data-testid="chart-iq-plan-card" aria-label={card.title} onPointerDown={(e) => e.stopPropagation()}
      style={{ pointerEvents: 'auto', width: phone ? 'min(300px, calc(100vw - 24px))' : 270, boxSizing: 'border-box', fontSize: 12,
        lineHeight: 1.35, color: '#ededed', background: '#111214', border: '1px solid #383b41', fontFamily: 'var(--font-sans, inherit)',
        borderRadius: 10, boxShadow: '0 14px 36px rgba(0,0,0,0.55)', ...(style || {}) }}>
      <button type="button" onClick={toggle} aria-expanded={open} data-testid="chart-iq-plan-toggle"
        style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', minHeight: phone ? 44 : 28, padding: '4px 8px',
          background: 'none', border: 0, color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left' }}>
        <span style={{ color: '#f8f7f3', fontWeight: 600 }}>{card.title}</span>
        {!open && plan.trigger ? <span style={sub}>trigger {card.rows[0] && card.rows[0].v}</span> : null}
        {!open && !plan.trigger ? <span style={sub}>{card.none}</span> : null}
        <span aria-hidden="true" style={{ marginLeft: 'auto', ...sub }}>{open ? '▾' : '▸'}</span>
      </button>
      {open ? (
        <div style={{ padding: '0 8px 8px' }}>
          {card.none ? <div data-testid="chart-iq-plan-none" style={{ padding: '2px 0 4px' }}>{card.none}</div> : null}
          <dl style={{ margin: 0 }}>
            {card.rows.map((r, i) => (
              <div key={`${r.k}${i}`} data-plan-row={r.k} style={{ display: 'grid', gridTemplateColumns: '92px 1fr', gap: '0 8px', padding: '2px 0',
                borderTop: i ? '1px solid #26282c' : 0 }}>
                <dt style={sub}>{r.k}</dt>
                <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
                  <span style={{ fontWeight: 600 }}>{r.v}</span>
                  {r.note ? <span style={{ ...sub, display: 'block' }}>{r.note}</span> : null}
                  {r.warn ? <span data-plan-warn="" style={{ display: 'block', fontSize: 11, color: '#e8a33d' }}>{r.warn}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
          {plan.trigger ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
              <label htmlFor={`${uid}-risk`} style={sub}>My risk per trade</label>
              <input id={`${uid}-risk`} data-testid="chart-iq-plan-risk" type="number" inputMode="decimal" min="0.1" max={RISK_MAX} step="0.25"
                value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(e) }}
                style={{ width: 56, minHeight: phone ? 36 : 22, fontSize: 12, padding: '1px 4px', borderRadius: 4, color: 'inherit',
                  background: '#0f1012', border: 0, boxShadow: 'inset 0 0 0 1px #26282c' }} />
              <span style={sub}>% of the account (max {RISK_MAX}%)</span>
            </div>
          ) : null}
          <div style={{ ...sub, marginTop: 6 }}>{card.foot}</div>
        </div>
      ) : null}
    </section>
  )
}

/** The now chip: one line of facts (base anatomy · Kell: cycle now · today: candle now). */
export function ChartIqNowChip({ text, style = null }) {
  if (!text) return null
  return (
    <div data-testid="chart-iq-now-chip" title={text}
      style={{ pointerEvents: 'auto', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 7, color: '#a9a59b', background: 'rgba(17,18,20,0.88)',
        ...(style || {}) }}>
      {text}
    </div>
  )
}

/** Focus | Full: one control for the panel. Writes `view` through the host's onLayer (StockChart keeps it with the
 * switches) and remembers it on this device. Full is the default (owner ruling D2). */
/** Full (every switch) or Focus (the few marks that matter now), as one row of the switches card (UCT Signature: a
 * dropdown, not a segmented control). */
export const VIEW_OPTIONS = Object.freeze([
  { value: 'full', label: 'Full', hint: 'Every switch that is on' },
  { value: 'focus', label: 'Focus', hint: 'Only the few marks that matter now' },
])
export function ChartIqViewToggle({ layers, onLayer, sheet = false }) {
  const view = viewOf(layers)
  const pick = (v) => {
    if (v === view) return
    onLayer?.('view', v)
    saveView(v)
  }
  return (
    <div role="group" aria-label="Chart IQ view" data-testid="chart-iq-view" data-view={view}
      className={`${css.row}${sheet ? ' ' + css.tall : ''}`}>
      <div className={css.rowText}>
        <span>View</span>
        <span className={css.hint}>{view === 'focus' ? 'Only the few marks that matter now' : 'Every switch that is on'}</span>
      </div>
      <ChoiceMenu value={view} options={VIEW_OPTIONS} ariaLabel="View" onChange={pick} />
    </div>
  )
}

export default ChartIqPlanCard

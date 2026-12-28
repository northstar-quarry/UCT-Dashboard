/**
 * TradeDrawer — slide-over panel showing detail for a single closed trade.
 *
 * Props:
 *   trade: null | trade object (from useJ2Trades)
 *   accountId: string | null  (from useJ2SelectedAccount)
 *   onClose(): void
 *
 * Hosts the "Tell me about this trade" Compass review surface.
 */

import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useMobileSWR from '../../../hooks/useMobileSWR'
import useTradeReview from '../hooks/useTradeReview'
import TradeReviewCard from './TradeReviewCard'
import CompassAssistButton from '../../../components/voice/CompassAssistButton'
import shell from './ModalShell.module.css'
import CaptureMenu from './CaptureMenu'
import LinkedNotesPanel from './notebook/LinkedNotesPanel'
import UIcon from '../../../components/ui/UIcon'
import CompareSymbolSearch from '../../../components/CompareSymbolSearch'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import { money, moneySigned, percent, rMultiple as fmtR, dateShort, dateWord, withResearchReturnParam } from '../../../lib/journal-2-0'
import { useIsPaid } from '../../../context/AuthContext'
import { useJournalToast, JournalToast } from '../lib/useJournalToast'
import { tint } from '../lib/tint'

// A trade has no live chart mounted here — frame the capture around the
// holding period itself (±5 sessions) so "save this trade's chart" shows
// the setup, not whatever the market is doing today.
const DAY_SECONDS = 86400
function tradeChartWindow(trade) {
  const entry = trade?.entryDate ? Date.parse(trade.entryDate) : NaN
  const exit = trade?.exitDate ? Date.parse(trade.exitDate) : NaN
  if (!Number.isFinite(entry)) return {}
  const fromMs = entry - 5 * DAY_SECONDS * 1000
  const toMs = (Number.isFinite(exit) ? exit : entry) + 5 * DAY_SECONDS * 1000
  return { from: Math.floor(fromMs / 1000), to: Math.floor(toMs / 1000) }
}

const _menuItemStyle = {
  display: 'flex', alignItems: 'center', width: '100%',
  padding: '7px 12px', background: 'none', border: 'none',
  color: 'var(--text-bright)', fontSize: 12, textAlign: 'left', cursor: 'pointer',
}

/**
 * Compact header trigger — Full Research / Ask AI / Compare for this trade's
 * symbol, opening a small local dropdown rather than three more icon buttons
 * beside Save-to-Notebook/Close. Same canonical /research/:sym contracts as
 * TickerPopup's goToResearch/goToAskAi/goToCompare (~TickerPopup.jsx:84-91);
 * Compare reveals the same "+ Compare" SymbolSearch picker TickerPopup uses.
 */
function TradeResearchTrigger({ symbol, tradeId }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [showCompare, setShowCompare] = useState(false)
  const wrapRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) close() }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!symbol) return null

  const close = () => { setOpen(false); setShowCompare(false) }
  // Seam 12 fix (Journal / Trade Lifecycle Convergence V1): `trade:{id}` always
  // resolves to the canonical /journal-2-0/trade/{id} detail page on the way
  // back -- the drawer itself has no route of its own to reopen, but that page
  // shows the same trade regardless of whether it was opened via drawer or page.
  const goToResearch = () => {
    navigate(withResearchReturnParam(`/research/${symbol}`, 'trade', tradeId)); close()
  }
  const goToAskAi = () => {
    navigate(withResearchReturnParam(`/research/${symbol}?section=ai`, 'trade', tradeId)); close()
  }
  const goToCompare = (comparator) => {
    navigate(withResearchReturnParam(
      `/research/${symbol}/compare/${comparator.toUpperCase()}`, 'trade', tradeId,
    ))
    close()
  }

  return (
    <span ref={wrapRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Research actions"
        title="Full Research / Ask the UCT Agent / Compare"
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          background: 'transparent', border: 'none',
          color: 'var(--text-muted)', cursor: 'pointer',
          lineHeight: 1, padding: '2px 6px', display: 'flex', alignItems: 'center',
        }}
      >
        <UIcon name="book" size={16} />
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute', top: '100%', right: 0, zIndex: 20, minWidth: 190,
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
            borderRadius: 8, padding: '6px 0', boxShadow: 'var(--set-shadow)',
          }}
        >
          <button type="button" style={_menuItemStyle} onClick={goToResearch}>
            <UIcon name="book" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Full Research
          </button>
          <button type="button" style={_menuItemStyle} onClick={goToAskAi}>
            <UIcon name="sparkle" size={13} data-gold="" style={{ verticalAlign: '-2px', marginRight: 5 }} />Ask the UCT Agent about {symbol}
          </button>
          {!showCompare ? (
            <button type="button" style={_menuItemStyle} onClick={() => setShowCompare(true)}>
              <UIcon name="columns" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Compare {symbol} with...
            </button>
          ) : (
            <div style={{ padding: '6px 12px', borderTop: '1px solid var(--set-line)' }}>
              <CompareSymbolSearch sym={symbol} onSymbolChange={goToCompare} />
            </div>
          )}
        </div>
      )}
    </span>
  )
}

const _excFetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function TradeDrawer({ trade, accountId, onClose }) {
  const isPhone = useIsPhone()
  const isPaid = useIsPaid()
  const [captureMenu, setCaptureMenu] = useState(null)
  const [journalMsg, setJournalMsg] = useJournalToast()
  // Option strategies: their excursion keys on id:<strategy id> and is served
  // by /strategies/{id}/excursion. Contract tier only ('option_daily') gets
  // surfaced — 'underlying'/'insufficient' rows add nothing to this compact
  // drawer, so those render exactly as before.
  const { data: optExcursion } = useMobileSWR(
    trade?.isOption && trade?.id ? `/api/j2/strategies/${trade.id}/excursion` : null,
    _excFetcher,
    { revalidateOnFocus: false, refreshInterval: 0 },
  )
  const {
    review, isLoading: reviewLoading,
    generate: generateReview,
    regenerate: regenerateReview,
    feedback: reviewFeedback,
    forget: forgetReview,
    reset: resetReview,
    error: reviewError,
  } = useTradeReview(accountId)

  // Reset review whenever the selected trade changes or drawer closes.
  useEffect(() => {
    resetReview()
  }, [trade?.id, resetReview])

  // ESC key closes
  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  if (!trade) return null

  const net = trade.pnlDollarNet ?? trade.pnlDollar
  const isWin = (net ?? 0) > 0
  const isLoss = (net ?? 0) < 0

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 200,
          background: 'var(--set-scrim)',
        }}
        aria-hidden="true"
      />

      {/* Drawer panel */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Trade detail — ${trade.symbol}`}
        style={{
          position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 201,
          width: isPhone ? '100vw' : 440, maxWidth: isPhone ? '100vw' : '92vw',
          background: 'var(--bg-surface)',
          borderLeft: isPhone ? 'none' : '1px solid var(--border)',
          display: 'flex', flexDirection: 'column',
          overflowY: 'auto',
          paddingBottom: isPhone ? 'env(safe-area-inset-bottom)' : undefined,
        }}
      >
        {/* Header */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '14px 18px', borderBottom: '1px solid var(--border)',
          position: 'sticky', top: 0, background: 'var(--bg-surface)', zIndex: 1,
        }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-bright)' }}>
              {trade.symbol}
            </span>
            <span style={{
              fontSize: 11, fontWeight: 600,
              color: trade.side === 'Long' ? 'var(--set-up)' : 'var(--set-down)',
            }}>
              {trade.side?.toUpperCase()}
            </span>
            {trade.result && (
              <span style={{
                fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                background: trade.result === 'Win' ? tint('set-up', 15)
                  : trade.result === 'Loss' ? tint('set-down', 12)
                    : 'var(--set-soft)',
                color: trade.result === 'Win' ? 'var(--set-up)'
                  : trade.result === 'Loss' ? 'var(--set-down)'
                    : 'var(--text-muted)',
              }}>
                {trade.result}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              onClick={(e) => setCaptureMenu({
                anchor: { x: e.clientX, y: e.clientY },
                capture: { symbol: trade.symbol, tf: 'D', ...tradeChartWindow(trade) },
              })}
              aria-label="Save to Notebook"
              title="Save to Notebook"
              style={{
                background: 'transparent', border: 'none',
                color: 'var(--text-muted)', cursor: 'pointer',
                lineHeight: 1, padding: '2px 6px', display: 'flex', alignItems: 'center',
              }}
            >
              <UIcon name="journal" size={16} />
            </button>
            <TradeResearchTrigger symbol={trade.symbol} tradeId={trade.id} />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              style={{
                background: 'transparent', border: 'none',
                color: 'var(--text-muted)', fontSize: 20, cursor: 'pointer',
                lineHeight: 1, padding: '2px 6px',
              }}
            >
              <UIcon name="x" size={20} />
            </button>
          </div>
        </div>

        {trade.id != null && (
          <div style={{ padding: '0 18px' }}>
            <LinkedNotesPanel
              tradeRef={String(trade.id)}
              tradeRefType={trade.isOption ? 'option_strategy' : 'equity_trade'}
            />
          </div>
        )}

        {/* Trade detail grid */}
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 20px',
          }}>
            {[
              ['Entry', /* privacy: price */ money(trade.entryPrice)],
              ['Exit', /* privacy: price */ money(trade.exitPrice)],
              ['Entry date', dateWord(trade.entryDate)],
              ['Exit date', dateWord(trade.exitDate)],
              ['Shares', trade.shares != null ? trade.shares.toLocaleString() : '—'],
              ['Setup', trade.setup || '—'],
              ['P&L $', (
                <span data-private style={{ color: isWin ? 'var(--set-up)' : isLoss ? 'var(--set-down)' : 'inherit' }}>
                  {moneySigned(trade.pnlDollar)}
                </span>
              )],
              ['Net P&L', (
                <span data-private style={{ color: isWin ? 'var(--set-up)' : isLoss ? 'var(--set-down)' : 'inherit' }}>
                  {moneySigned(net)}
                </span>
              )],
              ['P&L %', percent(trade.pnlPercent, { signed: true, dp: 2 })],
              ['R', fmtR(trade.rMultiple)],
              // Contract-tier excursion (premium-based) — options only.
              ...(optExcursion?.dataQuality === 'option_daily' ? [
                ['Exit efficiency', (
                  <span title="Captured premium move ÷ best premium move (contract daily bars)">
                    {optExcursion.exitEfficiency == null
                      ? '—'
                      : percent(optExcursion.exitEfficiency, { isRatio: true })}
                  </span>
                )],
                ['True R', (
                  optExcursion.trueR == null ? (
                    <span title="Never traded against your entry — no adverse premium move to measure risk by">—</span>
                  ) : (
                    <span
                      title="P&L measured against the premium's actual worst drawdown — no stop required"
                      style={{ color: optExcursion.trueR > 0 ? 'var(--gain)' : optExcursion.trueR < 0 ? 'var(--loss)' : 'inherit' }}
                    >
                      {`${optExcursion.trueR >= 0 ? '+' : ''}${optExcursion.trueR.toFixed(2)}R`}
                    </span>
                  )
                )],
              ] : []),
            ].map(([label, val]) => (
              <div key={label}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>
                  {label}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-bright)', fontWeight: 500 }}>
                  {val ?? '—'}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Compass review section — paid-only (AI-cost feature) */}
        <div style={{ padding: '12px 18px', flex: 1 }}>
          {isPaid && (<>
          <TradeReviewCard
            review={review}
            isLoading={reviewLoading}
            onFeedback={(v) => review && reviewFeedback(review.id, v)}
            onRegenerate={() => review && regenerateReview(review.id)}
            onForget={() => review && forgetReview(review.id)}
          />

          {reviewError && (
            <div style={{ fontSize: 12, color: 'var(--set-bad)', margin: '6px 0' }}>
              {reviewError}
            </div>
          )}

          {!review && !reviewLoading && (
            <button
              type="button"
              onClick={() => trade && trade.id && generateReview(trade.id)}
              disabled={!trade || !trade.id}
              className={shell.softBtn}
              data-wide=""
            >
              <UIcon name="compass" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Tell me about this trade
            </button>
          )}

          {/* Voice conversation about this trade */}
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
            <CompassAssistButton
              className={shell.softBtn}
              pageHint={`TradeDrawer · ${trade.symbol} ${trade.side || ''} · `
                + `entered ${dateShort(trade.entryDate)} at ${/* privacy: voice page hint sent to the member's own Compass session, never drawn */ money(trade.entryPrice)}`
                + ` · exited ${dateShort(trade.exitDate)} at ${/* privacy: voice page hint sent to the member's own Compass session, never drawn */ money(trade.exitPrice)}`
                + ` · ${/* privacy: voice page hint sent to the member's own Compass session, never drawn */ moneySigned(net)} (${percent(trade.pnlPercent, { signed: true, dp: 1 })})`
                + (trade.setup ? ` · setup: ${trade.setup}` : '')}
              label={<><UIcon name="mic" size={13} gold={false} style={{ verticalAlign: '-2px', marginRight: 5 }} />Talk about this trade</>}
            />
          </div>
          </>)}
          <JournalToast msg={journalMsg} />
        </div>
      </aside>
      <CaptureMenu
        open={!!captureMenu}
        onClose={() => setCaptureMenu(null)}
        anchor={captureMenu?.anchor}
        widgetId="chart"
        capture={captureMenu?.capture || { symbol: trade.symbol }}
        label={trade.symbol}
        // Notebook relation uses the typed DB row id (Wave 3 contract,
        // note_trade_links.py) -- do NOT substitute trade.tradeRef here,
        // that is the separate stable broker/annotation-reference scheme
        // (trade_refs.py, id:/ext: prefixed) used by screenshots/adherence/
        // broker-orphan-reattachment. The two share the word "trade ref"
        // and nothing else -- see the decision log's disambiguation entry.
        tradeRef={trade.id != null ? String(trade.id) : undefined}
        tradeRefType={trade.id != null ? (trade.isOption ? 'option_strategy' : 'equity_trade') : undefined}
        onSent={setJournalMsg}
      />
    </>
  )
}

/**
 * Dedicated day-detail page at /journal-2-0/calendar/:date.
 * Two-column layout (desktop): mini-cal + trades-on-day sidebar |
 * day metrics + trades table + (Steps 4-6) notes/attachments/rules.
 */

import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import useJ2DayDetail from '../../hooks/useJ2DayDetail'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import usePreferences from '../../../../hooks/usePreferences'
import { effectiveDayBasis } from '../../lib/dayBasis'
import useJ2DayNotesMutation from '../../hooks/useJ2DayNotesMutation'
import MiniMonthNav from './MiniMonthNav'
import DayReflection from './DayReflection'
import DayAttachments from './DayAttachments'
import DayRulesChecklist from './DayRulesChecklist'
import OptionStrategiesSection from '../options/OptionStrategiesSection'
import TradeDrawer from '../TradeDrawer'
import { buildStrategyLabel, optionClosedToRow } from '../../lib/optionCalcs'
import {
  fmtSignedDollar,
  fmtSignedPct,
  fmtSignedR,
} from '../../lib/calendar'
import { useFeatureFlag } from '../../featureFlags'
import { renderDayCardPng } from '../../lib/dayCardPng'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import PrivacyShareNote from '../../../../components/a11y/PrivacyShareNote'
import { downloadBlob, copyBlobToClipboard } from '../../../../components/chart/chartScreenshot'
import LoadFailed from '../LoadFailed'
import { SkeletonLine } from '../../../../components/Skeleton'
import styles from './DayDetailPage.module.css'

function buildOptionsActivitySummary(strategies) {
  if (!strategies) return ''
  const lines = []
  const closed = strategies.closed || []
  const expiring = strategies.expiring || []
  if (closed.length > 0) {
    lines.push(`Closed ${closed.length} option ${closed.length === 1 ? 'strategy' : 'strategies'}:`)
    for (const s of closed) {
      const pnl = s.pnlDollar == null ? '—'
        : `${s.pnlDollar >= 0 ? '+' : ''}$${/* privacy: recap draft the member inserts into their own note on request */ Math.abs(s.pnlDollar).toFixed(2)}`
      const r = s.rMultiple == null ? ''
        : ` (${s.rMultiple >= 0 ? '+' : ''}${s.rMultiple.toFixed(2)}R)`
      lines.push(`- ${buildStrategyLabel(s)} → ${pnl}${r} · ${s.result || s.status}`)
    }
  }
  if (expiring.length > 0) {
    if (lines.length) lines.push('')
    lines.push(`Expiring today (${expiring.length}):`)
    for (const s of expiring) {
      lines.push(`- ${buildStrategyLabel(s)}`)
    }
  }
  return lines.join('\n')
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime())
}

function formatLongDate(date) {
  const [y, m, d] = date.split('-').map(Number)
  const local = new Date(Date.UTC(y, m - 1, d))
  return local.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

// Where "back" goes: the board the member opened the day from, else the Calendar (as before). Only a
// path inside the Journal is honoured: `from` is router state, and a link must never leave the section.
export function backTarget(from) {
  if (typeof from === 'string' && from.startsWith('/journal/boards')) return { to: from, label: 'Boards' }
  return { to: '/journal?j2tab=calendar', label: 'Calendar' }
}

export default function DayDetailPage() {
  const { date } = useParams()
  const back = backTarget(useLocation().state?.from)
  const navigate = useNavigate()
  const [drawerTrade, setDrawerTrade] = useState(null)
  const { accountId, account } = useJ2SelectedAccount()
  const { prefs } = usePreferences()
  const effectiveBasis = effectiveDayBasis(account, prefs)
  const valid = isValidDate(date || '')
  const { metrics, trades, strategies, notes, isLoading, error, failed, refresh } = useJ2DayDetail(valid ? date : null, accountId, effectiveBasis)
  const { save, saving, error: saveError } = useJ2DayNotesMutation(valid ? date : null)
  // ⛔ The writing boxes, the images and the rules wait for the day to be read. Every one of them saves ALL SIX
  // fields (useJ2DayNotesMutation), so a box drawn before the read, or after a failed one, holds blanks, and one
  // word typed in it wrote those blanks over the member's saved prep, mid-day, recap, images and rules.
  const dayRead = !isLoading && !failed
  const notesText = notes?.notes ?? ''
  const prepText = notes?.prepNotes ?? ''
  const midDayText = notes?.midDayNotes ?? ''
  const recapText = notes?.recapNotes ?? ''
  const attachments = notes?.attachments ?? []
  const rules = notes?.rules ?? []

  if (!valid) {
    return (
      <div className={styles.notFound}>
        <h2>Day not found</h2>
        <p>"{date}" isn't a valid YYYY-MM-DD date.</p>
        <Link to="/journal" className={styles.backLink}>← Back to Calendar</Link>
      </div>
    )
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.topBar}>
        <Link to={back.to} className={styles.backLink}>← {back.label}</Link>
      </div>

      {/* The day comes first, for a reader and in one column (tablet, phone); a wide page draws the month beside it, on the left. */}
      <div className={styles.layout}>
        <main className={styles.main}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{formatLongDate(date)}</h1>
            <DayCardActions date={date} metrics={metrics} trades={trades} />
          </div>

          <LoadFailed what="this day" error={error} onRetry={refresh} stale={!failed} />

          {/* A failed read is not a day without trades. */}
          {!failed && <DayMetricsRow metrics={metrics} />}

          {!failed && (
            <DayTradesTable
              trades={trades}
              isLoading={isLoading}
              onRowAction={(t) => navigate(`/journal-2-0/trade/${t.id}`)}
            />
          )}

          {strategies?.closed?.length > 0 && (
            <OptionStrategiesSection
              strategies={strategies.closed}
              variant="closed"
              onSelect={(s) => setDrawerTrade(optionClosedToRow(s))}
            />
          )}

          {strategies?.expiring?.length > 0 && (
            <OptionStrategiesSection
              strategies={strategies.expiring}
              variant="open"
            />
          )}

          {isLoading && (
            <div role="status" aria-label="Loading this day's notes">
              <SkeletonLine width="100%" height={44} />
              <SkeletonLine width="100%" height={44} />
              <SkeletonLine width="100%" height={44} />
            </div>
          )}

          {dayRead && <>
          <DayReflection
            initialNotes={notesText}
            initialPrep={prepText}
            initialMidDay={midDayText}
            initialRecap={recapText}
            attachments={attachments}
            rules={rules}
            onSave={save}
            saving={saving}
            error={saveError}
            optionsActivity={buildOptionsActivitySummary(strategies)}
            date={date}
          />

          <DayAttachments
            date={date}
            notes={notesText}
            prepNotes={prepText}
            midDayNotes={midDayText}
            recapNotes={recapText}
            attachments={attachments}
            rules={rules}
            onSave={save}
            saving={saving}
          />

          <DayRulesChecklist
            notes={notesText}
            prepNotes={prepText}
            midDayNotes={midDayText}
            recapNotes={recapText}
            attachments={attachments}
            rules={rules}
            onSave={save}
            saving={saving}
          />
          </>}
        </main>

        <aside className={styles.sidebar}>
          <MiniMonthNav date={date} />
          {!failed && <TradesOnDay trades={trades} />}
        </aside>
      </div>

      <TradeDrawer
        trade={drawerTrade}
        accountId={accountId}
        onClose={() => setDrawerTrade(null)}
      />
    </div>
  )
}

/**
 * "Save image" / "Copy image" for the day-recap card — the calendar-day
 * sibling of TradeCardActions (lib/dayCardPng canvas draw + the reused
 * chartScreenshot helpers). Gated on the SAME `tradePng` feature flag (one
 * kill switch for the whole PNG-export family); inline error, never a crash.
 */
function DayCardActions({ date, metrics, trades }) {
  const flagOn = useFeatureFlag('tradePng')
  const privacy = usePrivacyOn()   // privacy mode holds an image of the member's amounts
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  if (!flagOn || !metrics) return null
  if (privacy) return <PrivacyShareNote className={styles.dayCardErr} />

  const run = async (deliver) => {
    setError(null)
    setBusy(true)
    try {
      const blob = await renderDayCardPng(formatLongDate(date), metrics, trades)
      await deliver(blob)
    } catch {
      setError('Couldn\u2019t build the image.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className={styles.dayCardActions}>
      <button
        type="button"
        className={styles.dayCardBtn}
        disabled={busy}
        onClick={() => run((blob) => downloadBlob(blob, `day-${date}.png`))}
      >
        Save image
      </button>
      <button
        type="button"
        className={styles.dayCardBtn}
        disabled={busy}
        onClick={() => run(async (blob) => {
          const ok = await copyBlobToClipboard(blob)
          if (!ok) setError('Copy isn\u2019t supported in this browser \u2014 use Save image.')
        })}
      >
        Copy image
      </button>
      {error && <span className={styles.dayCardErr} role="alert">{error}</span>}
    </span>
  )
}


function DayMetricsRow({ metrics }) {
  if (!metrics) return null
  const winRatePct = metrics.winRate != null
    ? `${(metrics.winRate * 100).toFixed(0)}%`
    : '—'
  return (
    <>
    {metrics.basis === 'account' && (
      <div className={styles.basisBreakdown}>
        <span
          className={`${styles.basisHeadline} ${
            metrics.accountBalanceChange > 0 ? styles.pos
              : metrics.accountBalanceChange < 0 ? styles.neg : ''
          }`}
        >
          Account balance <span data-private>{fmtSignedDollar(metrics.accountBalanceChange)}</span>
        </span>
        <span className={styles.basisDetail}>
          Realized <span data-private>{fmtSignedDollar(metrics.realizedPnl)}</span> · Open positions{' '}
          <span data-private>{fmtSignedDollar(metrics.unrealizedChange)}</span>
        </span>
      </div>
    )}
    <div className={styles.metricsRow}>
      <Stat label="Net P&L" value={fmtSignedDollar(metrics.netPnlDollar)} money
            positive={metrics.netPnlDollar > 0} negative={metrics.netPnlDollar < 0} />
      <Stat label="P&L %" value={fmtSignedPct(metrics.pnlPercent)}
            positive={metrics.pnlPercent > 0} negative={metrics.pnlPercent < 0} />
      <Stat label="R-sum" value={fmtSignedR(metrics.rSum)}
            positive={metrics.rSum > 0} negative={metrics.rSum < 0} />
      <Stat label="Trades" value={metrics.tradeCount} />
      <Stat label="Winners" value={metrics.winners} />
      <Stat label="Losers" value={metrics.losers} />
      <Stat label="Win rate" value={winRatePct} />
    </div>
    </>
  )
}

function Stat({ label, value, positive, negative, money = false }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span
        className={`${styles.statValue} ${positive ? styles.pos : ''} ${negative ? styles.neg : ''}`}
        data-private={money || undefined}
      >
        {value}
      </span>
    </div>
  )
}

function TradesOnDay({ trades }) {
  if (!trades || trades.length === 0) {
    return (
      <div className={styles.tradesList}>
        <div className={styles.tradesHeader}>Trades on day</div>
        <div className={styles.tradesEmpty}>None.</div>
      </div>
    )
  }
  return (
    <div className={styles.tradesList}>
      <div className={styles.tradesHeader}>{trades.length} trade{trades.length === 1 ? '' : 's'}</div>
      {trades.map((t) => (
        <div key={t.id} className={styles.tradeRow}>
          <span className={styles.tradeSym}>{t.symbol}</span>
          <span className={`${styles.tradeSide} ${t.side === 'Long' ? styles.sideLong : styles.sideShort}`}>
            {t.side}
          </span>
          <span
            className={`${styles.tradePnl} ${t.pnlDollar > 0 ? styles.pos : t.pnlDollar < 0 ? styles.neg : ''}`}
            data-private
          >
            {fmtSignedDollar(t.pnlDollar)}
          </span>
        </div>
      ))}
    </div>
  )
}

function DayTradesTable({ trades, isLoading, onRowAction }) {
  if (isLoading && (!trades || trades.length === 0)) {
    return <p className={styles.hint}>Loading trades…</p>
  }
  if (!trades || trades.length === 0) {
    return (
      <div className={styles.empty}>
        <p>No trades on this day.</p>
        <p className={styles.emptyHint}>Future days are clickable too — write the plan before you trade it.</p>
      </div>
    )
  }
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Side</th>
            <th>Setup</th>
            <th className={styles.thRight}>Shares</th>
            <th className={styles.thRight}>Entry</th>
            <th className={styles.thRight}>Exit</th>
            <th className={styles.thRight}>P&amp;L $</th>
            <th className={styles.thRight}>P&amp;L %</th>
            <th className={styles.thRight}>R</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t) => (
            <tr
              key={t.id}
              className={onRowAction ? styles.rowClickable : undefined}
              role={onRowAction ? 'button' : undefined}
              tabIndex={onRowAction ? 0 : undefined}
              onClick={onRowAction ? () => onRowAction(t) : undefined}
              onKeyDown={onRowAction ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowAction(t) }
              } : undefined}
            >
              <td><strong>{t.symbol}</strong></td>
              <td>
                <span className={`${styles.sideBadge} ${t.side === 'Long' ? styles.sideLong : styles.sideShort}`}>
                  {t.side}
                </span>
              </td>
              <td>{t.setup || <span className={styles.dash}>—</span>}</td>
              <td className={styles.tdRight}><span data-private>{t.shares}</span></td>
              <td className={styles.tdRight}>${t.entryPrice.toFixed(2)}</td>
              <td className={styles.tdRight}>${t.exitPrice.toFixed(2)}</td>
              <td className={`${styles.tdRight} ${t.pnlDollar > 0 ? styles.pos : t.pnlDollar < 0 ? styles.neg : ''}`}>
                <span data-private>{fmtSignedDollar(t.pnlDollar)}</span>
              </td>
              <td className={`${styles.tdRight} ${t.pnlPercent > 0 ? styles.pos : t.pnlPercent < 0 ? styles.neg : ''}`}>
                {fmtSignedPct(t.pnlPercent)}
              </td>
              <td className={styles.tdRight}>{t.rMultiple == null ? <span className={styles.dash}>—</span> : fmtSignedR(t.rMultiple)}</td>
              <td>
                <span className={`${styles.resultBadge} ${
                  t.result === 'Win' ? styles.resWin : t.result === 'Loss' ? styles.resLoss : styles.resBe
                }`}>{t.result}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

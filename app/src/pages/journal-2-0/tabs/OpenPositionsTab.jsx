/**
 * Open positions tab — Journal 2.0.
 * Spec §7.
 *
 * Stats header + positions table + columns picker + Add position
 * button. Phase 3 is read-only; Add/Edit/Close arrive in Phase 4,
 * so those buttons are disabled stubs here.
 *
 * Robinhood-style live net-liq (Phase 1a) — build-rev p1a.2
 */

import { useCallback, useContext, useMemo, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { useSWRConfig } from 'swr'
import { useIsDesktop } from '../../../hooks/useBreakpoint'
import useTabHotkey, { BoardPartContext } from '../lib/tabHotkey'
import useFitColumns from '../lib/fitColumns'
import MenuButton from '../board/MenuButton'
import { invalidateJournal } from '../lib/invalidateJournal'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useJ2Nudges from '../hooks/useJ2Nudges'
import NudgesBanner from '../components/NudgesBanner'
import PortfolioAttentionBanner from '../components/PortfolioAttentionBanner'
import OpenBookStats from '../components/OpenBookStats'
import useOpenBook from '../hooks/useOpenBook'
import { hiddenBook } from '../lib/openBook'
import useJ2ColumnPrefs from '../hooks/useJ2ColumnPrefs'
import AddOptionStrategyModal from '../components/options/AddOptionStrategyModal'
import CloseOptionStrategyModal from '../components/options/CloseOptionStrategyModal'
import ExpiredBanner from '../components/options/ExpiredBanner'
import PositionsTable, { POSITIONS_COLUMNS } from '../components/PositionsTable'
import HoldingsList from '../components/HoldingsList'
import HoldingsListSkeleton from '../components/HoldingsListSkeleton'
import BrokerAccountHero from '../components/BrokerAccountHero'
import BrokerEquityCurve from '../components/broker/BrokerEquityCurve'
import BrokerReviewNudge from '../components/BrokerReviewNudge'
import SyncTrustCenter from '../components/trust/SyncTrustCenter'
import BrokerImportingBanner from '../components/BrokerImportingBanner'
import useBrokerWarming from '../hooks/useBrokerWarming'
import useJournalHubSection from '../../../hub/sections/journalSection'
import StopConfirmSheet from '../../../hub/StopConfirmSheet'
import PlanTradeSheet from '../../../hub/PlanTradeSheet'
import ColumnsPicker from '../components/ColumnsPicker'
import AddPositionModal from '../components/AddPositionModal'
import OutOfCard from '../components/OutOfCard'
import EditPositionModal from '../components/EditPositionModal'
import ClosePositionModal from '../components/ClosePositionModal'
import ConfirmModal from '../components/ConfirmModal'
import { keysInOrder, neighbourFallback, neighbourKeys } from '../lib/focusAfterRemoval'
import Toast from '../components/Toast'
import {
  brokerLiveSummary,
  money,
  moneySigned,
} from '../../../lib/journal-2-0'
import LoadFailed from '../components/LoadFailed'
import styles from './OpenPositionsTab.module.css'
import DefaultSizeMarker from '../../../components/account/DefaultSizeMarker'
import { hideIfPrivate } from '../../../lib/privacyMode'

const COLUMN_STORAGE_KEY = 'uct.j2.openPositions.columns'
// What a card leaves out first when it has no room for every column (lib/fitColumns.js).
const SPARE_COLUMNS = ['beSell', 'heat', 'riskAcct', 'stopDist', 'date', 'accountPct', 'riskDollar', 'side', 'sharesCol', 'stop']
const VIEW_STORAGE_KEY = 'uct.j2.openPositions.view'

async function jsonFetch(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let msg = `${res.status}`
    try {
      const data = await res.json()
      if (data?.detail) msg = data.detail
    } catch {
      // non-JSON error body — use status code
    }
    throw new Error(msg)
  }
  return res.json()
}

export default function OpenPositionsTab({ settings, onTradeWritten }) {
  // On a board the holdings come first: what is new about them follows, instead of filling the widget.
  const onBoard = useContext(BoardPartContext)
  const {
    held, heldOptions, positions, optionStrategies, optionRows, optionMarks, prices, isStreaming, preferBrokerMarks, noPrices, aggregates, accountSize,
    isLoading, optionsLoading, error, failed, optionsError, optionsFailed, refreshPositions, refreshOptions,
  } = useOpenBook(settings)
  const hidden = hiddenBook({ held, heldOptions, positions, optionStrategies })
  const { accountId: selectedAccountId, account: selectedAccount, accounts } = useJ2SelectedAccount()
  const { nudges: nudgesState } = useJ2Nudges(selectedAccountId)
  const {
    columns,
    visibleColumns,
    hiddenKeys,
    toggleColumn,
    reorderColumns,
    resetColumns,
  } = useJ2ColumnPrefs(COLUMN_STORAGE_KEY, POSITIONS_COLUMNS)

  const { mutate } = useSWRConfig()
  const { warming, broker: warmingBroker } = useBrokerWarming()

  const tradingMode = settings?.tradingMode ?? 'both'
  const showShares = tradingMode !== 'options'
  const showOptions = tradingMode !== 'shares'

  const [addOpen, setAddOpen] = useState(false)
  const [addPrefill, setAddPrefill] = useState(null)  // chart-driven prefill
  const [editTarget, setEditTarget] = useState(null)
  const [closeTarget, setCloseTarget] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [optionsAddOpen, setOptionsAddOpen] = useState(false)
  const [optionsDeleteTarget, setOptionsDeleteTarget] = useState(null)
  const [optionsCloseTarget, setOptionsCloseTarget] = useState(null)
  const [expiredBannerDismissed, setExpiredBannerDismissed] = useState(false)
  const [toast, setToast] = useState(null)  // { message, tone }
  const pickerBtnRef = useRef(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  // RH-style holdings list (default) vs the dense table — persisted choice.
  // A desktop board opens on the table until the member picks: beside the trade log it reads as the same kind of thing.
  const isDesktop = useIsDesktop()
  const [picked, setPicked] = useState(() => {
    try { return localStorage.getItem(VIEW_STORAGE_KEY) } catch { return null }
  })
  const view = picked === 'table' || picked === 'list' ? picked : onBoard && isDesktop ? 'table' : 'list'
  const tableBox = useRef(null)
  const fit = useFitColumns(tableBox, visibleColumns, SPARE_COLUMNS, Boolean(onBoard) && view === 'table')
  const switchView = (v) => {
    setPicked(v)
    try { localStorage.setItem(VIEW_STORAGE_KEY, v) } catch { /* private mode */ }
  }

  // Tab-scoped shortcuts. react-hotkeys-hook skips input/textarea/
  // contenteditable by default — matches the cheat sheet's note.
  useTabHotkey('a', () => setAddOpen(true))
  useTabHotkey('c', () => setPickerOpen((x) => !x))

  const showToast = useCallback((message, tone = 'info') => {
    setToast({ message, tone })
  }, [])

  // Joystick hub — the section registration (Phase 3 §3.4). Everything the hub does on this tab
  // lives in `hub/sections/journalSection.js`; this call is the only thing the page adds, and
  // the two sheets below are the only things it renders. `journal` is still in `PREVIEW_MODES`,
  // so the fan stays navigation-only until the Director flips it.
  const journalHub = useJournalHubSection({
    positions,
    optionStrategies,
    view,
    settings,
    prices,
    isStreaming,
    onToast: showToast,
    onWritten: refreshPositions,
    onRequestClose: (p) => setCloseTarget(p),
  })

  const handleCreate = useCallback(async (payload) => {
    // Stamp accountId from selector. If All accounts is selected, use the
    // first account so the write has a valid target (user can pick a
    // specific account first if they want precision).
    const acctId = payload.accountId
      || selectedAccountId
      || accounts[0]?.id
      || null
    const created = await jsonFetch('/api/j2/positions', 'POST', { ...payload, accountId: acctId })
    await refreshPositions()
    invalidateJournal(mutate)   // every other view of the book: tiles, balance, calendar
    const acctName = accounts.find((a) => a.id === acctId)?.name
    showToast(
      `Added ${payload.symbol} ${payload.side.toLowerCase()} to ${acctName || 'account'}`,
      'success',
    )
    // Wave 3 (Thesis-Trade Link): AddPositionModal's post-create linking step
    // needs the real persisted position id, which only exists after this
    // resolves — see AddPositionModal.jsx's handleSave.
    return created
  }, [refreshPositions, mutate, showToast, selectedAccountId, accounts])

  const handleUpdate = useCallback(async (position, patch) => {
    await jsonFetch(`/api/j2/positions/${position.id}`, 'PUT', patch)
    await refreshPositions()
    invalidateJournal(mutate)   // every other view of the book: tiles, balance, calendar
    showToast(`Updated ${position.symbol}`, 'success')
  }, [refreshPositions, mutate, showToast])

  // Delete flow: click → open ConfirmModal → confirm → mutation.
  // ⛔ F7 Part C (F4 review, Important 1): the row's Del button goes with the row, so focus
  // used to fall to <body>. The rows around it are recorded now, by the `data-hub-pos` id
  // the table row and the phone card already carry, in the order they show (the table
  // sorts, so data order is not screen order), and the dialog's `fallbackFocus` finds them
  // after the delete: the next row, else the one before, else "+ Add position".
  const wrapRef = useRef(null)
  const addPositionRef = useRef(null)
  const deleteAfterRef = useRef([])
  const handleDeleteRequest = useCallback((position) => {
    deleteAfterRef.current = neighbourKeys(keysInOrder(wrapRef.current, 'data-hub-pos'), String(position.id))
    setDeleteTarget(position)
  }, [])

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteTarget) return
    try {
      await jsonFetch(`/api/j2/positions/${deleteTarget.id}`, 'DELETE')
      await refreshPositions()
      invalidateJournal(mutate)   // every other view of the book: tiles, balance, calendar
      showToast(`Deleted ${deleteTarget.symbol}`, 'success')
    } catch (e) {
      console.error('[positions] delete failed', e)
      showToast("Couldn't delete that position. Nothing was removed.", 'error')
    }
  }, [deleteTarget, refreshPositions, mutate, showToast])

  const handleClose = useCallback(async (position, payload) => {
    const res = await jsonFetch(`/api/j2/positions/${position.id}/close`, 'POST', payload)
    await refreshPositions()
    invalidateJournal(mutate)   // the new closed trade, and every number made from it
    const pnlStr = /* privacy: toast text */ hideIfPrivate(moneySigned(res.trade.pnlDollar))
    showToast(
      `Closed ${hideIfPrivate(String(payload.shares))} of ${position.symbol} @ ${/* privacy: price; the P&L part is switched by privacyShowing() */ money(payload.exitPrice)} — ${pnlStr}`,
      'success',
    )
    // Spec §10.5: switch to Trade Journal tab on close. Delegated to parent.
    onTradeWritten?.(res.trade)
  }, [refreshPositions, mutate, showToast, onTradeWritten])

  const mergedPositions = useMemo(
    () => [...(showShares ? positions : []), ...optionRows],
    [showShares, positions, optionRows],
  )

  // Net-liq computed the Robinhood way — cash + live market value of holdings —
  // so it matches the broker's real number and reflects today's intraday move,
  // instead of anchoring on the broker-reported total equity (which SnapTrade
  // serves stale/near-previous-close for some brokers, hiding today's move).
  // Single-broker only: `positions` are that account's book. Multi-broker falls
  // back to the portfolio perf base inside BrokerAccountHero.
  const brokerAccountCount = useMemo(
    () => accounts.filter((a) => a?.balanceSource === 'broker' && a?.brokerTotalEquity != null).length,
    [accounts],
  )
  const etToday = useMemo(
    () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
    [],
  )
  const liveSummary = useMemo(
    () => (brokerAccountCount <= 1
      ? brokerLiveSummary(selectedAccount, held, heldOptions, prices, etToday,
                          optionMarks, preferBrokerMarks)
      : null),
    [brokerAccountCount, selectedAccount, held, heldOptions, prices, etToday,
     optionMarks, preferBrokerMarks],
  )
  // Σ option market value (broker mark) — flat contribution to the intraday curve.
  const optionMarketValue = useMemo(
    () => (heldOptions || []).reduce(
      (s, o) => {
        const live = optionMarks?.[o?.id]?.currentValue
        const v = Number.isFinite(live) ? live : o?.brokerCurrentValue
        return s + (Number.isFinite(v) ? v : 0)
      }, 0,
    ),
    [heldOptions, optionMarks],
  )

  // ⛔ Only a book that was never read is replaced by the notice. The positions are asked for every 15 seconds, and ONE
  // failed answer (a deploy, a dropped connection) took the whole table off the screen until the next good one.
  const loadFailed = (
    <LoadFailed failures={[
      { what: 'your open positions', error, retry: refreshPositions, stale: !failed },
      { what: 'your open options', error: optionsError, retry: refreshOptions, stale: !optionsFailed },
    ]} />
  )
  if (failed) return loadFailed

  return (
    <div ref={wrapRef} className={styles.wrap}>
      {loadFailed}
      {warming && <BrokerImportingBanner broker={warmingBroker} />}
      <NudgesBanner accountId={selectedAccountId} state={nudgesState} />
      {/* ONE broker-sync surface — SyncTrustCenter absorbed the slim
          BrokerSyncStatus bar's Sync-now (no stacked chrome bands). */}
      <SyncTrustCenter onSynced={() => { refreshPositions(); refreshOptions() }} />
      {!onBoard && <PortfolioAttentionBanner />}
      <BrokerAccountHero
        preferBrokerMarks={preferBrokerMarks}
        account={selectedAccount}
        aggregates={aggregates}
        liveSummary={liveSummary}
        isLive={isStreaming && liveSummary?.netLiq != null}
        positions={held}
        prices={prices}
        optionMarketValue={optionMarketValue}
      />
      {/* The REAL account-value chart (daily net-liq snapshots + live point).
          Self-gating: null with <2 snapshot points, so manual accounts see
          nothing extra. */}
      <BrokerEquityCurve liveNetLiq={isStreaming ? liveSummary?.netLiq ?? null : null} />
      <BrokerReviewNudge onReview={() => onTradeWritten?.()} />
      {/* §7.1 — stats header */}
      <div className={styles.statsBar}>
        <OpenBookStats aggregates={aggregates} noPrices={noPrices} loading={isLoading && !aggregates.count} />

        <div className={styles.actionGroup}>
          <DefaultSizeMarker settings={settings} style={{ alignSelf: 'center' }} />
          {!onBoard && (
          <div className={styles.viewToggle} role="group" aria-label="Positions view">
            <button
              type="button"
              className={view === 'list' ? styles.viewBtnActive : styles.viewBtn}
              onClick={() => switchView('list')}
            >
              List
            </button>
            <button
              type="button"
              className={view === 'table' ? styles.viewBtnActive : styles.viewBtn}
              onClick={() => switchView('table')}
            >
              Table
            </button>
          </div>
          )}
          {(onBoard || view === 'table') && (
          <div className={styles.pickerWrap}>
            {/* On a card, how the book is shown is one word that opens a list; the card's own row is for its figures. */}
            {onBoard ? (
              <MenuButton buttonRef={pickerBtnRef} label="View" menuLabel="How the open book is shown" title="View" testId="open-book-view" className="btn btn-ghost" icon="sliders" size={14}
                items={[
                  { label: 'Table', on: view === 'table', run: () => switchView('table') },
                  { label: 'List', on: view === 'list', run: () => switchView('list') },
                  view === 'table' && { label: 'Choose columns', icon: 'columns', line: true, run: () => setPickerOpen(true) },
                ].filter(Boolean)}>View</MenuButton>
            ) : <button
              ref={pickerBtnRef}
              type="button"
              className="btn btn-ghost"
              onClick={() => setPickerOpen((x) => !x)}
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
            >
              <UIcon name="columns" size={14} gold={false} style={{ verticalAlign: '-2px', marginRight: 6 }} />Columns
            </button>}
            <ColumnsPicker
              open={pickerOpen}
              anchorRef={pickerBtnRef}
              columns={columns}
              hiddenKeys={hiddenKeys}
              noRoom={view === 'table' ? fit.out : undefined}
              onToggle={toggleColumn}
              onReorder={reorderColumns}
              onReset={resetColumns}
              onClose={() => setPickerOpen(false)}
            />
          </div>
          )}
          {/* On a board "Log trade" in the bar is where anything is added. */}
          {showShares && !onBoard && (
            <button
              ref={addPositionRef}
              type="button"
              className="btn btn-primary"
              onClick={() => setAddOpen(true)}
            >
              <UIcon name="plus" size={14} gold={false} style={{ verticalAlign: '-2px', marginRight: 6 }} />Add position
            </button>
          )}
          {showOptions && !onBoard && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setOptionsAddOpen(true)}
            >
              <UIcon name="plus" size={14} gold={false} style={{ verticalAlign: '-2px', marginRight: 6 }} />Option strategy
            </button>
          )}
        </div>
      </div>

      {(showShares || showOptions) && (
        (isLoading || optionsLoading) && mergedPositions.length === 0 ? (
          <HoldingsListSkeleton rows={onBoard ? 3 : undefined} />
        ) : hidden ? (
          <p role="status">{hidden}</p>
        ) : view === 'list' ? (
          <HoldingsList
            positions={showShares ? positions : []}
            optionStrategies={showOptions ? optionStrategies : []}
            prices={prices}
            optionMarks={optionMarks}
            preferBrokerMarks={preferBrokerMarks}
          />
        ) : (
          <PositionsTable
            positions={mergedPositions}
            prices={prices}
            preferBrokerMarks={preferBrokerMarks}
            accountSize={accountSize}
            visibleColumns={fit.shown}
            boxRef={tableBox}
            onEdit={(p) => setEditTarget(p)}
            onClose={(p) => setCloseTarget(p)}
            onDelete={handleDeleteRequest}
            onOptionClose={(s) => setOptionsCloseTarget(s)}
            onOptionDelete={(s) => setOptionsDeleteTarget(s)}
          />
        )
      )}

      {showOptions && !expiredBannerDismissed && (
        <ExpiredBanner
          strategies={optionStrategies}
          onMarkAll={async (expired) => {
            const ids = expired.map((s) => s.id)
            try {
              await jsonFetch('/api/j2/options/mark-expired-batch', 'POST', {
                strategyIds: ids,
              })
              refreshOptions()
              invalidateJournal(mutate)
              setToast({ message: `Marked ${ids.length} strategies expired.`, tone: 'success' })
            } catch (e) {
              console.error('[options] mark-expired-batch failed', e)
              setToast({ message: "Couldn't mark those strategies expired. Nothing was changed.", tone: 'error' })
            }
          }}
          onDismiss={() => setExpiredBannerDismissed(true)}
        />
      )}

      {/* Option strategies now render as rows inside PositionsTable above
          (merged with shares). Manual add is the "+ Option strategy" button;
          expiring/close/delete flow via the row actions + ExpiredBanner. */}


      {onBoard && <PortfolioAttentionBanner />}

      <OutOfCard>
      {(addOpen || addPrefill) && (
        <AddPositionModal
          settings={settings}
          prefill={addPrefill || undefined}
          onSave={handleCreate}
          onClose={() => { setAddOpen(false); setAddPrefill(null) }}
          accountName={selectedAccount?.name || accounts[0]?.name}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title={`Delete ${deleteTarget.symbol}?`}
          body={
            <>
              <p>
                Permanently delete the <strong>{deleteTarget.symbol}</strong> {deleteTarget.side.toLowerCase()} position
                ({deleteTarget.shares} shares @ {/* privacy: price */ money(deleteTarget.entryPrice)})?
              </p>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                Trades written from this position stay in the Journal — only
                the open Position row is removed.
              </p>
            </>
          }
          confirmLabel="Delete Position"
          tone="danger"
          onConfirm={handleDeleteConfirm}
          onClose={() => setDeleteTarget(null)}
          fallbackFocus={neighbourFallback(wrapRef, 'data-hub-pos', deleteAfterRef.current, onBoard ? pickerBtnRef : addPositionRef)}
        />
      )}
      {editTarget && (
        <EditPositionModal
          position={editTarget}
          settings={settings}
          onSave={(patch) => handleUpdate(editTarget, patch)}
          onClose={() => setEditTarget(null)}
        />
      )}
      {closeTarget && (
        <ClosePositionModal
          position={closeTarget}
          currentPrice={prices[closeTarget.symbol]?.price}
          onSave={(payload) => handleClose(closeTarget, payload)}
          onClose={() => setCloseTarget(null)}
          settings={settings}
        />
      )}

      {optionsDeleteTarget && (
        <ConfirmModal
          title={`Delete ${optionsDeleteTarget.underlying} strategy?`}
          body={
            <p>
              Permanently delete this option strategy. Only OPEN strategies can be deleted;
              closed strategies are part of your trading history.
            </p>
          }
          confirmLabel="Delete Strategy"
          tone="danger"
          onConfirm={async () => {
            const s = optionsDeleteTarget
            setOptionsDeleteTarget(null)
            try {
              await jsonFetch(`/api/j2/options/${s.id}`, 'DELETE')
              refreshOptions()
              invalidateJournal(mutate)
              setToast({ message: `Deleted ${s.underlying} strategy.`, tone: 'success' })
            } catch (e) {
              // The exception is for the engineer; the member gets what
              // happened and what is still true of their data.
              console.error('[options] delete strategy failed', e)
              setToast({ message: "Couldn't delete that strategy. Nothing was removed.", tone: 'error' })
            }
          }}
          onClose={() => setOptionsDeleteTarget(null)}
        />
      )}

      {optionsCloseTarget && (
        <CloseOptionStrategyModal
          strategy={optionsCloseTarget}
          defaultFeePerContract={settings?.defaultFeePerContract || 0}
          onSave={async (payload) => {
            const s = optionsCloseTarget
            await jsonFetch(`/api/j2/options/${s.id}/close`, 'POST', payload)
            refreshOptions()
            invalidateJournal(mutate)
            setOptionsCloseTarget(null)
            setToast({
              message: `Closed ${s.underlying} strategy.`,
              tone: 'success',
            })
          }}
          onClose={() => setOptionsCloseTarget(null)}
        />
      )}

      {optionsAddOpen && (
        <AddOptionStrategyModal
          defaultFeePerContract={settings?.defaultFeePerContract || 0}
          setups={settings?.setups || []}
          accountName={selectedAccount?.name || accounts[0]?.name}
          onSave={async (payload) => {
            const body = {
              ...payload,
              accountId: selectedAccountId || accounts[0]?.id,
            }
            await jsonFetch('/api/j2/options', 'POST', body)
            refreshOptions()
            invalidateJournal(mutate)
            setOptionsAddOpen(false)
            setToast({ message: `Created ${payload.underlying} strategy.`, tone: 'success' })
          }}
          onClose={() => setOptionsAddOpen(false)}
        />
      )}

      {journalHub.stopSheet && <StopConfirmSheet {...journalHub.stopSheet} />}
      {journalHub.planSheet && <PlanTradeSheet {...journalHub.planSheet} />}

      <Toast
        message={toast?.message}
        tone={toast?.tone}
        onDismiss={() => setToast(null)}
      />
      </OutOfCard>
    </div>
  )
}

/**
 * The open book: what the member holds now. A piece of a Journal board (board/PartWidget.jsx), and one half of the Trades page
 * (surfaces/TradesSurface.jsx); it is the same in both.
 *
 * The positions come first. Over them stand one line of figures and, only when something is wrong with the broker's connection, the
 * line that says so. Everything else there is to say about them stands under them. How they are shown (a table or a list, and which
 * columns) is in the card's own "…" menu; what can be done with one is in the "…" of its row. Adding one is "Log trade", in the bar.
 *
 * On a phone it is always the list: a table there is a column or two.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import { useIsPhone, useIsTouch } from '../../../hooks/useBreakpoint'
import { useTickerHub } from '../../../components/mobile/TickerHubContext'
import TickerPopup from '../../../components/TickerPopup'
import useJournalHubSection from '../../../hub/sections/journalSection'
import StopConfirmSheet from '../../../hub/StopConfirmSheet'
import PlanTradeSheet from '../../../hub/PlanTradeSheet'
import useAccountHeadline from '../hooks/useAccountHeadline'
import useAccountNames from '../hooks/useAccountNames'
import useBrokerWarming from '../hooks/useBrokerWarming'
import useJ2ColumnPrefs from '../hooks/useJ2ColumnPrefs'
import useJ2Nudges from '../hooks/useJ2Nudges'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useOpenBook from '../hooks/useOpenBook'
import usePositionActions from '../hooks/usePositionActions'
import useSyncTrust from '../hooks/useSyncTrust'
import { pickOfPosition, useBoardPick } from '../lib/boardChart'
import useCardMenu from '../lib/cardMenu'
import useFitColumns from '../lib/fitColumns'
import { invalidateJournal } from '../lib/invalidateJournal'
import { useBoardScope } from '../lib/boardScope'
import { countStops, hiddenBook } from '../lib/openBook'
import { positionChoices, positionPage } from '../lib/positionChoices'
import { FORMER_POSITIONS_DEFAULTS, POSITIONS_COLUMNS, SPARE_POSITIONS_COLUMNS } from '../lib/positionColumns'
import { sendJson } from '../lib/sendJson'
import BrokerAccountHero from '../components/BrokerAccountHero'
import BrokerImportingBanner from '../components/BrokerImportingBanner'
import ColumnsPicker from '../components/ColumnsPicker'
import HoldingsList from '../components/HoldingsList'
import HoldingsListSkeleton from '../components/HoldingsListSkeleton'
import LoadFailed from '../components/LoadFailed'
import NudgesBanner from '../components/NudgesBanner'
import OpenBookStats from '../components/OpenBookStats'
import OutOfCard from '../components/OutOfCard'
import PortfolioAttentionBanner from '../components/PortfolioAttentionBanner'
import PositionsTable from '../components/PositionsTable'
import ExpiredBanner from '../components/options/ExpiredBanner'
import SyncTrustCenter from '../components/trust/SyncTrustCenter'
import { brokersState, isCut } from '../components/trust/brokerWords'
import s from './OpenPositionsTab.module.css'

const COLUMN_STORAGE_KEY = 'uct.j2.openPositions.columns'
const VIEW_STORAGE_KEY = 'uct.j2.openPositions.view'
const ACCOUNT_STORAGE_KEY = 'uct.j2.openPositions.account'
const FORMER = { formerDefaults: FORMER_POSITIONS_DEFAULTS }
const NONE = []

const read = (key) => { try { return localStorage.getItem(key) } catch { return null } }
const keep = (key, value) => { try { localStorage.setItem(key, value) } catch { /* private mode */ } }

export default function OpenPositionsTab({ settings, onTradeWritten }) {
  const book = useOpenBook(settings)
  const board = useBoardScope()
  const {
    held, heldOptions, positions, optionStrategies, optionRows, optionMarks, prices, isStreaming, preferBrokerMarks, noPrices, aggregates, accountSize, defaultSize,
    waiting, error, failed, optionsError, optionsFailed, refreshPositions, refreshOptions,
  } = book
  const { account, headline, live, optionMarketValue } = useAccountHeadline(book)
  const { accountId } = useJ2SelectedAccount()
  const { nudges } = useJ2Nudges(accountId)
  const { warming, broker } = useBrokerWarming()
  const { trust } = useSyncTrust()
  const { mutate } = useSWRConfig()
  const navigate = useNavigate()
  const isPhone = useIsPhone()
  const isTouch = useIsTouch()
  const { openTicker } = useTickerHub()
  const toChart = useBoardPick()

  const all = useMemo(() => [...positions, ...optionRows], [positions, optionRows])

  // How it is shown, and what of that the member chose.
  const [picked, setPicked] = useState(() => read(VIEW_STORAGE_KEY))
  const view = isPhone || picked === 'list' ? 'list' : 'table'
  const [chartOpen, setChartOpen] = useState(() => read(ACCOUNT_STORAGE_KEY) === 'open')
  const turnChart = () => { setChartOpen(!chartOpen); keep(ACCOUNT_STORAGE_KEY, chartOpen ? 'closed' : 'open') }
  const accountNames = useAccountNames()
  const { columns, visibleColumns, hiddenKeys, toggleColumn, reorderColumns, resetColumns } = useJ2ColumnPrefs(COLUMN_STORAGE_KEY, POSITIONS_COLUMNS, { ...FORMER, absent: accountNames ? null : 'account' })
  const tableBox = useRef(null)
  const fit = useFitColumns(tableBox, visibleColumns, SPARE_POSITIONS_COLUMNS, view === 'table')
  const [columnsAt, setColumnsAt] = useState(null)      // the button the columns window stands under
  const closeColumns = useCallback(() => setColumnsAt(null), [])
  useCardMenu(useMemo(() => {
    if (isPhone) return null
    const show = (v) => () => { setPicked(v); keep(VIEW_STORAGE_KEY, v) }
    return [
      { label: 'Table', on: view === 'table', run: show('table') },
      { label: 'List', on: view === 'list', run: show('list') },
      ...(view === 'table' ? [{ label: 'Choose columns', icon: 'columns', line: true, run: setColumnsAt }] : []),
    ]
  }, [isPhone, view]))

  // What can be done with a row.
  const { acts, say, forms } = usePositionActions({ settings, prices, refreshPositions, refreshOptions, onClosed: onTradeWritten })
  const [researched, setResearched] = useState(null)
  const choicesFor = (row) => positionChoices(row, {
    show: toChart && (() => toChart(pickOfPosition(row))),
    open: () => navigate(positionPage(row)),
    research: () => (isTouch ? openTicker : setResearched)(row.isOption ? row.underlying : row.symbol),
    acts,
  })
  // The joystick's own section (hub/sections/journalSection.js): this call and its two sheets are all this page adds to it.
  const hub = useJournalHubSection({ positions, optionStrategies, view, settings, prices, isStreaming, onToast: say, onWritten: refreshPositions, onRequestClose: acts.close })

  const [expiredShut, setExpiredShut] = useState(false)
  const markExpired = async (expired) => {
    try {
      const { marked = expired.length } = (await sendJson('/api/j2/options/mark-expired-batch', 'POST', { strategyIds: expired.map((o) => o.id) })) ?? {}
      await refreshOptions()
      invalidateJournal(mutate)
      if (marked < expired.length) say(marked ? `${marked} of ${expired.length} options closed as expired. The others could not be closed.` : 'Those options could not be closed. Nothing was changed.', 'error')
      else say(expired.length === 1 ? 'Closed as expired' : `${expired.length} options closed as expired`, 'success')
    } catch (e) {
      console.error('[options] mark-expired-batch failed', e)
      say('Those options could not be closed. Nothing was changed.', 'error')
    }
  }

  // ⛔ Only a book that was never read is replaced by the notice. The positions are asked for every 15 seconds, and ONE
  // failed answer (a deploy, a dropped connection) took the whole table off the screen until the next good one.
  const loadFailed = (
    <LoadFailed failures={[
      { what: 'your open positions', error, retry: refreshPositions, stale: !failed },
      { what: 'your open options', error: optionsError, retry: refreshOptions, stale: !optionsFailed },
    ]} />
  )
  if (failed) return loadFailed

  const hidden = hiddenBook(book)
  // The broker's line goes over the positions only when it has something to say that matters; it is the same line either way (`key`).
  const brokers = (trust?.accounts || NONE).filter((a) => !a.warming || isCut(a))
  const wrong = brokers.length > 0 && brokersState(brokers).level >= 2
  const sync = <SyncTrustCenter key="sync" onSynced={() => { refreshPositions(); refreshOptions() }} />

  return (
    <div className={s.wrap} data-rows-of-book="" tabIndex={-1}>
      {loadFailed}
      {warming && <BrokerImportingBanner broker={broker} />}
      {wrong && sync}
      <OpenBookStats aggregates={aggregates} noPrices={noPrices} stops={countStops(positions)} headline={headline} defaultSize={defaultSize} loading={waiting} chart={{ open: chartOpen, turn: turnChart }} />
      {headline && chartOpen && (
        <BrokerAccountHero account={account} aggregates={aggregates} liveSummary={live} isLive={isStreaming && live?.netLiq != null}
          positions={held} options={heldOptions} prices={prices} optionMarketValue={optionMarketValue} preferBrokerMarks={preferBrokerMarks} loading={waiting} />
      )}

      {waiting ? <HoldingsListSkeleton rows={view === 'list' ? 3 : 6} list={view === 'list'} />
        : hidden ? <p className={s.note} role="status">{hidden}<button type="button" className={s.clear} onClick={board.clearScope}>Clear the filters</button></p>
        : book.leftOut ? <p className={s.note} role="status">{book.leftOut}</p>
        : view === 'table' && all.length > 0 ? (
          <PositionsTable positions={all} prices={prices} preferBrokerMarks={preferBrokerMarks} accountSize={accountSize} accountNames={accountNames} columns={fit.shown} choicesFor={choicesFor} boxRef={tableBox} />
        ) : (
          <HoldingsList positions={positions} optionStrategies={optionStrategies} prices={prices} optionMarks={optionMarks} preferBrokerMarks={preferBrokerMarks} accountNames={accountNames} choicesFor={choicesFor} />
        )}

      {!expiredShut && <ExpiredBanner strategies={optionStrategies} onMarkAll={markExpired} onDismiss={() => setExpiredShut(true)} />}
      <NudgesBanner accountId={accountId} state={nudges} />
      <PortfolioAttentionBanner />
      {!wrong && sync}

      {columnsAt && view === 'table' && (
        <ColumnsPicker opener={columnsAt} columns={columns} hiddenKeys={hiddenKeys} noRoom={fit.out} onToggle={toggleColumn} onReorder={reorderColumns} onReset={resetColumns} onClose={closeColumns} />
      )}
      {researched && <TickerPopup sym={researched} open onClose={() => setResearched(null)} />}
      <OutOfCard>
        {forms}
        {hub.stopSheet && <StopConfirmSheet {...hub.stopSheet} />}
        {hub.planSheet && <PlanTradeSheet {...hub.planSheet} />}
      </OutOfCard>
    </div>
  )
}

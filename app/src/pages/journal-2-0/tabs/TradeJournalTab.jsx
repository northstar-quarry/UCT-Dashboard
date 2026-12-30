/**
 * The trade log: every closed trade, shares and options together. A piece of a Journal board (board/PartWidget.jsx), and one half of
 * the Trades page (surfaces/TradesSurface.jsx); it is the same in both. On a board the board's own dates and filter say which trades;
 * the page has a filter bar for that.
 *
 * All the trades that match are read at once. The figures over them are theirs, and a heading sorts all of them: it used to sort the
 * fifty of the page that was open, and the closed options stood on every page again (2026-12-28).
 *
 * Which columns it shows, these trades as a file, and deleting everything are in the card's own "…" menu. Adding one is "Log trade",
 * in the bar.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import { scopeToSearchParams } from '../../../lib/journal-2-0/scope'
import useAccountNames from '../hooks/useAccountNames'
import useBrokerWarming from '../hooks/useBrokerWarming'
import useJ2ColumnPrefs from '../hooks/useJ2ColumnPrefs'
import useJ2OptionStrategies from '../hooks/useJ2OptionStrategies'
import useJ2OptionStrategy from '../hooks/useJ2OptionStrategy'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useJ2Trades from '../hooks/useJ2Trades'
import useReviewedTradeIds from '../hooks/useReviewedTradeIds'
import useScope from '../hooks/useScope'
import useTradingMode from '../hooks/useTradingMode'
import { tradeDay } from '../lib/calendar'
import useCardMenu from '../lib/cardMenu'
import { triggerExport } from '../lib/exportTrades'
import useFitColumns from '../lib/fitColumns'
import { invalidateJournal } from '../lib/invalidateJournal'
import { optionClosedToRow } from '../lib/optionCalcs'
import { saveOptionSetup } from '../lib/optionSetup'
import { positionPage } from '../lib/positionChoices'
import { sendJson } from '../lib/sendJson'
import { FORMER_TRADE_DEFAULTS, SPARE_TRADE_COLUMNS, TRADE_COLUMNS, closedLast, everyMatch, optionInScope } from '../lib/tradeLog'
import { leftOutWords } from '../lib/tradingMode'
import BrokerImportingBanner from '../components/BrokerImportingBanner'
import ColumnsPicker from '../components/ColumnsPicker'
import DeleteAllModal from '../components/DeleteAllModal'
import HoldingsListSkeleton from '../components/HoldingsListSkeleton'
import LoadFailed from '../components/LoadFailed'
import OutOfCard from '../components/OutOfCard'
import ScopeBar from '../components/scope/ScopeBar'
import Toast from '../components/Toast'
import TradeDrawer from '../components/TradeDrawer'
import TradeLogStats from '../components/TradeLogStats'
import TradesTable from '../components/TradesTable'
import s from './TradeJournalTab.module.css'

const COLUMN_STORAGE_KEY = 'uct.j2.tradeJournal.columns'
const FORMER = { formerDefaults: FORMER_TRADE_DEFAULTS }
const ONE = Object.freeze({ limit: 1 })      // the count alone, of every trade in every account

export default function TradeJournalTab({ settings }) {
  const location = useLocation()
  const isPhone = useIsPhone()
  const { mutate } = useSWRConfig()
  const { accountId } = useJ2SelectedAccount()
  const { reviewedIds } = useReviewedTradeIds(accountId)
  const { warming, broker } = useBrokerWarming()
  const [toast, setToast] = useState(null)
  const say = useCallback((message, tone = 'info') => setToast({ message, tone }), [])

  // ── The trades ──
  const { scope: ownScope, apiParams, clearScope, isActive, onBoard = false } = useScope()
  const params = useMemo(() => everyMatch(apiParams), [apiParams])
  const { trades, window: days, isLoading, error, failed, refresh, mutate: mutateTrades } = useJ2Trades(params)
  const { strategies, isLoading: optionsLoading, error: optionsError, failed: optionsFailed, refresh: refreshOptions } = useJ2OptionStrategies({ status: 'ended' })
  const { mode, showsShare, showsOption } = useTradingMode(settings)
  const withShares = mode !== 'options'
  const withOptions = mode !== 'shares'

  // A board's range has a name ("90 days", "Last 20 trades"); the server answers with the days it came to. The closed options are added
  // here, so they are held to the same days; "the last 20" are the newest 20 of both kinds together (trade_log.py, for the file).
  const scope = useMemo(
    () => (onBoard ? { ...ownScope, exact: true, from: days?.from ?? null, to: days?.to ?? null } : ownScope),
    [onBoard, ownScope, days],
  )
  const options = useMemo(() => strategies.map(optionClosedToRow), [strategies])
  const lastN = onBoard ? days?.lastN : null
  const { all, leftOut } = useMemo(() => {
    const ended = options.filter((r) => optionInScope(r, scope))
    const both = [...trades.filter(showsShare), ...ended.filter(showsOption)]
    const shown = lastN ? both.sort(closedLast).slice(0, lastN) : both
    // What an account that shows one kind only leaves out here. The figures of the Journal count both kinds: "12 trades" there are
    // fewer here, and the log says why. Beside "the last 20" only a trade as new as those 20 is left out.
    const oldest = lastN && shown.length === lastN ? shown[lastN - 1] : null
    const hidden = (rows, shows) => rows.filter((r) => !shows(r) && !(oldest && closedLast(oldest, r) < 0)).length
    return { all: shown, leftOut: leftOutWords({ shares: hidden(trades, showsShare), options: hidden(ended, showsOption) }, 'trade') }
  }, [showsShare, showsOption, trades, options, scope, lastN])
  // Shares and options are two answers: the figures over the list wait for both.
  const waiting = (withShares && isLoading) || (withOptions && optionsLoading)
  const none = !waiting && !isLoading && !optionsLoading && !failed && !all.length

  // ── A closed option strategy opens in a window: from its row, or from an address that names it (a note's linked trade).
  // ⛔ Looked up among the strategies alone: a share trade and a strategy can carry the same id, they are two tables with ids of
  // their own (note_trade_links.py). And among all of them, whatever the filter leaves out.
  const [opened, setOpened] = useState(null)
  const [asked, setAsked] = useState(null)
  const [search, setSearch] = useSearchParams()
  const inAddress = search.get('openTrade')
  if (inAddress && inAddress !== asked) setAsked(inAddress)
  const listed = asked ? options.find((r) => String(r.id) === asked) : null
  // The list is of the selected account. A note, a review or a card can name an option trade of another one: that is read by itself.
  // ⚰️ Until 2026-12-29 the log opened and nothing else happened, and the address went on asking.
  const { strategy: other, gone, error: otherError, retry: readOther } = useJ2OptionStrategy(asked && !listed && !optionsLoading ? asked : null)
  const unlisted = useMemo(() => (other && other.status !== 'open' ? optionClosedToRow(other) : null), [other])
  const named = listed || unlisted
  // Out of the address as soon as it is found, before the window puts its own step into the history: closing it goes one step back,
  // and that step must not ask for it again. One that is gone is not asked for again either.
  const answered = Boolean(inAddress && (named || gone))
  useEffect(() => {
    if (!answered) return
    setSearch((was) => {
      const next = new URLSearchParams(was)
      next.delete('openTrade')
      if (!onBoard) next.set('seg', 'closed')      // the Trades page shows the log because the address named a trade: it stays there
      return next
    }, { replace: true })
  }, [answered, onBoard, setSearch])

  // A trade's own page walks to the one before and after it, among the same trades: it reads the filter from its address.
  const query = useMemo(() => {
    if (!onBoard) return location.search
    const since = lastN && all.length ? tradeDay(all[all.length - 1].exitDate) : null
    return `?${scopeToSearchParams(since ? { ...scope, from: since } : scope)}`
  }, [onBoard, location.search, lastN, all, scope])
  const hrefOf = useCallback((t) => `/journal-2-0/trade/${t.id}${query}`, [query])

  // ── The columns, and the card's menu ──
  const accountNames = useAccountNames()
  const { columns, visibleColumns, hiddenKeys, toggleColumn, reorderColumns, resetColumns } = useJ2ColumnPrefs(COLUMN_STORAGE_KEY, TRADE_COLUMNS, { ...FORMER, absent: accountNames ? null : 'account' })
  const tableBox = useRef(null)
  const fit = useFitColumns(tableBox, visibleColumns, SPARE_TRADE_COLUMNS, !isPhone)
  const [columnsAt, setColumnsAt] = useState(null)      // the button the columns window stands under
  const closeColumns = useCallback(() => setColumnsAt(null), [])
  const [deleting, setDeleting] = useState(false)
  const empty = !all.length
  useCardMenu(useMemo(() => [
    !isPhone && { label: 'Choose columns', icon: 'columns', run: setColumnsAt },
    // the page's filter bar has these two already
    onBoard && { label: 'Export as CSV', icon: 'download', off: empty, run: () => triggerExport('csv', params, mode) },
    onBoard && { label: 'Export as JSON', icon: 'download', off: empty, run: () => triggerExport('json', params, mode) },
    withShares && { label: 'Delete all trades', icon: 'trash', danger: true, line: true, off: empty, run: () => setDeleting(true) },
  ].filter(Boolean), [isPhone, onBoard, withShares, empty, params, mode]))

  // Written on the row at once; a save that fails puts the row back.
  const pickSetup = useCallback(async (trade, setup) => {
    const unsaved = (e) => {
      console.error('[journal] update setup failed', e)
      say(`The setup of ${trade.symbol} could not be saved. It is as it was.`, 'error')
    }
    if (trade.isOption) { await saveOptionSetup(mutate, trade, setup).catch(unsaved); return }
    const write = (to) => mutateTrades((cur) => (cur ? { ...cur, trades: cur.trades.map((t) => (t.id === trade.id ? to(t) : t)) } : cur), { revalidate: false })
    write((t) => ({ ...t, setup }))
    try {
      const saved = await sendJson(`/api/j2/trades/${trade.id}`, 'PATCH', { setup })
      write(() => saved)
      invalidateJournal(mutate)      // every number by setup
    } catch (e) {
      write((t) => ({ ...t, setup: trade.setup }))
      unsaved(e)
    }
  }, [mutateTrades, mutate, say])

  const deleteAll = async () => {
    const { deleted } = await sendJson('/api/j2/trades', 'DELETE', { confirm: 'DELETE' })
    await refresh()
    invalidateJournal(mutate)
    say(`Deleted ${deleted} ${deleted === 1 ? 'trade' : 'trades'}`, 'success')
  }

  // Still open: it is in its stock's page, and in no log.
  if (other?.status === 'open') return <Navigate to={positionPage({ isOption: true, underlying: other.underlying })} replace />

  // Only a log that was never read is replaced by the notice (the filters stay: one of them may be what failed). A refresh that
  // failed leaves the trades already read where they are.
  return (
    <div className={s.wrap}>
      <ScopeBar surface="journal" />
      <LoadFailed failures={[
        { what: 'your trades', error, retry: refresh, stale: !failed },
        { what: 'your closed options', error: optionsError, retry: refreshOptions, stale: !optionsFailed },
        { what: 'that option trade', error: otherError, retry: readOther },
      ]} />
      {warming && <BrokerImportingBanner broker={broker} />}
      {waiting && <HoldingsListSkeleton rows={6} list={isPhone} what="trades" />}
      {none && leftOut && <p className={s.none} role="status" data-nothing="">{leftOut}</p>}
      {none && !leftOut && <NoTrades account={apiParams?.account_id} filtered={isActive} onClear={clearScope} anyOption={withOptions && options.length > 0} />}
      {!waiting && !failed && !empty && (
        <>
          <TradeLogStats trades={all} />
          <TradesTable trades={all} accountNames={accountNames} columns={fit.shown} reviewedIds={reviewedIds} setups={settings?.setups} onSetup={pickSetup} hrefOf={hrefOf} onOption={setOpened} boxRef={tableBox} />
          {leftOut && !none && <p className={s.none}>{leftOut}</p>}
        </>
      )}

      {columnsAt && !isPhone && (
        <ColumnsPicker opener={columnsAt} columns={columns} hiddenKeys={hiddenKeys} noRoom={fit.out} onToggle={toggleColumn} onReorder={reorderColumns} onReset={resetColumns} onClose={closeColumns} />
      )}
      <OutOfCard>
        {deleting && <DeleteEverything optionsStay={options.length > 0} onConfirm={deleteAll} onClose={() => setDeleting(false)} />}
        <TradeDrawer trade={opened || named} accountId={accountId} onClose={() => { setOpened(null); setAsked(null) }} />
        <Toast message={toast?.message ?? (gone ? 'That option trade is no longer in your Journal.' : null)} tone={toast?.tone} onDismiss={() => { setToast(null); if (gone) setAsked(null) }} />
      </OutOfCard>
    </div>
  )
}

/** The window says how many there are in all, not how many the filter shows: every one of them goes. */
function DeleteEverything(props) {
  const { total, isLoading, failed } = useJ2Trades(ONE)
  return <DeleteAllModal tradeCount={isLoading || failed ? null : total} {...props} />
}

/** No trade matches, or there is none in the account at all: two different things to be told. */
function NoTrades({ account, filtered, onClear, anyOption }) {
  const { total, isLoading, failed } = useJ2Trades(useMemo(() => (account ? { ...ONE, account_id: account } : ONE), [account]))
  if (isLoading) return null
  if (!total && !failed && !anyOption) {     // `failed`: whether there is any trade at all is not known, so only these days are spoken of
    return <p className={s.none} role="status" data-nothing="">No closed trades yet. A position you close comes here by itself; to add one, or a whole file of them, press Log trade, at the top.</p>
  }
  return (
    <p className={s.none} role="status" data-nothing="">
      {filtered ? 'No closed trades match these filters.' : 'No trade was closed on these days.'}
      {filtered && <button type="button" className={s.clear} onClick={onClear}>Clear the filters</button>}
    </p>
  )
}

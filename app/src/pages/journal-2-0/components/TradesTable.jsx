/**
 * What was closed, as a table; on a phone, where a table is a column or two, as a list. The figures, the columns and how they sort
 * are in lib/tradeLog.js; the table is BookTable.jsx and the rows of the list are BookList.jsx, the same as the open book's.
 *
 * A press on a row shows the trade on the board's chart when one follows, and opens it when none does. The symbol always opens it:
 * shares on a page of their own (`hrefOf`), an option strategy in a window (`onOption`).
 */
import { useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import { dateWord, money, moneySigned, percent, rMultiple, shares as fmtShares } from '../../../lib/journal-2-0'
import { usePlanStatuses } from '../hooks/usePlanGrade'
import { pickOfTrade, rowsAhead, useBoardPick, useBoardPickedId } from '../lib/boardChart'
import { dayInOnePiece } from '../lib/optionCalcs'
import { isFractional } from '../lib/positionColumns'
import { NO_OPTION_R, PRIVATE_TRADE_COLUMNS, TRADES_SORT, tradeDays, tradeFigures } from '../lib/tradeLog'
import useBookRows from '../lib/useBookRows'
import BookList, { BookRow } from './BookList'
import BookTable, { MoreRows } from './BookTable'
import { NoFigure, Signed } from './pageParts'
import l from './BookList.module.css'
import b from './BookTable.module.css'
import t from './TradesTable.module.css'

const NO_PLAN = 'No plan was written for this trade before entry'
const REVIEWED = 'Compass reviewed this trade'
const without = (status) => ['unplanned', 'member_none'].includes(status)

/** Why a figure is not there. */
const MISSING = {
  side: 'It was held neither long nor short.', entryDate: 'The day it was opened is not known.', exitDate: 'The day it was closed is not known.',
  entryPrice: 'The entry price is not known.', exitPrice: 'The exit price is not known.', holdDays: 'The days are not known.',
  rMultiple: 'There was no stop, so there is nothing to compare it with.', originalStop: 'There was no stop.', fees: 'No fees.', setup: 'No setup.',
}
const whyNone = (key, trade) => (key === 'rMultiple' && trade.isOption ? NO_OPTION_R : MISSING[key] || 'It is not known.')

/** One figure in words. */
function figure(key, v, trade) {
  switch (key) {
    case 'side': return trade.isOption || v !== 'Short' ? v : <span className={t.short}>{v}</span>
    case 'account': return <span className={b.name} title={v}>{v}</span>
    case 'entryDate': case 'exitDate': return dateWord(v)
    case 'shares': return trade.isOption ? String(v) : fmtShares(v, isFractional(trade))
    case 'entryPrice': case 'exitPrice': case 'originalStop': return /* privacy: price */ money(v)
    case 'pnlDollarNet': case 'pnlDollar': return <Signed n={v}>{/* privacy: PRIVATE_TRADE_COLUMNS, masked by BookTable */ moneySigned(v)}</Signed>
    case 'pnlPercent': return <Signed n={v}>{percent(v, { signed: true, dp: trade.isOption ? 1 : 2 })}</Signed>
    case 'rMultiple': return rMultiple(v)
    case 'fees': return /* privacy: PRIVATE_TRADE_COLUMNS, masked by BookTable */ money(v)
    case 'holdDays': return `${Math.round(v)}d`
    default: return v
  }
}

/** What stands beside a trade's symbol: that it had no plan, and that Compass has written about it. */
function Marks({ unplanned, reviewed }) {
  return (
    <>
      {unplanned && <span className={t.mark} title={NO_PLAN} data-testid="unplanned-chip">Unplanned<span className="sr-only">. {NO_PLAN}.</span></span>}
      {reviewed && <span className={t.mark} role="img" aria-label={REVIEWED} title={REVIEWED}><UIcon name="compass" size={13} gold={false} /></span>}
    </>
  )
}

/** The setup of a trade: words until it is pressed, then the member's own list. */
function Setup({ trade, setups, onPick }) {
  if (!onPick) return trade.setup || <NoFigure why={MISSING.setup} />
  const names = !trade.setup || setups.includes(trade.setup) ? setups : [...setups, trade.setup]      // one taken off the list since
  return (
    <ChoiceMenu
      ariaLabel={`Setup for ${trade.symbol}`} title={trade.setup ? 'Change the setup' : 'Add a setup'} btnClassName={t.setup} value={trade.setup || ''}
      options={[{ value: '', label: 'No setup' }, ...names.map((n) => ({ value: n, label: n }))]}
      face={trade.setup || <span className={t.unset}><span>—</span><span>Add setup</span></span>}
      onChange={(v) => onPick(trade, v || null)}
    />
  )
}

export default function TradesTable({ trades, accountNames = null, columns, reviewedIds = null, setups = [], onSetup = null, hrefOf, onOption, boxRef = null }) {
  const navigate = useNavigate()
  const isPhone = useIsPhone()
  const toChart = useBoardPick()
  const onChart = useBoardPickedId()
  const rows = useMemo(() => trades.map((x) => ({ id: `${x.isOption ? 'o' : 's'}-${x.id}`, of: x, is: tradeFigures(x, accountNames) })), [trades, accountNames])
  const list = useBookRows(rows, TRADES_SORT)
  // Option strategies are not graded. When none of the trades had a plan, the member does not write them: that is not said on every row.
  const { statuses } = usePlanStatuses(useMemo(() => list.drawn.filter((r) => !r.of.isOption).map((r) => String(r.of.id)), [list.drawn]))
  const plans = useMemo(() => {
    const known = Object.values(statuses || {})
    return known.length > 1 && known.every((x) => without(x?.status)) ? null : statuses
  }, [statuses])

  const marks = (x) => <Marks unplanned={!x.isOption && without(plans?.[x.id]?.status)} reviewed={reviewedIds?.has?.(String(x.id))} />
  // A trade's own page walks to the one before and the one after it as they stand here, sorted and filtered as they are.
  const walk = useMemo(() => ({ walk: list.sorted.filter((r) => !r.of.isOption).map((r) => String(r.of.id)) }), [list.sorted])
  const open = (x) => (x.isOption ? onOption(x) : navigate(hrefOf(x), { state: walk }))
  const press = (x) => { if (!toChart?.(pickOfTrade(x))) open(x) }
  const name = (x, className, said = x.symbol) => (x.isOption
    ? <button type="button" className={className} title="Open the trade" aria-haspopup="dialog" data-row-key={String(x.id)} onClick={() => onOption(x)}>{said}</button>
    : <Link className={className} to={hrefOf(x)} state={walk} title="Open the trade" data-row-key={String(x.id)}>{said}</Link>)

  if (isPhone) {
    return (
      <>
        <BookList label="Trades" landing>
          {list.drawn.map(({ id, of: x, is }) => (
            <BookRow
              key={id} sym={x.underlying || x.symbol} find={x.symbol} lit={toChart != null && onChart === String(x.id)}
              cover={toChart
                ? <button type="button" className={l.cover} aria-label={`Show ${x.symbol} on the chart`} title="Show on the chart" onClick={() => press(x)} />
                : x.isOption
                  ? <button type="button" className={l.cover} aria-label={`Open ${x.symbol}`} aria-haspopup="dialog" data-row-key={String(x.id)} onClick={() => onOption(x)} />
                  : <Link className={l.cover} to={hrefOf(x)} state={walk} aria-label={`Open ${x.symbol}`} data-row-key={String(x.id)} />}
              name={<>{toChart ? name(x, l.open, dayInOnePiece(x.symbol)) : dayInOnePiece(x.symbol)}{marks(x)}</>}
              under={<span className={t.one}>{is.side && `${is.side}${x.isOption ? ' · ' : ' '}`}<span data-private="short">{figure('shares', is.shares, x)}</span>{x.isOption && (is.shares === 1 ? ' contract' : ' contracts')} · {tradeDays(x)}{is.account && ` · ${is.account}`}{x.setup && ` · ${x.setup}`}</span>}
              made={is.pnlDollarNet} pct={is.pnlPercent} dp={x.isOption ? 1 : 2} why="The result is not known."
              beneath={is.rMultiple == null ? null : rMultiple(is.rMultiple)}
            />
          ))}
        </BookList>
        {list.more && <MoreRows key={list.more.upTo} {...list.more} />}
      </>
    )
  }

  const cell = (key, { of: x, is }) => {
    if (key === 'symbol') return <span className={t.named}>{name(x, t.name)}{marks(x)}</span>
    if (key === 'setup') return <Setup trade={x} setups={setups} onPick={onSetup} />
    return is[key] == null ? <NoFigure why={whyNone(key, x)} /> : figure(key, is[key], x)
  }
  return (
    <BookTable
      label="Trades" list={list} columns={columns} cell={cell} masked={PRIVATE_TRADE_COLUMNS} boxRef={boxRef} landing ahead={rowsAhead()}
      rowProps={({ of: x }) => ({ 'data-on-chart': toChart && onChart === String(x.id) ? '' : undefined, 'data-opens-chart': toChart || x.isOption ? undefined : x.symbol, 'data-picks-chart': toChart ? JSON.stringify(pickOfTrade(x)) : undefined })}
      onRow={({ of: x }) => press(x)}
    />
  )
}
